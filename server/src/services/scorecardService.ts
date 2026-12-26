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
  legalBalls: number;
  extras: number;
}

export function deriveIsLegal(extraType: ExtraType | null): boolean {
  return extraType !== "wide" && extraType !== "noball";
}

export function formatOvers(legalBalls: number): string {
  const safeBalls = Math.max(0, Math.floor(legalBalls));
  const completedOvers = Math.floor(safeBalls / 6);
  const ballsInOver = safeBalls % 6;
  return `${completedOvers}.${ballsInOver}`;
}

export function calculateRunRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return Math.round(((runs * 6) / legalBalls) * 100) / 100;
}

export function computeScorecard(
  balls: ReadonlyArray<
    Pick<BallRecord, "isLegal" | "runsBatter" | "runsExtras" | "isWicket">
  >,
): Scorecard {
  let runs = 0;
  let extras = 0;
  let wickets = 0;
  let legalBalls = 0;

  for (const ball of balls) {
    runs += ball.runsBatter + ball.runsExtras;
    extras += ball.runsExtras;
    if (ball.isWicket) wickets += 1;
    if (ball.isLegal) legalBalls += 1;
  }

  return {
    runs,
    wickets,
    overs: formatOvers(legalBalls),
    runRate: calculateRunRate(runs, legalBalls),
    legalBalls,
    extras,
  };
}

export function computeOverRuns(
  balls: ReadonlyArray<
    Pick<BallRecord, "innings" | "overNumber" | "runsBatter" | "runsExtras">
  >,
  innings: 1 | 2,
  overNumber: number,
): number {
  let total = 0;
  for (const ball of balls) {
    if (ball.innings === innings && ball.overNumber === overNumber) {
      total += ball.runsBatter + ball.runsExtras;
    }
  }
  return total;
}
