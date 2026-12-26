# Krikbuzz Live

A mobile-first, real-time cricket match centre featuring an infinite live ball simulator, gapless WebSocket catch-up replay, Redis Pub/Sub multi-instance scaling, over-by-over predictions with live leaderboard, Redis rate-limited and AI-moderated fan chat, non-blocking 1-line AI commentary, AI innings summaries, and strictly SQL-grounded "Ask the match" Q&A.

## Architecture Overview

- **Backend (`server/`)**: Node.js 22+, TypeScript, Express, native `ws` WebSockets, PostgreSQL 16 (`pg`), Redis 7 (`ioredis`), `bcryptjs`, `jsonwebtoken` (`HS256`), `zod`.
  - Pure testable services under `server/src/services/` separated from HTTP routes (`server/src/routes/`) and the WebSocket hub (`server/src/ws/wsHub.ts`).
  - `server/src/app.ts` automatically serves `web/dist` statically (with SPA fallback for non-`/api`, non-`/ws` routes) when built.
- **Frontend (`web/`)**: React 19 + TypeScript + Vite mobile-first broadcast UI (sticky scoreboard header, recent-balls ribbon, 4 keyboard-accessible tabs on mobile / 2-column broadcast grid on desktop, native `<dialog>` auth modal, admin simulate controls).
- **Bonus Features**:
  - **PWA Offline Scorecard**: `web/public/manifest.webmanifest` + app-shell service worker (`web/public/sw.js`) + `localStorage` fallback caching `lastSeq`, scorecard, recent balls, and innings summaries.
  - **Wicket Notifications**: Browser `Notification` API opt-in toggle firing strictly on live (non-replayed) `isWicket: true` deliveries.
  - **Voice "Ask the Match"**: Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`) microphone input with graceful hiding when unsupported.
- **Infrastructure (`docker-compose.yml`)**: PostgreSQL 16 (auto-initialized from `db/migrations/001_init.sql` with the seeded `demo` match) + Redis 7 (AOF enabled).

### Directory Structure

```text
krikbuzz-live/
├── db/migrations/001_init.sql        # PostgreSQL schema + 'demo' match seed
├── contracts/api-and-ws.md           # Locked REST & WebSocket contract
├── server/src/
│   ├── config.ts                     # Zod-validated env configuration
│   ├── db.ts                         # PostgreSQL connection pool
│   ├── app.ts                        # Express app + static web/dist serving
│   ├── index.ts                      # Bootstrapping, admin seed, Redis Pub/Sub, graceful shutdown
│   ├── middleware/auth.ts            # Bearer JWT requireAuth & requireRole
│   ├── routes/                       # auth.ts, matches.ts + HTTP integration tests
│   ├── services/                     # auth, scorecard, match, simulator, prediction,
│   │                                 # rateLimiter, llm, chat, commentary, matchStats, inningsSummary
│   └── ws/wsHub.ts                   # Gapless catch-up WS hub + Redis Pub/Sub scaling
├── web/
│   ├── public/                       # manifest.webmanifest, sw.js, icon.svg
│   └── src/                          # components/, hooks/useMatchStream.ts, lib/, styles.css
└── scripts/
    ├── verify_contract.mjs           # End-to-end REST contract, RBAC, chat & /ask checks
    └── ws_load_test.mjs              # 50-client WS latency & reconnect replay test
```

## Quick Start (Local)

### 1. Configure Environment & Start Infra

```bash
cp .env.example .env
# Set a strong random JWT_SECRET in .env (and optionally LLM_API_KEY for live Gemini/OpenAI calls)
docker compose up -d
npm install
```

> **Port conflicts?** If native PostgreSQL or Redis already occupies `5432` or `6379`, set unused ports in `.env` (for example `POSTGRES_PORT=5434`, `REDIS_PORT=6380`, and update `DATABASE_URL` / `REDIS_URL` to match), then run `docker compose up -d --force-recreate postgres redis`.

> **LLM fallback mode:** If `LLM_API_KEY` is unset or left as the placeholder `your-llm-api-key`, the server runs cleanly with deterministic local moderation, single-ball commentary, stats-only innings summaries, and grounded `/ask` answers with explicit refusals on unknown topics.

### 2. Development Mode (Hot Reload)

```bash
# Terminal 1 — API + WS hub + live demo simulator (http://localhost:4000)
npm run dev:server

# Terminal 2 — Vite dev server with /api and /ws proxy (http://localhost:5173)
npm run dev:web
```

### 3. Production Build & Single-Origin Start

```bash
npm run build   # builds web/dist and server/dist
npm start       # serves API, WS, and built web/dist on http://localhost:4000
```

## Running 2 Instances with Redis Pub/Sub (G1)

When `REDIS_URL` is configured, `wsHub.ts` connects dedicated `pub` and `sub` `ioredis` clients on channel `krikbuzz:match:events` and appends a unique suffix to each hub's `originId` (so two processes can even share the same `.env` `INSTANCE_ID` without dropping each other's messages).

```bash
# Terminal 1 — Primary node running the demo simulator
PORT=4000 SIMULATOR_ENABLED=true npm start

# Terminal 2 — Secondary stateless WS/API node (no duplicate simulator ticks)
PORT=4001 SIMULATOR_ENABLED=false npm start
```

PowerShell:
```powershell
# Terminal 1
$env:PORT="4000"; $env:SIMULATOR_ENABLED="true"; npm start

# Terminal 2
$env:PORT="4001"; $env:SIMULATOR_ENABLED="false"; npm start
```

Connect a client to `ws://localhost:4001/ws?matchId=demo` and it will receive live `ball`, `commentary`, `chat`, `leaderboard`, and `innings_summary` events emitted on port `4000` via Redis Pub/Sub (verified at `21ms` cross-node latency locally).

## REST API & WebSocket Contract

| Endpoint / Channel | Auth | Request / Query | Response / Status Codes |
| :--- | :--- | :--- | :--- |
| `GET /api/health` | Public | — | `200 { "status": "ok" }` |
| `POST /api/auth/signup` | Public | `{ email, password, name }` | `201 { token, user }` (always `role: "fan"`), `400`, `409` |
| `POST /api/auth/login` | Public | `{ email, password }` | `200 { token, user }`, `400`, `401` |
| `GET /api/matches` | Public / Bearer | — | `200 { matches }` (always includes `"demo"` + live `scorecard`) |
| `GET /api/matches/:id/balls?since=<seq>` | Public / Bearer | `since` non-negative int (default `0`) | `200 { balls }` strictly ordered by `seq > since`, `400`, `404` |
| `POST /api/matches/:id/simulate` | Bearer (`admin`) | Optional `{ runsBatter, runsExtras, extraType, isWicket, wicketType }` | `200 { status, matchId, seq, emittedAt, ball, scorecard, inningsEnded, cycleReset }`, `400`, `401`, `403`, `404` |
| `POST /api/matches/:id/predictions` | Bearer (`fan`/`admin`) | `{ innings: 1\|2, over, bucket: "0-5"\|"6-10"\|"11+" }` | `201 { prediction }`, `400`, `401`, `404`, `409` (duplicate or over started/completed) |
| `GET /api/matches/:id/leaderboard` | Public / Bearer | — | `200 { leaderboard }`, `404` |
| `GET /api/matches/:id/chat` | Public / Bearer | — | `200 { messages }` (latest 50 chronologically), `404` |
| `POST /api/matches/:id/chat` | Bearer (`fan`/`admin`) | `{ text }` (trimmed `1–500` chars) | `201 { message }`, `400`, `401`, `404`, `422` (moderation), `429` (>5 msgs/10s with `Retry-After`) |
| `POST /api/matches/:id/ask` | Public / Bearer | `{ question }` (trimmed `1–500` chars) | `200 { answer }`, `400`, `404` |
| `GET /api/matches/:id/summaries` | Public / Bearer | — | `200 { summaries }`, `404` |
| `WS /ws?matchId=<id>&since=<seq>` | Public | `matchId` (default `"demo"`), `since` (default `0`) | Close `1008` on invalid `since` / unknown match; streams replayed then live events |

### WebSocket Event Envelopes

- `ball`: `{ "type": "ball", "seq": 33, "matchId": "demo", "emittedAt": 1766762100123, "ball": { ... }, "scorecard": { "runs": 42, "wickets": 1, "overs": "5.2", "runRate": 7.88, ... } }` (historical DB replay frames include `"replayed": true` and preserve original ISO `ball.emittedAt` without top-level numeric `emittedAt`).
- `commentary`: `{ "type": "commentary", "seq": 33, "matchId": "demo", "text": "..." }`
- `chat`: `{ "type": "chat", "matchId": "demo", "message": { "id": 101, "userId": "...", "user": "Aarav", "text": "...", "createdAt": "..." } }`
- `leaderboard`: `{ "type": "leaderboard", "matchId": "demo", "leaderboard": [{ "rank": 1, "userId": "...", "name": "Aarav", "points": 23, "scoredPredictions": 3, "exactHits": 2 }] }`
- `innings_summary`: `{ "type": "innings_summary", "matchId": "demo", "innings": 1, "highlights": ["...", "...", "..."] }`

## Verification & Tests

```bash
# Typecheck, build both workspaces, and run unit + route integration tests
npm run typecheck
npm run build
npm --workspace server test

# End-to-end REST contract, RBAC, predictions, chat 422/429, and /ask checks (server must be running)
BASE_URL=http://localhost:4000 node scripts/verify_contract.mjs

# 50-client <1s WS fan-out & reconnect replay test (server must be running)
WS_URL=ws://localhost:4000/ws?matchId=demo node scripts/ws_load_test.mjs
```

PowerShell equivalents for the live scripts:
```powershell
$env:BASE_URL="http://localhost:4000"; node scripts/verify_contract.mjs
$env:WS_URL="ws://localhost:4000/ws?matchId=demo"; node scripts/ws_load_test.mjs
```

Latest verified results:
- `npm --workspace server test`: **15/15 test files, 65/65 tests passed**
- `scripts/verify_contract.mjs`: **ALL CONTRACT CHECKS PASSED**
- `scripts/ws_load_test.mjs`: **`clients=50, duplicates=0, gaps=0, p99=35ms`**

## Walkthrough Architecture Notes

### 1. How Gapless Reconnect Replay Works
- On every connection to `/ws?matchId=X&since=N`, `server/src/ws/wsHub.ts` registers the socket in its room with `phase: "catching_up"` and an empty per-socket `buffer` **synchronously before** running any async DB query.
- While PostgreSQL executes `WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC`, any live ball emitted by `simulatorService` (or relayed via Redis Pub/Sub) is appended to `conn.buffer`.
- `runCatchup` flushes the DB rows in ascending `seq` order while advancing `conn.lastSentSeq`, then drains `conn.buffer` skipping any `frame.seq <= conn.lastSentSeq` (deduplicating overlap) and sets `conn.phase = "live"` synchronously with **no `await` in between** so live broadcasts cannot interleave.
- Each live frame is pre-serialized once per broadcast (`perMessageDeflate: false`), and the React client (`web/src/hooks/useMatchStream.ts`) persists `lastSeq` in `localStorage` and reconnects with jittered exponential backoff.

### 2. How AI Hallucinations Are Prevented
- All match statistics are calculated deterministically in code (`server/src/services/matchStatsService.ts`) from stored PostgreSQL balls scoped to the active cycle (`seq > cycleStartSeq`): legal-ball-only overs, batter balls faced (excluding wides, including no-balls), bowler runs/economy (excluding byes/legbyes and run-outs), fall of wickets, extras, and over-by-over totals.
- `POST /api/matches/:id/ask` pre-refuses external topics (ball speed, pitch report, weather, career records, umpires, win probability, etc.) before calling the LLM, passes **only** the verified `<match_data>` JSON snapshot with strict refusal instructions, and falls back deterministically to `answerFromSnapshot`.
- Async 1-line commentary (`server/src/services/commentaryService.ts`) runs fire-and-forget **after** `wsHub.broadcastBall` fires so LLM latency never blocks the `<1s` live ball SLA, and receives only that single ball's structured JSON.

### 3. What Breaks First at 100,000 Concurrent Fans (and Mitigations)
- **Already in place**: Stateless multi-instance WS fan-out via Redis Pub/Sub (`krikbuzz:match:events`) with unique per-node `originId` and `SIMULATOR_ENABLED=false` worker nodes, single-pass pre-serialization with `perMessageDeflate: false`, and jittered exponential client reconnect backoff.
- **Next bottlenecks at 100k concurrent fans**:
  1. **Single-node OS file descriptors, heap, and broadcast loop CPU** → run 10–20 stateless WS nodes behind an L4/L7 load balancer (2k–10k sockets per node).
  2. **PostgreSQL connection pool saturation on reconnect storms** (`runCatchup` currently queries Postgres per socket) → add a Redis ring buffer / stream (`ZRANGE` / `XREAD`) for the most recent `N` balls and route deeper `since` replays to Postgres read replicas.
  3. **Global Pub/Sub broadcast amplification** → shard Redis Pub/Sub channels per `matchId` (`krikbuzz:match:<id>`) so nodes only subscribe to matches with active local viewers.
