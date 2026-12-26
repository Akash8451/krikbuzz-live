---
name: verify-krikbuzz
description: Runs full end-to-end verification for Krikbuzz Live including Docker health, typecheck, REST contract tests, and the 50-client WebSocket latency and reconnect replay test.
---
# Verify Krikbuzz Live

Run these checks sequentially and report exact pass/fail results:

1. **Infra & Build**:
   - Confirm PostgreSQL and Redis are healthy (`docker compose ps`).
   - Run `npm run typecheck`.
2. **REST Contract & RBAC**:
   - Ensure the backend server is running on `BASE_URL` (default `http://localhost:4000`).
   - Execute `BASE_URL=http://localhost:4000 node scripts/verify_contract.mjs`.
3. **50-Client Realtime & Reconnect Replay**:
   - Execute `WS_URL=ws://localhost:4000/ws?matchId=demo node scripts/ws_load_test.mjs`.
   - Confirm `duplicates=0`, `gaps=0`, and `p99_latency < 1000ms`.
4. **Fix or Report**: If any assertion fails, pinpoint the exact route/event and root cause before patching.
