import type pg from "pg";
import {
  type BallRecord,
  computeScorecard,
  type ExtraType,
  type Scorecard,
} from "./scorecardService.js";

export type MatchStatus = "upcoming" | "live" | "completed";

export interface InningsSummarySnapshot {
  runs: number;
  wickets: number;
  overs: string;
  runRate: number;
}

export interface MatchMetadata {
  cycle?: number;
  cycleStartSeq?: number;
  target?: number;
  battingTeam?: string;
  bowlingTeam?: string;
  strikerIdx?: number;
  nonStrikerIdx?: number;
  nextBatterIdx?: number;
  bowlerIdx?: number;
  wickets?: number;
  innings1Summary?: InningsSummarySnapshot;
  [key: string]: unknown;
}

export interface MatchRecord {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  status: MatchStatus;
  currentInnings: 1 | 2;
  currentOver: number;
  currentBall: number;
  totalOvers: number;
  lastSeq: number;
  metadata: MatchMetadata;
  updatedAt: string;
  createdAt: string;
}

export interface MatchSummary {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  status: MatchStatus;
  currentInnings: 1 | 2;
  currentOver: number;
  currentBall: number;
  totalOvers: number;
  lastSeq: number;
  cycle: number;
  target: number | null;
  scorecard: Scorecard;
  updatedAt: string;
}

export interface MatchRepository {
  ensureDemoMatch(): Promise<void>;
  listMatches(): Promise<MatchRecord[]>;
  getMatchById(matchId: string): Promise<MatchRecord | null>;
  getBallsSince(matchId: string, sinceSeq: number): Promise<BallRecord[]>;
  getBallsForInnings(
    matchId: string,
    innings: 1 | 2,
    afterSeq: number,
  ): Promise<BallRecord[]>;
}

export class MatchError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "MatchError";
  }
}

export interface MatchRow {
  id: string;
  title: string;
  team_a: string;
  team_b: string;
  status: MatchStatus;
  current_innings: number;
  current_over: number;
  current_ball: number;
  total_overs: number;
  last_seq: number;
  metadata: MatchMetadata | null;
  updated_at: Date | string;
  created_at: Date | string;
}

export interface BallRow {
  id: string | number;
  match_id: string;
  seq: number;
  innings: number;
  over_number: number;
  ball_in_over: number;
  is_legal: boolean;
  runs_batter: number;
  runs_extras: number;
  extra_type: ExtraType | null;
  is_wicket: boolean;
  wicket_type: string | null;
  batter: string;
  non_striker: string | null;
  bowler: string;
  commentary: string | null;
  emitted_at: Date | string;
}

export function mapMatchRow(row: MatchRow): MatchRecord {
  return {
    id: row.id,
    title: row.title,
    teamA: row.team_a,
    teamB: row.team_b,
    status: row.status,
    currentInnings: row.current_innings === 2 ? 2 : 1,
    currentOver: Number(row.current_over),
    currentBall: Number(row.current_ball),
    totalOvers: Number(row.total_overs),
    lastSeq: Number(row.last_seq),
    metadata: row.metadata && typeof row.metadata === "object" ? row.metadata : {},
    updatedAt:
      row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
    createdAt:
      row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

export function mapBallRow(row: BallRow): BallRecord {
  const runsBatter = Number(row.runs_batter);
  const runsExtras = Number(row.runs_extras);
  return {
    id: Number(row.id),
    matchId: row.match_id,
    seq: Number(row.seq),
    innings: row.innings === 2 ? 2 : 1,
    overNumber: Number(row.over_number),
    ballInOver: Number(row.ball_in_over),
    isLegal: Boolean(row.is_legal),
    runsBatter,
    runsExtras,
    runsTotal: runsBatter + runsExtras,
    extraType: row.extra_type ?? null,
    isWicket: Boolean(row.is_wicket),
    wicketType: row.wicket_type ?? null,
    batter: row.batter,
    nonStriker: row.non_striker ?? null,
    bowler: row.bowler,
    commentary: row.commentary ?? null,
    emittedAt:
      row.emitted_at instanceof Date ? row.emitted_at.toISOString() : String(row.emitted_at),
  };
}

export function createMatchService(repo: MatchRepository) {
  async function ensureDemoMatch(): Promise<void> {
    await repo.ensureDemoMatch();
  }

  async function listMatches(): Promise<MatchSummary[]> {
    const matches = await repo.listMatches();
    const summaries: MatchSummary[] = [];

    for (const match of matches) {
      const cycleStartSeq =
        typeof match.metadata.cycleStartSeq === "number" ? match.metadata.cycleStartSeq : 0;
      const inningsBalls = await repo.getBallsForInnings(
        match.id,
        match.currentInnings,
        cycleStartSeq,
      );
      summaries.push({
        id: match.id,
        title: match.title,
        teamA: match.teamA,
        teamB: match.teamB,
        status: match.status,
        currentInnings: match.currentInnings,
        currentOver: match.currentOver,
        currentBall: match.currentBall,
        totalOvers: match.totalOvers,
        lastSeq: match.lastSeq,
        cycle: typeof match.metadata.cycle === "number" ? match.metadata.cycle : 1,
        target: typeof match.metadata.target === "number" ? match.metadata.target : null,
        scorecard: computeScorecard(inningsBalls),
        updatedAt: match.updatedAt,
      });
    }

    return summaries;
  }

  async function getBallsSince(matchId: string, sinceSeq = 0): Promise<BallRecord[]> {
    const match = await repo.getMatchById(matchId);
    if (!match) {
      throw new MatchError(404, "MATCH_NOT_FOUND", `Match '${matchId}' not found`);
    }
    return repo.getBallsSince(matchId, sinceSeq);
  }

  async function getMatchById(matchId: string): Promise<MatchRecord | null> {
    return repo.getMatchById(matchId);
  }

  async function getPriorInningsBalls(
    match: MatchRecord,
    innings: 1 | 2,
    upToSeq: number,
  ): Promise<BallRecord[]> {
    const cycleStartSeq =
      typeof match.metadata.cycleStartSeq === "number" ? match.metadata.cycleStartSeq : 0;
    if (upToSeq <= cycleStartSeq) return [];
    const balls = await repo.getBallsForInnings(match.id, innings, cycleStartSeq);
    return balls.filter((b) => b.seq <= upToSeq);
  }

  return {
    ensureDemoMatch,
    listMatches,
    getMatchById,
    getBallsSince,
    getPriorInningsBalls,
  };
}

export type MatchService = ReturnType<typeof createMatchService>;

export function createPgMatchRepository(pool: pg.Pool): MatchRepository {
  return {
    async ensureDemoMatch(): Promise<void> {
      await pool.query(
        `INSERT INTO matches (id, title, team_a, team_b, status, total_overs)
         VALUES ('demo', 'India vs Australia — Demo T20 Live', 'IND', 'AUS', 'live', 20)
         ON CONFLICT (id) DO NOTHING`,
      );
    },

    async listMatches(): Promise<MatchRecord[]> {
      const result = await pool.query<MatchRow>(
        `SELECT id, title, team_a, team_b, status, current_innings, current_over,
                current_ball, total_overs, last_seq, metadata, updated_at, created_at
         FROM matches
         ORDER BY CASE WHEN id = 'demo' THEN 0 ELSE 1 END, created_at ASC`,
      );
      return result.rows.map(mapMatchRow);
    },

    async getMatchById(matchId: string): Promise<MatchRecord | null> {
      const result = await pool.query<MatchRow>(
        `SELECT id, title, team_a, team_b, status, current_innings, current_over,
                current_ball, total_overs, last_seq, metadata, updated_at, created_at
         FROM matches
         WHERE id = $1
         LIMIT 1`,
        [matchId],
      );
      return result.rows[0] ? mapMatchRow(result.rows[0]) : null;
    },

    async getBallsSince(matchId: string, sinceSeq: number): Promise<BallRecord[]> {
      const result = await pool.query<BallRow>(
        `SELECT id, match_id, seq, innings, over_number, ball_in_over, is_legal,
                runs_batter, runs_extras, extra_type, is_wicket, wicket_type,
                batter, non_striker, bowler, commentary, emitted_at
         FROM balls
         WHERE match_id = $1 AND seq > $2
         ORDER BY seq ASC`,
        [matchId, sinceSeq],
      );
      return result.rows.map(mapBallRow);
    },

    async getBallsForInnings(
      matchId: string,
      innings: 1 | 2,
      afterSeq: number,
    ): Promise<BallRecord[]> {
      const result = await pool.query<BallRow>(
        `SELECT id, match_id, seq, innings, over_number, ball_in_over, is_legal,
                runs_batter, runs_extras, extra_type, is_wicket, wicket_type,
                batter, non_striker, bowler, commentary, emitted_at
         FROM balls
         WHERE match_id = $1 AND innings = $2 AND seq > $3
         ORDER BY seq ASC`,
        [matchId, innings, afterSeq],
      );
      return result.rows.map(mapBallRow);
    },
  };
}
