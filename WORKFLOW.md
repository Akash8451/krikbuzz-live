# Krikbuzz Live — 7-Milestone Build Workflow

## Milestone Plan

| Milestone | Scope | Points | Exit Gate |
| :--- | :--- | :--- | :--- |
| **M0: Starter Shell (Pre-wired)** | Monorepo (`server/`, `web/`), Docker Compose, `001_init.sql`, `GET /api/health` | Engineering (15) | `docker compose up -d && npm run dev:server` serves `GET /api/health` |
| **M1: Auth & RBAC** | `signup`, `login`, bcrypt, JWT middleware, admin seed, `requireRole('admin')` on `/simulate` | Auth (10) | `401` unauth, `403` fan, `200` admin verified |
| **M2: Data Model & Simulator** | Infinite `demo` ball simulator (>=1 ball/3s), scorecard service (legal balls only), `GET /matches` & `/balls?since=` | Live feed (12) | Replay ordered by `seq`; wide/no-ball math verified |
| **M3: Real-Time WS Hub** | `/ws?matchId=&since=`, buffer-before-query catch-up, `<1s` broadcast, client reconnect | Realtime (20) | `scripts/ws_load_test.mjs` passes 50 clients, `<1s` p99, 0 gaps/dupes |
| **M4: Predictions & Leaderboard** | `POST /predictions`, server over-start lock, `UNIQUE` dedup (`409`), idempotent scoring (`10`/`3`), `GET /leaderboard` + WS push | Predictions (15) | Duplicate/late predictions return `409`; leaderboard updates live |
| **M5: Fan Chat & Moderation** | `POST /chat`, Redis sliding-window rate limit (5/10s -> `429`), sync AI moderation (`422`), WS broadcast | Fan chat (10) | 6th msg/10s -> `429`; abusive text -> `422` and not persisted |
| **M6: AI Commentary & Ask** | Async 1-line commentary patch event; SQL-grounded `/ask` with refusal guardrail | AI (18) | Commentary never slows ball `<1s` SLA; unknown stats refused |
| **M7: Mobile UI, Scale & Bonus** | Mobile-first React UI + a11y, G1 Redis Pub/Sub (2 nodes), G2 innings summary, 1-2 bonus features | UX + Bonus (+30) | `/verify-krikbuzz` and `/walkthrough-audit` pass cleanly |

## Walkthrough Prep
1. **Gapless Reconnect Replay**: Register per-socket live buffer *before* DB query `WHERE seq > since`, flush DB rows, drain buffered live balls `seq > lastSentSeq`, switch to live push.
2. **Preventing AI Hallucinations**: Deterministic SQL aggregates (never raw ball summing in the LLM) + strict grounded system prompt + explicit refusal when a stat is missing.
3. **What Breaks First at 100,000 Fans**: Single-node WS memory/FD limits & event-loop serialization + Postgres connection pool saturation on reconnect storms. Fix via stateless WS nodes + Redis Pub/Sub (G1), Redis ring buffer for recent ball replay, and jittered reconnect backoff.
