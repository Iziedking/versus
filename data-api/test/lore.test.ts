import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryStore, resetCache } from "../lib/cache.js";
import {
  applyLore,
  budgetKey,
  getLore,
  loreEnabled,
  loreModel,
  lorePairKey,
  resetLoreClient,
  reserveBudget,
  type Lore,
} from "../lib/lore.js";

const createMock = vi.fn();

/** A fake Anthropic client exposing only the surface lore.ts uses. */
function fakeClient() {
  return { messages: { create: createMock } } as never;
}

const reply = (body: unknown) => ({
  content: [{ type: "text", text: JSON.stringify(body) }],
});

beforeEach(() => {
  createMock.mockReset();
  resetCache(new MemoryStore());
  resetLoreClient(fakeClient());
  process.env.ANTHROPIC_API_KEY = "test-key";
  delete process.env.LORE_DISABLED;
  delete process.env.LORE_DAILY_BUDGET;
  delete process.env.LORE_MAX_SHIFT;
  delete process.env.LORE_MODEL;
});

afterEach(() => {
  resetCache(undefined);
  resetLoreClient(undefined);
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.LORE_DISABLED;
  delete process.env.LORE_DAILY_BUDGET;
  delete process.env.LORE_MAX_SHIFT;
  delete process.env.LORE_MODEL;
});

describe("configuration", () => {
  it("defaults to Haiku, the cheapest capable model", () => {
    expect(loreModel()).toBe("claude-haiku-4-5");
  });

  it("honours a model override", () => {
    process.env.LORE_MODEL = "claude-opus-4-8";
    expect(loreModel()).toBe("claude-opus-4-8");
  });

  it("is off without an API key", () => {
    delete process.env.ANTHROPIC_API_KEY;
    expect(loreEnabled()).toBe(false);
  });

  it("is off when the kill switch is set, even with a key", () => {
    process.env.LORE_DISABLED = "1";
    expect(loreEnabled()).toBe(false);
  });
});

describe("pair key", () => {
  it("is order-independent, so a rematch costs nothing", () => {
    expect(lorePairKey("Batman", "Spider-Man")).toBe(lorePairKey("Spider-Man", "Batman"));
  });

  it("ignores case and padding", () => {
    expect(lorePairKey("  batman ", "SPIDER-MAN")).toBe(lorePairKey("Batman", "Spider-Man"));
  });

  it("keys the budget counter per UTC day", () => {
    expect(budgetKey(new Date("2026-07-20T23:59:00Z"))).toBe("lb:2026-07-20");
    expect(budgetKey(new Date("2026-07-21T00:01:00Z"))).toBe("lb:2026-07-21");
  });
});

describe("budget guard", () => {
  it("allows calls up to the limit and denies past it", async () => {
    process.env.LORE_DAILY_BUDGET = "2";
    expect(await reserveBudget()).toBe(true);
    expect(await reserveBudget()).toBe(true);
    expect(await reserveBudget()).toBe(false);
  });

  it("honours a budget of zero as a real kill switch", async () => {
    process.env.LORE_DAILY_BUDGET = "0";
    expect(await reserveBudget()).toBe(false);
  });

  it("fails CLOSED when the counter cannot be read", async () => {
    resetCache({
      kind: "memory",
      get: () => Promise.resolve(null),
      setEx: () => Promise.resolve(),
      incrEx: () => Promise.reject(new Error("redis down")),
    });
    expect(await reserveBudget()).toBe(false);
  });
});

describe("getLore", () => {
  it("returns a scored read of the matchup", async () => {
    createMock.mockResolvedValue(reply({ scoreA: 62, reason: "Prep time and gadgets." }));
    const lore = await getLore("movies", "Batman", "Spider-Man");

    expect(lore.available).toBe(true);
    if (!lore.available) return;
    expect(lore.scoreA).toBe(62);
    expect(lore.reason).toBe("Prep time and gadgets.");
    expect(lore.model).toBe("claude-haiku-4-5");
  });

  it("sends a small, structured, thinking-free request", async () => {
    createMock.mockResolvedValue(reply({ scoreA: 50, reason: "Even." }));
    await getLore("movies", "Batman", "Spider-Man");

    const params = createMock.mock.calls[0]![0];
    expect(params.model).toBe("claude-haiku-4-5");
    expect(params.max_tokens).toBeLessThanOrEqual(200);
    expect(params.output_config.format.type).toBe("json_schema");
    // Haiku 4.5 does not support adaptive thinking or the effort parameter.
    expect(params.thinking).toBeUndefined();
    expect(params.output_config.effort).toBeUndefined();
    expect(params.tools).toBeUndefined();
  });

  it("clamps an out-of-range score rather than trusting the model", async () => {
    // The JSON-schema dialect cannot express numeric bounds, so this is the
    // only thing standing between a bad response and a nonsense verdict.
    createMock.mockResolvedValue(reply({ scoreA: 900, reason: "Overconfident." }));
    const lore = await getLore("movies", "Batman", "Spider-Man");
    expect(lore.available && lore.scoreA).toBe(100);
  });

  it("serves a rematch from cache with no second call", async () => {
    createMock.mockResolvedValue(reply({ scoreA: 62, reason: "Prep time." }));
    await getLore("movies", "Batman", "Spider-Man");
    const second = await getLore("movies", "Batman", "Spider-Man");

    expect(createMock).toHaveBeenCalledTimes(1);
    expect(second.available && second.cached).toBe(true);
  });

  it("flips a cached result when the sides are swapped", async () => {
    createMock.mockResolvedValue(reply({ scoreA: 62, reason: "Prep time." }));
    await getLore("movies", "Batman", "Spider-Man");

    const reversed = await getLore("movies", "Spider-Man", "Batman");
    expect(createMock).toHaveBeenCalledTimes(1); // still one paid call
    expect(reversed.available && reversed.scoreA).toBe(38); // 100 - 62
  });

  it("spends nothing without a key", async () => {
    delete process.env.ANTHROPIC_API_KEY;
    expect(await getLore("movies", "Batman", "Spider-Man")).toEqual({
      available: false,
      reason: "no_key",
    });
    expect(createMock).not.toHaveBeenCalled();
  });

  it("spends nothing when disabled", async () => {
    process.env.LORE_DISABLED = "1";
    expect(await getLore("movies", "Batman", "Spider-Man")).toEqual({
      available: false,
      reason: "disabled",
    });
    expect(createMock).not.toHaveBeenCalled();
  });

  it("degrades to budget_exceeded without calling out", async () => {
    process.env.LORE_DAILY_BUDGET = "0";
    expect(await getLore("movies", "Batman", "Spider-Man")).toEqual({
      available: false,
      reason: "budget_exceeded",
    });
    expect(createMock).not.toHaveBeenCalled();
  });

  it("degrades on a network failure rather than throwing", async () => {
    createMock.mockRejectedValue(new Error("ECONNRESET"));
    expect(await getLore("movies", "Batman", "Spider-Man")).toEqual({
      available: false,
      reason: "fetch_failed",
    });
  });

  it("degrades on unparseable output", async () => {
    createMock.mockResolvedValue({ content: [{ type: "text", text: "not json" }] });
    expect(await getLore("movies", "Batman", "Spider-Man")).toEqual({
      available: false,
      reason: "fetch_failed",
    });
  });

  it("degrades when the score is missing", async () => {
    createMock.mockResolvedValue(reply({ reason: "Forgot the number." }));
    expect(await getLore("movies", "Batman", "Spider-Man")).toEqual({
      available: false,
      reason: "fetch_failed",
    });
  });

  it("never throws, whatever comes back", async () => {
    createMock.mockResolvedValue({ content: [] });
    await expect(getLore("movies", "a", "b")).resolves.toMatchObject({ available: false });
  });
});

describe("applyLore clamping", () => {
  const lore = (scoreA: number): Lore => ({
    available: true,
    scoreA,
    reason: "",
    model: "claude-haiku-4-5",
    cached: false,
  });

  it("leaves the deterministic score untouched when lore is unavailable", () => {
    expect(applyLore(43.8, { available: false, reason: "no_key" })).toBe(43.8);
  });

  it("applies a small adjustment in full", () => {
    expect(applyLore(43.8, lore(50))).toBeCloseTo(50, 1);
  });

  it("caps how far the model can pull the deterministic score", () => {
    // Pageviews say 43.8; the model insists on 100. It gets +20 and no more.
    expect(applyLore(43.8, lore(100))).toBeCloseTo(63.8, 1);
  });

  it("caps in the negative direction too", () => {
    expect(applyLore(43.8, lore(0))).toBeCloseTo(23.8, 1);
  });

  it("honours a custom shift cap", () => {
    process.env.LORE_MAX_SHIFT = "5";
    expect(applyLore(43.8, lore(100))).toBeCloseTo(48.8, 1);
    delete process.env.LORE_MAX_SHIFT;
  });

  it("treats a shift cap of zero as fully disabling the influence", () => {
    process.env.LORE_MAX_SHIFT = "0";
    expect(applyLore(43.8, lore(100))).toBe(43.8);
    delete process.env.LORE_MAX_SHIFT;
  });

  it("never produces a score outside 0 to 100", () => {
    process.env.LORE_MAX_SHIFT = "100";
    expect(applyLore(5, lore(0))).toBe(0);
    expect(applyLore(95, lore(100))).toBe(100);
    delete process.env.LORE_MAX_SHIFT;
  });
});
