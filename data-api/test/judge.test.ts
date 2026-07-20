/**
 * Regression targets for the judge port.
 *
 * Every expected number here was captured by running reference/versus_judge.py
 * on 2026-07-20, not derived by hand. If a change moves any of these, the port
 * has drifted from the tested engine and the change is wrong until proven
 * otherwise.
 */
import { describe, expect, it } from "vitest";
import { judge, judgeEntities, UnknownEntityError } from "../lib/judge.js";
import { findEntity } from "../lib/dataset.js";

describe("reference verdicts (PLAN.md section 14)", () => {
  it("Messi edges Ronaldo as a toss-up", () => {
    const v = judge("football", "Lionel Messi", "Cristiano Ronaldo");
    expect(v.scoreA).toBe(52.9);
    expect(v.scoreB).toBe(47.1);
    expect(v.winner).toBe("Lionel Messi");
    expect(v.margin).toBe(5.8);
    expect(v.confidence).toBe("toss-up");
    expect(v.subjective).toBe(false);
  });

  it("Bitcoin blows out Ethereum", () => {
    const v = judge("crypto", "Bitcoin", "Ethereum");
    expect(v.scoreA).toBe(72.8);
    expect(v.scoreB).toBe(27.2);
    expect(v.winner).toBe("Bitcoin");
    expect(v.margin).toBe(45.5);
    expect(v.confidence).toBe("blowout");
  });

  it("Solana leans over Dogecoin", () => {
    const v = judge("crypto", "Solana", "Dogecoin");
    expect(v.scoreA).toBe(59.3);
    expect(v.scoreB).toBe(40.7);
    expect(v.margin).toBe(18.7);
    expect(v.confidence).toBe("lean");
  });

  it("Taylor Swift leans over Beyonce", () => {
    const v = judge("music", "Taylor Swift", "Beyonce");
    expect(v.scoreA).toBe(56.2);
    expect(v.scoreB).toBe(43.8);
    expect(v.margin).toBe(12.3);
    expect(v.confidence).toBe("lean");
  });

  it("Kendrick takes The Weeknd on hardware", () => {
    const v = judge("music", "The Weeknd", "Kendrick Lamar");
    expect(v.scoreA).toBe(44.7);
    expect(v.scoreB).toBe(55.3);
    expect(v.winner).toBe("Kendrick Lamar");
    expect(v.margin).toBe(10.6);
    expect(v.confidence).toBe("lean");
  });

  it("Pele leans over Haaland, with both on zero Ballon d'Ors split evenly", () => {
    const v = judge("football", "Erling Haaland", "Pele");
    expect(v.scoreA).toBe(42.0);
    expect(v.scoreB).toBe(58.0);
    expect(v.winner).toBe("Pele");
    expect(v.margin).toBe(16.0);
    expect(v.confidence).toBe("lean");

    const ballon = v.breakdown.find((r) => r.metric === "ballon_dors");
    expect(ballon).toMatchObject({ a: 0, b: 0, aPts: 15.0, bPts: 15.0 });
  });

  it("RDJ edges Samuel L. Jackson on pageviews despite the smaller gross", () => {
    const v = judge("movies", "Samuel L. Jackson", "Robert Downey Jr.");
    expect(v.scoreA).toBe(48.0);
    expect(v.scoreB).toBe(52.0);
    expect(v.winner).toBe("Robert Downey Jr.");
    expect(v.margin).toBe(3.9);
    expect(v.confidence).toBe("toss-up");
  });

  it("Batman vs Spider-Man is subjective and scores on pageviews alone", () => {
    const v = judge("movies", "Batman", "Spider-Man");
    expect(v.subjective).toBe(true);
    expect(v.scoreA).toBe(43.8);
    expect(v.scoreB).toBe(56.2);
    expect(v.winner).toBe("Spider-Man");
    expect(v.breakdown).toHaveLength(1);
    expect(v.breakdown[0]?.metric).toBe("wiki_views_monthly");
  });
});

describe("breakdown fidelity", () => {
  it("reproduces every Messi vs Ronaldo metric row", () => {
    const v = judge("football", "Lionel Messi", "Cristiano Ronaldo");
    expect(v.breakdown).toEqual([
      { metric: "ballon_dors", a: 8, b: 5, aPts: 18.5, bPts: 11.5 },
      { metric: "career_goals", a: 919, b: 974, aPts: 9.7, bPts: 10.3 },
      { metric: "major_trophies", a: 44, b: 34, aPts: 11.3, bPts: 8.7 },
      { metric: "wiki_views_monthly", a: 1500, b: 1850, aPts: 13.4, bPts: 16.6 },
    ]);
  });

  it("keeps metric rows in weight-table order", () => {
    const v = judge("crypto", "Bitcoin", "Ethereum");
    expect(v.breakdown.map((r) => r.metric)).toEqual([
      "market_cap_usd",
      "age_years",
      "wiki_views_monthly",
    ]);
  });

  it("splits the full 100 points across both sides", () => {
    const v = judge("music", "Taylor Swift", "Beyonce");
    const total = v.breakdown.reduce((s, r) => s + r.aPts + r.bPts, 0);
    expect(total).toBeCloseTo(100, 1);
  });
});

describe("rounding mode", () => {
  it("rounds an exact half to even, matching Python rather than Math.round", () => {
    // 700 and 900 of 1600 are exact binary fractions, so these scores are
    // precisely 43.75 and 56.25. Half-up would report 56.3 for Spider-Man.
    const v = judge("movies", "Batman", "Spider-Man");
    expect(v.scoreA).toBe(43.8);
    expect(v.scoreB).toBe(56.2);
  });
});

describe("scoring rules", () => {
  it("drops a metric one side is missing and renormalizes the rest", () => {
    // Batman has no box_office_bn, so a hard-stat actor scores on pageviews
    // alone against him, which makes the matchup subjective.
    const v = judge("movies", "Tom Cruise", "Batman");
    expect(v.breakdown).toHaveLength(1);
    expect(v.subjective).toBe(true);
    expect(v.scoreA + v.scoreB).toBeCloseTo(100, 1);
  });

  it("is symmetric when the sides are swapped", () => {
    const forward = judge("crypto", "Bitcoin", "Ethereum");
    const reversed = judge("crypto", "Ethereum", "Bitcoin");
    expect(reversed.scoreA).toBe(forward.scoreB);
    expect(reversed.scoreB).toBe(forward.scoreA);
    expect(reversed.winner).toBe(forward.winner);
    expect(reversed.margin).toBe(forward.margin);
  });

  it("awards a dead heat to A and calls it a toss-up", () => {
    const btc = findEntity("crypto", "Bitcoin");
    expect(btc).toBeDefined();
    const clone = { ...btc!, name: "Bitcoin Clone" };
    const v = judgeEntities("crypto", btc!, clone);
    expect(v.scoreA).toBe(50.0);
    expect(v.scoreB).toBe(50.0);
    expect(v.winner).toBe("Bitcoin");
    expect(v.margin).toBe(0);
    expect(v.confidence).toBe("toss-up");
  });

  it("matches entity names case-insensitively", () => {
    const v = judge("football", "lionel messi", "CRISTIANO RONALDO");
    expect(v.a).toBe("Lionel Messi");
    expect(v.b).toBe("Cristiano Ronaldo");
    expect(v.scoreA).toBe(52.9);
  });

  it("names the entity it could not find", () => {
    expect(() => judge("football", "Lionel Messi", "Nobody At All")).toThrow(UnknownEntityError);
    expect(() => judge("football", "Lionel Messi", "Nobody At All")).toThrow(/Nobody At All/);
  });
});

describe("live pageview overrides", () => {
  it("replaces the seeded backbone value and moves the verdict", () => {
    const seeded = judge("football", "Lionel Messi", "Cristiano Ronaldo");
    // Ronaldo's seed is 1850k. Drop him to 500k and Messi's edge should widen.
    const overridden = judge("football", "Lionel Messi", "Cristiano Ronaldo", {
      "Cristiano Ronaldo": { wiki_views_monthly: 500 },
    });
    expect(overridden.breakdown.at(-1)).toMatchObject({ b: 500 });
    expect(overridden.scoreA).toBeGreaterThan(seeded.scoreA);
  });

  it("ignores a non-finite override and keeps the seed", () => {
    const v = judge("football", "Lionel Messi", "Cristiano Ronaldo", {
      "Cristiano Ronaldo": { wiki_views_monthly: Number.NaN },
    });
    expect(v.scoreA).toBe(52.9);
  });

  it("leaves entities the override map does not mention alone", () => {
    const v = judge("crypto", "Bitcoin", "Ethereum", {
      "Some Other Coin": { wiki_views_monthly: 99999 },
    });
    expect(v.scoreA).toBe(72.8);
  });
});
