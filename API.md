# Civic Connect API

Base URL: `http://localhost:4000/api` (Android emulator: `http://10.0.2.2:4000/api`).

Every response is `{ "success": true, "data": ... }` or `{ "success": false, "error": "message" }`.
Send `Authorization: Bearer <token>` where the **Auth** column says `yes`. `optional` means
the endpoint works without a token but fills in `isSaved` / `isSupported` when one is sent.

## Auth (existing)

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/auth/register` | no | Creates a session and returns `{token, user}`. Body: `name`, `email`, `password`. |
| POST | `/auth/login` | no | `email`, `password`. Returns `{token, user}`. |
| GET | `/auth/me` | yes | Current user. |
| POST | `/auth/logout` | yes | Revoke this session. |
| POST | `/auth/change-password` | yes | `currentPassword`, `newPassword`. Revokes all sessions. |

## Issues

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/issues` | optional | Nearby issues. Query: `lat`, `lng` (both or neither), `radius` (m, default 50000), `category`, `status`, `since` (`24h`, `7d`, `30d` or ISO date), `q`, `sort` (`nearest`, `newest`, `support`, `relevant`), `severity` (`high` or a list such as `high,critical`), `page`, `limit` (max 100). Returns `{issues, page, limit, total, hasMore}`. |
| GET | `/issues/:id` | optional | One issue by id or code (`CC-1001`). Returns `{issue}`. |
| POST | `/issues` | yes | Report an issue. Body: `category`, `title`, `description?`, `latitude`, `longitude`, `locationLabel?`, `imageUrl?`, `severity?`, `dangerToLife?` (from `/uploads`). Automatically follows the report and returns the issue (201). |
| POST / DELETE | `/issues/:id/support` | yes | Support or withdraw support. Idempotent. Returns `{issue}`. |
| POST / DELETE | `/issues/:id/follow` | yes | Follow or unfollow. Idempotent. Returns `{issue}`. |
| PATCH | `/issues/:id/status` | officer, moderator | Body: `status`, `note?`, `team?`, `imageUrl?`, `severity?`. Adds a history entry and alerts followers and the reporter. Resolving needs photo proof (see below). |
| POST | `/uploads` | yes | `multipart/form-data`, field `photo` (JPEG, PNG or WebP for reports, also MP4 for reopening, 5 MB max). Returns `{imageUrl}`. |

Issue fields: `id, code, title, description, address, category, status, latitude, longitude,
reportedAt, supporterCount, isSupported, isSaved, isMine, imageUrl, distanceMeters, history[]`.
`history[]` is newest first: `{title, description, status, at, isCurrent}`.

Categories: `pothole, garbage, water_leakage, street_lights, lighting, drainage, tree, notice, other`.
Input also accepts aliases such as `waterLeakage`, `potholes` and `plantTreeIssues`.
Statuses: `open, in_progress, repair_submitted, resolved, disputed, unconfirmed`.
`GET /meta/categories` lists both with labels.

## Before creating a report

GET /issues?duplicateCheck=true&lat=21.1986&lng=72.7906 lists active incidents within 100 metres of the selected pin, nearest first. Includes open, in-progress and repair-submitted cases. Excludes notices. Use page and limit as usual. Suggestions are optional and never block creation.

## Resident verification and repair history

Authenticated `PUT /issues/:id/observation` takes `{"round":0,"answer":"present"}` and returns `{issue}`.
Use the current round. Stale rounds return 409. Each active citizen with a saved Alert settings point within 500 m at round start, excluding the reporter, gets one editable ballot. The threshold is VOTE_PERCENT (default 50%) of that snapshot, rounded up with a minimum of one. For 60 eligible citizens this requires 30 votes.

After 48 hours the periodic job or next read evaluates each choice. present (I can confirm) yields verified, absent (Incorrect report) yields disputed, and resolved (Already resolved) yields resolution_review. unsure (Unable to verify) is neutral. Multiple qualifying choices yield manual_review. None yields unconfirmed. Both review results flag the case for staff and leave the ticket open. The voting object includes eligibility, counts, threshold and deadline.

### Community participation

All routes require authentication. Engagement leaves verification and severity unchanged.

- GET /issues/:id/community?sort=newest&page=1 returns 25 comments per page, totals and impact results. Use oldest to reverse the order.
- PUT /issues/:id/impact replaces your response with a choices array drawn from life, movement, severity and people. Percentages use all respondents as the denominator.
- POST /issues/:id/comments or /issues/:id/updates takes text (up to 500 characters), an uploaded imageUrl or both. Updates appear in history.
- PUT or DELETE /issues/:id/comments/:commentId/like adds or removes your like. DELETE /issues/:id/comments/:commentId removes your own comment.

### Reopening

Citizen-only `POST /issues/:id/reopen` accepts `round`, `note` and optional `imageUrl` from the upload endpoint. Submit new evidence (JPEG, PNG, WebP or MP4 up to 5 MB) or an independent report of at least 10 characters. The original reporter and prior reopeners must supply fresh media. After resolution or unconfirmed closure, wait `REOPEN_COOLDOWN_DAYS` (default 7). Each incident allows three reopenings, retains the same ID and history, archives the previous votes, and starts a new 48-hour round. Re-fetch on HTTP 409.

To run the isolated cross-repository test, set `FRONTEND_DIR` to the Flutter folder containing pubspec.yaml and run `npm run test:flutter`.

Officer repair submission or closure supersedes voting. Officers must supply a resolution note or photo when resolving a case.
Use the status endpoint with an uploaded photo URL and team name for evidence.
History entries include `team` and `imageUrl`. A new note or assignment can keep the same status.
Search includes category labels. Use `sort=support` for descending supporter count.

## Officer workflow

- **Reopened queue:** `GET /issues?reopened=true` lists issues citizens reopened that are not closed
  again. It combines with the other filters, for example `&severity=critical`.
- **Resolving with photo proof:** moving an issue to `resolved` needs an `imageUrl` taken after the repair
  and a `note`. The photo must be a new upload, not the report photo or any earlier evidence. Notices
  only need a note. Followers and the reporter get a "Resolved with photo proof" alert.
- **Before and after:** every issue returns `resolutions`, newest first:
  `[{imageUrl, note, team, at}]`. `imageUrl` on the issue is the before photo and `resolutions[0]` is the
  latest after photo. Older entries are resolutions from before the case was reopened.
- **Reopened cases:** every issue returns `reopens` and `lastReopen`
  (`{at, note, imageUrl, isVideo}` or `null`) with the citizen's newest evidence.
- **Accepting a reopened case:** moving it to `in_progress` alerts followers with "Reopened case
  accepted, work restarted". While an officer has a case `in_progress`, a vote that ends without enough
  confirmations records the result but keeps the case open, so it can still be resolved with proof.

## Severity and credibility

Every issue has `severity` (`low`, `moderate`, `high`, `critical`), `severityVerified`, `dangerToLife`
and `credibility`. `GET /meta/categories` also lists the severities.

- **On report:** the reporter may send `severity`. Without it, the category decides: garbage, notice and
  other are low, lighting is high, the rest are moderate. `dangerToLife: true` raises it to at least high.
- **Verification:** a severity is verified when an officer set it, or when `CRITICAL_CONFIRMATIONS`
  residents (default 2) vote `present`. A disputed or flagged issue is never verified.
- **Officers:** `PATCH /issues/:id/status` with `severity` sets it and marks it verified. Changing only the
  severity is allowed and adds a "Severity updated" history entry.
- **Alerts:** low reports send no nearby alerts. High and critical reach twice the alert radius, and the
  title says "high severity", "possible critical" (unverified) or "critical". Every critical report also
  sends one `critical_issue` alert to each active officer and moderator.
- **Sorting:** `sort=relevant` scores `severity rank x 3000 + supporters x 100 - distance / 50`, so one
  severity level outweighs 30 supporters. An unverified critical ranks the same as high.
- **`credibility`**, first match wins: `disputed` (status is disputed), `needs_review` (flagged for staff review), `authority_verified` (an officer updated the case), `community_verified`
  (voting round verified after 48 hours), otherwise `unverified`.

## Current user

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/users/me/issues` | yes | My reports. Query: `page`, `limit`. |
| GET | `/users/me/followed-issues` | yes | Followed issues. Optional `lat`, `lng` add `distanceMeters`. |
| PATCH | `/users/me` | yes | `name?`, `phone?`. Returns `{user}`. |

## Alert settings

Authenticated `GET` and `PATCH /users/me/alert-settings` read and partially update preferences.
Send `latitude` and `longitude` together to set a private proximity point or `clearLocation: true` to remove it.
The switches `near`, `places` and `updates` default to true. Set `digest` to true to let the client hide
the unread dot without marking alerts as read. It defaults to false.
An optional `radiusMeters` (100–5000) overrides the 500 m point default and individual saved-place radii.
Updates reach nearby residents, followers and reporters unless disabled. Matching reasons share one alert.
Actors do not receive alerts for their own actions.

## Alert places

A new issue inside a place's radius creates an alert for that user.

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/alert-places` | yes | `{places}`. |
| POST | `/alert-places` | yes | `label`, `areaSubtitle?`, `latitude`, `longitude`, `radiusMeters?` (100 to 5000, default 500). Max 10 per user. |
| PATCH | `/alert-places/:id` | yes | Any of the same fields. |
| DELETE | `/alert-places/:id` | yes | |

## Alerts

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/alerts` | yes | Query: `unreadOnly`, `page`, `limit`. Returns `{alerts, unreadCount, total, hasMore}`. |
| GET | `/alerts/unread-count` | yes | `{unreadCount}`. |
| PATCH | `/alerts/:id/read` | yes | Mark one read. |
| POST | `/alerts/read-all` | yes | Mark all read. |

## Demo data

```
npm run db     # only if MongoDB is not installed: starts one on 127.0.0.1:27017
npm run seed   # creates demo users, 14 issues, places, supports, follows and alerts
```

Demo accounts (password `Demo@1234`, or `SEED_PASSWORD`): `asha@`, `ravi@`, `meera@` (citizens),
`officer@`, `moderator@` + `civicconnect.demo`. Running the seed again replaces only these accounts' data.
