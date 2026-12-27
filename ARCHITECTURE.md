# Krikbuzz Live — System Architecture

## 1. High-Level Topology

```mermaid
flowchart LR
    Client["React 19 PWA (web/)"]
    API["Express REST + Native WS Hub (server/)"]
    Sim["Demo Ball Simulator"]
    PG[("PostgreSQL 16 (Neon / Docker)")]
    Redis[("Redis 7 (Optional Pub/Sub + Rate Limit)")]
    LLM["LLM Provider (Gemini / OpenAI / Local Fallback)"]

    Client -- "HTTPS /api/*" --> API
    Client -- "WSS /ws?matchId=demo&since=seq" --> API
    Sim -- "Transactional ball commit" --> PG
    Sim -- "Broadcast after commit" --> API
    API -- "Parameterized SQL" --> PG
    API -- "krikbuzz:match:events & 5/10s rate limit" --> Redis
    API -. "Fire-and-forget commentary, summaries, /ask, moderation" .-> LLM
