import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const run = promisify(execFile);
import { randomBytes } from "node:crypto";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import mongoose from "mongoose";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";

const PASSWORD = "Demo@1234";
// 1x1 PNG
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

test("issues, support, follow, alerts, places and uploads against seeded demo data", async t => {
  const db = await MongoMemoryServer.create({ binary: { version: "8.0.12" } });
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-uploads-"));
  Object.assign(process.env, {
    MONGODB_URI: db.getUri(),
    JWT_SECRET: randomBytes(32).toString("hex"),
    NODE_ENV: "test", VOTE_PERCENT:"50",
    UPLOAD_DIR: uploadDir,
  });
  t.after(async () => {
    await mongoose.disconnect();
    await db.stop();
    fs.rmSync(uploadDir, { recursive: true, force: true });
  });

  // Dummy data comes from the real seed script.
  const { stdout: out } = await run(process.execPath, ["dist/scripts/seed.js"], { env: process.env });
  assert.match(out, /Seeded 11 users, 14 issues/);
  // Running it twice must not duplicate anything.
  await run(process.execPath, ["dist/scripts/seed.js"], { env: process.env });

  await mongoose.connect(process.env.MONGODB_URI);
  const { createApp } = await import("../dist/app.js");
  const server = createApp().listen(0, "127.0.0.1");
  t.after(() => server.close());
  await new Promise(resolve => server.once("listening", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;

  async function call(method, url, { body, token, status = 200, raw } = {}) {
    const headers = { ...(token && { authorization: "Bearer " + token }) };
    if (body && !raw) headers["content-type"] = "application/json";
    const response = await fetch(origin + url, {
      method,
      headers,
      body: raw ?? (body && JSON.stringify(body)),
    });
    const json = await response.json().catch(() => ({}));
    assert.equal(response.status, status, `${method} ${url} -> ${response.status} ${json.error ?? ""}`);
    return json.data;
  }
  const login = async who =>
    (await call("POST", "/api/auth/login", { body: { email: `${who}@civicconnect.demo`, password: PASSWORD } })).token;

  const asha = await login("asha");
  const ravi = await login("ravi");
  const officer = await login("officer");

  const ahmedabad = "lat=23.0225&lng=72.5714";

  await t.test("lists nearby issues sorted by distance without auth", async () => {
    const data = await call("GET", `/api/issues?${ahmedabad}`);
    assert.equal(data.total, 9);
    assert.ok(data.issues.every(i => i.address.includes("Ahmedabad")));
    const active = data.issues.find(i => i.status === "open" && i.category !== "notice");
    const matches = await call("GET", `/api/issues?duplicateCheck=true&lat=${active.latitude}&lng=${active.longitude}&radius=50000`);
    assert.ok(matches.issues.some(i => i.id === active.id));
    assert.ok(matches.issues.every(i => i.distanceMeters <= 100 && i.category !== "notice" &&
      ["open","in_progress","repair_submitted"].includes(i.status)));
    const empty = await call("GET", "/api/issues?duplicateCheck=true&lat=0&lng=0");
    assert.equal(empty.total, 0);
    const distances = data.issues.map(i => i.distanceMeters);
    assert.deepEqual(distances, [...distances].sort((a, b) => a - b));
    assert.ok(data.issues.every(i => i.isSaved === false && i.isSupported === false));
    const surat = await call("GET", "/api/issues?lat=21.1986&lng=72.7906");
    assert.equal(surat.total, 5);
  });

  await t.test("filters, search, sort and paging", async () => {
    const potholes = await call("GET", `/api/issues?${ahmedabad}&category=potholes`);
    assert.deepEqual(potholes.issues.map(i => i.category), ["pothole", "pothole"]);
    const camel = await call("GET", `/api/issues?${ahmedabad}&category=waterLeakage`);
    assert.equal(camel.total, 1);
    const open = await call("GET", `/api/issues?${ahmedabad}&status=open&since=24h`);
    assert.ok(open.issues.every(i => i.status === "open"));
    const near = await call("GET", `/api/issues?${ahmedabad}&radius=3000`);
    assert.ok(near.issues.every(i => i.distanceMeters <= 3000) && near.total < 9);
    const search = await call("GET", `/api/issues?${ahmedabad}&q=law%20garden`);
    assert.equal(search.total, 1);
    const relevant = await call("GET", `/api/issues?${ahmedabad}&sort=relevant`);
    const rank = i => ({ low: 0, moderate: 1, high: 2 })[i.severity] ?? (i.severityVerified ? 3 : 2);
    const score = i => rank(i) * 3000 + i.supporterCount * 100 - i.distanceMeters / 50;
    // The unverified critical cave-in ranks as high, ahead of the more-supported garbage bin.
    assert.equal(relevant.issues[0].title, "Road cave-in at Thaltej Cross Road");
    assert.equal(relevant.issues[0].severityVerified, false);
    const scores = relevant.issues.map(score);
    assert.deepEqual(scores, [...scores].sort((a, b) => b - a));
    const newest = await call("GET", `/api/issues?${ahmedabad}&sort=newest&limit=2&page=2`);
    assert.equal(newest.issues.length, 2);
    assert.equal(newest.hasMore, true);
    await call("GET", "/api/issues?lat=23", { status: 400 });
    await call("GET", "/api/issues?category=banana", { status: 400 });
  });

  await t.test("detail returns history and per-user flags", async () => {
    const list = await call("GET", `/api/issues?${ahmedabad}&q=garbage%20bin`, { token: asha });
    const issue = list.issues[0];
    assert.equal(issue.isSaved, true);
    assert.equal(issue.status, "in_progress");
    const detail = (await call("GET", `/api/issues/${issue.code}`, { token: asha })).issue;
    assert.equal(detail.id, issue.id);
    assert.deepEqual(detail.history.map(h => h.title), ["In Progress", "Reported"]);
    assert.equal(detail.history[0].isCurrent, true);
    await call("GET", "/api/issues/000000000000000000000000", { status: 404 });
    await call("GET", "/api/issues/not-an-id", { status: 400 });
  });

  await t.test("support and follow are idempotent and need auth", async () => {
    const { issues } = await call("GET", `/api/issues?${ahmedabad}&q=transformer`);
    const { id, supporterCount } = issues[0];
    await call("POST", `/api/issues/${id}/support`, { status: 401 });
    let { issue } = await call("POST", `/api/issues/${id}/support`, { token: ravi });
    const base = issue.isSupported ? supporterCount : supporterCount + 1;
    assert.equal(issue.supporterCount, base);
    ({ issue } = await call("POST", `/api/issues/${id}/support`, { token: ravi }));
    assert.equal(issue.supporterCount, base, "second support must not double count");
    ({ issue } = await call("DELETE", `/api/issues/${id}/support`, { token: ravi }));
    assert.equal(issue.supporterCount, base - 1);
    assert.equal(issue.isSupported, false);
    ({ issue } = await call("DELETE", `/api/issues/${id}/support`, { token: ravi }));
    assert.equal(issue.supporterCount, base - 1);

    ({ issue } = await call("POST", `/api/issues/${id}/follow`, { token: ravi }));
    assert.equal(issue.isSaved, true);
    await call("POST", `/api/issues/${id}/follow`, { token: ravi });
    const followed = await call("GET", `/api/users/me/followed-issues?${ahmedabad}`, { token: ravi });
    assert.ok(followed.issues.some(i => i.id === id));
    assert.ok(followed.issues.every(i => typeof i.distanceMeters === "number"));
    await call("DELETE", `/api/issues/${id}/follow`, { token: ravi });
    const after = await call("GET", "/api/users/me/followed-issues", { token: ravi });
    assert.ok(!after.issues.some(i => i.id === id));
  });

  await t.test("uploads a photo, reports an issue and alerts saved places", async () => {
    const before = await call("GET", "/api/alerts/unread-count", { token: asha });

    const form = new FormData();
    form.append("photo", new Blob([PNG], { type: "image/png" }), "pothole.png");
    const uploaded = await call("POST", "/api/uploads", { token: ravi, raw: form, status: 201 });
    assert.match(uploaded.imageUrl, /\/uploads\/[\w-]+\.png$/);
    const image = await fetch(uploaded.imageUrl);
    assert.equal(image.status, 200);
    assert.equal(image.headers.get("x-content-type-options"), "nosniff");

    const fake = new FormData();
    fake.append("photo", new Blob(["<script>alert(1)</script>"], { type: "image/png" }), "x.png");
    await call("POST", "/api/uploads", { token: ravi, raw: fake, status: 400 });
    await call("POST", "/api/uploads", { raw: form, status: 401 });

    const payload = {
      category: "waterLeakage",
      title: "Burst pipe outside the lake gate",
      description: "Water is flowing across the walkway",
      latitude: 23.0388,
      longitude: 72.5295,
      locationLabel: "Vastrapur Lake gate 2",
      imageUrl: uploaded.imageUrl,
    };
    await call("POST", "/api/issues", { body: payload, status: 401 });
    await call("POST", "/api/issues", { token: ravi, body: { ...payload, category: "?" }, status: 400 });
    await call("POST", "/api/issues", { token: ravi, body: { ...payload, imageUrl: "https://evil.example/x.png" }, status: 400 });
    await call("POST", "/api/issues", { token: ravi, body: { ...payload, latitude: 120 }, status: 400 });
    const created = await call("POST", "/api/issues", { token: ravi, body: payload, status: 201 });
    assert.match(created.code, /^CC-\d+$/);
    assert.equal(created.category, "water_leakage");
    assert.equal(created.status, "open");
    assert.equal(created.imageUrl, uploaded.imageUrl);
    assert.equal(created.isMine, true);
    assert.equal(created.isSaved, true);

    const mine = await call("GET", "/api/users/me/issues", { token: ravi });
    assert.equal(mine.issues[0].id, created.id);

    // Asha's Home place (500 m around Vastrapur Lake) covers the new issue.
    const alerts = await call("GET", "/api/alerts?unreadOnly=true", { token: asha });
    assert.equal(alerts.unreadCount, before.unreadCount + 1);
    const hit = alerts.alerts.find(a => a.issueId === created.id);
    assert.ok(hit, "asha should be alerted");
    assert.equal(hit.title, "New water leakage reported nearby");
    assert.equal(hit.source, "Saved place \u00B7 Home");
    const reporter = await call("GET", "/api/alerts", { token: ravi });
    assert.ok(!reporter.alerts.some(a => a.issueId === created.id), "reporter is not alerted about own report");
  });

  await t.test("officers change status and followers are alerted", async () => {
    const { issues } = await call("GET", `/api/issues?${ahmedabad}&q=law%20garden`);
    const issue = issues[0];
    await call("PATCH", `/api/issues/${issue.id}/status`, { token: ravi, body: { status: "resolved" }, status: 403 });
    await call("PATCH", `/api/issues/${issue.id}/status`, { token: officer, body: { status: "nope" }, status: 400 });
    await call("POST", `/api/issues/${issue.id}/follow`, { token: ravi });
    const updated = (await call("PATCH", `/api/issues/${issue.id}/status`, {
      token: officer,
      body: { status: "in_progress", note: "Crew scheduled for tomorrow" },
    })).issue;
    assert.equal(updated.status, "in_progress");
    assert.equal(updated.history[0].description, "Crew scheduled for tomorrow");
    await call("PATCH", `/api/issues/${issue.id}/status`, { token: officer, body: { status: "in_progress" }, status: 409 });
    const alerts = await call("GET", "/api/alerts", { token: ravi });
    assert.ok(alerts.alerts.some(a => a.issueId === issue.id && a.type === "status_change" && a.source === "Following"));
  });

  await t.test("alert read state", async () => {
    const list = await call("GET", "/api/alerts", { token: asha });
    assert.ok(list.unreadCount > 0);
    await call("PATCH", `/api/alerts/${list.alerts[0].id}/read`, { token: asha });
    assert.equal((await call("GET", "/api/alerts/unread-count", { token: asha })).unreadCount, list.unreadCount - 1);
    await call("PATCH", `/api/alerts/${list.alerts[0].id}/read`, { token: ravi, status: 404 });
    await call("POST", "/api/alerts/read-all", { token: asha });
    assert.equal((await call("GET", "/api/alerts/unread-count", { token: asha })).unreadCount, 0);
    assert.equal((await call("GET", "/api/alerts?unreadOnly=true", { token: asha })).alerts.length, 0);
    await call("GET", "/api/alerts", { status: 401 });
  });

  await t.test("alert places CRUD and ownership", async () => {
    const { places } = await call("GET", "/api/alert-places", { token: asha });
    assert.deepEqual(places.map(p => p.label), ["Home", "Work"]);
    const place = { label: "College", areaSubtitle: "Satellite", latitude: 23.0262, longitude: 72.5177, radiusMeters: 700 };
    const created = await call("POST", "/api/alert-places", { token: asha, body: place, status: 201 });
    assert.equal(created.radiusMeters, 700);
    await call("POST", "/api/alert-places", { token: asha, body: { ...place, radiusMeters: 99999 }, status: 400 });
    await call("POST", "/api/alert-places", { token: asha, body: { ...place, label: "" }, status: 400 });
    const patched = await call("PATCH", `/api/alert-places/${created.id}`, { token: asha, body: { radiusMeters: 900 } });
    assert.equal(patched.radiusMeters, 900);
    await call("PATCH", `/api/alert-places/${created.id}`, { token: ravi, body: { radiusMeters: 100 }, status: 404 });
    await call("DELETE", `/api/alert-places/${created.id}`, { token: ravi, status: 404 });
    await call("DELETE", `/api/alert-places/${created.id}`, { token: asha });
    assert.equal((await call("GET", "/api/alert-places", { token: asha })).places.length, 2);
  });

  await t.test("pin alerts, verification, evidence and repair submission", async () => {
    const settings = "/api/users/me/alert-settings";
    const prefs = { latitude: 21.19, longitude: 72.8, radiusMeters: 250, digest: true };
    await call("PATCH", settings, { token: ravi, body: { latitude: 10 }, status: 400 });
    await call("PATCH", settings, { token: ravi, body: prefs });
    assert.equal((await call("GET", settings, { token: ravi })).digest, true);
    const report = await call("POST", "/api/issues", {
      token: asha, status: 201, body: { title: "Road damage", category: "pothole", latitude: 21.191, longitude: 72.8 },
    });
    const url = "/api/issues/" + report.id;
    const alerts = async () => (await call("GET", "/api/alerts", { token: ravi })).alerts.filter(a => a.issueId === report.id);
    assert.equal((await alerts())[0].source, "Near you");
    const vote = async (answer, round, status = 200, token = ravi) =>
      (await call("PUT", url + "/observation", { token, body: { answer, round }, status }))?.issue;
    await vote("present", 0, 403, asha);
    assert.equal((await vote("present", 0)).confirmedCount, 1);
    assert.equal((await vote("present", 0)).confirmedCount, 1);
    assert.equal((await vote("unsure", 0)).confirmedCount, 0);
    await vote("fixed", 0, 400);
    const form = new FormData();
    form.append("photo", new Blob([PNG], { type: "image/png" }), "repair.png");
    const { imageUrl } = await call("POST", "/api/uploads", { token: officer, raw: form, status: 201 });
    const repair = async () => (await call("PATCH", url + "/status", {
      token: officer, body: { status: "repair_submitted", team: "Roads", imageUrl },
    })).issue;
    const first = await repair();
    assert.equal(first.team, "Roads");
    assert.equal(first.history[0].imageUrl, imageUrl);
    assert.equal((await alerts()).length, 2);
    await call("PATCH", settings, { token: ravi, body: { updates: false } });
    await vote('present',1,409);
    await vote('fixed',1,400);
    assert.equal((await alerts()).length, 2);
    assert.equal((await call("PATCH", settings, { token: ravi, body: { clearLocation: true } })).latitude, null);
    const results = await call("GET", "/api/issues?q=pothole&sort=support");
    assert.ok(results.issues.some(i => i.id === report.id));
  });

  await t.test('four choices, neutral answers, deduplication and officer review',async()=>{
    const {decision,closeExpiredVotes}=await import('../dist/services/issue.service.js');
    const decide=(present,absent,resolved,unsure)=>decision({present,absent,resolved,unsure},30);
    assert.equal(decide(2,32,15,7),'disputed');
    assert.equal(decide(0,0,0,60),'unconfirmed');
    assert.equal(decide(30,0,30,0),'manual_review');
    assert.equal(decide(0,0,30,0),'resolution_review');
    await call('PATCH','/api/users/me/alert-settings',{token:ravi,body:{latitude:23.03,longitude:72.55}});
    for (const [answer,result] of [['resolved','resolution_review'],['absent','disputed'],['unsure','unconfirmed']]){
      const report=await call('POST','/api/issues',{token:asha,status:201,body:{title:'Bench check',category:'other',latitude:23.03,longitude:72.55}});
      const url='/api/issues/'+report.id;
      const cast=async answer=>(await call('PUT',url+'/observation',{token:ravi,body:{answer,round:0}})).issue;
      await cast('present');
      await cast(answer);
      const current=await cast(answer);
      assert.equal(current.voting.total,1);
      assert.equal(current.voting.counts[answer],1);
      assert.equal(current.voting.counts.present,0);
      assert.equal(current.voting.result,null);
      await mongoose.connection.collection('issues').updateOne({code:report.code},{$set:{voteEnd:new Date(Date.now()-500)}});
      await closeExpiredVotes();
      const final=(await call('GET',url)).issue;
      assert.equal(final.voting.result,result);
      if(answer==='resolved'){
        assert.equal(final.needsReview,true);
        assert.equal(final.status,'open');
        assert.ok((await call('GET','/api/alerts',{token:officer})).alerts.some(a=>a.issueId===report.id && a.type==='review_needed'));
      }
    }
  });

  await t.test('comments, reactions, photo updates and impact never vote or change severity',async()=>{
    const item=await call('POST','/api/issues',{token:asha,status:201,body:{title:'Comment test',category:'other',latitude:23,longitude:72}});
    const url='/api/issues/'+item.id;
    const get=()=>call('GET',url+'/community',{token:ravi});
    await call('GET',url+'/community',{status:401});
    await call('POST',url+'/comments',{token:ravi,body:{text:'  '},status:400});
    const form=new FormData();
    form.append('photo',new Blob([PNG],{type:'image/png'}),'proof.png');
    const {imageUrl}=await call('POST','/api/uploads',{token:ravi,raw:form,status:201});
    const {id}=await call('POST',url+'/comments',{token:asha,body:{text:'Still here',imageUrl},status:201});
    await call('POST',url+'/updates',{token:ravi,body:{text:'New evidence',imageUrl},status:201});
    const comment=url+'/comments/'+id;
    for(let n=0;n<2;n++)await call('PUT',comment+'/like',{token:ravi,body:{}});
    await call('DELETE',comment,{token:ravi,status:404});
    await call('PUT',url+'/impact',{token:ravi,body:{choices:['unknown']},status:400});
    for(const [token,choices] of [[asha,['life']],[ravi,['people']],[ravi,['life','movement','life']]]){
      await call('PUT',url+'/impact',{token,body:{choices}});
    }
    const data=await get();
    assert.equal(data.comments[0].likes,1);
    assert.equal(data.comments[0].imageUrl,imageUrl);
    assert.deepEqual(data.impact.percentages,{life:100,movement:50,severity:0,people:0});
    const updated=(await call('GET',url)).issue;
    assert.equal(updated.history[0].title,'Resident update');
    assert.equal(updated.history[0].imageUrl,imageUrl);
    assert.equal(updated.voting.total,0);
    assert.equal(updated.severity,item.severity);
    assert.equal(updated.status,item.status);
    await call('DELETE',comment+'/like',{token:ravi});
    assert.equal((await get()).comments[0].likes,0);
    await call('DELETE',comment,{token:asha});
    assert.equal((await get()).total,0);
  });

  await t.test("severity: defaults, danger flag, alerts, verification, filter and officer override", async () => {
    const meera = await login("meera");
    const moderator = await login("moderator");
    // An isolated saved place (Rajkot) so earlier tests' settings do not interfere.
    const home = { lat: 22.3039, lng: 70.8022 };
    await call("POST", "/api/alert-places", {
      token: meera, status: 201,
      body: { label: "Rajkot", latitude: home.lat, longitude: home.lng, radiusMeters: 1000 },
    });
    // 0.0135 degrees of latitude is about 1.5 km: outside 1 km, inside the doubled 2 km.
    const far = home.lat + 0.0135;
    const report = (body, status = 201) => call("POST", "/api/issues", {
      token: asha, status, body: { title: "Test", latitude: home.lat, longitude: home.lng, ...body },
    });
    const meeraAlerts = async id => (await call("GET", "/api/alerts", { token: meera })).alerts.filter(a => a.issueId === id);
    const staffAlerts = async (token, id) =>
      (await call("GET", "/api/alerts", { token })).alerts.filter(a => a.issueId === id && a.type === "critical_issue");

    await report({ category: "pothole", severity: "extreme" }, 400);
    await report({ category: "pothole", dangerToLife: "yes" }, 400);

    const low = await report({ category: "garbage" });
    assert.equal(low.severity, "low", "garbage defaults to low");
    assert.equal(low.credibility, "unverified");
    assert.equal((await meeraAlerts(low.id)).length, 0, "low severity sends no nearby alerts");

    const moderate = await report({ category: "pothole" });
    assert.equal(moderate.severity, "moderate");
    assert.equal((await meeraAlerts(moderate.id))[0].title, "New pothole reported nearby");

    const danger = await report({ category: "garbage", dangerToLife: true });
    assert.equal(danger.severity, "high", "danger to life raises low to high");
    assert.equal(danger.dangerToLife, true);
    assert.equal((await meeraAlerts(danger.id))[0].title, "New high severity garbage reported nearby");

    const farModerate = await report({ category: "pothole", latitude: far });
    assert.equal((await meeraAlerts(farModerate.id)).length, 0, "moderate does not reach 1.5 km");
    const farHigh = await report({ category: "pothole", severity: "high", latitude: far });
    assert.equal((await meeraAlerts(farHigh.id)).length, 1, "high reaches twice the radius");

    for(const name of ['resident1','resident2','resident3']){
      await call('PATCH','/api/users/me/alert-settings',{token:await login(name),body:{latitude:home.lat,longitude:home.lng,near:false}});
    }
    const critical = await report({ category: "drainage", severity: "critical", title: "Open manhole" });
    assert.equal(critical.severity, "critical");
    assert.equal(critical.severityVerified, false);
    assert.equal((await meeraAlerts(critical.id))[0].title, "New possible critical drainage reported nearby");
    const [officerAlert] = await staffAlerts(officer, critical.id);
    assert.equal(officerAlert.title, `Critical report ${critical.code}: Open manhole (unverified)`);
    assert.equal((await staffAlerts(moderator, critical.id)).length, 1);
    assert.equal((await staffAlerts(meera, critical.id)).length, 0, "residents get no staff alert");

    const url = "/api/issues/" + critical.id;
    const residents = await Promise.all(["resident1", "resident2", "resident3"].map(login));
    const vote = token => call("PUT", url + "/observation", { token, body: { answer: "present", round: 0 } });
    await vote(residents[0]);
    const second = (await vote(residents[1])).issue;
    assert.equal(second.severityVerified, true, "2 present votes verify critical");
    assert.equal(second.credibility, "unverified", "community result waits until deadline");
    assert.equal((await vote(residents[2])).issue.credibility, "unverified");
    await mongoose.connection.collection('issues').updateOne({_id:new mongoose.Types.ObjectId(critical.id)},{$set:{voteEnd:new Date(Date.now()-100)}});
    assert.equal((await call('GET',url)).issue.credibility,'community_verified');

    const nearby = `/api/issues?lat=${home.lat}&lng=${home.lng}&radius=3000`;
    const onlyCritical = await call("GET", nearby + "&severity=critical");
    assert.deepEqual(onlyCritical.issues.map(i => i.id), [critical.id]);
    const serious = await call("GET", nearby + "&severity=high,critical");
    assert.deepEqual(new Set(serious.issues.map(i => i.severity)), new Set(["high", "critical"]));
    await call("GET", nearby + "&severity=bogus", { status: 400 });
    const top = await call("GET", nearby + "&sort=relevant");
    assert.equal(top.issues[0].id, critical.id, "verified critical ranks first");

    const status = url + "/status";
    await call("PATCH", status, { token: officer, body: { status: "open", severity: "huge" }, status: 400 });
    const lowered = (await call("PATCH", status, { token: officer, body: { status: "open", severity: "high" } })).issue;
    assert.equal(lowered.severity, "high");
    assert.equal(lowered.status, "open");
    assert.equal(lowered.history[0].title, "Severity updated");
    assert.equal(lowered.history[0].description, "Severity set to High");
    assert.equal(lowered.severityVerified, true);
    assert.equal(lowered.credibility, "authority_verified");
    await call("PATCH", status, { token: officer, body: { status: "open", severity: "high" }, status: 409 });

    const meta = await call("GET", "/api/meta/categories");
    assert.deepEqual(meta.severities.map(s => s.key), ["low", "moderate", "high", "critical"]);
  });

  await t.test('configurable threshold, geographic limits, expiry and evidence-based reopening', async () => {
    const {threshold,closeExpiredVotes}=await import('../dist/services/issue.service.js');
    assert.deepEqual([0,1,20,21,50,51,60,100,101,500,501].map(n=>threshold(n).required),
      [1,1,10,11,25,26,30,50,51,250,251]);
    const points='/api/users/me/alert-settings';
    const meera=await login('meera');
    for(const [token,lat] of [[ravi,18.001],[meera,18.004],[asha,18.002]]){
      await call('PATCH',points,{token,body:{latitude:lat,longitude:74}});
    }
    const issues=mongoose.connection.collection('issues');
    const create=()=>call('POST','/api/issues',{token:asha,status:201,body:{title:'Uneven paving',category:'other',latitude:18,longitude:74}});
    const item=await create();
    const url='/api/issues/'+item.id;
    const key={code:item.code};
    const expire=async filter=>{
      await issues.updateOne(filter,{$set:{voteEnd:new Date(Date.now()-500)}});
      await closeExpiredVotes();
    };
    assert.equal(item.voting.activeUsers,2);
    assert.equal(item.voting.required,1);
    assert.equal(Date.parse(item.voting.endsAt)-Date.parse(item.reportedAt),48*3600000);
    const vote=(token,answer,status=200,round=0)=>call('PUT',url+'/observation',{token,body:{round,answer},status});
    await vote(await login('resident1'),'present',403);
    await vote(ravi,'present');
    await vote(meera,'absent');
    await expire(key);
    assert.equal((await call('GET',url)).issue.voting.result,'manual_review');
    await vote(ravi,'present',409);
    const cold=await create();
    const ref='/api/issues/'+cold.id;
    const filter={code:cold.code};
    await expire(filter);
    await expire(filter);
    const closed=(await call('GET',ref)).issue;
    assert.equal(closed.status,'unconfirmed');
    assert.equal(closed.history.length,2);
    const reopen=(token,round,status=200,extra={})=>call('POST',ref+'/reopen',{token,status,body:{round,note:'The paving is still damaged',...extra}});
    const cool=()=>issues.updateOne(filter,{$set:{closedAt:new Date(Date.now()-8*86400000)}});
    await reopen(ravi,0,409);
    await cool();
    await reopen(asha,0,400);
    const [first,second]=await Promise.all([ravi,meera].map(token=>fetch(origin+ref+'/reopen',{
      method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      body:JSON.stringify({round:0,note:'Independent report of damage'})
    })));
    assert.deepEqual([first.status,second.status].sort(),[200,409]);
    const fresh=(await call('GET',ref)).issue;
    assert.equal(fresh.round,1);
    assert.equal(fresh.code,cold.code);
    assert.equal(fresh.confirmedCount,0);
    assert.equal(fresh.history[0].title,'Reopened');
    await call('PUT',ref+'/observation',{token:ravi,body:{round:0,answer:'present'},status:409});
    await call('PUT',ref+'/observation',{token:ravi,body:{round:1,answer:'present'}});
    await expire(filter);
    assert.equal((await call('GET',ref)).issue.voting.result,'verified');
    await call('PATCH',ref+'/status',{token:officer,body:{status:'resolved'},status:400});
    await call('PATCH',ref+'/status',{token:officer,body:{status:'resolved',note:'Repair complete'},status:400});
    const proof=new FormData();
    proof.append('photo',new Blob([Buffer.concat([PNG,Buffer.from('officer repair')])],{type:'image/png'}),'repair.png');
    const repairPhoto=(await call('POST','/api/uploads',{token:officer,status:201,raw:proof})).imageUrl;
    await call('PATCH',ref+'/status',{token:officer,body:{status:'resolved',note:'Repair complete',imageUrl:repairPhoto}});
    await cool();
    const form=new FormData();
    form.append('photo',new Blob([PNG],{type:'image/png'}),'new.png');
    const {imageUrl}=await call('POST','/api/uploads',{token:asha,status:201,raw:form});
    const evidence=(await reopen(asha,1,200,{imageUrl})).issue;
    assert.equal(evidence.history[0].imageUrl,imageUrl);
    assert.equal(evidence.confirmedCount,0);
    await expire(filter);
    await cool();
    await reopen(asha,2,400,{imageUrl});
    await reopen(first.status===200?meera:ravi,2);
    await expire(filter);
    await cool();
    await reopen(asha,3,409,{imageUrl});
    assert.equal((await call('GET',ref)).issue.voting.reopens,3);
  });

  await t.test('photo-proof resolution, before and after, reopened queue, accept and resolve again', async () => {
    const {closeExpiredVotes}=await import('../dist/services/issue.service.js');
    const issues=mongoose.connection.collection('issues');
    // Each upload gets different bytes, because reopening rejects reused evidence.
    const upload=async (token,tag)=>{
      const form=new FormData();
      form.append('photo',new Blob([Buffer.concat([PNG,Buffer.from(tag)])],{type:'image/png'}),tag+'.png');
      return (await call('POST','/api/uploads',{token,status:201,raw:form})).imageUrl;
    };
    const before=await upload(asha,'before');
    const report=await call('POST','/api/issues',{token:asha,status:201,body:{
      title:'Broken manhole cover',category:'drainage',latitude:19.5,longitude:75,imageUrl:before}});
    const url='/api/issues/'+report.id;
    const status=url+'/status';
    assert.deepEqual(report.resolutions,[]);
    assert.equal(report.reopens,0);
    assert.equal(report.lastReopen,null);
    // A fresh resident: an earlier test turns off Ravi's update alerts.
    const follower=await login('resident5');
    await call('POST',url+'/follow',{token:follower});
    const followerAlerts=async ()=>(await call('GET','/api/alerts',{token:follower})).alerts.filter(a=>a.issueId===report.id);

    await call('PATCH',status,{token:officer,body:{status:'in_progress',note:'Crew assigned',team:'Drainage'}});
    await call('PATCH',status,{token:officer,body:{status:'resolved',note:'Replaced the cover'},status:400});
    const after=await upload(officer,'after-1');
    await call('PATCH',status,{token:officer,body:{status:'resolved',imageUrl:after},status:400});
    await call('PATCH',status,{token:officer,body:{status:'resolved',note:'Replaced the cover',imageUrl:before},status:400});
    const resolved=(await call('PATCH',status,{token:officer,body:{status:'resolved',note:'Replaced the cover',imageUrl:after}})).issue;
    assert.equal(resolved.status,'resolved');
    assert.equal(resolved.imageUrl,before,'the report photo stays as the before photo');
    assert.equal(resolved.resolutions.length,1);
    assert.equal(resolved.resolutions[0].imageUrl,after);
    assert.equal(resolved.resolutions[0].note,'Replaced the cover');
    assert.equal(resolved.resolutions[0].team,'Drainage');
    const resolvedAlert=(await followerAlerts()).find(a=>a.title.endsWith('Resolved with photo proof'));
    assert.ok(resolvedAlert,'followers hear about the resolution');
    assert.match(resolvedAlert.source,/Following/);

    await issues.updateOne({code:report.code},{$set:{closedAt:new Date(Date.now()-8*86400000)}});
    const reopened=(await call('GET','/api/issues?reopened=true')).issues;
    assert.ok(!reopened.some(i=>i.id===report.id),'not reopened yet');
    const evidence=await upload(asha,'still-broken');
    const reopenedIssue=(await call('POST',url+'/reopen',{token:asha,body:{round:resolved.round,note:'The new cover is already cracked',imageUrl:evidence}})).issue;
    assert.equal(reopenedIssue.reopens,1);
    assert.equal(reopenedIssue.lastReopen.note,'The new cover is already cracked');
    assert.equal(reopenedIssue.lastReopen.imageUrl,evidence);
    assert.equal(reopenedIssue.lastReopen.isVideo,false);
    assert.equal(reopenedIssue.resolutions[0].imageUrl,after,'earlier resolution photos stay available');
    const queue=(await call('GET','/api/issues?reopened=true',{token:officer})).issues;
    assert.ok(queue.some(i=>i.id===report.id));
    assert.ok(queue.every(i=>i.reopens>0 && !['resolved','unconfirmed'].includes(i.status)));

    const accepted=(await call('PATCH',status,{token:officer,body:{status:'in_progress',note:'Reopened case accepted'}})).issue;
    assert.equal(accepted.status,'in_progress');
    assert.ok((await followerAlerts()).some(a=>a.title.endsWith('Reopened case accepted, work restarted')));
    await issues.updateOne({code:report.code},{$set:{voteEnd:new Date(Date.now()-500)}});
    await closeExpiredVotes();
    const working=(await call('GET',url)).issue;
    assert.equal(working.status,'in_progress','an accepted case is not auto-closed when voting ends');
    assert.equal(working.voting.result,'unconfirmed');
    assert.match(working.history[0].description,/Work continues/);

    const afterAgain=await upload(officer,'after-2');
    await call('PATCH',status,{token:officer,body:{status:'resolved',note:'Replaced again',imageUrl:after},status:400});
    const second=(await call('PATCH',status,{token:officer,body:{status:'resolved',note:'Installed a reinforced cover',imageUrl:afterAgain}})).issue;
    assert.deepEqual(second.resolutions.map(r=>r.imageUrl),[afterAgain,after]);
    assert.ok(!(await call('GET','/api/issues?reopened=true')).issues.some(i=>i.id===report.id),'resolved again leaves the reopened list');
  });

  await t.test('60 nearby residents verify at exactly 30 confirmations', async () => {
    const people = Array.from({length:60},(_,i)=>({
      _id:new mongoose.Types.ObjectId(),role:'citizen',status:'active',email:'radius'+i+'@example.org'
    }));
    const db=mongoose.connection;
    await db.collection('users').insertMany(people);
    await db.collection('alertsettings').insertMany(people.map(p=>({
      userId:p._id,location:{type:'Point',coordinates:[76,15]},near:false
    })));
    const {observe,closeExpiredVotes}=await import('../dist/services/issue.service.js');
    const item=await call('POST','/api/issues',{token:asha,status:201,
      body:{title:'Exact threshold',category:'other',latitude:15,longitude:76}});
    assert.equal(item.voting.activeUsers,60);
    assert.equal(item.voting.required,30);
    for(const person of people.slice(0,30))await observe(item.id,String(person._id),'present',0);
    const path='/api/issues/'+item.id;
    assert.equal((await call('GET',path)).issue.voting.result,null);
    await db.collection('issues').updateOne({code:item.code},{$set:{voteEnd:new Date(Date.now()-10)}});
    await Promise.all([closeExpiredVotes(),closeExpiredVotes()]);
    const result=(await call('GET',path)).issue;
    assert.equal(result.voting.result,'verified');
    assert.equal(result.history.filter(h=>h.title==='Community verified').length,1);
  });

  await t.test("profile, password change and metadata", async () => {
    const meta = await call("GET", "/api/meta/categories");
    assert.ok(meta.categories.some(c => c.key === "water_leakage"));
    const { user } = await call("PATCH", "/api/users/me", { token: ravi, body: { name: "Ravi S. Shah", phone: "+91 98765 43210" } });
    assert.equal(user.name, "Ravi S. Shah");
    await call("PATCH", "/api/users/me", { token: ravi, body: { name: "R" }, status: 400 });
    await call("POST", "/api/auth/change-password", { token: ravi, body: { currentPassword: "Wrong!123", newPassword: "Newer@1234" }, status: 400 });
    await call("POST", "/api/auth/change-password", { token: ravi, body: { currentPassword: PASSWORD, newPassword: "Newer@1234" } });
    await call("GET", "/api/auth/me", { token: ravi, status: 401 });
    await call("POST", "/api/auth/login", { body: { email: "ravi@civicconnect.demo", password: "Newer@1234" } });
  });
});
