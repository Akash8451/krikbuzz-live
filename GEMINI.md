# Krikbuzz Live — Workspace Context

You are building **Krikbuzz Live**, a mobile-first real-time cricket match centre with AI commentary, grounded match Q&A, over-by-over predictions, live leaderboard, and moderated fan chat.

## Source of Truth
- Read `PRD.md` for all mandatory requirements (M1–M7), good-to-have items (G1–G2), bonus features, and rubric weights.
- Read `contracts/api-and-ws.md` before modifying any HTTP route, status code, or WebSocket payload.
- Read `WORKFLOW.md` for the milestone build order (M0–M7) and exit gates.
- Database schema lives in `db/migrations/001_init.sql`.

## Tech Stack
- **Backend (`server/`)**: Node.js (TypeScript), Express, `ws` (native WebSockets), `pg`, `ioredis`, `bcryptjs`, `jsonwebtoken`, `zod`.
- **Frontend (`web/`)**: React + TypeScript + Vite (mobile-first responsive UI).
- **Infrastructure**: PostgreSQL 16 + Redis 7 via `docker-compose.yml`.

## Available Workspace Skills
- `/build-milestone`: Implement one milestone at a time (M1–M7) with tests and exit-gate verification.
- `/verify-krikbuzz`: Run automated REST contract tests and the 50-client WebSocket latency + reconnect replay test.
- `/walkthrough-audit`: Audit rubric coverage and verify code answers to the 3 walkthrough questions.
