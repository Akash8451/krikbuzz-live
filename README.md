# Krikbuzz Live

Real-time, mobile-first cricket match centre with gapless WebSocket catch-up replay, transactional over predictions, moderated fan chat, and strictly SQL-grounded AI commentary and Q&A. Full endpoint and WebSocket payload specs live in [`contracts/api-and-ws.md`](contracts/api-and-ws.md).

> **Live Demo:** `https://<your-app>.onrender.com` _(Render free tier may take ~30–50s to wake on the first request.)_

**Stack:** React 19 · TypeScript · Vite 6 · Node.js 22+ · Express · `ws` · PostgreSQL 16 (`pg`) · Redis 7 (`ioredis`) · Zod · Gemini / OpenAI

## Architecture

```mermaid
flowchart LR
  Web["React 19 PWA (web/)"]
  Server["Express API + WS Hub (server/)"]
  PG["PostgreSQL 16 (matches, balls, predictions, chat, summaries; auto-migrated)"]
  Redis["Redis 7 (optional Pub/Sub krikbuzz:match:events + rate limit)"]
  LLM["Async LLM (Gemini / OpenAI / local fallback)"]

  Web <-->|"REST /api/* + WS /ws?since=seq"| Server
  Server <-->|"pg pool + FOR UPDATE tx"| PG
  Server <-->|"Pub/Sub fan-out + 5/10s limiter"| Redis
  Server -.->|"fire-and-forget commentary + summaries"| LLM
  Server <-->|"moderation + SQL-grounded /ask"| LLM
```

`server/src/app.ts` also serves `web/dist` statically (with SPA fallback for non-`/api`, non-`/ws` routes) when built, so production runs from a single origin.

## Core Features

- **Live T20 simulator:** Continuous `demo` match loop with legal-ball over math (`wide`/`noball` add runs without incrementing legal balls) and monotonic `seq` across cycles.
- **Gapless WS catch-up replay:** Clients reconnect to `/ws?matchId=demo&since=<lastSeq>` with jittered exponential backoff and receive missed DB rows plus overlapping live balls with zero gaps or duplicates.
- **Predictions & live leaderboard:** Over-start locking via PostgreSQL `FOR UPDATE` transactions, `UNIQUE(match_id, user_id, innings, over)`, idempotent scoring (`10` exact / `3` adjacent / `0` opposite), and live WS leaderboard pushes.
- **Moderated fan chat:** Sliding-window rate limit (`5 msgs / 10s` → `429` with `Retry-After`) enforced before LLM moderation (`422` on abuse/hate/harassment/threats, never saved or broadcast).
- **SQL-grounded AI `/ask`:** Computes batting, bowling (`wickets`, `runsConceded`, `overs`, `economy`), extras, fall of wickets, and over totals from PostgreSQL; rejects JSON/HTML/SQL/code inputs (`400`, max `240` chars) and refuses out-of-scope stats.
- **Stadium Broadcast UI:** Viewport-locked desktop split pane (`100dvh` with dark emerald hero scoreband, light high-contrast panes, sticky over-headers, and single-cycle KPIs) plus a fixed 5-tab mobile bottom nav (`< 1024px`).
- **Bonus features:** PWA offline scorecard (`manifest.webmanifest`, `sw.js`, `localStorage` cache), opt-in browser wicket notifications (live balls only), and Web Speech API voice input on Ask AI.

## Quick Start

### Local Development (Docker)

```bash
cp .env.example .env            # set JWT_SECRET; optionally set LLM_API_KEY
docker compose up -d            # Postgres 16 + Redis 7 (auto-runs 001_init.sql)
npm install
npm run dev:server              # API + WS hub + simulator on http://localhost:4000
npm run dev:web                 # Vite dev server on http://localhost:5173
```

If `5432` or `6379` are already taken locally, change `POSTGRES_PORT` / `REDIS_PORT` (and matching URLs) in `.env` and run `docker compose up -d --force-recreate postgres redis`.

### Single-Origin Production

```bash
npm run build                   # builds web/dist and server/dist
npm start                       # serves API, WS, and web/dist on http://localhost:4000
```

### 2-Node Redis Pub/Sub Scaling

```bash
# Terminal 1 — primary node with simulator enabled
PORT=4000 SIMULATOR_ENABLED=true npm start

# Terminal 2 — stateless WS/API node receiving events via Redis Pub/Sub
PORT=4001 SIMULATOR_ENABLED=false npm start
```

### Cloud Deploy (Render + Neon)

- **`DATABASE_URL`:** Remote Neon/Postgres URL — `server/src/db.ts` auto-enables `ssl: { rejectUnauthorized: false }` (unless `sslmode=disable`) and runs `db/migrations/001_init.sql` idempotently on startup before seeding admin.
- **`REDIS_URL`:** Optional — if unset or unreachable at startup, the server disconnects Redis clients cleanly and falls back to the in-memory limiter and single-node WS fan-out.
- **`JWT_SECRET` & `ADMIN_*`:** Required long random `JWT_SECRET` plus `ADMIN_EMAIL` / `ADMIN_PASSWORD` for the RBAC-protected `/simulate` endpoint.
- **`LLM_PROVIDER` / `LLM_API_KEY` / `LLM_MODEL`:** Optional (defaults to `gemini` / `gemini-3.5-flash-lite`); without a key the server uses deterministic local fallbacks for commentary, moderation, summaries, and `/ask`.

## Verified Checks

```bash
npm run typecheck                                   # server + web tsc --noEmit
npm run build                                       # web/dist + server/dist
npm --workspace server test                         # unit + route integration suite
BASE_URL=http://localhost:4000 node scripts/verify_contract.mjs
WS_URL=ws://localhost:4000/ws?matchId=demo node scripts/ws_load_test.mjs
```

- `npm --workspace server test`: **16/16 test files, 70/70 tests passed**
- `scripts/verify_contract.mjs`: **passed** (health, auth/RBAC, replay, predictions `409`, chat `422`/`429`, `/ask`)
- `scripts/ws_load_test.mjs`: **`50 clients, 0 gaps, 0 duplicates, 35ms p99`**
- 2-node Redis Pub/Sub (`PORT=4000` → `PORT=4001`): **`21ms` cross-node delivery latency**

## Engineering Notes

### Gapless Reconnect Replay

When a socket connects to `/ws?matchId=X&since=N`, `server/src/ws/wsHub.ts` registers it in the room with `phase: "catching_up"` and an empty per-socket `buffer` synchronously *before* querying PostgreSQL for `seq > N`. Any live balls emitted (or relayed via Redis Pub/Sub) while the DB query runs are appended to that buffer rather than dropped. `runCatchup` then flushes the DB rows in ascending `seq` order, drains buffered frames with `seq > lastSentSeq` to deduplicate overlap, and flips `phase = "live"` with no `await` in between so broadcasts cannot interleave.

### Anti-Hallucination `/ask` & Non-Blocking Commentary

All stats passed to `POST /api/matches/:id/ask` are computed deterministically in `server/src/services/matchStatsService.ts` from PostgreSQL rows scoped to the active cycle (`seq > cycleStartSeq`) — covering legal-ball overs, wides vs. no-balls, bowler `runsConceded`, extras, and fall of wickets. Out-of-scope questions (ball speed, pitch report, weather, career stats, win probability) are refused before calling the LLM, and the prompt restricts answers strictly to the `<match_data>` JSON snapshot with deterministic fallback via `answerFromSnapshot`. Async 1-line commentary (`commentaryService.ts`) and innings summaries (`inningsSummaryService.ts`) run fire-and-forget *after* `wsHub.broadcastBall`, so LLM latency never delays the live ball feed.

### Scaling to 100k Concurrent Fans

Single-node broadcast loops, heap, and OS file descriptors saturate first, so the immediate path is running 10–20 stateless WS nodes (`SIMULATOR_ENABLED=false`) behind an L4/L7 load balancer using Redis Pub/Sub (each hub already appends a unique `originId` and pre-serializes frames once with `perMessageDeflate: false`). During reconnect storms, per-socket `runCatchup` queries would next saturate the PostgreSQL pool — fix that with a Redis ring buffer / stream (`ZRANGE` / `XREAD`) for recent deliveries and read replicas for deep `since` replays. Finally, shard Redis Pub/Sub channels per `matchId` (`krikbuzz:match:<id>`) instead of broadcasting all matches on one global channel so nodes only receive traffic for active local viewers.
