/**
 * Live end-to-end verdicts against the real Wikimedia API.
 *
 *   LIVE=1 npx vitest run test/live.verdict.test.ts --disable-console-intercept
 *
 * This is the plan's Phase 7 test matrix in miniature: one per category, one
 * never-seen typed entity, one clearly subjective matchup.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { MemoryStore, resetCache } from "../lib/cache.js";
import { buildVerdict } from "../lib/verdict.js";

const live = process.env.LIVE === "1";

describe.runIf(live)("live verdicts", () => {
  beforeEach(() => resetCache(new MemoryStore()));

  const matchups = [
    { category: "football", a: "Lionel Messi", b: "Cristiano Ronaldo" },
    { category: "crypto", a: "Bitcoin", b: "Ethereum" },
    { category: "music", a: "Drake", b: "Kendrick Lamar" },
    { category: "movies", a: "Batman", b: "Spider-Man" },
  ];

  it.each(matchups)("scores $a vs $b", async ({ category, a, b }) => {
    const v = await buildVerdict({ category, a, b });

    expect(v.dataJudge.scoreA + v.dataJudge.scoreB).toBeCloseTo(100, 1);
    expect(v.versusScore.a + v.versusScore.b).toBeCloseTo(100, 1);
    expect(v.contenders.a.views).toBeGreaterThan(0);
    expect(v.contenders.b.views).toBeGreaterThan(0);

    console.log(
      `${category}: ${v.a} ${v.dataJudge.scoreA} vs ${v.b} ${v.dataJudge.scoreB} ` +
        `(${v.dataJudge.confidence}${v.dataJudge.subjective ? ", subjective" : ""}) ` +
        `views ${v.contenders.a.views} / ${v.contenders.b.views}`,
    );
  }, 30_000);

  it("handles a never-seen typed entity", async () => {
    const v = await buildVerdict({ category: "movies", a: "Zendaya", b: "Timothee Chalamet" });
    expect(v.contenders.a.seeded).toBe(false);
    expect(v.contenders.b.seeded).toBe(false);
    expect(v.dataJudge.subjective).toBe(true);
    console.log(
      `typed: ${v.a} ${v.dataJudge.scoreA} vs ${v.b} ${v.dataJudge.scoreB} ` +
        `(articles ${v.contenders.a.article} / ${v.contenders.b.article})`,
    );
  }, 30_000);

  it("degrades cleanly with no X and no votes", async () => {
    const v = await buildVerdict({ category: "crypto", a: "Solana", b: "Dogecoin" });
    expect(v.xPulse.available).toBe(false);
    expect(v.versusScore.omitted).toContain("xPulse");
    expect(v.versusScore.a).toBe(v.dataJudge.scoreA);
    console.log(`degraded: ${v.a} ${v.versusScore.a} vs ${v.b} ${v.versusScore.b}`);
  }, 30_000);

  it("lets a lopsided crowd overturn the data judge", async () => {
    const v = await buildVerdict({
      category: "crypto",
      a: "Bitcoin",
      b: "Ethereum",
      crowd: { votesA: 5, votesB: 95 },
    });
    expect(v.versusScore.a).toBeLessThan(v.dataJudge.scoreA);
    console.log(
      `crowd flip: data ${v.dataJudge.scoreA}/${v.dataJudge.scoreB} -> ` +
        `blended ${v.versusScore.a}/${v.versusScore.b}`,
    );
  }, 30_000);
});
