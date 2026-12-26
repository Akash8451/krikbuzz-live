import { describe, expect, it } from "vitest";
import {
  calculateRunRate,
  computeOverRuns,
  computeScorecard,
  deriveIsLegal,
  formatOvers,
} from "./scorecardService.js";

describe("scorecardService", () => {
  it("derives legality strictly from extraType", () => {
    expect(deriveIsLegal(null)).toBe(true);
    expect(deriveIsLegal("bye")).toBe(true);
    expect(deriveIsLegal("legbye")).toBe(true);
    expect(deriveIsLegal("wide")).toBe(false);
    expect(deriveIsLegal("noball")).toBe(false);
  });

  it("formats overs from legal balls only", () => {
    expect(formatOvers(0)).toBe("0.0");
    expect(formatOvers(1)).toBe("0.1");
    expect(formatOvers(5)).toBe("0.5");
    expect(formatOvers(6)).toBe("1.0");
    expect(formatOvers(32)).toBe("5.2");
  });

  it("guards division by zero in runRate and matches contract precision", () => {
    expect(calculateRunRate(0, 0)).toBe(0);
    expect(calculateRunRate(5, 0)).toBe(0); // wides/no-balls before first legal ball
    expect(calculateRunRate(42, 32)).toBe(7.88); // matches contracts/api-and-ws.md example
  });

  it("counts wides and no-balls as runs without incrementing overs", () => {
    const balls = [
      // Wide (1 extra, illegal)
      { isLegal: false, runsBatter: 0, runsExtras: 1, isWicket: false },
      // Wide + 1 extra run (2 extras, illegal)
      { isLegal: false, runsBatter: 0, runsExtras: 2, isWicket: false },
      // No-ball hit for 6 (6 batter + 1 extra = 7 total, illegal)
      { isLegal: false, runsBatter: 6, runsExtras: 1, isWicket: false },
    ];

    expect(computeScorecard(balls)).toEqual({
      runs: 10,
      wickets: 0,
      overs: "0.0",
      runRate: 0,
      legalBalls: 0,
      extras: 4,
    });
  });

  it("completes an over only after 6 legal balls (mixing wides, noball, bye, legbye, wicket)", () => {
    const balls = [
      { isLegal: true, runsBatter: 4, runsExtras: 0, isWicket: false }, // 0.1
      { isLegal: false, runsBatter: 0, runsExtras: 1, isWicket: false }, // wide
      { isLegal: true, runsBatter: 0, runsExtras: 1, isWicket: false }, // 0.2 (bye)
      { isLegal: false, runsBatter: 4, runsExtras: 1, isWicket: false }, // noball + 4
      { isLegal: true, runsBatter: 0, runsExtras: 0, isWicket: true }, // 0.3 (wicket)
      { isLegal: true, runsBatter: 0, runsExtras: 2, isWicket: false }, // 0.4 (legbye)
      { isLegal: true, runsBatter: 1, runsExtras: 0, isWicket: false }, // 0.5
      { isLegal: true, runsBatter: 6, runsExtras: 0, isWicket: false }, // 0.6 -> 1.0
    ];

    expect(computeScorecard(balls)).toEqual({
      runs: 20,
      wickets: 1,
      overs: "1.0",
      runRate: 20,
      legalBalls: 6,
      extras: 5,
    });
  });

  it("computes exact runs per innings and over including extras", () => {
    const balls = [
      { innings: 1 as const, overNumber: 0, runsBatter: 1, runsExtras: 0 },
      { innings: 1 as const, overNumber: 0, runsBatter: 0, runsExtras: 1 }, // wide
      { innings: 1 as const, overNumber: 0, runsBatter: 4, runsExtras: 1 }, // noball + 4
      { innings: 1 as const, overNumber: 1, runsBatter: 6, runsExtras: 0 },
      { innings: 2 as const, overNumber: 0, runsBatter: 2, runsExtras: 0 },
    ];

    expect(computeOverRuns(balls, 1, 0)).toBe(7);
    expect(computeOverRuns(balls, 1, 1)).toBe(6);
    expect(computeOverRuns(balls, 2, 0)).toBe(2);
    expect(computeOverRuns(balls, 2, 5)).toBe(0);
  });
});
