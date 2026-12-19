# Civic Connect API

Base URL: `http://localhost:4000/api` (Android emulator: `http://10.0.2.2:4000/api`).

Every response is `{ "success": true, "data": ... }` or `{ "success": false, "error": "message" }`.
Send `Authorization: Bearer <token>` where the **Auth** column says `yes`. `optional` means
the endpoint works without a token but fills in `isSaved` / `isSupported` when one is sent.

## Auth (existing)

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/auth/register` | no | Send a sign-up OTP. Body: `name`, `email`, `password`. |
| POST | `/auth/verify-otp` | no | `email`, `purpose` (`signUp` or `forgotPassword`), `otp`. Sign-up returns `{token, user}`. |
| POST | `/auth/resend-otp` | no | `email`, `purpose`. |
| POST | `/auth/login` | no | `email`, `password`. Returns `{token, user}`. |
| POST | `/auth/forgot-password` | no | `email`. |
| POST | `/auth/reset-password` | no | `email`, `otp`, `newPassword`. |
| GET | `/auth/me` | yes | Current user. |
| POST | `/auth/logout` | yes | Revoke this session. |
| POST | `/auth/change-password` | yes | `currentPassword`, `newPassword`. Revokes all sessions. |

## Issues

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/issues` | optional | Nearby issues. Query: `lat`, `lng` (both or neither), `radius` (m, default 50000), `category`, `status`, `since` (`24h`, `7d`, `30d` or ISO date), `q`, `sort` (`nearest`, `newest`, `relevant`), `page`, `limit` (max 100). Returns `{issues, page, limit, total, hasMore}`. |
| GET | `/issues/:id` | optional | One issue by id or code (`CC-1001`). Returns `{issue}`. |
| POST | `/issues` | yes | Report an issue. Body: `category`, `title`, `description?`, `latitude`, `longitude`, `locationLabel?`, `imageUrl?` (from `/uploads`). Returns the issue (201). |
| POST / DELETE | `/issues/:id/support` | yes | Support or withdraw support. Idempotent. Returns `{issue}`. |
| POST / DELETE | `/issues/:id/follow` | yes | Follow or unfollow. Idempotent. Returns `{issue}`. |
| PATCH | `/issues/:id/status` | officer, moderator | Body: `status`, `note?`. Adds a history entry and alerts followers and the reporter. |
| POST | `/uploads` | yes | `multipart/form-data`, field `photo` (JPEG, PNG or WebP, 5 MB max). Returns `{imageUrl}`. |

Issue fields: `id, code, title, description, address, category, status, latitude, longitude,
reportedAt, supporterCount, isSupported, isSaved, isMine, imageUrl, distanceMeters, history[]`.
`history[]` is newest first: `{title, description, status, at, isCurrent}`.

Categories: `pothole, garbage, water_leakage, street_lights, lighting, drainage, tree, notice, other`.
Input also accepts aliases such as `waterLeakage`, `potholes` and `plantTreeIssues`.
Statuses: `open, in_progress, repair_submitted, resolved, disputed`.
`GET /meta/categories` lists both with labels.

## Current user

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/users/me/issues` | yes | My reports. Query: `page`, `limit`. |
| GET | `/users/me/followed-issues` | yes | Followed issues. Optional `lat`, `lng` add `distanceMeters`. |
| PATCH | `/users/me` | yes | `name?`, `phone?`. Returns `{user}`. |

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
