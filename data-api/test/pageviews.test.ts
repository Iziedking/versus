import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryStore, resetCache } from "../lib/cache.js";
import {
  articleTitleFor,
  getPageviews,
  hasExplicitTitle,
  lastFullMonth,
  mapWithConcurrency,
  pageviewOverrides,
  resolveArticle,
} from "../lib/pageviews.js";
import { judge } from "../lib/judge.js";
import { wikiFetchMock, type WikiMockConfig } from "./helpers.js";

const fetchMock = vi.fn();

function mockWiki(config: WikiMockConfig): void {
  fetchMock.mockImplementation(wikiFetchMock(config));
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  resetCache(new MemoryStore());
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetCache(undefined);
});

describe("lastFullMonth", () => {
  it("samples the previous complete month, never the partial current one", () => {
    const w = lastFullMonth(new Date(Date.UTC(2026, 6, 20))); // 20 July 2026
    expect(w.start).toBe("2026060100");
    expect(w.end).toBe("2026063000");
    expect(w.month).toBe("202606");
  });

  it("rolls back across a year boundary", () => {
    const w = lastFullMonth(new Date(Date.UTC(2026, 0, 5))); // 5 Jan 2026
    expect(w.start).toBe("2025120100");
    expect(w.end).toBe("2025123100");
    expect(w.month).toBe("202512");
  });

  it("handles a 28-day February", () => {
    const w = lastFullMonth(new Date(Date.UTC(2026, 2, 3))); // 3 Mar 2026
    expect(w.end).toBe("2026022800");
  });
});

describe("articleTitleFor", () => {
  it("slugs an ordinary name", () => {
    expect(articleTitleFor("Lionel Messi")).toBe("Lionel_Messi");
  });

  it("corrects the disambiguation traps confirmed against the live API", () => {
    // Each naive slug is a real, canonical page about something else, so
    // redirect resolution cannot save us here.
    expect(articleTitleFor("Drake")).toBe("Drake_(musician)");
    expect(articleTitleFor("Solana")).toBe("Solana_(blockchain_platform)");
    expect(articleTitleFor("TRON")).toBe("Tron_(cryptocurrency)");
  });

  it("corrects accented names", () => {
    expect(articleTitleFor("Pele")).toBe("Pelé");
    expect(articleTitleFor("Beyonce")).toBe("Beyoncé");
    expect(articleTitleFor("Kylian Mbappe")).toBe("Kylian_Mbappé");
  });

  it("points BNB at Binance, where Wikipedia keeps the token", () => {
    expect(articleTitleFor("BNB")).toBe("Binance");
  });

  it("knows which names carry a verified title", () => {
    expect(hasExplicitTitle("Drake")).toBe(true);
    expect(hasExplicitTitle("Lionel Messi")).toBe(false);
  });
});

describe("resolveArticle", () => {
  it("follows a redirect to the canonical title", async () => {
    // The bug this exists to prevent: the redirect page has its own, tiny
    // view count, and returns 200 while being off by a factor of a thousand.
    mockWiki({ canonical: { "Timothee Chalamet": "Timothée_Chalamet" } });
    expect(await resolveArticle("Timothee Chalamet")).toBe("Timothée_Chalamet");
  });

  it("short-circuits the network for an explicitly mapped name", async () => {
    mockWiki({});
    expect(await resolveArticle("Drake")).toBe("Drake_(musician)");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("falls back to search when the name is not an article", async () => {
    mockWiki({ missing: ["that spiderman actor"], search: { "that spiderman actor": "Tom_Holland" } });
    expect(await resolveArticle("that spiderman actor")).toBe("Tom_Holland");
  });

  it("caches a resolution so the second call needs no network", async () => {
    mockWiki({ canonical: { Bitcoin: "Bitcoin" } });
    await resolveArticle("Bitcoin");
    const callsAfterFirst = fetchMock.mock.calls.length;
    await resolveArticle("Bitcoin");
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirst);
  });

  it("caches a negative result so a typo does not re-query forever", async () => {
    mockWiki({ missing: ["asdkjhasd"] });
    expect(await resolveArticle("asdkjhasd")).toBeUndefined();
    const callsAfterFirst = fetchMock.mock.calls.length;
    expect(await resolveArticle("asdkjhasd")).toBeUndefined();
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirst);
  });

  it("skips search when told not to", async () => {
    mockWiki({ missing: ["whoever"], search: { whoever: "Someone" } });
    expect(await resolveArticle("whoever", { allowSearch: false })).toBeUndefined();
  });
});

describe("getPageviews", () => {
  it("converts raw views into the thousands unit the judge expects", async () => {
    mockWiki({ views: { Lionel_Messi: 4_032_748 } });
    const r = await getPageviews("Lionel Messi");
    expect(r).toMatchObject({
      article: "Lionel_Messi",
      views: 4_032_748,
      viewsThousands: 4032.748,
      cached: false,
    });
  });

  it("reads views from the canonical article, not the redirect", async () => {
    mockWiki({
      canonical: { "Timothee Chalamet": "Timothée_Chalamet" },
      views: { "Timothée_Chalamet": 790_264, Timothee_Chalamet: 796 },
    });
    const r = await getPageviews("Timothee Chalamet");
    expect(r?.article).toBe("Timothée_Chalamet");
    expect(r?.views).toBe(790_264);
  });

  it("serves the second call from cache without another network hit", async () => {
    mockWiki({ views: { Bitcoin: 1000 } });
    const first = await getPageviews("Bitcoin");
    const callsAfterFirst = fetchMock.mock.calls.length;
    const second = await getPageviews("Bitcoin");

    expect(first?.cached).toBe(false);
    expect(second?.cached).toBe(true);
    expect(second?.views).toBe(1000);
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirst);
  });

  it("caches case-insensitively", async () => {
    mockWiki({ views: { Bitcoin: 500 } });
    await getPageviews("Bitcoin");
    const again = await getPageviews("  bitcoin  ");
    expect(again?.cached).toBe(true);
  });

  it("returns undefined when nothing resolves, rather than throwing", async () => {
    mockWiki({ missing: ["asdkjhasdkjh"] });
    await expect(getPageviews("asdkjhasdkjh")).resolves.toBeUndefined();
  });

  it("returns undefined when the article resolves but has no view data", async () => {
    mockWiki({ canonical: { Obscure: "Obscure" } }); // no views entry -> 404
    await expect(getPageviews("Obscure")).resolves.toBeUndefined();
  });

  it("survives a network error without throwing", async () => {
    fetchMock.mockRejectedValue(new Error("ECONNRESET"));
    await expect(getPageviews("Bitcoin")).resolves.toBeUndefined();
  });

  it("sends a descriptive User-Agent, which Wikimedia requires", async () => {
    mockWiki({ views: { Bitcoin: 1 } });
    await getPageviews("Bitcoin");
    const init = fetchMock.mock.calls[0]![1];
    expect(init.headers["User-Agent"]).toMatch(/VERSUS-DataAPI/);
  });
});

describe("throttling resilience", () => {
  const throttled = () =>
    Promise.resolve({ ok: false, status: 429, headers: { get: () => null } } as unknown as Response);
  const serverError = () =>
    Promise.resolve({ ok: false, status: 503, headers: { get: () => null } } as unknown as Response);
  const viewsOk = (n: number) =>
    Promise.resolve({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: () => Promise.resolve({ items: [{ views: n }] }),
    } as unknown as Response);
  const notFound = () =>
    Promise.resolve({ ok: false, status: 404, headers: { get: () => null } } as unknown as Response);

  it("retries past a 429 and succeeds", async () => {
    // "Drake" has an explicit title, so this is purely the pageviews call.
    fetchMock.mockReturnValueOnce(throttled()).mockReturnValueOnce(viewsOk(1234));
    const r = await getPageviews("Drake");
    expect(r?.views).toBe(1234);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("retries past a 5xx and succeeds", async () => {
    fetchMock.mockReturnValueOnce(serverError()).mockReturnValueOnce(viewsOk(99));
    expect((await getPageviews("Drake"))?.views).toBe(99);
  });

  it("gives up after three attempts rather than hanging", async () => {
    fetchMock.mockReturnValue(throttled());
    await expect(getPageviews("Drake")).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("does not retry a 404, which will never improve", async () => {
    fetchMock.mockReturnValue(notFound());
    await getPageviews("Drake");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("mapWithConcurrency", () => {
  it("never exceeds the cap and preserves input order", async () => {
    let active = 0;
    let peak = 0;
    const items = Array.from({ length: 12 }, (_, i) => i);

    const out = await mapWithConcurrency(items, 4, async (i) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return i * 2;
    });

    expect(peak).toBeLessThanOrEqual(4);
    expect(out).toEqual(items.map((i) => i * 2));
  });

  it("handles an empty list", async () => {
    expect(await mapWithConcurrency([], 4, async (x) => x)).toEqual([]);
  });
});

describe("pageviewOverrides feeding the judge", () => {
  it("replaces both seeded values and moves the verdict", async () => {
    // Live June 2026: Messi 4,032,748 and Ronaldo 3,666,489. The seed had
    // Ronaldo ahead on views, so live data should widen Messi's lead.
    mockWiki({ views: { Lionel_Messi: 4_032_748, Cristiano_Ronaldo: 3_666_489 } });

    const { overrides, resolved } = await pageviewOverrides([
      "Lionel Messi",
      "Cristiano Ronaldo",
    ]);

    expect(resolved["Lionel Messi"]?.views).toBe(4_032_748);
    expect(overrides["Lionel Messi"]?.wiki_views_monthly).toBeCloseTo(4032.748, 3);

    const seeded = judge("football", "Lionel Messi", "Cristiano Ronaldo");
    const live = judge("football", "Lionel Messi", "Cristiano Ronaldo", overrides);

    expect(seeded.scoreA).toBe(52.9);
    expect(live.scoreA).toBeGreaterThan(seeded.scoreA);
    expect(live.winner).toBe("Lionel Messi");
  });

  it("omits an entity it could not resolve so the seed value survives", async () => {
    mockWiki({ views: { Lionel_Messi: 4_032_748 }, missing: ["Cristiano Ronaldo"] });

    const { overrides } = await pageviewOverrides(["Lionel Messi", "Cristiano Ronaldo"]);
    expect(overrides["Lionel Messi"]).toBeDefined();
    expect(overrides["Cristiano Ronaldo"]).toBeUndefined();

    // The verdict still computes, with Ronaldo on his seeded 1850.
    const v = judge("football", "Lionel Messi", "Cristiano Ronaldo", overrides);
    expect(v.breakdown.at(-1)).toMatchObject({ b: 1850 });
  });
});
