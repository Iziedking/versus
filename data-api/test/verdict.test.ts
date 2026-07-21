import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryStore, resetCache } from "../lib/cache.js";
import { BadRequestError, buildVerdict } from "../lib/verdict.js";
import handler from "../api/verdict.js";
import { fakeReq, fakeRes, wikiFetchMock, type WikiMockConfig } from "./helpers.js";

const fetchMock = vi.fn();

function mockWiki(config: WikiMockConfig): void {
  fetchMock.mockImplementation(wikiFetchMock(config));
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  resetCache(new MemoryStore());
  delete process.env.X_BEARER_TOKEN;
  // Hard guard: the offline suite must never be able to make a paid LLM call,
  // even on a machine or CI runner that happens to export a key.
  delete process.env.ANTHROPIC_API_KEY;
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetCache(undefined);
});

describe("buildVerdict", () => {
  it("returns all three pillars and a blended score", async () => {
    mockWiki({ defaultViews: 1_000_000 });
    const v = await buildVerdict({ category: "football", a: "Lionel Messi", b: "Cristiano Ronaldo" });

    expect(v.dataJudge.scoreA + v.dataJudge.scoreB).toBeCloseTo(100, 1);
    expect(v.xPulse.available).toBe(false);
    expect(v.crowd).toEqual({ votesA: 0, votesB: 0 });
    expect(v.versusScore.a + v.versusScore.b).toBeCloseTo(100, 1);
    expect(v.pageviewMonth).toMatch(/^\d{6}$/);
  });

  it("degrades to the data judge alone with no votes and no X", async () => {
    mockWiki({ defaultViews: 1_000_000 });
    const v = await buildVerdict({ category: "crypto", a: "Bitcoin", b: "Ethereum" });
    expect(v.versusScore.omitted).toEqual(["crowd", "xPulse"]);
    expect(v.versusScore.a).toBe(v.dataJudge.scoreA);
  });

  it("lets a supplied crowd move the blended score", async () => {
    mockWiki({ defaultViews: 1_000_000 });
    const v = await buildVerdict({
      category: "crypto",
      a: "Bitcoin",
      b: "Ethereum",
      crowd: { votesA: 1, votesB: 99 },
    });
    expect(v.versusScore.omitted).toEqual(["xPulse"]);
    expect(v.versusScore.a).toBeLessThan(v.dataJudge.scoreA);
  });

  it("marks seeded contenders as seeded and records the article", async () => {
    mockWiki({ views: { "Drake_(musician)": 270_809, Rihanna: 247_186 } });
    const v = await buildVerdict({ category: "music", a: "Drake", b: "Rihanna" });
    expect(v.contenders.a).toMatchObject({
      seeded: true,
      article: "Drake_(musician)",
      views: 270_809,
    });
  });

  it("normalizes the category case", async () => {
    mockWiki({ defaultViews: 1000 });
    const v = await buildVerdict({ category: "  FOOTBALL ", a: "Lionel Messi", b: "Pele" });
    expect(v.category).toBe("football");
  });

  it("resolves a typed-in name and scores it as subjective", async () => {
    // Both sides unseeded: pageviews are all we have, so no hard stat separates
    // them and the crowd should decide.
    mockWiki({
      canonical: { "Timothee Chalamet": "Timothée_Chalamet" },
      views: { Zendaya: 300_000, "Timothée_Chalamet": 790_264 },
    });

    const v = await buildVerdict({ category: "movies", a: "Zendaya", b: "Timothee Chalamet" });
    expect(v.contenders.a.seeded).toBe(false);
    expect(v.contenders.b.seeded).toBe(false);
    expect(v.contenders.b.article).toBe("Timothée_Chalamet");
    expect(v.contenders.b.views).toBe(790_264);
    expect(v.dataJudge.subjective).toBe(true);
    // Chalamet outdraws Zendaya on the canonical article, so he should win.
    expect(v.dataJudge.winner).toBe("Timothee Chalamet");
    expect(v.versusScore.a + v.versusScore.b).toBeCloseTo(100, 1);
  });

  it("pits a typed-in name against a seeded icon", async () => {
    mockWiki({ defaultViews: 400_000 });
    const v = await buildVerdict({ category: "football", a: "Lionel Messi", b: "Jude Bellingham" });
    expect(v.contenders.a.seeded).toBe(true);
    expect(v.contenders.b.seeded).toBe(false);
    // Bellingham has no ballon_dors field, so only the backbone is usable.
    expect(v.dataJudge.subjective).toBe(true);
  });

  it("merges live pageviews and live market cap onto the same contender", async () => {
    // Two different sources write different metrics on the same entity. A
    // shallow merge would drop one of them and silently fall back to a seed.
    fetchMock.mockImplementation((input: string | URL) => {
      const url = String(input);
      if (url.includes("coingecko")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              bitcoin: { usd_market_cap: 1_312_103_649_798 },
              ethereum: { usd_market_cap: 229_228_647_835 },
            }),
        } as Response);
      }
      return wikiFetchMock({ defaultViews: 500_000 })(input);
    });

    const v = await buildVerdict({ category: "crypto", a: "Bitcoin", b: "Ethereum" });
    const cap = v.dataJudge.breakdown.find((r) => r.metric === "market_cap_usd");
    const views = v.dataJudge.breakdown.find((r) => r.metric === "wiki_views_monthly");

    expect(cap?.a).toBe(1_312_103_649_798); // live, not the 1_283_176_950_203 seed
    expect(views?.a).toBe(500); // live views in thousands, not the 900 seed
  });

  it("does not price a non-crypto matchup", async () => {
    mockWiki({ defaultViews: 1_000_000 });
    await buildVerdict({ category: "football", a: "Lionel Messi", b: "Pele" });
    const hitCoinGecko = fetchMock.mock.calls.some((c) => String(c[0]).includes("coingecko"));
    expect(hitCoinGecko).toBe(false);
  });

  it("never consults the lore judge on a stat-backed matchup", async () => {
    // This is the entire cost argument for the LLM patch. Messi vs Ronaldo has
    // real metrics, so the deterministic engine is sufficient and no paid call
    // may happen, regardless of whether a key is configured.
    mockWiki({ defaultViews: 1_000_000 });
    const v = await buildVerdict({ category: "football", a: "Lionel Messi", b: "Cristiano Ronaldo" });
    expect(v.dataJudge.subjective).toBe(false);
    expect(v.lore).toEqual({ available: false, reason: "not_subjective" });
  });

  it("reports the lore judge as unconfigured on a subjective matchup with no key", async () => {
    mockWiki({ defaultViews: 500_000 });
    const v = await buildVerdict({ category: "movies", a: "Batman", b: "Spider-Man" });
    expect(v.dataJudge.subjective).toBe(true);
    expect(v.lore).toEqual({ available: false, reason: "no_key" });
    // And the deterministic verdict is untouched by its absence.
    expect(v.dataJudge.scoreA + v.dataJudge.scoreB).toBeCloseTo(100, 1);
  });

  it("rejects an unknown category", async () => {
    await expect(buildVerdict({ category: "curling", a: "x", b: "y" })).rejects.toThrow(
      BadRequestError,
    );
  });

  it("rejects a contender fighting itself", async () => {
    await expect(
      buildVerdict({ category: "football", a: "Lionel Messi", b: "lionel messi" }),
    ).rejects.toThrow(/different/);
  });

  it("rejects a blank contender", async () => {
    await expect(buildVerdict({ category: "football", a: "  ", b: "Pele" })).rejects.toThrow(
      /required/,
    );
  });

  it("two ordinary people get a crowd-judged verdict, not a 400", async () => {
    // The friend-fight case. This used to throw unresolvable_contender, which
    // told two friends their matchup was an error. It is not: the data judge
    // abstains and the crowd is the operative judge.
    mockWiki({ missing: ["qwertyuiopasdf", "zxcvbnmasdf"] });
    const v = await buildVerdict({
      category: "movies",
      a: "qwertyuiopasdf",
      b: "zxcvbnmasdf",
      crowd: { votesA: 3, votesB: 1 },
    });

    expect(v.unscored).toEqual(["qwertyuiopasdf", "zxcvbnmasdf"]);
    expect(v.dataJudge.breakdown).toEqual([]);
    // The abstaining judge is dropped from the blend, so the crowd IS the score.
    expect(v.versusScore.omitted).toContain("dataJudge");
    expect(v.versusScore.a).toBe(75);
    // No lore about private people: the model would fabricate confidently.
    expect(v.lore).toMatchObject({ available: false, reason: "unknown_contender" });
  });

  it("an ordinary person against an icon keeps the icon's provenance", async () => {
    mockWiki({ missing: ["qwertyuiopasdf"], defaultViews: 369_921 });
    const v = await buildVerdict({
      category: "movies",
      a: "qwertyuiopasdf",
      b: "Tom Cruise",
    });

    expect(v.unscored).toEqual(["qwertyuiopasdf"]);
    // Nothing is comparable head-to-head, so the judge abstains rather than
    // scoring a stranger 0 against a movie star.
    expect(v.dataJudge.breakdown).toEqual([]);
    expect(v.dataJudge.scoreA).toBe(50);
    expect(v.versusScore.omitted).toContain("dataJudge");
    // But the icon's identity survives for the UI to show.
    expect(v.contenders.b.seeded).toBe(true);
    expect(v.contenders.b.article).toBe("Tom_Cruise");
    expect(v.unscored).not.toContain("Tom Cruise");
  });

  it("an @handle never touches Wikipedia, so it cannot match the wrong person", async () => {
    // Without the guard, "@SamuelXeus" could fuzzy-resolve to some Samuel
    // with an article and be scored as him. Handles are X identities; their
    // matching happens in X Pulse.
    mockWiki({ defaultViews: 1_000_000, search: { "@SamuelXeus": "Samuel" } });
    const v = await buildVerdict({
      category: "crypto",
      a: "@SamuelXeus",
      b: "@waleswoosh",
      crowd: { votesA: 2, votesB: 5 },
    });

    expect(v.unscored).toEqual(["@SamuelXeus", "@waleswoosh"]);
    expect(v.contenders.a.article).toBeUndefined();
    expect(v.versusScore.omitted).toContain("dataJudge");
    // The crowd carries it until X Pulse weighs in.
    expect(v.versusScore.a).toBeCloseTo(28.6, 1);
    // And no request for the handles ever went to Wikipedia.
    const wikiCalls = fetchMock.mock.calls
      .map((call) => String(call[0]))
      .filter((url) => url.includes("wiki"));
    expect(wikiCalls.some((url) => url.includes("SamuelXeus"))).toBe(false);
  });

  it("a fully scored verdict reports an empty unscored list", async () => {
    mockWiki({ defaultViews: 1_000_000 });
    const v = await buildVerdict({ category: "crypto", a: "Bitcoin", b: "Ethereum" });
    expect(v.unscored).toEqual([]);
    expect(v.versusScore.omitted).not.toContain("dataJudge");
  });

  it("still returns a verdict when pageviews are entirely unavailable", async () => {
    // Wikimedia down. Seeded entities fall back to their seed values.
    fetchMock.mockRejectedValue(new Error("ECONNRESET"));
    const v = await buildVerdict({ category: "crypto", a: "Bitcoin", b: "Ethereum" });
    expect(v.dataJudge.scoreA).toBe(72.8); // the seeded golden
    expect(v.contenders.a.views).toBeUndefined();
    expect(v.pageviewMonth).toBeUndefined();
  });
});

describe("POST /api/verdict", () => {
  it("returns 200 with the full payload", async () => {
    mockWiki({ defaultViews: 1_000_000 });
    const { res, captured } = fakeRes();
    await handler(
      fakeReq({ method: "POST", body: { category: "crypto", a: "Bitcoin", b: "Ethereum" } }),
      res,
    );

    expect(captured.statusCode).toBe(200);
    const body = captured.body as Record<string, unknown>;
    expect(body).toHaveProperty("dataJudge");
    expect(body).toHaveProperty("xPulse");
    expect(body).toHaveProperty("crowd");
    expect(body).toHaveProperty("versusScore");
  });

  it("accepts a JSON string body", async () => {
    mockWiki({ defaultViews: 1_000_000 });
    const { res, captured } = fakeRes();
    await handler(
      fakeReq({
        method: "POST",
        body: JSON.stringify({ category: "crypto", a: "Bitcoin", b: "Ethereum" }),
      }),
      res,
    );
    expect(captured.statusCode).toBe(200);
  });

  it("rejects a malformed body with the valid categories", async () => {
    const { res, captured } = fakeRes();
    await handler(fakeReq({ method: "POST", body: { category: "crypto" } }), res);
    expect(captured.statusCode).toBe(400);
    expect(captured.body).toMatchObject({ error: "invalid_request" });
    expect((captured.body as { categories: string[] }).categories).toContain("crypto");
  });

  it("rejects an over-long name instead of forwarding it to Wikipedia", async () => {
    const { res, captured } = fakeRes();
    await handler(
      fakeReq({ method: "POST", body: { category: "crypto", a: "x".repeat(500), b: "Ethereum" } }),
      res,
    );
    expect(captured.statusCode).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a negative vote count", async () => {
    const { res, captured } = fakeRes();
    await handler(
      fakeReq({
        method: "POST",
        body: { category: "crypto", a: "Bitcoin", b: "Ethereum", crowd: { votesA: -1, votesB: 0 } },
      }),
      res,
    );
    expect(captured.statusCode).toBe(400);
  });

  it("rejects unparseable JSON", async () => {
    const { res, captured } = fakeRes();
    await handler(fakeReq({ method: "POST", body: "{not json" }), res);
    expect(captured.statusCode).toBe(400);
  });

  it("returns an unknown category as a 400, not a 500", async () => {
    const { res, captured } = fakeRes();
    await handler(fakeReq({ method: "POST", body: { category: "curling", a: "a", b: "b" } }), res);
    expect(captured.statusCode).toBe(400);
    expect(captured.body).toMatchObject({ error: "unknown_category" });
  });

  it("sets a short shared cache header", async () => {
    mockWiki({ defaultViews: 1_000_000 });
    const { res, captured } = fakeRes();
    await handler(
      fakeReq({ method: "POST", body: { category: "crypto", a: "Bitcoin", b: "Ethereum" } }),
      res,
    );
    expect(captured.headers["Cache-Control"]).toMatch(/s-maxage=300/);
  });

  it("answers CORS preflight", async () => {
    const { res, captured } = fakeRes();
    await handler(fakeReq({ method: "OPTIONS" }), res);
    expect(captured.statusCode).toBe(204);
  });

  it("rejects GET", async () => {
    const { res, captured } = fakeRes();
    await handler(fakeReq({ method: "GET" }), res);
    expect(captured.statusCode).toBe(405);
  });
});
