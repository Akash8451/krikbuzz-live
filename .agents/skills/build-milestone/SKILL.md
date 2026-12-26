---
name: build-milestone
description: Implements a single Krikbuzz Live milestone (M1 through M7) following PRD.md, WORKFLOW.md, and locked API/WS contracts with automated tests and a 5-bullet summary.
---
# Build Milestone

When invoked (e.g., `/build-milestone M1`), execute **only** the requested milestone:

1. **Read Context**: Inspect `WORKFLOW.md`, `PRD.md`, `contracts/api-and-ws.md`, and `db/migrations/001_init.sql` for the target milestone's exact scope and exit gate.
2. **Plan Briefly**: Identify the exact files to create/edit in `server/` and/or `web/` without touching future milestones.
3. **Implement**:
   - Place pure business logic in `server/src/services/`.
   - Wire routes/WS handlers in `server/src/routes/` or `server/src/ws/`.
   - Preserve all locked contract paths, JSON keys, and HTTP status codes.
4. **Test & Verify**:
   - Run `npm run typecheck`.
   - Run unit and integration tests for the milestone (and `node scripts/verify_contract.mjs` once M1–M6 endpoints exist, or `node scripts/ws_load_test.mjs` for M3+).
5. **Report**: Conclude with the strict 5-bullet milestone summary required by `AGENTS.md`.
