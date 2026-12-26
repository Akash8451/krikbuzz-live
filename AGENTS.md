# AGENTS.md — Execution & Verification Rules

## 1. Milestone Discipline
- Work on **one milestone per conversation/worktree** (M1 through M7 in `WORKFLOW.md`).
- Do not silently implement future milestones or refactor unrelated files.
- End every milestone with a **strict 5-bullet summary**:
  1. Files created/modified
  2. Endpoints/events implemented
  3. Automated tests run and exact pass/fail counts
  4. Edge cases or remaining items
  5. Exact command to run and verify locally

## 2. Core Engineering Standards
- Keep business logic (scorecard calculator, prediction locking/scoring, SQL stats aggregation) in pure testable modules under `server/src/services/`, separate from HTTP/WS routes.
- Validate all incoming payloads with `zod` and return proper status codes (`400`, `401`, `403`, `409`, `422`, `429`).
- Never commit `.env` or API keys.
- Run `npm run typecheck` and milestone tests before finishing any task.
