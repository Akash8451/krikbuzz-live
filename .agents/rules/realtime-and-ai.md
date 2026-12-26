---
trigger: always_on
description: Enforces gapless WebSocket reconnect replay, non-blocking AI commentary, and zero-hallucination stats grounding.
---
# Realtime, Scoring & AI Guardrails

1. **Gapless WS Reconnect Replay**: When a client connects to `/ws?matchId=X&since=N`, register its per-socket temporary buffer *before* querying PostgreSQL for `seq > N`. Flush DB rows in ascending `seq` order, drain buffered live balls with `seq > lastSentSeq`, then switch to direct live fan-out.
2. **Never Block Balls on LLM Latency**: Persist each ball and broadcast `{ "type": "ball", "seq": ... }` immediately (<1s SLA). Generate 1-line AI commentary asynchronously from the structured ball JSON only, update the DB row, and emit `{ "type": "commentary", "seq": ..., "text": "..." }`.
3. **Zero-Hallucination "Ask the Match"**: Compute all match stats deterministically via SQL/service code (batting scorecard, bowling figures, overs from legal balls only, run rate, fall of wickets, over totals) and pass only that verified JSON snapshot to the LLM. Instruct the LLM to explicitly refuse any question whose answer is not in the snapshot.
4. **Deterministic Cricket Math**: Overs count legal deliveries only (`wide` and `noball` add runs without incrementing legal balls). Predictions lock server-side the instant the target over starts, enforce `UNIQUE(match_id, user_id, innings, over)`, and score idempotently (`10` exact, `3` adjacent, `0` otherwise).
