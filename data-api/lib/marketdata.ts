/**
 * Live crypto market caps, so the heaviest metric in the engine is not a
 * hardcoded number slowly going stale.
 *
 * market_cap_usd carries 0.45 weight in the crypto category, more than any
 * other single metric anywhere in the judge. Seeded values were accurate the
 * day they were captured and drift from that moment on: at the time this was
 * written the seed was within about 2% for most coins but already 7% off for
 * Dogecoin. A verdict that claims to be data-driven should not be quoting a
 * number from weeks ago.
 *
 * CoinGecko's free tier needs no key. It rate-limits aggressively, so:
 *
 *   - ONE request fetches every mapped coin at once, not one per contender.
 *   - The whole map is cached together, so any crypto battle inside the TTL
 *     costs nothing and two coins never cost two calls.
 *   - Failure degrades to the seeded value rather than to a hole, exactly as
 *     the pageviews backbone does.
 */
import { envInt, getJson, setJson } from "./cache.js";

const PRICE_URL = "https://api.coingecko.com/api/v3/simple/price";
const REQUEST_TIMEOUT_MS = 6000;
const MAX_ATTEMPTS = 3;
const RETRY_BASE_MS = 400;

/**
 * Seed roster name to CoinGecko id. Four of the seven differ from the display
 * name, and guessing them would silently produce no data rather than an error,
 * so every mapping is explicit and was verified live on 2026-07-20.
 */
const COINGECKO_IDS: Readonly<Record<string, string>> = {
  Bitcoin: "bitcoin",
  Ethereum: "ethereum",
  BNB: "binancecoin", // not "bnb"
  XRP: "ripple", // not "xrp"
  Solana: "solana",
  TRON: "tron",
  Dogecoin: "dogecoin",
};

const ALL_IDS = Object.values(COINGECKO_IDS);

/** Market caps move, but not fast enough to matter inside an hour. */
function ttlSeconds(): number {
  return envInt("MARKET_TTL_HOURS", 1) * 3600;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** CoinGecko id to market cap in USD. */
export type MarketCaps = Record<string, number>;

interface CachedCaps {
  caps: MarketCaps;
  fetchedAt: string;
}

const CACHE_KEY = "mc:coingecko";

/**
 * Fetch every mapped coin in a single request. Returns undefined on failure,
 * which leaves the seeded values in place.
 */
async function fetchCaps(): Promise<MarketCaps | undefined> {
  const url = new URL(PRICE_URL);
  url.searchParams.set("ids", ALL_IDS.join(","));
  url.searchParams.set("vs_currencies", "usd");
  url.searchParams.set("include_market_cap", "true");

  let lastError: unknown;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (attempt > 0) await sleep(RETRY_BASE_MS * 2 ** (attempt - 1));

    try {
      const res = await fetch(url, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      // The free tier answers a burst with 429. Backing off is worth it here
      // because one success serves every crypto battle for the whole TTL.
      if (res.status === 429 || res.status >= 500) {
        lastError = new Error(`coingecko ${res.status}`);
        continue;
      }
      if (!res.ok) return undefined;

      const data = (await res.json()) as Record<string, { usd_market_cap?: unknown }>;
      const caps: MarketCaps = {};
      for (const [id, entry] of Object.entries(data)) {
        const cap = Number(entry?.usd_market_cap);
        if (Number.isFinite(cap) && cap > 0) caps[id] = cap;
      }
      return Object.keys(caps).length > 0 ? caps : undefined;
    } catch (err) {
      lastError = err;
    }
  }

  console.warn("[marketdata] fetch failed, falling back to seeded caps:", lastError);
  return undefined;
}

/** All market caps, from cache when warm. */
export async function getMarketCaps(): Promise<MarketCaps | undefined> {
  const hit = await getJson<CachedCaps>(CACHE_KEY);
  if (hit) return hit.caps;

  const caps = await fetchCaps();
  if (!caps) return undefined;

  await setJson(CACHE_KEY, { caps, fetchedAt: new Date().toISOString() }, ttlSeconds());
  return caps;
}

/** True when this name is a seeded coin we can price live. */
export function isPriceable(name: string): boolean {
  return COINGECKO_IDS[name.trim()] !== undefined;
}

/**
 * Build a judge Overrides map of live market caps for the given contenders.
 * A name we cannot price is simply absent, so the judge keeps its seed value.
 */
export async function marketCapOverrides(
  names: readonly string[],
): Promise<Record<string, Record<string, number>>> {
  const wanted = names.filter(isPriceable);
  if (wanted.length === 0) return {};

  const caps = await getMarketCaps();
  if (!caps) return {};

  const overrides: Record<string, Record<string, number>> = {};
  for (const name of wanted) {
    const id = COINGECKO_IDS[name.trim()]!;
    const cap = caps[id];
    if (cap !== undefined) overrides[name] = { market_cap_usd: cap };
  }
  return overrides;
}
