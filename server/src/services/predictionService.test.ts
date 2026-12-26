import { describe, expect, it } from "vitest";
import { MatchError, type MatchRecord } from "./matchService.js";
import {
  classifyRunsBucket,
  createPredictionService,
  isOverLocked,
  type PredictionRecord,
  type PredictionStore,
  type PredictionTx,
  scoreCompletedOverInTx,
  scorePrediction,
} from "./predictionService.js";
import type { BallRecord } from "./scorecardService.js";

function makeMatch(overrides: Partial<MatchRecord> = {}): MatchRecord {
  const now = new Date().toISOString();
  return {
    id: "demo",
    title: "India vs Australia — Demo T20 Live",
    teamA: "IND",
    teamB: "AUS",
    status: "live",
    currentInnings: 1,
    currentOver: 0,
    currentBall: 0,
    totalOvers: 20,
    lastSeq: 0,
    metadata: {},
    updatedAt: now,
    createdAt: now,
    ...overrides,
  };
}

function createInMemoryPredictionStore(initialMatches: MatchRecord[]) {
  const matches = new Map<string, MatchRecord>(
    initialMatches.map((m) => [m.id, structuredClone(m)]),
  );
  const users = new Map<string, string>();
  const balls = new Map<string, BallRecord[]>();
  const predictions: PredictionRecord[] = [];
  let nextId = 1;
  let txChain = Promise.resolve();

  const buildTx = (): PredictionTx => ({
    async lockMatch(matchId) {
      const m = matches.get(matchId);
      return m ? structuredClone(m) : null;
    },
    async hasBallInOver(matchId, innings, overNumber, afterSeq) {
      return (balls.get(matchId) ?? []).some(
        (b) => b.innings === innings && b.overNumber === overNumber && b.seq > afterSeq,
      );
    },
    async insertPrediction(input) {
      const dup = predictions.find(
        (p) =>
          p.matchId === input.matchId &&
          p.userId === input.userId &&
          p.innings === input.innings &&
          p.over === input.over,
      );
      if (dup) {
        throw new MatchError(
          409,
          "DUPLICATE_PREDICTION",
          "You have already submitted a prediction for this over",
        );
      }
      const created: PredictionRecord = {
        id: nextId++,
        matchId: input.matchId,
        userId: input.userId,
        innings: input.innings,
        over: input.over,
        bucket: input.bucket,
        actualRuns: null,
        pointsAwarded: null,
        scoredAt: null,
        createdAt: new Date().toISOString(),
      };
      predictions.push(created);
      return structuredClone(created);
    },
    async getUnscoredPredictionsForOver(matchId, innings, overNumber) {
      return predictions
        .filter(
          (p) =>
            p.matchId === matchId &&
            p.innings === innings &&
            p.over === overNumber &&
            p.scoredAt === null,
        )
        .map((p) => ({ id: p.id, bucket: p.bucket }));
    },
    async markPredictionScored({ id, actualRuns, pointsAwarded }) {
      const found = predictions.find((p) => p.id === id && p.scoredAt === null);
      if (!found) return false;
      found.actualRuns = actualRuns;
      found.pointsAwarded = pointsAwarded;
      found.scoredAt = new Date().toISOString();
      return true;
    },
    async getLeaderboard(matchId) {
      const totals = new Map<
        string,
        { userId: string; name: string; points: number; scoredPredictions: number; exactHits: number }
      >();
      for (const p of predictions) {
        if (p.matchId !== matchId || p.pointsAwarded === null) continue;
        const curr = totals.get(p.userId) ?? {
          userId: p.userId,
          name: users.get(p.userId) ?? p.userId,
          points: 0,
          scoredPredictions: 0,
          exactHits: 0,
        };
        curr.points += p.pointsAwarded;
        curr.scoredPredictions += 1;
        if (p.pointsAwarded === 10) curr.exactHits += 1;
        totals.set(p.userId, curr);
      }
      return Array.from(totals.values())
        .sort(
          (a, b) =>
            b.points - a.points ||
            b.exactHits - a.exactHits ||
            a.name.localeCompare(b.name) ||
            a.userId.localeCompare(b.userId),
        )
        .map((entry, idx) => ({ rank: idx + 1, ...entry }));
    },
    async deletePredictionsForMatch(matchId) {
      const before = predictions.length;
      for (let i = predictions.length - 1; i >= 0; i--) {
        if (predictions[i].matchId === matchId) predictions.splice(i, 1);
      }
      return before - predictions.length;
    },
  });

  const store: PredictionStore = {
    async withTransaction<T>(work: (tx: PredictionTx) => Promise<T>): Promise<T> {
      const run = txChain.then(() => work(buildTx()));
      txChain = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
    async getMatchById(matchId) {
      return matches.get(matchId) ?? null;
    },
    async getLeaderboard(matchId) {
      return buildTx().getLeaderboard(matchId);
    },
  };

  return { matches, users, balls, predictions, store, buildTx };
}

describe("predictionService", () => {
  it("classifies run buckets accurately at boundaries", () => {
    expect(classifyRunsBucket(0)).toBe("0-5");
    expect(classifyRunsBucket(5)).toBe("0-5");
    expect(classifyRunsBucket(6)).toBe("6-10");
    expect(classifyRunsBucket(10)).toBe("6-10");
    expect(classifyRunsBucket(11)).toBe("11+");
    expect(classifyRunsBucket(24)).toBe("11+");
  });

  it("scores exact (10), adjacent (3), and opposite (0) predictions correctly", () => {
    expect(scorePrediction("0-5", 3)).toEqual({ actualBucket: "0-5", points: 10 });
    expect(scorePrediction("0-5", 7)).toEqual({ actualBucket: "6-10", points: 3 });
    expect(scorePrediction("0-5", 14)).toEqual({ actualBucket: "11+", points: 0 });

    expect(scorePrediction("6-10", 4)).toEqual({ actualBucket: "0-5", points: 3 });
    expect(scorePrediction("6-10", 10)).toEqual({ actualBucket: "6-10", points: 10 });
    expect(scorePrediction("6-10", 11)).toEqual({ actualBucket: "11+", points: 3 });

    expect(scorePrediction("11+", 2)).toEqual({ actualBucket: "0-5", points: 0 });
    expect(scorePrediction("11+", 8)).toEqual({ actualBucket: "6-10", points: 3 });
    expect(scorePrediction("11+", 18)).toEqual({ actualBucket: "11+", points: 10 });
  });

  it("locks started and completed overs including when first delivery is illegal (wide)", () => {
    // Fresh match at 0.0 with no balls in over 0 -> open
    expect(isOverLocked({ currentInnings: 1, currentOver: 0, currentBall: 0 }, 1, 0, false)).toBe(
      false,
    );
    // Wide bowled as first ball of over 0 (currentBall still 0, targetOverHasBall true) -> locked!
    expect(isOverLocked({ currentInnings: 1, currentOver: 0, currentBall: 0 }, 1, 0, true)).toBe(
      true,
    );
    // Mid-over -> current over locked, next over open
    expect(isOverLocked({ currentInnings: 1, currentOver: 2, currentBall: 3 }, 1, 2, true)).toBe(
      true,
    );
    expect(isOverLocked({ currentInnings: 1, currentOver: 2, currentBall: 3 }, 1, 3, false)).toBe(
      false,
    );
    // Past over and past innings -> locked
    expect(isOverLocked({ currentInnings: 1, currentOver: 2, currentBall: 0 }, 1, 1, false)).toBe(
      true,
    );
    expect(isOverLocked({ currentInnings: 2, currentOver: 0, currentBall: 0 }, 1, 19, false)).toBe(
      true,
    );
    // Future innings -> open
    expect(isOverLocked({ currentInnings: 1, currentOver: 19, currentBall: 5 }, 2, 0, false)).toBe(
      false,
    );
  });

  it("rejects duplicate concurrent predictions with 409 and allows only one insert", async () => {
    const mem = createInMemoryPredictionStore([makeMatch()]);
    const svc = createPredictionService(mem.store);

    const results = await Promise.allSettled([
      svc.submitPrediction("demo", "user-1", { innings: 1, over: 0, bucket: "0-5" }),
      svc.submitPrediction("demo", "user-1", { innings: 1, over: 0, bucket: "11+" }),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      statusCode: 409,
      code: "DUPLICATE_PREDICTION",
    });
  });

  it("scores overs idempotently and orders leaderboard deterministically with tie-breakers", async () => {
    const mem = createInMemoryPredictionStore([makeMatch()]);
    mem.users.set("u-exact", "Aarav");
    mem.users.set("u-adj", "Diya");
    mem.users.set("u-tie", "Bhavna");
    mem.users.set("u-miss", "Zara");

    const svc = createPredictionService(mem.store);
    await svc.submitPrediction("demo", "u-exact", { innings: 1, over: 0, bucket: "6-10" }); // exact = 10
    await svc.submitPrediction("demo", "u-adj", { innings: 1, over: 0, bucket: "0-5" }); // adj = 3
    await svc.submitPrediction("demo", "u-miss", { innings: 1, over: 0, bucket: "11+" }); // adj = 3
    await svc.submitPrediction("demo", "u-tie", { innings: 1, over: 0, bucket: "6-10" }); // exact = 10

    const firstScore = await svc.scoreOver({
      matchId: "demo",
      innings: 1,
      overNumber: 0,
      actualRuns: 8, // bucket 6-10
      cycleReset: false,
    });
    expect(firstScore.scoredCount).toBe(4);
    expect(firstScore.actualBucket).toBe("6-10");
    // Aarav & Bhavna both 10 (1 exact) -> alphabetical tie-break: Aarav then Bhavna
    // Diya & Zara both 3 (0 exact) -> alphabetical tie-break: Diya then Zara
    expect(firstScore.leaderboard.map((e) => [e.rank, e.name, e.points, e.exactHits])).toEqual([
      [1, "Aarav", 10, 1],
      [2, "Bhavna", 10, 1],
      [3, "Diya", 3, 0],
      [4, "Zara", 3, 0],
    ]);

    // Re-running scoring on the same over must be a no-op (WHERE scored_at IS NULL)
    const secondScore = await svc.scoreOver({
      matchId: "demo",
      innings: 1,
      overNumber: 0,
      actualRuns: 20,
      cycleReset: false,
    });
    expect(secondScore.scoredCount).toBe(0);
    const lb = await svc.getLeaderboard("demo");
    expect(lb).toEqual(firstScore.leaderboard);
  });

  it("scores final over and clears old-cycle predictions on cycleReset so next loop works", async () => {
    const mem = createInMemoryPredictionStore([
      makeMatch({ currentInnings: 2, currentOver: 0, totalOvers: 1 }),
    ]);
    mem.users.set("u1", "Aarav");
    const svc = createPredictionService(mem.store);

    await svc.submitPrediction("demo", "u1", { innings: 2, over: 0, bucket: "11+" });
    const scoreRes = await scoreCompletedOverInTx(mem.buildTx(), {
      matchId: "demo",
      innings: 2,
      overNumber: 0,
      actualRuns: 13,
      cycleReset: true,
    });

    expect(scoreRes.scoredCount).toBe(1);
    expect(scoreRes.cycleCleared).toBe(true);
    expect(scoreRes.leaderboard[0]).toMatchObject({ userId: "u1", points: 10 });
    expect(mem.predictions).toHaveLength(0);

    // Next cycle resets match to innings 1, over 0; old prediction must not block new one.
    mem.matches.set("demo", makeMatch({ currentInnings: 1, currentOver: 0, totalOvers: 1 }));
    const freshPred = await svc.submitPrediction("demo", "u1", {
      innings: 1,
      over: 0,
      bucket: "0-5",
    });
    expect(freshPred.over).toBe(0);
    expect(freshPred.scoredAt).toBeNull();
  });
});
