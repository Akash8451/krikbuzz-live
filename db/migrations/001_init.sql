-- Krikbuzz Live: Core PostgreSQL Schema
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email         TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    name          TEXT NOT NULL,
    role          TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS matches (
    id              TEXT PRIMARY KEY,
    title           TEXT NOT NULL,
    team_a          TEXT NOT NULL,
    team_b          TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('upcoming', 'live', 'completed')),
    current_innings SMALLINT NOT NULL DEFAULT 1,
    current_over    SMALLINT NOT NULL DEFAULT 0,
    current_ball    SMALLINT NOT NULL DEFAULT 0,
    total_overs     SMALLINT NOT NULL DEFAULT 20,
    last_seq        INTEGER NOT NULL DEFAULT 0,
    metadata        JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS balls (
    id            BIGSERIAL PRIMARY KEY,
    match_id      TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    seq           INTEGER NOT NULL,
    innings       SMALLINT NOT NULL CHECK (innings IN (1, 2)),
    over_number   SMALLINT NOT NULL CHECK (over_number >= 0),
    ball_in_over  SMALLINT NOT NULL CHECK (ball_in_over BETWEEN 0 AND 6),
    is_legal      BOOLEAN NOT NULL DEFAULT TRUE,
    runs_batter   SMALLINT NOT NULL DEFAULT 0 CHECK (runs_batter >= 0),
    runs_extras   SMALLINT NOT NULL DEFAULT 0 CHECK (runs_extras >= 0),
    extra_type    TEXT CHECK (extra_type IN ('wide', 'noball', 'bye', 'legbye')),
    is_wicket     BOOLEAN NOT NULL DEFAULT FALSE,
    wicket_type   TEXT,
    batter        TEXT NOT NULL,
    non_striker   TEXT,
    bowler        TEXT NOT NULL,
    commentary    TEXT,
    emitted_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (match_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_balls_match_seq ON balls (match_id, seq ASC);
CREATE INDEX IF NOT EXISTS idx_balls_match_innings_over ON balls (match_id, innings, over_number);

CREATE TABLE IF NOT EXISTS predictions (
    id              BIGSERIAL PRIMARY KEY,
    match_id        TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    innings         SMALLINT NOT NULL CHECK (innings IN (1, 2)),
    over_number     SMALLINT NOT NULL CHECK (over_number >= 0),
    bucket          TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
    actual_runs     SMALLINT,
    points_awarded  SMALLINT,
    scored_at       TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (match_id, user_id, innings, over_number)
);

CREATE INDEX IF NOT EXISTS idx_predictions_leaderboard
    ON predictions (match_id, user_id) WHERE points_awarded IS NOT NULL;

CREATE TABLE IF NOT EXISTS chat_messages (
    id          BIGSERIAL PRIMARY KEY,
    match_id    TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    text        TEXT NOT NULL CHECK (char_length(text) BETWEEN 1 AND 500),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_match_created ON chat_messages (match_id, created_at DESC);

CREATE TABLE IF NOT EXISTS innings_summaries (
    id          BIGSERIAL PRIMARY KEY,
    match_id    TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    innings     SMALLINT NOT NULL CHECK (innings IN (1, 2)),
    highlights  JSONB NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (match_id, innings)
);

INSERT INTO matches (id, title, team_a, team_b, status, total_overs)
VALUES ('demo', 'India vs Australia — Demo T20 Live', 'IND', 'AUS', 'live', 20)
ON CONFLICT (id) DO NOTHING;
