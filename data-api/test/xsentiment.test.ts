import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryStore, resetCache } from "../lib/cache.js";
import {
  budgetKey,
  buildQuery,
  getXPulse,
  pickQuote,
  reserveBudget,
  scoreSides,
  summarize,
  xPulseEnabled,
} from "../lib/xsentiment.js";

const fetchMock = vi.fn();

/** A search response with the given post texts and engagement. */
function searchResponse(
  posts: { text: string; likes?: number; reposts?: number; author?: string }[],
) {
  return {
    ok: true,
    status: 200,
    json: () =>
      Promise.resolve({
        data: posts.map((p, i) => ({
          id: String(i),
          text: p.text,
          author_id: p.author ? `u${i}` : undefined,
          public_metrics: {
            like_count: p.likes ?? 0,
            retweet_count: p.reposts ?? 0,
            reply_count: 0,
            quote_count: 0,
          },
        })),
        includes: {
          users: posts
            .map((p, i) => (p.author ? { id: `u${i}`, username: p.author } : null))
            .filter(Boolean),
        },
        meta: { result_count: posts.length },
      }),
  } as unknown as Response;
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  resetCache(new MemoryStore());
  process.env.X_BEARER_TOKEN = "test-token";
  delete process.env.X_PULSE_DISABLED;
  delete process.env.X_DAILY_BUDGET;
  delete process.env.CACHE_TTL_HOURS;
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetCache(undefined);
  delete process.env.X_BEARER_TOKEN;
  delete process.env.X_PULSE_DISABLED;
  delete process.env.X_DAILY_BUDGET;
});

describe("buildQuery", () => {
  it("searches the phrase and the hashtag, excluding retweets and replies", () => {
    expect(buildQuery("Lionel Messi")).toBe(
      '("Lionel Messi" OR #LionelMessi) lang:en -is:retweet -is:reply',
    );
  });

  it("an X handle queries the mention operator, not a quoted phrase", () => {
    // "@waleswoosh" as a phrase only matches the literal text; the mention
    // operator matches every post naming the account. This is what makes a
    // KOL matchup measure the right person.
    expect(buildQuery("@waleswoosh")).toBe(
      "(@waleswoosh OR #waleswoosh) lang:en -is:retweet -is:reply",
    );
    expect(buildQuery("@SamuelXeus")).toBe(
      "(@SamuelXeus OR #SamuelXeus) lang:en -is:retweet -is:reply",
    );
  });

  it("an @ inside a longer name is not treated as a handle", () => {
    expect(buildQuery("me @ home")).toContain('"me');
    expect(buildQuery("me @ home")).not.toContain("(@");
  });

  it("strips quotes, which the X query grammar cannot escape", () => {
    // A stray double quote would produce a malformed query that either errors
    // or silently matches the wrong thing.
    expect(buildQuery('Some "Nickname" Guy')).not.toContain('""');
    expect(buildQuery('Some "Nickname" Guy')).toContain('"Some Nickname Guy"');
  });

  it("drops the hashtag when the name has too little to make one", () => {
    expect(buildQuery("X")).toBe('"X" lang:en -is:retweet -is:reply');
  });

  it("stays within the 512 character self-serve limit", () => {
    expect(buildQuery("a".repeat(400)).length).toBeLessThanOrEqual(512);
  });

  it("handles punctuation in a name", () => {
    expect(buildQuery("Robert Downey Jr.")).toContain('"Robert Downey Jr."');
    expect(buildQuery("Robert Downey Jr.")).toContain("#RobertDowneyJr");
  });
});

describe("reserveBudget", () => {
  it("allows calls up to the limit and denies past it", async () => {
    process.env.X_DAILY_BUDGET = "3";
    expect(await reserveBudget()).toBe(true);
    expect(await reserveBudget()).toBe(true);
    expect(await reserveBudget()).toBe(true);
    expect(await reserveBudget()).toBe(false);
  });

  it("keys the counter per UTC day", () => {
    expect(budgetKey(new Date("2026-07-20T23:59:00Z"))).toBe("xb:2026-07-20");
    expect(budgetKey(new Date("2026-07-21T00:01:00Z"))).toBe("xb:2026-07-21");
  });

  it("fails CLOSED when the counter cannot be read", async () => {
    // Overspending real money is worse than losing an optional pillar.
    resetCache({
      kind: "memory",
      get: () => Promise.resolve(null),
      setEx: () => Promise.resolve(),
      incrEx: () => Promise.reject(new Error("redis down")),
    });
    expect(await reserveBudget()).toBe(false);
  });
});

describe("summarize", () => {
  it("weights volume by engagement, not just post count", async () => {
    const res = (await searchResponse([
      { text: "goat", likes: 100, reposts: 50 },
      { text: "meh", likes: 0 },
    ]).json()) as Parameters<typeof summarize>[0];
    // (1 + 100 + 50) + (1 + 0) = 152
    expect(summarize(res).volume).toBe(152);
    expect(summarize(res).posts).toBe(2);
  });

  it("handles an empty result set", async () => {
    const res = (await searchResponse([]).json()) as Parameters<typeof summarize>[0];
    expect(summarize(res)).toMatchObject({ volume: 0, posts: 0, positivity: 0.5, quote: null });
  });

  it("survives posts with no public_metrics", () => {
    const side = summarize({ data: [{ id: "1", text: "brilliant" }] });
    expect(side.volume).toBe(1);
  });
});

describe("pickQuote", () => {
  const users = new Map([["u0", "fan"]]);

  it("prefers the most engaged-with opinionated post", () => {
    const { quote, author } = pickQuote(
      [
        { id: "1", text: "he is absolutely brilliant every week", author_id: "u0", public_metrics: { like_count: 500 } },
        { id: "2", text: "he is quite good I suppose honestly", public_metrics: { like_count: 2 } },
      ],
      users,
    );
    expect(quote).toMatch(/absolutely brilliant/);
    expect(author).toBe("@fan");
  });

  it("rejects posts containing slurs or profanity", () => {
    const { quote } = pickQuote(
      [{ id: "1", text: "this fucking legend is the greatest ever", public_metrics: { like_count: 999 } }],
      users,
    );
    expect(quote).toBeNull();
  });

  it("rejects posts with links", () => {
    const { quote } = pickQuote(
      [{ id: "1", text: "brilliant player https://spam.example.com buy now", public_metrics: {} }],
      users,
    );
    expect(quote).toBeNull();
  });

  it("rejects a pile-on of handles", () => {
    const { quote } = pickQuote(
      [{ id: "1", text: "@a @b @c @d look at this brilliant legend", public_metrics: {} }],
      users,
    );
    expect(quote).toBeNull();
  });

  it("rejects posts that are too short or too long", () => {
    expect(pickQuote([{ id: "1", text: "goat", public_metrics: {} }], users).quote).toBeNull();
    expect(
      pickQuote([{ id: "1", text: `brilliant ${"x".repeat(300)}`, public_metrics: {} }], users).quote,
    ).toBeNull();
  });

  it("rejects bland posts with no opinion in them", () => {
    const { quote } = pickQuote(
      [{ id: "1", text: "the match kicks off at eight tonight in madrid", public_metrics: {} }],
      users,
    );
    expect(quote).toBeNull();
  });

  it("returns a null author when the user was not expanded", () => {
    const { quote, author } = pickQuote(
      [{ id: "1", text: "an absolutely brilliant performance today", public_metrics: {} }],
      new Map(),
    );
    expect(quote).not.toBeNull();
    expect(author).toBeNull();
  });
});

describe("scoreSides", () => {
  const side = (volume: number, positivity: number) => ({
    volume,
    posts: 10,
    positivity,
    quote: null,
    quoteAuthor: null,
  });

  it("splits evenly when both sides are identical", () => {
    expect(scoreSides(side(100, 0.5), side(100, 0.5))).toEqual({ scoreA: 50, scoreB: 50 });
  });

  it("always sums to 100", () => {
    const { scoreA, scoreB } = scoreSides(side(1234, 0.81), side(97, 0.42));
    expect(scoreA + scoreB).toBeCloseTo(100, 1);
  });

  it("lets buzz outweigh positivity, as the weights intend", () => {
    // A loudly discussed but disliked entity still beats a quiet, adored one.
    const { scoreA } = scoreSides(side(10_000, 0.2), side(100, 0.95));
    expect(scoreA).toBeGreaterThan(50);
  });

  it("falls back to an even split when nobody is talking", () => {
    expect(scoreSides(side(0, 0), side(0, 0))).toEqual({ scoreA: 50, scoreB: 50 });
  });
});

describe("getXPulse", () => {
  it("reports no_token when unconfigured", async () => {
    delete process.env.X_BEARER_TOKEN;
    expect(await getXPulse("a", "b")).toEqual({ available: false, reason: "no_token" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports disabled when the kill switch is set", async () => {
    process.env.X_PULSE_DISABLED = "1";
    expect(await getXPulse("a", "b")).toEqual({ available: false, reason: "disabled" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns a scored pulse for both sides", async () => {
    fetchMock
      .mockReturnValueOnce(searchResponse([{ text: "absolutely brilliant", likes: 100 }]))
      .mockReturnValueOnce(searchResponse([{ text: "total garbage", likes: 10 }]));

    const pulse = await getXPulse("Messi", "Ronaldo");
    expect(pulse.available).toBe(true);
    if (!pulse.available) return;
    expect(pulse.scoreA).toBeGreaterThan(pulse.scoreB);
    expect(pulse.a.positivity).toBe(1);
    expect(pulse.b.positivity).toBe(0);
  });

  it("sends the bearer token and the documented parameters", async () => {
    fetchMock.mockReturnValue(searchResponse([{ text: "brilliant" }]));
    await getXPulse("Messi", "Ronaldo");

    const [url, init] = fetchMock.mock.calls[0]!;
    const parsed = new URL(String(url));
    expect(parsed.origin + parsed.pathname).toBe("https://api.x.com/2/tweets/search/recent");
    expect(parsed.searchParams.get("max_results")).toBe("50");
    expect(parsed.searchParams.get("tweet.fields")).toContain("public_metrics");
    expect(parsed.searchParams.get("expansions")).toBe("author_id");
    expect(init.headers.Authorization).toBe("Bearer test-token");
  });

  it("caches per entity so a repeat battle costs nothing", async () => {
    fetchMock.mockReturnValue(searchResponse([{ text: "brilliant" }]));
    await getXPulse("Messi", "Ronaldo");
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const second = await getXPulse("Messi", "Ronaldo");
    expect(fetchMock).toHaveBeenCalledTimes(2); // no new calls
    expect(second.available && second.cached).toBe(true);
  });

  it("reuses a cached entity across different matchups", async () => {
    fetchMock.mockReturnValue(searchResponse([{ text: "brilliant" }]));
    await getXPulse("Messi", "Ronaldo"); // 2 calls
    await getXPulse("Messi", "Pele"); // only Pele is new
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("degrades to budget_exceeded rather than overspending", async () => {
    process.env.X_DAILY_BUDGET = "1";
    fetchMock.mockReturnValue(searchResponse([{ text: "brilliant" }]));

    const pulse = await getXPulse("Messi", "Ronaldo");
    expect(pulse).toEqual({ available: false, reason: "budget_exceeded" });
    // The first side was fetched, the second was never attempted.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("never makes a second call once the budget is gone", async () => {
    process.env.X_DAILY_BUDGET = "0";
    await getXPulse("Messi", "Ronaldo");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("degrades to rate_limited on a 429 without retrying", async () => {
    fetchMock.mockReturnValue(
      Promise.resolve({ ok: false, status: 429 } as unknown as Response),
    );
    expect(await getXPulse("Messi", "Ronaldo")).toEqual({
      available: false,
      reason: "rate_limited",
    });
    // Retrying a 429 would burn budget for nothing; the window is minutes long.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reports a 401 as auth_failed, not a transient failure", async () => {
    // A wrong token will never fix itself, so the UI must not imply it is
    // merely warming up.
    fetchMock.mockReturnValue(Promise.resolve({ ok: false, status: 401 } as unknown as Response));
    expect(await getXPulse("Messi", "Ronaldo")).toEqual({
      available: false,
      reason: "auth_failed",
      detail: "x api 401",
    });
  });

  it("reports a 403 as auth_failed, which usually means the wrong access tier", async () => {
    fetchMock.mockReturnValue(Promise.resolve({ ok: false, status: 403 } as unknown as Response));
    expect(await getXPulse("Messi", "Ronaldo")).toEqual({
      available: false,
      reason: "auth_failed",
      detail: "x api 403",
    });
  });

  it("carries the status in detail so a failure is diagnosable without log access", async () => {
    fetchMock.mockReturnValue(Promise.resolve({ ok: false, status: 400 } as unknown as Response));
    const pulse = await getXPulse("Messi", "Ronaldo");
    expect(pulse).toMatchObject({ reason: "fetch_failed", detail: "x api 400" });
  });

  it("never leaks the token into the detail field", async () => {
    fetchMock.mockReturnValue(Promise.resolve({ ok: false, status: 403 } as unknown as Response));
    const pulse = await getXPulse("Messi", "Ronaldo");
    expect(JSON.stringify(pulse)).not.toContain("test-token");
  });

  it("degrades to fetch_failed on a server error", async () => {
    fetchMock.mockReturnValue(Promise.resolve({ ok: false, status: 503 } as unknown as Response));
    expect(await getXPulse("Messi", "Ronaldo")).toMatchObject({
      available: false,
      reason: "fetch_failed",
      detail: "x api 503",
    });
  });

  it("degrades to fetch_failed on a network error", async () => {
    fetchMock.mockRejectedValue(new Error("ECONNRESET"));
    expect(await getXPulse("Messi", "Ronaldo")).toMatchObject({
      available: false,
      reason: "fetch_failed",
      detail: "ECONNRESET",
    });
  });

  it("never throws, whatever happens", async () => {
    fetchMock.mockImplementation(() => {
      throw new Error("catastrophe");
    });
    await expect(getXPulse("a", "b")).resolves.toMatchObject({ available: false });
  });
});

describe("xPulseEnabled", () => {
  it("is true with a token", () => expect(xPulseEnabled()).toBe(true));

  it("is false without one", () => {
    delete process.env.X_BEARER_TOKEN;
    expect(xPulseEnabled()).toBe(false);
  });

  it("is false when the kill switch is set, even with a token", () => {
    process.env.X_PULSE_DISABLED = "1";
    expect(xPulseEnabled()).toBe(false);
  });
});
