import { afterEach, describe, expect, it } from "vitest";
import { combine, crowdScore, pillarWeights } from "../lib/combine.js";
import type { XPulse } from "../lib/xsentiment.js";

const dataJudge = { scoreA: 60, scoreB: 40 };
const xOn = (scoreA: number): XPulse => ({
  available: true,
  scoreA,
  scoreB: 100 - scoreA,
  a: { volume: 100, posts: 10, positivity: 0.7, quote: null, quoteAuthor: null },
  b: { volume: 100, posts: 10, positivity: 0.5, quote: null, quoteAuthor: null },
  cached: false,
});
const xOff: XPulse = { available: false, reason: "no_token" };

afterEach(() => {
  delete process.env.WEIGHT_DATA_JUDGE;
  delete process.env.WEIGHT_CROWD;
  delete process.env.WEIGHT_X_PULSE;
});

describe("crowdScore", () => {
  it("is undefined when nobody has voted", () => {
    expect(crowdScore({ votesA: 0, votesB: 0 })).toBeUndefined();
  });

  it("is undefined when there is no crowd at all", () => {
    expect(crowdScore(undefined)).toBeUndefined();
  });

  it("splits by vote share", () => {
    expect(crowdScore({ votesA: 75, votesB: 25 })).toEqual({ scoreA: 75, scoreB: 25 });
  });

  it("handles a one-sided sweep", () => {
    expect(crowdScore({ votesA: 10, votesB: 0 })).toEqual({ scoreA: 100, scoreB: 0 });
  });

  it("ignores negative vote counts rather than producing a negative score", () => {
    expect(crowdScore({ votesA: -5, votesB: 10 })).toEqual({ scoreA: 0, scoreB: 100 });
  });
});

describe("combine", () => {
  it("uses the plan's default weights", () => {
    expect(pillarWeights()).toEqual({ dataJudge: 0.45, crowd: 0.3, xPulse: 0.25 });
  });

  it("blends all three pillars at 45/30/25", () => {
    const v = combine(dataJudge, xOn(40), { votesA: 50, votesB: 50 });
    // 0.45*60 + 0.30*50 + 0.25*40 = 27 + 15 + 10 = 52
    expect(v.a).toBe(52);
    expect(v.b).toBe(48);
    expect(v.omitted).toEqual([]);
  });

  it("always sums to 100", () => {
    const v = combine({ scoreA: 72.8, scoreB: 27.2 }, xOn(31), { votesA: 7, votesB: 3 });
    expect(v.a + v.b).toBeCloseTo(100, 1);
  });

  it("renormalizes to data plus crowd when X Pulse is unavailable", () => {
    const v = combine(dataJudge, xOff, { votesA: 50, votesB: 50 });
    // weights 0.45 and 0.30 renormalize to 0.6 and 0.4
    // 0.6*60 + 0.4*50 = 36 + 20 = 56
    expect(v.a).toBe(56);
    expect(v.b).toBe(44);
    expect(v.omitted).toEqual(["xPulse"]);
  });

  it("falls back to the data judge alone when nothing else is available", () => {
    const v = combine(dataJudge, xOff, { votesA: 0, votesB: 0 });
    expect(v.a).toBe(60);
    expect(v.b).toBe(40);
    expect(v.omitted).toEqual(["crowd", "xPulse"]);
    expect(v.contributions).toHaveLength(1);
    expect(v.contributions[0]?.weight).toBe(1);
  });

  it("does not treat an unvoted battle as a 50/50 crowd", () => {
    const unvoted = combine(dataJudge, xOff, { votesA: 0, votesB: 0 });
    const tied = combine(dataJudge, xOff, { votesA: 5, votesB: 5 });
    // A real 5-5 tie pulls the blend toward the middle. Silence must not.
    expect(unvoted.a).toBe(60);
    expect(tied.a).toBe(56);
    expect(unvoted.a).not.toBe(tied.a);
  });

  it("reports the weight each pillar actually carried", () => {
    const v = combine(dataJudge, xOff, { votesA: 1, votesB: 1 });
    const byPillar = Object.fromEntries(v.contributions.map((c) => [c.pillar, c.weight]));
    expect(byPillar["dataJudge"]).toBeCloseTo(0.6, 2);
    expect(byPillar["crowd"]).toBeCloseTo(0.4, 2);
  });

  it("honours env weight overrides", () => {
    process.env.WEIGHT_DATA_JUDGE = "1";
    process.env.WEIGHT_CROWD = "0";
    process.env.WEIGHT_X_PULSE = "0";
    const v = combine(dataJudge, xOn(0), { votesA: 1, votesB: 99 });
    expect(v.a).toBe(60); // data judge alone
  });

  it("falls back to an even split rather than dividing by zero", () => {
    process.env.WEIGHT_DATA_JUDGE = "0";
    process.env.WEIGHT_CROWD = "0";
    process.env.WEIGHT_X_PULSE = "0";
    const v = combine(dataJudge, xOff, { votesA: 0, votesB: 0 });
    expect(v.a).toBe(50);
    expect(v.b).toBe(50);
  });

  it("ignores a nonsense env weight and keeps the default", () => {
    process.env.WEIGHT_CROWD = "banana";
    expect(pillarWeights().crowd).toBe(0.3);
  });

  it("lets the crowd overturn the data judge", () => {
    // The share moment: stats say A, the crowd says B loudly enough to flip it.
    const v = combine({ scoreA: 55, scoreB: 45 }, xOff, { votesA: 10, votesB: 90 });
    // 0.6*55 + 0.4*10 = 33 + 4 = 37
    expect(v.a).toBe(37);
    expect(v.b).toBe(63);
  });
});
