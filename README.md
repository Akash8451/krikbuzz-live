# Krikbuzz Live — Google Antigravity Starter Kit

Drop-in workspace configured for **Google Antigravity** (auto-loaded `GEMINI.md` + `AGENTS.md`, modular `.agents/rules/*.md`, and slash-command Agent Skills in `.agents/skills/`), plus Docker Compose (PostgreSQL 16 + Redis 7), database migrations, M0 backend/frontend scaffolds, and automated verification scripts.

## Getting Started in Antigravity

1. **Unzip & open folder in Antigravity**
   - Extract `krikbuzz-live-antigravity-starter.zip` and open the `krikbuzz-live/` folder as a Workspace or Project in Antigravity (trust the folder when prompted so workspace rules and skills activate).
2. **Start local infra & install dependencies**
   ```bash
   cp .env.example .env
   docker compose up -d
   npm install
   ```
3. **Run the built-in Antigravity slash skills**
   - `/build-milestone M1` — Execute a single milestone (M1 through M7) in a clean thread with tests and a 5-bullet handoff.
   - `/verify-krikbuzz` — Run health checks, `scripts/verify_contract.mjs`, and `scripts/ws_load_test.mjs` (50 concurrent clients + reconnect replay).
   - `/walkthrough-audit` — Audit the codebase against the 100+30 point rubric and verify the 3 walkthrough architecture questions.

## Directory Structure

```text
krikbuzz-live/
├── GEMINI.md                              # Always-on Antigravity root context
├── AGENTS.md                              # Always-on agent execution rules
├── PRD.md                                 # Locked product spec, contracts & rubric
├── WORKFLOW.md                            # 7-milestone roadmap & walkthrough Q&A
├── .agents/
│   ├── rules/
│   │   ├── api-contract.md                # always_on: locked REST/WS contract
│   │   └── realtime-and-ai.md             # always_on: WS replay & AI guardrails
│   └── skills/
│       ├── build-milestone/SKILL.md       # /build-milestone
│       ├── verify-krikbuzz/SKILL.md       # /verify-krikbuzz
│       └── walkthrough-audit/SKILL.md     # /walkthrough-audit
├── contracts/
│   └── api-and-ws.md                      # JSON request/response & WS schemas
├── db/migrations/
│   └── 001_init.sql                       # PostgreSQL schema + demo match seed
├── server/                                # M0 Node/TS + Express + ws scaffold
├── web/                                   # M0 Mobile-first React + Vite scaffold
├── scripts/
│   ├── verify_contract.mjs                # Automated REST contract & RBAC tests
│   └── ws_load_test.mjs                   # 50-client <1s WS fan-out + replay test
├── docker-compose.yml                     # PostgreSQL 16 + Redis 7
├── package.json                           # Root monorepo scripts
├── .env.example
└── .gitignore
```
