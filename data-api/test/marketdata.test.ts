import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryStore, resetCache } from "../lib/cache.js";
import { getMarketCaps, isPriceable, marketCapOverrides } from "../lib/marketdata.js";

const fetchMock = vi.fn();

const LIVE = {
  bitcoin: { usd_market_cap: 1_312_103_649_798.8 },
  ethereum: { usd_market_cap: 229_228_647_835.6 },
  binancecoin: { usd_market_cap: 76_331_561_971.4 },
  ripple: { usd_market_cap: 69_436_797_478.9 },
  solana: { usd_market_cap: 45_227_549_702.4 },
  tron: { usd_market_cap: 30_933_028_194.9 },
  dogecoin: { usd_market_cap: 11_359_703_179.8 },
};

const ok = (body: unknown) =>
  Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as Response);
const status = (code: number) =>
  Promise.resolve({ ok: false, status: code } as unknown as Response);

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  resetCache(new MemoryStore());
  delete process.env.MARKET_TTL_HOURS;
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetCache(undefined);
});

describe("isPriceable", () => {
  it("knows the seeded coins", () => {
    expect(isPriceable("Bitcoin")).toBe(true);
    expect(isPriceable("Dogecoin")).toBe(true);
  });

  it("rejects anything not on the roster", () => {
    expect(isPriceable("Cardano")).toBe(false);
    expect(isPriceable("Lionel Messi")).toBe(false);
  });
});

describe("getMarketCaps", () => {
  it("fetches every coin in a single request", async () => {
    fetchMock.mockReturnValue(ok(LIVE));
    const caps = await getMarketCaps();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(caps?.bitcoin).toBeCloseTo(1_312_103_649_798.8, 0);

    const url = new URL(String(fetchMock.mock.calls[0]![0]));
    const ids = (url.searchParams.get("ids") ?? "").split(",");
    // One request for all seven, not one per contender. This is the whole
    // reason the free tier's rate limit is survivable.
    expect(ids).toHaveLength(7);
    expect(ids).toContain("binancecoin");
    expect(url.searchParams.get("include_market_cap")).toBe("true");
  });

  it("serves the second call from cache", async () => {
    fetchMock.mockReturnValue(ok(LIVE));
    await getMarketCaps();
    await getMarketCaps();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries past a 429, which the free tier hands out readily", async () => {
    fetchMock.mockReturnValueOnce(status(429)).mockReturnValueOnce(ok(LIVE));
    expect((await getMarketCaps())?.bitcoin).toBeGreaterThan(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("gives up after three attempts rather than hanging", async () => {
    fetchMock.mockReturnValue(status(429));
    expect(await getMarketCaps()).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("does not retry a 4xx that will not improve", async () => {
    fetchMock.mockReturnValue(status(400));
    expect(await getMarketCaps()).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("survives a network error", async () => {
    fetchMock.mockRejectedValue(new Error("ECONNRESET"));
    expect(await getMarketCaps()).toBeUndefined();
  });

  it("drops a coin whose cap is missing or nonsense rather than scoring a zero", async () => {
    fetchMock.mockReturnValue(
      ok({ bitcoin: { usd_market_cap: 1000 }, ethereum: { usd_market_cap: null } }),
    );
    const caps = await getMarketCaps();
    expect(caps?.bitcoin).toBe(1000);
    expect(caps?.ethereum).toBeUndefined();
  });
});

describe("marketCapOverrides", () => {
  it("maps display names onto CoinGecko ids", async () => {
    fetchMock.mockReturnValue(ok(LIVE));
    const overrides = await marketCapOverrides(["BNB", "XRP"]);
    // Both ids differ from the display name; guessing them would silently
    // return nothing rather than erroring.
    expect(overrides["BNB"]?.market_cap_usd).toBeCloseTo(76_331_561_971.4, 0);
    expect(overrides["XRP"]?.market_cap_usd).toBeCloseTo(69_436_797_478.9, 0);
  });

  it("spends nothing when neither contender is priceable", async () => {
    expect(await marketCapOverrides(["Lionel Messi", "Pele"])).toEqual({});
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns nothing on failure so the seeded value survives", async () => {
    fetchMock.mockRejectedValue(new Error("down"));
    expect(await marketCapOverrides(["Bitcoin", "Ethereum"])).toEqual({});
  });

  it("moves the verdict away from the seeded numbers", async () => {
    const { judge } = await import("../lib/judge.js");
    fetchMock.mockReturnValue(ok(LIVE));

    const seeded = judge("crypto", "Solana", "Dogecoin");
    const live = judge("crypto", "Solana", "Dogecoin", await marketCapOverrides(["Solana", "Dogecoin"]));

    // Dogecoin's seed was the most stale of the seven, so live data should
    // measurably shift this matchup.
    expect(seeded.scoreA).toBe(59.3);
    expect(live.scoreA).not.toBe(seeded.scoreA);
    expect(live.scoreA + live.scoreB).toBeCloseTo(100, 1);
  });
});
