export type UserRole = "fan" | "admin";

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export interface AuthSession {
  token: string;
  user: AuthUser;
}

export type ExtraType = "wide" | "noball" | "bye" | "legbye";

export interface BallRecord {
  id: number;
  matchId: string;
  seq: number;
  innings: 1 | 2;
  overNumber: number;
  ballInOver: number;
  isLegal: boolean;
  runsBatter: number;
  runsExtras: number;
  runsTotal: number;
  extraType: ExtraType | null;
  isWicket: boolean;
  wicketType: string | null;
  batter: string;
  nonStriker: string | null;
  bowler: string;
  commentary: string | null;
  emittedAt: string;
}

export interface Scorecard {
  runs: number;
  wickets: number;
  overs: string;
  runRate: number;
  legalBalls?: number;
  extras?: number;
}

export interface MatchSummary {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  status: "upcoming" | "live" | "completed";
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

export type PredictionBucket = "0-5" | "6-10" | "11+";

export interface PredictionRecord {
  id: number;
  matchId: string;
  userId: string;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
  actualRuns: number | null;
  pointsAwarded: number | null;
  scoredAt: string | null;
  createdAt: string;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  scoredPredictions?: number;
  exactHits?: number;
}

export interface ChatMessage {
  id: number;
  userId?: string;
  user: string;
  text: string;
  createdAt: string;
}

export interface InningsSummaryRecord {
  id?: number;
  matchId: string;
  innings: 1 | 2;
  highlights: string[];
  createdAt?: string;
}

export type ConnectionStatus = "live" | "connecting" | "reconnecting" | "offline";

export type WsMessage =
  | { type: "connected"; matchId: string; since: number }
  | {
      type: "ball";
      seq: number;
      matchId: string;
      emittedAt?: number;
      replayed?: true;
      ball: BallRecord;
      scorecard: Scorecard;
    }
  | { type: "commentary"; seq: number; matchId: string; text: string }
  | { type: "chat"; matchId: string; message: ChatMessage }
  | { type: "leaderboard"; matchId: string; leaderboard: LeaderboardEntry[] }
  | { type: "innings_summary"; matchId: string; innings: 1 | 2; highlights: string[] }
  | { type: "error"; code: string; message: string };

export interface SimulatePayload {
  runsBatter?: number;
  runsExtras?: number;
  extraType?: ExtraType | null;
  isWicket?: boolean;
  wicketType?: string | null;
}

export interface CachedMatchSnapshot {
  match: MatchSummary | null;
  lastSeq: number;
  scorecard: Scorecard | null;
  balls: BallRecord[];
  summaries: InningsSummaryRecord[];
  cachedAt: string;
}
