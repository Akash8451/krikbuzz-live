# API & WebSocket Contracts

## Status Codes
- `200` OK | `201` Created | `400` Bad Request | `401` Unauthorized | `403` Forbidden | `409` Conflict | `422` Moderation Blocked | `429` Rate Limited

## WebSocket Envelopes (`/ws?matchId=<id>&since=<seq>`)
- **Ball**: `{ "type": "ball", "seq": 33, "matchId": "demo", "emittedAt": 1766762100123, "ball": { ... }, "scorecard": { "runs": 42, "wickets": 1, "overs": "5.2", "runRate": 7.88 } }`
- **Commentary Patch**: `{ "type": "commentary", "seq": 33, "matchId": "demo", "text": "Crisp cover drive for four." }`
- **Chat**: `{ "type": "chat", "matchId": "demo", "message": { "id": 101, "user": "Aarav", "text": "What a shot!", "createdAt": "..." } }`
- **Leaderboard**: `{ "type": "leaderboard", "matchId": "demo", "leaderboard": [{ "rank": 1, "userId": "uuid", "name": "Aarav", "points": 23 }] }`
