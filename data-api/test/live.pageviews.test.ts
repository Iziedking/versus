/**
 * Live smoke against the real Wikimedia API. Opt-in, because the default
 * suite must stay offline and deterministic.
 *
 *   LIVE=1 npm test
 *
 * This is the test that catches Wikipedia renaming an article out from under
 * the ARTICLE_TITLES map, which mocks can never catch.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { MemoryStore, resetCache } from "../lib/cache.js";
import { getPageviews, mapWithConcurrency, pageviewOverrides } from "../lib/pageviews.js";
import { judge } from "../lib/judge.js";
import { CATEGORIES, ENTITIES } from "../lib/dataset.js";

const live = process.env.LIVE === "1";

describe.runIf(live)("live Wikimedia pageviews", () => {
  beforeEach(() => resetCache(new MemoryStore()));

  it("resolves every seeded entity to a real article with data", async () => {
    const names = CATEGORIES.flatMap((c) => ENTITIES[c].map((e) => e.name));
    // Capped concurrency on purpose: an unbounded burst over the whole roster
    // gets the IP throttled, which then fails every later request too.
    const results = await mapWithConcurrency(
      names,
      4,
      async (n) => [n, await getPageviews(n)] as const,
    );

    const unresolved = results.filter(([, r]) => r === undefined).map(([n]) => n);
    expect(unresolved, `unresolved entities: ${unresolved.join(", ")}`).toEqual([]);

    // A seeded icon pulling under 1000 views a month almost certainly means we
    // landed on a disambiguation page rather than the entity itself.
    const suspicious = results
      .filter(([, r]) => r !== undefined && r.views < 1000)
      .map(([n, r]) => `${n} -> ${r!.article} (${r!.views})`);
    expect(suspicious, `suspiciously low, check the title map: ${suspicious.join("; ")}`).toEqual([]);
  }, 60_000);

  it("produces a live verdict for a seeded matchup", async () => {
    const { overrides, resolved } = await pageviewOverrides([
      "Lionel Messi",
      "Cristiano Ronaldo",
    ]);
    expect(Object.keys(resolved)).toHaveLength(2);

    const v = judge("football", "Lionel Messi", "Cristiano Ronaldo", overrides);
    expect(v.scoreA + v.scoreB).toBeCloseTo(100, 1);
    console.log(
      `live: Messi ${v.scoreA} (${resolved["Lionel Messi"]?.views} views) vs ` +
        `Ronaldo ${v.scoreB} (${resolved["Cristiano Ronaldo"]?.views} views), ${v.confidence}`,
    );
  }, 30_000);

  it("resolves a never-seen typed name via search", async () => {
    const r = await getPageviews("Zendaya");
    expect(r).toBeDefined();
    expect(r!.views).toBeGreaterThan(0);
  }, 30_000);
});
