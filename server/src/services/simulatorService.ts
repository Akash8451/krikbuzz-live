import type pg from "pg";
import { z } from "zod";
import {
  type BallRow,
  mapBallRow,
  mapMatchRow,
  MatchError,
  type MatchMetadata,
  type MatchRecord,
  type MatchRow,
} from "./matchService.js";
import {
  type BallRecord,
  computeOverRuns,
  computeScorecard,
  deriveIsLegal,
  type ExtraType,
  type Scorecard,
} from "./scorecardService.js";
import type { CompletedOverInfo, LeaderboardEntry } from "./predictionService.js";

export const extraTypeSchema = z.enum(["wide", "noball", "bye", "legbye"]);

export const simulateBallOverrideSchema = z
  .object({
    runsBatter: z.number().int().min(0).max(6).optional(),
    runsExtras: z.number().int().min(0).max(6).optional(),
    extraType: extraTypeSchema.nullable().optional(),
    isWicket: z.boolean().optional(),
    wicketType: z.string().trim().min(1).max(40).nullable().optional(),
    batter: z.string().trim().min(1).max(80).optional(),
    nonStriker: z.string().trim().min(1).max(80).optional(),
    bowler: z.string().trim().min(1).max(80).optional(),
  })
  .strict();

export type SimulateBallOverride = z.infer<typeof simulateBallOverrideSchema>;

export interface DeliveryOutcome {
  isLegal: boolean;
  runsBatter: number;
  runsExtras: number;
  extraType: ExtraType | null;
  isWicket: boolean;
  wicketType: string | null;
  batter: string;
  nonStriker: string;
  bowler: string;
}

export interface EmittedBallEvent {
  matchId: string;
  seq: number;
  emittedAt: number;
  ball: BallRecord;
  scorecard: Scorecard;
  inningsEnded: boolean;
  cycleReset: boolean;
  previousCycleStartSeq: number;
  completedOver: CompletedOverInfo | null;
}

export interface NewBallInsert {
  matchId: string;
  seq: number;
  innings: 1 | 2;
  overNumber: number;
  ballInOver: number;
  isLegal: boolean;
  runsBatter: number;
  runsExtras: number;
  extraType: ExtraType | null;
  isWicket: boolean;
  wicketType: string | null;
  batter: string;
  nonStriker: string | null;
  bowler: string;
}

export interface MatchStateUpdate {
  matchId: string;
  currentInnings: 1 | 2;
  currentOver: number;
  currentBall: number;
  lastSeq: number;
  metadata: MatchMetadata;
}

export interface OverCompletionOutcome {
  scoredCount: number;
  leaderboard: LeaderboardEntry[];
}

export interface SimulatorTx {
  lockMatch(matchId: string): Promise<MatchRecord | null>;
  getBallsForInnings(
    matchId: string,
    innings: 1 | 2,
    afterSeq: number,
  ): Promise<BallRecord[]>;
  insertBall(ball: NewBallInsert): Promise<BallRecord>;
  updateMatchState(update: MatchStateUpdate): Promise<void>;
  onOverCompleted?(info: CompletedOverInfo): Promise<OverCompletionOutcome | null>;
}

export type SimulatorStore = <T>(work: (tx: SimulatorTx) => Promise<T>) => Promise<T>;

export interface NormalizedSimState {
  cycle: number;
  cycleStartSeq: number;
  target: number | undefined;
  strikerIdx: number;
  nonStrikerIdx: number;
  nextBatterIdx: number;
  bowlerIdx: number;
  wickets: number;
}

interface TeamRoster {
  batters: readonly string[];
  bowlers: readonly string[];
}

export const TEAM_ROSTERS: Record<string, TeamRoster> = {
  IND: {
    batters: [
      "Rohit Sharma",
      "Yashasvi Jaiswal",
      "Virat Kohli",
      "Suryakumar Yadav",
      "Rishabh Pant",
      "Hardik Pandya",
      "Ravindra Jadeja",
      "Axar Patel",
      "Kuldeep Yadav",
      "Jasprit Bumrah",
      "Arshdeep Singh",
    ],
    bowlers: [
      "Jasprit Bumrah",
      "Arshdeep Singh",
      "Hardik Pandya",
      "Axar Patel",
      "Kuldeep Yadav",
    ],
  },
  AUS: {
    batters: [
      "Travis Head",
      "Mitchell Marsh",
      "Glenn Maxwell",
      "Josh Inglis",
      "Marcus Stoinis",
      "Tim David",
      "Matthew Wade",
      "Pat Cummins",
      "Mitchell Starc",
      "Adam Zampa",
      "Josh Hazlewood",
    ],
    bowlers: [
      "Mitchell Starc",
      "Josh Hazlewood",
      "Pat Cummins",
      "Adam Zampa",
      "Glenn Maxwell",
    ],
  },
};

function getRoster(teamCode: string): TeamRoster {
  const known = TEAM_ROSTERS[teamCode.toUpperCase()];
  if (known) return known;
  return {
    batters: Array.from({ length: 11 }, (_, idx) => `${teamCode} Batter ${idx + 1}`),
    bowlers: Array.from({ length: 5 }, (_, idx) => `${teamCode} Bowler ${idx + 1}`),
  };
}

const WICKET_TYPES = ["caught", "bowled", "lbw", "runout", "stumped"] as const;

export function getSimState(match: MatchRecord): NormalizedSimState {
  const m = match.metadata;
  return {
    cycle: typeof m.cycle === "number" && m.cycle >= 1 ? m.cycle : 1,
    cycleStartSeq:
      typeof m.cycleStartSeq === "number" && m.cycleStartSeq >= 0 ? m.cycleStartSeq : 0,
    target: typeof m.target === "number" ? m.target : undefined,
    strikerIdx: typeof m.strikerIdx === "number" ? m.strikerIdx : 0,
    nonStrikerIdx: typeof m.nonStrikerIdx === "number" ? m.nonStrikerIdx : 1,
    nextBatterIdx: typeof m.nextBatterIdx === "number" ? m.nextBatterIdx : 2,
    bowlerIdx: typeof m.bowlerIdx === "number" ? m.bowlerIdx : 0,
    wickets: typeof m.wickets === "number" ? m.wickets : 0,
  };
}

function getTeamsForInnings(match: MatchRecord, innings: 1 | 2) {
  return innings === 1
    ? { battingTeam: match.teamA, bowlingTeam: match.teamB }
    : { battingTeam: match.teamB, bowlingTeam: match.teamA };
}

export function normalizeBallOverride(
  rawOverride: SimulateBallOverride | undefined,
  defaults: { batter: string; nonStriker: string; bowler: string },
): DeliveryOutcome {
  const override = simulateBallOverrideSchema.parse(rawOverride ?? {});
  const extraType: ExtraType | null = override.extraType ?? null;
  const isLegal = deriveIsLegal(extraType);

  let runsBatter = override.runsBatter ?? 0;
  let runsExtras = override.runsExtras;

  if (extraType === "wide" || extraType === "noball") {
    if (runsExtras === undefined) {
      runsExtras = 1;
    } else if (runsExtras < 1) {
      throw new MatchError(
        400,
        "INVALID_BALL_OVERRIDE",
        `Extra type '${extraType}' must award at least 1 extra run`,
      );
    }
    if (extraType === "wide" && runsBatter > 0) {
      throw new MatchError(
        400,
        "INVALID_BALL_OVERRIDE",
        "A wide cannot include batter runs",
      );
    }
  } else if (extraType === "bye" || extraType === "legbye") {
    if (runsBatter > 0) {
      throw new MatchError(
        400,
        "INVALID_BALL_OVERRIDE",
        `Extra type '${extraType}' cannot include batter runs`,
      );
    }
    if (runsExtras === undefined) {
      runsExtras = 1;
    }
  } else if (runsExtras === undefined) {
    runsExtras = 0;
  }

  const isWicket = Boolean(override.isWicket);
  const wicketType = isWicket ? (override.wicketType ?? "caught") : null;

  return {
    isLegal,
    runsBatter,
    runsExtras,
    extraType,
    isWicket,
    wicketType,
    batter: override.batter ?? defaults.batter,
    nonStriker: override.nonStriker ?? defaults.nonStriker,
    bowler: override.bowler ?? defaults.bowler,
  };
}

export function generateRandomDelivery(
  defaults: { batter: string; nonStriker: string; bowler: string },
  rng: () => number = Math.random,
): DeliveryOutcome {
  const roll = rng();

  if (roll < 0.05) {
    const wicketType = WICKET_TYPES[Math.floor(rng() * WICKET_TYPES.length) % WICKET_TYPES.length];
    return {
      isLegal: true,
      runsBatter: 0,
      runsExtras: 0,
      extraType: null,
      isWicket: true,
      wicketType,
      ...defaults,
    };
  }
  if (roll < 0.09) {
    // Wide delivery (illegal): 1 extra run (occasionally 2 if batters run)
    const extraRuns = rng() < 0.15 ? 2 : 1;
    return {
      isLegal: false,
      runsBatter: 0,
      runsExtras: extraRuns,
      extraType: "wide",
      isWicket: false,
      wicketType: null,
      ...defaults,
    };
  }
  if (roll < 0.12) {
    // No-ball (illegal): 1 extra penalty + optional batter runs
    const nbBatterRuns = rng() < 0.25 ? 4 : rng() < 0.45 ? 1 : 0;
    return {
      isLegal: false,
      runsBatter: nbBatterRuns,
      runsExtras: 1,
      extraType: "noball",
      isWicket: false,
      wicketType: null,
      ...defaults,
    };
  }
  if (roll < 0.15) {
    // Bye / legbye (legal)
    const extraType: ExtraType = rng() < 0.5 ? "bye" : "legbye";
    return {
      isLegal: true,
      runsBatter: 0,
      runsExtras: 1,
      extraType,
      isWicket: false,
      wicketType: null,
      ...defaults,
    };
  }
  if (roll < 0.36) {
    return { isLegal: true, runsBatter: 0, runsExtras: 0, extraType: null, isWicket: false, wicketType: null, ...defaults };
  }
  if (roll < 0.68) {
    return { isLegal: true, runsBatter: 1, runsExtras: 0, extraType: null, isWicket: false, wicketType: null, ...defaults };
  }
  if (roll < 0.78) {
    return { isLegal: true, runsBatter: 2, runsExtras: 0, extraType: null, isWicket: false, wicketType: null, ...defaults };
  }
  if (roll < 0.80) {
    return { isLegal: true, runsBatter: 3, runsExtras: 0, extraType: null, isWicket: false, wicketType: null, ...defaults };
  }
  if (roll < 0.92) {
    return { isLegal: true, runsBatter: 4, runsExtras: 0, extraType: null, isWicket: false, wicketType: null, ...defaults };
  }
  return { isLegal: true, runsBatter: 6, runsExtras: 0, extraType: null, isWicket: false, wicketType: null, ...defaults };
}

function crossedRunsForStrikeRotation(delivery: DeliveryOutcome): number {
  if (delivery.extraType === "wide") {
    return Math.max(0, delivery.runsExtras - 1);
  }
  if (delivery.extraType === "bye" || delivery.extraType === "legbye") {
    return delivery.runsExtras;
  }
  // Normal ball or no-ball: batter runs determine whether batters crossed.
  return delivery.runsBatter;
}

export interface TransitionResult {
  newBall: NewBallInsert;
  nextState: MatchStateUpdate;
  scorecard: Scorecard;
  inningsEnded: boolean;
  cycleReset: boolean;
  completedOver: CompletedOverInfo | null;
}

export function planNextDelivery(
  match: MatchRecord,
  existingInningsBalls: ReadonlyArray<BallRecord>,
  override: SimulateBallOverride | undefined,
  rng: () => number = Math.random,
): TransitionResult {
  const sim = getSimState(match);
  const { battingTeam, bowlingTeam } = getTeamsForInnings(match, match.currentInnings);
  const batRoster = getRoster(battingTeam);
  const bowlRoster = getRoster(bowlingTeam);

  const safeStriker = sim.strikerIdx % batRoster.batters.length;
  const safeNonStriker = sim.nonStrikerIdx % batRoster.batters.length;
  const safeBowler = sim.bowlerIdx % bowlRoster.bowlers.length;

  const defaults = {
    batter: batRoster.batters[safeStriker],
    nonStriker: batRoster.batters[safeNonStriker],
    bowler: bowlRoster.bowlers[safeBowler],
  };

  const hasOverride = override !== undefined && Object.keys(override).length > 0;
  const delivery = hasOverride
    ? normalizeBallOverride(override, defaults)
    : generateRandomDelivery(defaults, rng);

  const nextSeq = match.lastSeq + 1;
  const overNumber = match.currentOver;
  const ballInOver = delivery.isLegal ? match.currentBall + 1 : match.currentBall;

  const newBall: NewBallInsert = {
    matchId: match.id,
    seq: nextSeq,
    innings: match.currentInnings,
    overNumber,
    ballInOver,
    isLegal: delivery.isLegal,
    runsBatter: delivery.runsBatter,
    runsExtras: delivery.runsExtras,
    extraType: delivery.extraType,
    isWicket: delivery.isWicket,
    wicketType: delivery.wicketType,
    batter: delivery.batter,
    nonStriker: delivery.nonStriker,
    bowler: delivery.bowler,
  };

  const scorecard = computeScorecard([...existingInningsBalls, newBall]);

  const maxLegalBalls = match.totalOvers * 6;
  const targetChased =
    match.currentInnings === 2 &&
    sim.target !== undefined &&
    scorecard.runs >= sim.target;
  const inningsComplete =
    scorecard.wickets >= 10 || scorecard.legalBalls >= maxLegalBalls || targetChased;

  const overCompleted = (newBall.isLegal && newBall.ballInOver >= 6) || inningsComplete;
  const buildCompletedOver = (cycleReset: boolean): CompletedOverInfo | null =>
    overCompleted
      ? {
          matchId: match.id,
          innings: newBall.innings,
          overNumber: newBall.overNumber,
          actualRuns: computeOverRuns(
            [...existingInningsBalls, newBall],
            newBall.innings,
            newBall.overNumber,
          ),
          cycleReset,
        }
      : null;

  if (inningsComplete && match.currentInnings === 1) {
    const secondTeams = getTeamsForInnings(match, 2);
    return {
      newBall,
      scorecard,
      inningsEnded: true,
      cycleReset: false,
      completedOver: buildCompletedOver(false),
      nextState: {
        matchId: match.id,
        currentInnings: 2,
        currentOver: 0,
        currentBall: 0,
        lastSeq: nextSeq,
        metadata: {
          ...match.metadata,
          cycle: sim.cycle,
          cycleStartSeq: sim.cycleStartSeq,
          target: scorecard.runs + 1,
          battingTeam: secondTeams.battingTeam,
          bowlingTeam: secondTeams.bowlingTeam,
          strikerIdx: 0,
          nonStrikerIdx: 1,
          nextBatterIdx: 2,
          bowlerIdx: 0,
          wickets: 0,
          innings1Summary: {
            runs: scorecard.runs,
            wickets: scorecard.wickets,
            overs: scorecard.overs,
            runRate: scorecard.runRate,
          },
        },
      },
    };
  }

  if (inningsComplete && match.currentInnings === 2) {
    // Loop demo match infinitely while keeping `seq` strictly monotonic across cycles.
    const nextCycleTeams = getTeamsForInnings(match, 1);
    const { innings1Summary: _prevInnings1, target: _prevTarget, ...restMeta } = match.metadata;
    return {
      newBall,
      scorecard,
      inningsEnded: true,
      cycleReset: true,
      completedOver: buildCompletedOver(true),
      nextState: {
        matchId: match.id,
        currentInnings: 1,
        currentOver: 0,
        currentBall: 0,
        lastSeq: nextSeq,
        metadata: {
          ...restMeta,
          cycle: sim.cycle + 1,
          cycleStartSeq: nextSeq,
          battingTeam: nextCycleTeams.battingTeam,
          bowlingTeam: nextCycleTeams.bowlingTeam,
          strikerIdx: 0,
          nonStrikerIdx: 1,
          nextBatterIdx: 2,
          bowlerIdx: 0,
          wickets: 0,
        },
      },
    };
  }

  let strikerIdx = safeStriker;
  let nonStrikerIdx = safeNonStriker;
  let nextBatterIdx = sim.nextBatterIdx;
  let bowlerIdx = safeBowler;
  let wickets = scorecard.wickets;

  if (delivery.isWicket) {
    strikerIdx = nextBatterIdx % batRoster.batters.length;
    nextBatterIdx += 1;
  }

  if (crossedRunsForStrikeRotation(delivery) % 2 === 1) {
    [strikerIdx, nonStrikerIdx] = [nonStrikerIdx, strikerIdx];
  }

  let currentOver = overNumber;
  let currentBall = ballInOver;
  if (delivery.isLegal && ballInOver >= 6) {
    currentOver = overNumber + 1;
    currentBall = 0;
    [strikerIdx, nonStrikerIdx] = [nonStrikerIdx, strikerIdx];
    bowlerIdx = (bowlerIdx + 1) % bowlRoster.bowlers.length;
  }

  return {
    newBall,
    scorecard,
    inningsEnded: false,
    cycleReset: false,
    completedOver: buildCompletedOver(false),
    nextState: {
      matchId: match.id,
      currentInnings: match.currentInnings,
      currentOver,
      currentBall,
      lastSeq: nextSeq,
      metadata: {
        ...match.metadata,
        cycle: sim.cycle,
        cycleStartSeq: sim.cycleStartSeq,
        battingTeam,
        bowlingTeam,
        strikerIdx,
        nonStrikerIdx,
        nextBatterIdx,
        bowlerIdx,
        wickets,
      },
    },
  };
}

export interface PgSimulatorStoreOptions {
  onOverCompletedInTx?: (
    client: pg.PoolClient,
    info: CompletedOverInfo,
  ) => Promise<OverCompletionOutcome | null>;
}

export function createPgSimulatorStore(
  pool: pg.Pool,
  options: PgSimulatorStoreOptions = {},
): SimulatorStore {
  return async <T>(work: (tx: SimulatorTx) => Promise<T>): Promise<T> => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const tx: SimulatorTx = {
        async lockMatch(matchId: string): Promise<MatchRecord | null> {
          const result = await client.query<MatchRow>(
            `SELECT id, title, team_a, team_b, status, current_innings, current_over,
                    current_ball, total_overs, last_seq, metadata, updated_at, created_at
             FROM matches
             WHERE id = $1
             FOR UPDATE`,
            [matchId],
          );
          return result.rows[0] ? mapMatchRow(result.rows[0]) : null;
        },

        async getBallsForInnings(
          matchId: string,
          innings: 1 | 2,
          afterSeq: number,
        ): Promise<BallRecord[]> {
          const result = await client.query<BallRow>(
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

        async insertBall(ball: NewBallInsert): Promise<BallRecord> {
          const result = await client.query<BallRow>(
            `INSERT INTO balls (
               match_id, seq, innings, over_number, ball_in_over, is_legal,
               runs_batter, runs_extras, extra_type, is_wicket, wicket_type,
               batter, non_striker, bowler
             )
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
             RETURNING id, match_id, seq, innings, over_number, ball_in_over, is_legal,
                       runs_batter, runs_extras, extra_type, is_wicket, wicket_type,
                       batter, non_striker, bowler, commentary, emitted_at`,
            [
              ball.matchId,
              ball.seq,
              ball.innings,
              ball.overNumber,
              ball.ballInOver,
              ball.isLegal,
              ball.runsBatter,
              ball.runsExtras,
              ball.extraType,
              ball.isWicket,
              ball.wicketType,
              ball.batter,
              ball.nonStriker,
              ball.bowler,
            ],
          );
          return mapBallRow(result.rows[0]);
        },

        async updateMatchState(update: MatchStateUpdate): Promise<void> {
          await client.query(
            `UPDATE matches
             SET current_innings = $2,
                 current_over = $3,
                 current_ball = $4,
                 last_seq = $5,
                 metadata = $6::jsonb,
                 updated_at = NOW()
             WHERE id = $1`,
            [
              update.matchId,
              update.currentInnings,
              update.currentOver,
              update.currentBall,
              update.lastSeq,
              JSON.stringify(update.metadata),
            ],
          );
        },

        onOverCompleted: options.onOverCompletedInTx
          ? (info) => options.onOverCompletedInTx!(client, info)
          : undefined,
      };

      const value = await work(tx);
      await client.query("COMMIT");
      return value;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  };
}

export interface SimulatorServiceOptions {
  store: SimulatorStore;
  intervalMs?: number;
  demoMatchId?: string;
  rng?: () => number;
  // Extension hook used by M3 (WS hub) and M6 (async commentary) without coupling M2 to them.
  onBallEmitted?: (event: EmittedBallEvent) => void;
  onLeaderboardUpdated?: (matchId: string, leaderboard: LeaderboardEntry[]) => void;
  onError?: (err: unknown) => void;
}

export function createSimulatorService(options: SimulatorServiceOptions) {
  const {
    store,
    intervalMs = 2500,
    demoMatchId = "demo",
    rng = Math.random,
    onBallEmitted,
    onLeaderboardUpdated,
    onError = (err) => console.error("[krikbuzz-simulator] tick error:", err),
  } = options;

  let timer: NodeJS.Timeout | null = null;
  let inFlight = false;

  async function emitNextBall(
    matchId: string,
    override?: SimulateBallOverride,
  ): Promise<EmittedBallEvent> {
    const { event, overOutcome } = await store(async (tx) => {
      const match = await tx.lockMatch(matchId);
      if (!match) {
        throw new MatchError(404, "MATCH_NOT_FOUND", `Match '${matchId}' not found`);
      }

      const sim = getSimState(match);
      const existingBalls = await tx.getBallsForInnings(
        match.id,
        match.currentInnings,
        sim.cycleStartSeq,
      );

      const transition = planNextDelivery(match, existingBalls, override, rng);
      const savedBall = await tx.insertBall(transition.newBall);
      await tx.updateMatchState(transition.nextState);

      let outcome: OverCompletionOutcome | null = null;
      if (transition.completedOver && tx.onOverCompleted) {
        outcome = await tx.onOverCompleted(transition.completedOver);
      }

      return {
        event: {
          matchId: match.id,
          seq: savedBall.seq,
          emittedAt: new Date(savedBall.emittedAt).getTime(),
          ball: savedBall,
          scorecard: transition.scorecard,
          inningsEnded: transition.inningsEnded,
          cycleReset: transition.cycleReset,
          previousCycleStartSeq: sim.cycleStartSeq,
          completedOver: transition.completedOver,
        },
        overOutcome: outcome,
      };
    });

    onBallEmitted?.(event);
    if (overOutcome && overOutcome.scoredCount > 0) {
      onLeaderboardUpdated?.(event.matchId, overOutcome.leaderboard);
    }
    return event;
  }

  function start(): void {
    if (timer) return;
    timer = setInterval(() => {
      if (inFlight) return;
      inFlight = true;
      void emitNextBall(demoMatchId)
        .catch(onError)
        .finally(() => {
          inFlight = false;
        });
    }, intervalMs);
    timer.unref?.();
  }

  function stop(): void {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
  }

  function isRunning(): boolean {
    return timer !== null;
  }

  return {
    emitNextBall,
    start,
    stop,
    isRunning,
  };
}

export type SimulatorService = ReturnType<typeof createSimulatorService>;
