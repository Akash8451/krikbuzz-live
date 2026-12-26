# Product Requirements Document (PRD): Krikbuzz Live

## 1. Overview
Build **Krikbuzz Live**, a mobile-first, real-time cricket match centre with AI commentary, grounded match Q&A, live over-by-over predictions, leaderboard, and moderated fan chat.

## 2. Required Contract (Automated Test Surface)

| Endpoint / Channel | Auth | Request / Query | Required Response / Behavior |
| :--- | :--- | :--- | :--- |
| `GET /api/health` | Public | — | `200 { "status": "ok" }` |
| `POST /api/auth/signup` | Public | `{ email, password, name }` | `201 { "token": "...", "user": { id, email, name, role } }` |
| `POST /api/auth/login` | Public | `{ email, password }` | `200 { "token": "...", "user": { id, email, name, role } }` |
| `GET /api/matches` | Public / Bearer | — | `200 { "matches": [...] }` (includes `id: "demo"`) |
| `GET /api/matches/:id/balls?since=<seq>` | Public / Bearer | `since` integer (default `0`) | `200 { "balls": [...] }` strictly ordered by `seq > since` |
| `WS /ws?matchId=<id>&since=<seq>` | Public / Optional token | `matchId`, optional `since` | Streams missed balls in `seq` order, then live events. Every ball JSON has `"type": "ball"` and monotonically increasing integer `"seq"` |
| `POST /api/matches/:id/predictions` | Bearer (`fan`/`admin`) | `{ innings, over, bucket }` (`"0-5"`, `"6-10"`, `"11+"`) | `201` on success; `409` on duplicate or locked over |
| `GET /api/matches/:id/leaderboard` | Public / Bearer | — | `200 { "leaderboard": [...] }` ranked by total points |
| `POST /api/matches/:id/chat` | Bearer (`fan`/`admin`) | `{ text }` | `201` on pass; `429` if >5 msgs/10s; `422` if AI moderation flags abuse |
| `POST /api/matches/:id/ask` | Bearer or Public | `{ question }` | `200 { "answer": "..." }` grounded strictly in stored DB data |
| `POST /api/matches/:id/simulate` | Bearer (`admin` ONLY) | Optional ball/control payload | `200` for admin; `401` unauthenticated; `403` for `fan` |

## 3. Mandatory Requirements
- **M1 Auth & Roles (10 pts)**: Secure password hashing, JWT Bearer auth, server-enforced `fan` and `admin` roles.
- **M2 Live Feed (12 pts)**: Always-live `demo` match simulator (>=1 ball every 3s, looping forever), sequenced ball log, exact scorecard (runs, wickets, overs from legal balls only, run rate).
- **M3 Realtime (20 pts)**: WS fan-out `<1s` across 50 concurrent clients; reconnect with `since=<seq>` replays every missed ball in order before live balls.
- **M4 Predictions (15 pts)**: Predict next over runs bucket (`0-5`, `6-10`, `11+`), locked when over starts, 1 per fan per over, scored after over (`10` exact, `3` adjacent), live leaderboard.
- **M5 Fan Chat (10 pts)**: Realtime per-match chat, 5 msgs/10s rate limit (`429`), synchronous AI moderation blocking abuse (`422`).
- **M6 AI (18 pts)**: (a) Async 1-line commentary per ball from ball data only without blocking live feed; (b) "Ask the match" grounded strictly in DB stats with refusal for unanswerable questions.
- **M7 Product Quality (15 pts)**: Mobile-first responsive UI, loading/empty/error states, keyboard + screen-reader basics, tests, docs, clean commits.

## 4. Good to Have & Bonus (+30 pts)
- **G1**: Scale WebSocket hub across 2 instances using Redis Pub/Sub.
- **G2**: AI innings summary with 3 grounded highlights when an innings ends.
- **Bonus**: Wicket push notifications, PWA offline scorecard, Voice "Ask the match".
