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
| PATCH | `/issues/:id/status` | officer, moderator | Body: `status`, `note?`, `team?`, `imageUrl?`, `severity?`. Adds a history entry and alerts followers and the reporter. |
| POST | `/uploads` | yes | `multipart/form-data`, field `photo` (JPEG, PNG or WebP for reports, also MP4 for reopening, 5 MB max). Returns `{imageUrl}`. |

Issue fields: `id, code, title, description, address, category, status, latitude, longitude,
reportedAt, supporterCount, isSupported, isSaved, isMine, imageUrl, distanceMeters, history[]`.
`history[]` is newest first: `{title, description, status, at, isCurrent}`.

Categories: `pothole, garbage, water_leakage, street_lights, lighting, drainage, tree, notice, other`.
Input also accepts aliases such as `waterLeakage`, `potholes` and `plantTreeIssues`.
Statuses: `open, in_progress, repair_submitted, resolved, disputed, unconfirmed`.
`GET /meta/categories` lists both with labels.

## Resident verification and repair history

Authenticated `PUT /issues/:id/observation` takes `{"round":0,"answer":"present"}` and returns `{issue}`.
Read the current `round` from the issue first. Open and in-progress issues accept `present`, `absent` or `unsure`.
Only repair-submitted issues accept `fixed`, `still_there` or `unsure`.
Each answer replaces that resident's previous answer in the phase. Only original `present` answers count
toward `confirmedCount`. The existing `supporterCount` remains separate. The viewer sees `myObservation`.
Original `absent` answers count toward `absentCount`. When `absentCount` reaches `ABSENT_REVIEW_THRESHOLD`
(default 3), the issue gets `needsReview: true` and a "Flagged for review" history entry, and every active
officer and moderator receives one `review_needed` alert. The status does not change. The next officer
status update (`PATCH /issues/:id/status`) clears the flag.
Reporters cannot verify their own issues. Notices, resolved cases, unconfirmed cases and disputes are closed to voting.

### Adaptive verification

Each new incident or reopening snapshots active citizen accounts with a fixed proximity point in **Alert settings** within 500 m, excluding the original reporter. This checks a self-selected location, not live GPS. Notification preferences and saved subscription radii do not change eligibility. The snapshot stays fixed for 48 hours. Notices are exempt. For older open or in-progress issues without a snapshot, the first sweep uses the existing report date and currently available points. Old reports can therefore close immediately on deployment.

The issue response includes `voting` with `activeUsers`, `percent`, `required`, `eligible`, `radiusMeters`, `endsAt`, `result`, `reopens`, `reopenLimit` and `reopenAt`. Voter identities stay private. Thresholds are 50% for 1–20, 40% for 21–50, 30% for 51–100, 20% for 101–500, and 10% above 500. Round up to a whole vote, with a minimum of one even for an empty electorate.

At expiry, enough present votes produce `verified` without closing the repair ticket. If both present and absent votes meet the threshold, the result is `disputed`. Otherwise insufficient confirmations produce `unconfirmed`. A repair or closure by an officer can supersede ongoing voting. The API checks expiry on access and every minute.

### Reopening

Citizen-only `POST /issues/:id/reopen` accepts `round`, `note` and optional `imageUrl` from the upload endpoint. Submit new evidence (JPEG, PNG, WebP or MP4 up to 5 MB) or an independent report of at least 10 characters. The original reporter and prior reopeners must supply fresh media. After resolution or unconfirmed closure, wait `REOPEN_COOLDOWN_DAYS` (default 7). Each incident allows three reopenings, retains the same ID and history, archives the previous votes, and starts a new 48-hour round. Re-fetch on HTTP 409.

To run the isolated cross-repository test, set `FRONTEND_DIR` to the Flutter folder containing pubspec.yaml and run `npm run test:flutter`.

Entering repair submitted starts a new round. Stale rounds return 409. A `still_there` answer
opens a dispute, adds history and triggers updates. Officers must supply a resolution note or photo when resolving a case.
Use the status endpoint with an uploaded photo URL and team name for evidence.
History entries include `team` and `imageUrl`. A new note or assignment can keep the same status.
Search includes category labels. Use `sort=support` for descending supporter count.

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
- **`credibility`**, first match wins: `disputed` (status is disputed), `needs_review` (absent votes
  flagged it), `authority_verified` (an officer updated the case), `community_verified`
  (adaptive round verified after 48 hours), otherwise `unverified`.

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
