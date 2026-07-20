/**
 * Wikimedia Pageviews client: the universal relevance backbone.
 *
 * Free, no key, but slow enough and rate-limited enough to be worth caching
 * hard. Wikimedia asks for a descriptive User-Agent and will throttle or block
 * anonymous traffic, so every request identifies the app.
 *
 * Title resolution is the whole game here. Two distinct traps, both of which
 * return a perfectly valid HTTP 200 while being badly wrong:
 *
 *   1. REDIRECTS ARE COUNTED SEPARATELY. The pageviews API reports hits on the
 *      redirect page itself, not the article it points at. "Timothee_Chalamet"
 *      returns 796 views; the canonical "Timothée_Chalamet" returns 790,264.
 *      A thousandfold undercount that never 404s, so no error path catches it.
 *      Every name is therefore resolved to its canonical title FIRST.
 *
 *   2. DISAMBIGUATION PAGES ARE CANONICAL. Resolving redirects does not save
 *      you from "Drake", which is genuinely the canonical title of a page
 *      about ducks and disambiguation drawing ~9k views, while Drake the
 *      musician draws ~271k. Canonicalisation cannot detect this, so seeded
 *      entities carry an explicit verified title in ARTICLE_TITLES.
 *
 * Units: the judge's wiki_views_monthly metric is in THOUSANDS per month, so
 * raw view counts are divided by 1000 before they reach the scorecard.
 */
import { envInt, getJson, setJson } from "./cache.js";

const USER_AGENT = "VERSUS-DataAPI/0.1 (Higgsfield App Contest; contact iziedking17@gmail.com)";
const PAGEVIEWS_HOST = "https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article";
const WIKI_API = "https://en.wikipedia.org/w/api.php";
const REQUEST_TIMEOUT_MS = 6000;
const MAX_ATTEMPTS = 3;
const RETRY_BASE_MS = 250;

/** Article titles change far less often than view counts. */
const TITLE_TTL_SECONDS = 7 * 24 * 3600;

/**
 * Seeded entities whose canonical Wikipedia title is not what you would guess,
 * or where the obvious title is a disambiguation page. Every entry was
 * confirmed against the live API on 2026-07-20; the comments record what the
 * naive slug actually hit.
 *
 * Accented names are listed even though redirect resolution would also fix
 * them, because a known-correct title skips a network round trip.
 */
const ARTICLE_TITLES: Readonly<Record<string, string>> = {
  // Accents.
  "Kylian Mbappe": "Kylian_Mbappé",
  Pele: "Pelé",
  Beyonce: "Beyoncé",

  // Disambiguation traps. Canonicalisation cannot fix these.
  Drake: "Drake_(musician)", // "Drake" -> disambiguation, ~9k vs ~271k
  Solana: "Solana_(blockchain_platform)", // ~1k vs ~13k
  TRON: "Tron_(cryptocurrency)", // "TRON" -> Tron (disambiguation), ~411

  // Wikipedia has no standalone BNB token article; it redirects
  // "Binance Coin" to Binance#BNB, so the exchange page is the canonical home.
  BNB: "Binance",

  // "XRP" itself redirects here.
  XRP: "XRP_Ledger",
};

export interface PageviewsResult {
  /** The canonical Wikipedia article the name resolved to. */
  article: string;
  /** Raw views for the window. */
  views: number;
  /** Views in thousands, the unit the judge's metric expects. */
  viewsThousands: number;
  /** The month sampled, as YYYYMM. */
  month: string;
  cached: boolean;
}

function ttlSeconds(): number {
  return envInt("PAGEVIEWS_TTL_HOURS", 24) * 3600;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Fetch with backoff on throttling and transient server errors.
 *
 * Wikimedia throttles anonymous bursts, and a burst is exactly what a batch
 * of entity lookups produces. Without this, one 429 cascades: the offending
 * request fails, and so does every later one until the cooldown passes.
 * 4xx other than 429 are not retried, since they will not improve.
 */
async function wikiFetch(url: string | URL): Promise<Response> {
  let lastError: unknown;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (attempt > 0) await sleep(RETRY_BASE_MS * 2 ** (attempt - 1));

    try {
      const res = await fetch(url, {
        headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (res.status === 429 || res.status >= 500) {
        const retryAfter = Number(res.headers?.get?.("Retry-After") ?? "");
        if (Number.isFinite(retryAfter) && retryAfter > 0) {
          await sleep(Math.min(retryAfter * 1000, 2000));
        }
        lastError = new Error(`wikimedia ${res.status}`);
        continue;
      }

      return res;
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError instanceof Error ? lastError : new Error("wikimedia request failed");
}

/**
 * Map with a concurrency cap. A battle only ever needs two lookups, but the
 * live smoke test walks the whole roster, and an unbounded Promise.all over
 * 29 names is precisely the burst that gets the IP throttled.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;

  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]!);
    }
  });

  await Promise.all(workers);
  return results;
}

/**
 * The last COMPLETE calendar month. The current month is always partial, so
 * sampling it would penalise whoever is measured earliest in the month.
 */
export function lastFullMonth(now: Date = new Date()): { start: string; end: string; month: string } {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth(); // 0-indexed; this is the current month
  const first = new Date(Date.UTC(year, month - 1, 1));
  const last = new Date(Date.UTC(year, month, 0)); // day 0 = last day of prior month

  const stamp = (d: Date): string =>
    `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}00`;

  return {
    start: stamp(first),
    end: stamp(last),
    month: `${first.getUTCFullYear()}${String(first.getUTCMonth() + 1).padStart(2, "0")}`,
  };
}

/** The explicit verified title for a seeded name, if there is one. */
export function articleTitleFor(name: string): string {
  return ARTICLE_TITLES[name.trim()] ?? name.trim().replace(/\s+/g, "_");
}

export function hasExplicitTitle(name: string): boolean {
  return ARTICLE_TITLES[name.trim()] !== undefined;
}

/**
 * Follow normalization and redirects to the canonical article title. This is
 * what turns "Timothee Chalamet" into "Timothée Chalamet" before the view
 * count is read off the wrong page.
 */
export async function resolveCanonicalTitle(name: string): Promise<string | undefined> {
  const url = new URL(WIKI_API);
  url.searchParams.set("action", "query");
  url.searchParams.set("format", "json");
  url.searchParams.set("redirects", "1");
  url.searchParams.set("titles", name);
  url.searchParams.set("origin", "*");

  try {
    const res = await wikiFetch(url);
    if (!res.ok) return undefined;
    const data = (await res.json()) as {
      query?: { pages?: Record<string, { title?: string; missing?: string }> };
    };
    const page = Object.values(data.query?.pages ?? {})[0];
    if (!page || page.missing !== undefined || !page.title) return undefined;
    return page.title.replace(/\s+/g, "_");
  } catch (err) {
    console.warn(`[pageviews] canonical lookup failed for "${name}":`, err);
    return undefined;
  }
}

/**
 * Resolve an arbitrary typed name via Wikipedia search. Last resort, for names
 * that are not an article title at all ("that spiderman actor").
 */
export async function searchArticle(query: string): Promise<string | undefined> {
  const url = new URL(WIKI_API);
  url.searchParams.set("action", "query");
  url.searchParams.set("format", "json");
  url.searchParams.set("list", "search");
  url.searchParams.set("srsearch", query);
  url.searchParams.set("srlimit", "1");
  url.searchParams.set("srnamespace", "0");
  url.searchParams.set("origin", "*");

  try {
    const res = await wikiFetch(url);
    if (!res.ok) return undefined;
    const data = (await res.json()) as { query?: { search?: { title?: string }[] } };
    const title = data.query?.search?.[0]?.title;
    return title ? title.replace(/\s+/g, "_") : undefined;
  } catch (err) {
    console.warn(`[pageviews] search failed for "${query}":`, err);
    return undefined;
  }
}

/**
 * Name to canonical article, cached. Explicit verified titles short-circuit
 * the network entirely. A name that resolves to nothing is cached as a
 * negative result so a typo does not re-query on every retry.
 */
export async function resolveArticle(
  name: string,
  { allowSearch = true }: { allowSearch?: boolean } = {},
): Promise<string | undefined> {
  const explicit = ARTICLE_TITLES[name.trim()];
  if (explicit) return explicit;

  const key = `wt:${name.trim().toLowerCase()}`;
  const cached = await getJson<string | null>(key);
  if (cached !== undefined) return cached ?? undefined;

  let title = await resolveCanonicalTitle(name);
  if (!title && allowSearch) title = await searchArticle(name);

  await setJson(key, title ?? null, TITLE_TTL_SECONDS);
  return title;
}

async function fetchViews(article: string, start: string, end: string): Promise<number | undefined> {
  const url = `${PAGEVIEWS_HOST}/en.wikipedia/all-access/all-agents/${encodeURIComponent(article)}/monthly/${start}/${end}`;
  try {
    const res = await wikiFetch(url);
    // 404 just means the article has no data for that window. Not an error.
    if (!res.ok) return undefined;
    const data = (await res.json()) as { items?: { views?: number }[] };
    const views = data.items?.[0]?.views;
    return typeof views === "number" ? views : undefined;
  } catch (err) {
    console.warn(`[pageviews] fetch failed for "${article}":`, err);
    return undefined;
  }
}

/**
 * Monthly pageviews for one entity. Returns undefined when the entity cannot
 * be resolved or has no data, so a verdict can proceed on the seed value.
 *
 * @param allowSearch fall back to Wikipedia search for unseeded names.
 */
export async function getPageviews(
  name: string,
  { allowSearch = true, now = new Date() }: { allowSearch?: boolean; now?: Date } = {},
): Promise<PageviewsResult | undefined> {
  const { start, end, month } = lastFullMonth(now);
  const cacheKey = `pv:${month}:${name.trim().toLowerCase()}`;

  const hit = await getJson<PageviewsResult>(cacheKey);
  if (hit) return { ...hit, cached: true };

  const article = await resolveArticle(name, { allowSearch });
  if (!article) return undefined;

  const views = await fetchViews(article, start, end);
  if (views === undefined) return undefined;

  const result: PageviewsResult = {
    article,
    views,
    viewsThousands: views / 1000,
    month,
    cached: false,
  };
  await setJson(cacheKey, result, ttlSeconds());
  return result;
}

/**
 * Build a judge Overrides map from live pageviews for two entities.
 * An entity that cannot be resolved is simply absent, so the judge keeps its
 * seeded value rather than scoring against a hole.
 */
export async function pageviewOverrides(
  names: readonly string[],
  opts: { allowSearch?: boolean; now?: Date } = {},
): Promise<{
  overrides: Record<string, Record<string, number>>;
  resolved: Record<string, PageviewsResult>;
}> {
  const results = await mapWithConcurrency(
    names,
    4,
    async (name) => [name, await getPageviews(name, opts)] as const,
  );

  const overrides: Record<string, Record<string, number>> = {};
  const resolved: Record<string, PageviewsResult> = {};

  for (const [name, result] of results) {
    if (!result) continue;
    overrides[name] = { wiki_views_monthly: result.viewsThousands };
    resolved[name] = result;
  }

  return { overrides, resolved };
}
