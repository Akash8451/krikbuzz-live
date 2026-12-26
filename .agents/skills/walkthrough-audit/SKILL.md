---
name: walkthrough-audit
description: Audits the Krikbuzz Live repository against the 100+30 point evaluation checklist and verifies code-level evidence for the three walkthrough questions.
---
# Walkthrough & Rubric Audit

Inspect the codebase and produce a concise pass/gap table covering:

1. **Rubric Coverage (100 core + 30 bonus)**:
   - Auth & roles (10): password hashing, JWT, server-side `admin` check on `/simulate`.
   - Live feed & data model (12): `demo` infinite simulator (>=1 ball/3s), `seq` monotonicity, legal-ball overs & run rate.
   - Realtime (20): `<1s` fan-out across 50 clients, buffer-before-query reconnect replay.
   - Predictions & leaderboard (15): server-side over lock, `UNIQUE` constraint, `10`/`3` scoring, live leaderboard.
   - Fan chat (10): realtime broadcast, 5 msgs/10s rate limit (`429`), AI moderation (`422`).
   - AI features (18): non-blocking 1-line commentary from ball JSON only; SQL-grounded `/ask` with refusal on unknown data.
   - Engineering & UX (15): mobile-first UI, loading/empty/error states, ARIA/keyboard basics, tests, README.
   - Good-to-have & Bonus (+30): Redis Pub/Sub 2-node WS (G1), innings summary (G2), PWA offline / wicket push / voice ask.
2. **Walkthrough Code References**: Cite the exact file paths and functions that answer (a) gapless reconnect replay, (b) anti-hallucination stats pipeline, and (c) 100k concurrent fan scaling path.
