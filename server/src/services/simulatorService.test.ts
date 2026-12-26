import { describe, expect, it, vi } from "vitest";
import { MatchError, type MatchRecord } from "./matchService.js";
import type { BallRecord } from "./scorecardService.js";
import {
  createSimulatorService,
  normalizeBallOverride,
  planNextDelivery,
  type SimulatorStore,
  type SimulatorTx,
} from "./simulatorService.js";

function createInMemoryMatchStore(initialMatches: MatchRecord[]) {
  const matches = new Map<string, MatchRecord>(
    initialMatches.map((m) => [m.id, structuredClone(m)]),
  );
  const balls = new Map<string, BallRecord[]>();
  let nextId = 1;

  const store: SimulatorStore = async <T>(work: (tx: SimulatorTx) => Promise<T>) => {
    const tx: SimulatorTx = {
      async lockMatch(matchId) {
        const m = matches.get(matchId);
        return m ? structuredClone(m) : null;
      },
      async getBallsForInnings(matchId, innings, afterSeq) {
        return (balls.get(matchId) ?? [])
          .filter((b) => b.innings === innings && b.seq > afterSeq)
          .sort((a, b) => a.seq - b.seq);
      },
      async insertBall(ball) {
        const saved: BallRecord = {
          id: nextId++,
          ...ball,
          runsTotal: ball.runsBatter + ball.runsExtras,
          commentary: null,
          emittedAt: new Date().toISOString(),
        };
        const list = balls.get(ball.matchId) ?? [];
        list.push(saved);
        balls.set(ball.matchId, list);
        return saved;
      },
      async updateMatchState(update) {
        const current = matches.get(update.matchId);
        if (!current) return;
        matches.set(update.matchId, {
          ...current,
          currentInnings: update.currentInnings,
          currentOver: update.currentOver,
          currentBall: update.currentBall,
          lastSeq: update.lastSeq,
          metadata: structuredClone(update.metadata),
          updatedAt: new Date().toISOString(),
        });
      },
    };
    return work(tx);
  };

  return { matches, balls, store };
}

function makeDemoMatch(overrides: Partial<MatchRecord> = {}): MatchRecord {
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

describe("simulatorService", () => {
  it("normalizes wide and no-ball overrides and rejects invalid combinations", () => {
    const defaults = { batter: "Rohit Sharma", nonStriker: "Yashasvi Jaiswal", bowler: "Mitchell Starc" };

    expect(normalizeBallOverride({ extraType: "wide" }, defaults)).toMatchObject({
      isLegal: false,
      runsBatter: 0,
      runsExtras: 1,
      extraType: "wide",
    });

    expect(normalizeBallOverride({ extraType: "noball", runsBatter: 6 }, defaults)).toMatchObject({
      isLegal: false,
      runsBatter: 6,
      runsExtras: 1,
      extraType: "noball",
    });

    expect(normalizeBallOverride({ extraType: "legbye", runsExtras: 2 }, defaults)).toMatchObject({
      isLegal: true,
      runsBatter: 0,
      runsExtras: 2,
      extraType: "legbye",
    });

    expect(() => normalizeBallOverride({ extraType: "wide", runsBatter: 1 }, defaults)).toThrow(
      MatchError,
    );
    expect(() => normalizeBallOverride({ extraType: "noball", runsExtras: 0 }, defaults)).toThrow(
      MatchError,
    );
    expect(() => normalizeBallOverride({ extraType: "bye", runsBatter: 2 }, defaults)).toThrow(
      MatchError,
    );
  });

  it("keeps wide/no-ball on same ball_in_over and rolls over only after 6 legal balls", async () => {
    const mem = createInMemoryMatchStore([makeDemoMatch()]);
    const emitted: number[] = [];
    const sim = createSimulatorService({
      store: mem.store,
      onBallEmitted: (ev) => emitted.push(ev.seq),
    });

    const w1 = await sim.emitNextBall("demo", { extraType: "wide" });
    expect(w1.ball).toMatchObject({ seq: 1, overNumber: 0, ballInOver: 0, isLegal: false });
    expect(w1.scorecard).toMatchObject({ runs: 1, overs: "0.0", legalBalls: 0, extras: 1 });

    const nb = await sim.emitNextBall("demo", { extraType: "noball", runsBatter: 4 });
    expect(nb.ball).toMatchObject({ seq: 2, overNumber: 0, ballInOver: 0, isLegal: false });
    expect(nb.scorecard).toMatchObject({ runs: 6, overs: "0.0", legalBalls: 0, extras: 2 });

    // Bowl 6 legal deliveries to finish over 0
    for (let i = 1; i <= 6; i++) {
      const ev = await sim.emitNextBall("demo", { runsBatter: 1 });
      expect(ev.ball.overNumber).toBe(0);
      expect(ev.ball.ballInOver).toBe(i);
      expect(ev.ball.isLegal).toBe(true);
    }

    const matchAfterOver = mem.matches.get("demo")!;
    expect(matchAfterOver.currentOver).toBe(1);
    expect(matchAfterOver.currentBall).toBe(0);
    expect(matchAfterOver.lastSeq).toBe(8);
    expect(emitted).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("treats empty override {} as random simulated delivery instead of forcing dot ball", async () => {
    const mem = createInMemoryMatchStore([makeDemoMatch()]);
    // rng=0.95 maps to a SIX in generateRandomDelivery
    const sim = createSimulatorService({ store: mem.store, rng: () => 0.95 });

    const ev = await sim.emitNextBall("demo", {});
    expect(ev.ball.runsBatter).toBe(6);
    expect(ev.ball.isLegal).toBe(true);
  });

  it("transitions innings 1 -> innings 2 -> next cycle while keeping seq strictly monotonic", async () => {
    const mem = createInMemoryMatchStore([makeDemoMatch({ totalOvers: 1 })]);
    const sim = createSimulatorService({ store: mem.store });

    // Innings 1: 6 legal balls (2 runs each = 12 runs, target = 13)
    for (let i = 0; i < 6; i++) {
      const ev = await sim.emitNextBall("demo", { runsBatter: 2 });
      if (i < 5) expect(ev.inningsEnded).toBe(false);
      else {
        expect(ev.inningsEnded).toBe(true);
        expect(ev.cycleReset).toBe(false);
        expect(ev.scorecard).toMatchObject({ runs: 12, overs: "1.0" });
      }
    }

    const afterInnings1 = mem.matches.get("demo")!;
    expect(afterInnings1.currentInnings).toBe(2);
    expect(afterInnings1.currentOver).toBe(0);
    expect(afterInnings1.currentBall).toBe(0);
    expect(afterInnings1.metadata.target).toBe(13);

    // Innings 2: chase target in 3 balls (6 + 6 + 1 = 13)
    await sim.emitNextBall("demo", { runsBatter: 6 }); // seq 7
    await sim.emitNextBall("demo", { runsBatter: 6 }); // seq 8
    const winningBall = await sim.emitNextBall("demo", { runsBatter: 1 }); // seq 9
    expect(winningBall.inningsEnded).toBe(true);
    expect(winningBall.cycleReset).toBe(true);
    expect(winningBall.seq).toBe(9);
    expect(winningBall.scorecard).toMatchObject({ runs: 13, overs: "0.3" });

    // Next cycle starts fresh at 0/0 (0.0) with seq continuing at 10
    const nextCycleMatch = mem.matches.get("demo")!;
    expect(nextCycleMatch.currentInnings).toBe(1);
    expect(nextCycleMatch.metadata.cycle).toBe(2);
    expect(nextCycleMatch.metadata.cycleStartSeq).toBe(9);

    const cycle2Ball = await sim.emitNextBall("demo", { runsBatter: 4 });
    expect(cycle2Ball.seq).toBe(10);
    expect(cycle2Ball.ball.innings).toBe(1);
    expect(cycle2Ball.ball.overNumber).toBe(0);
    expect(cycle2Ball.ball.ballInOver).toBe(1);
    expect(cycle2Ball.scorecard).toMatchObject({ runs: 4, overs: "0.1" });

    const allSeqs = (mem.balls.get("demo") ?? []).map((b) => b.seq);
    expect(allSeqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it("rotates strike on odd runs and swaps again at end of over", () => {
    const match = makeDemoMatch();
    const first = planNextDelivery(match, [], { runsBatter: 1 });
    // After 1 run: Rohit(0) and Yashasvi(1) swap -> striker is 1
    expect(first.nextState.metadata.strikerIdx).toBe(1);
    expect(first.nextState.metadata.nonStrikerIdx).toBe(0);

    // At 6th legal ball with 1 run: odd-run swap + end-of-over swap cancels out, bowler rotates
    const overEndMatch = makeDemoMatch({
      currentOver: 0,
      currentBall: 5,
      lastSeq: 5,
      metadata: { strikerIdx: 0, nonStrikerIdx: 1, bowlerIdx: 0 },
    });
    const overEnd = planNextDelivery(overEndMatch, [], { runsBatter: 1 });
    expect(overEnd.nextState.currentOver).toBe(1);
    expect(overEnd.nextState.currentBall).toBe(0);
    expect(overEnd.nextState.metadata.strikerIdx).toBe(0);
    expect(overEnd.nextState.metadata.nonStrikerIdx).toBe(1);
    expect(overEnd.nextState.metadata.bowlerIdx).toBe(1);
  });

  it("starts and stops background interval cleanly", async () => {
    vi.useFakeTimers();
    try {
      const mem = createInMemoryMatchStore([makeDemoMatch()]);
      const sim = createSimulatorService({ store: mem.store, intervalMs: 1000 });
      sim.start();
      expect(sim.isRunning()).toBe(true);

      await vi.advanceTimersByTimeAsync(3100);
      expect((mem.balls.get("demo") ?? []).length).toBeGreaterThanOrEqual(3);

      sim.stop();
      expect(sim.isRunning()).toBe(false);
      const countAfterStop = (mem.balls.get("demo") ?? []).length;
      await vi.advanceTimersByTimeAsync(3000);
      expect((mem.balls.get("demo") ?? []).length).toBe(countAfterStop);
    } finally {
      vi.useRealTimers();
    }
  });
});
