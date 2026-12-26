---
trigger: always_on
description: Enforces the exact REST endpoints, HTTP status codes, and WebSocket message formats required by automated tests.
---
# Locked API & WebSocket Contract

Never rename or break any of these required endpoints or fields:

- `GET /api/health` -> `200 { "status": "ok" }`
- `POST /api/auth/signup` `{ email, password, name }` -> `201 { "token": "...", "user": { id, email, name, role } }`
- `POST /api/auth/login` `{ email, password }` -> `200 { "token": "...", "user": { id, email, name, role } }`
- `GET /api/matches` -> `200 { "matches": [...] }` (always includes match `id: "demo"`)
- `GET /api/matches/:id/balls?since=<seq>` -> `200 { "balls": [...] }` strictly ordered by `seq > since`
- `WS /ws?matchId=<id>&since=<seq>` -> every ball event MUST include `"type": "ball"` and a monotonically increasing integer `"seq"`
- `POST /api/matches/:id/predictions` `{ innings, over, bucket }` (`"0-5"`, `"6-10"`, `"11+"`) -> `201` on success, `409` if duplicate or over already started
- `GET /api/matches/:id/leaderboard` -> `200 { "leaderboard": [...] }`
- `POST /api/matches/:id/chat` `{ text }` -> `201` on pass, `429` if >5 msgs/10s, `422` if AI moderation flags abuse
- `POST /api/matches/:id/ask` `{ question }` -> `200 { "answer": "..." }`
- `POST /api/matches/:id/simulate` -> **admin only** (`401` unauthenticated, `403` for `fan` role)
