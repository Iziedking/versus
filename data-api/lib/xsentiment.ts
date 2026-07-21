/**
 * X Pulse: the community sentiment pillar.
 *
 * Every call to this API costs money, so the design is shaped by that more
 * than by anything else:
 *
 *   - Per ENTITY caching, not per matchup. Messi appears in many battles, and
 *     his pulse is the same in all of them, so one paid call serves all of
 *     them for the TTL.
 *   - A shared daily budget counter, checked and incremented BEFORE the call
 *     goes out. It fails CLOSED: if the counter cannot be read or written, we
 *     decline to spend rather than guess.
 *   - Every failure degrades to available:false rather than throwing. X Pulse
 *     is a bonus pillar; a missing token, a tripped budget, a rate limit, and
 *     a total outage must all produce a two-pillar verdict, never a dead end.
 *
 * X API v2 contract (verified against the X developer docs 2026-07-20):
 *   GET https://api.x.com/2/tweets/search/recent
 *     query        required, max 512 chars on self-serve access
 *     max_results  10 to 100, default 10
 *     tweet.fields created_at,public_metrics,lang
 *     expansions   author_id  + user.fields=username  for the pull quote
 *   Auth: Authorization: Bearer <token>, OAuth 2.0 App-Only.
 *   Limit: 450 requests / 15 min per app. 429 carries x-rate-limit-reset.
 */
import { envInt, getCache, getJson, setJson } from "./cache.js";
import { aggregate, scoreText } from "./sentiment.js";

const SEARCH_URL = "https://api.x.com/2/tweets/search/recent";
const REQUEST_TIMEOUT_MS = 8000;
const MAX_QUERY_CHARS = 512;

/** Keep this small. It is the single biggest lever on cost. */
const MAX_RESULTS = 50;

export interface XPulseSide {
  /** Posts in the window, weighted by likes and reposts. */
  volume: number;
  /** Raw post count before weighting. */
  posts: number;
  /** Share of non-neutral posts that read positive, 0 to 1. */
  positivity: number;
  /** One short, clean pull quote, or null when nothing suitable was found. */
  quote: string | null;
  /** Handle behind the quote, for attribution. */
  quoteAuthor: string | null;
}

export type XPulseReason =
  | "no_token"
  | "auth_failed"
  | "budget_exceeded"
  | "rate_limited"
  | "fetch_failed"
  | "disabled";

export interface XPulseUnavailable {
  available: false;
  /** Why the pillar is off, so the UI can say something honest. */
  reason: XPulseReason;
  /**
   * Short diagnostic for the operator, such as "x api 403". Present only on
   * failure paths. Never contains the token or any request content, so it is
   * safe to return from a public endpoint.
   */
  detail?: string | undefined;
}

export interface XPulseAvailable {
  available: true;
  scoreA: number;
  scoreB: number;
  a: XPulseSide;
  b: XPulseSide;
  cached: boolean;
}

export type XPulse = XPulseAvailable | XPulseUnavailable;

/** Blend inside the pillar itself: buzz share dominates, positivity adjusts. */
export const BUZZ_WEIGHT = 0.6;
export const POSITIVITY_WEIGHT = 0.4;

export function xPulseEnabled(): boolean {
  if (process.env.X_PULSE_DISABLED === "1") return false;
  return Boolean(process.env.X_BEARER_TOKEN);
}

export function dailyBudget(): number {
  // min 0, so X_DAILY_BUDGET=0 is an honoured kill switch rather than a
  // silent fallback to the default.
  return envInt("X_DAILY_BUDGET", 500, 0);
}

function cacheTtlSeconds(): number {
  return envInt("CACHE_TTL_HOURS", 6) * 3600;
}

/* --------------------------------------------------------------- querying */

/**
 * Build a recent-search query for one entity.
 *
 * Quotes are stripped rather than escaped: the X query grammar has no escape
 * for a double quote inside a quoted phrase, so a name containing one would
 * produce a malformed query that either errors or silently matches the wrong
 * thing. Names are short, so the 512 char cap is a guard, not a constraint.
 */
export function buildQuery(entity: string): string {
  const cleaned = entity.replace(/["\\]/g, " ").replace(/\s+/g, " ").trim();

  // An X handle is its own identity: "@waleswoosh" as a quoted phrase only
  // matches the literal text, while the mention operator matches every post
  // directed at or naming the account. This is what makes a KOL matchup
  // measure the right person instead of anyone sharing the name.
  const handle = /^@([A-Za-z0-9_]{1,15})$/.exec(cleaned)?.[1];
  if (handle != null) {
    return `(@${handle} OR #${handle}) lang:en -is:retweet -is:reply`;
  }

  const hashtag = cleaned.replace(/[^\p{L}\p{N}]/gu, "");

  const phrase = `"${cleaned}"`;
  const terms = hashtag.length >= 2 ? `(${phrase} OR #${hashtag})` : phrase;
  const query = `${terms} lang:en -is:retweet -is:reply`;

  return query.length > MAX_QUERY_CHARS ? `${phrase} lang:en -is:retweet -is:reply` : query;
}

interface XPost {
  id: string;
  text: string;
  author_id?: string;
  public_metrics?: {
    like_count?: number;
    retweet_count?: number;
    reply_count?: number;
    quote_count?: number;
  };
}

interface XSearchResponse {
  data?: XPost[];
  includes?: { users?: { id: string; username?: string }[] };
  meta?: { result_count?: number };
}

class RateLimited extends Error {}

/**
 * 401 and 403 are configuration problems, not transient ones. Retrying or
 * waiting will not fix a wrong token or an access tier that does not include
 * recent search, so they get their own reason and the UI can stop pretending
 * the pillar is merely warming up.
 */
class AuthFailed extends Error {}

async function searchRecent(entity: string): Promise<XSearchResponse> {
  const token = process.env.X_BEARER_TOKEN;
  if (!token) throw new Error("no bearer token");

  const url = new URL(SEARCH_URL);
  url.searchParams.set("query", buildQuery(entity));
  url.searchParams.set("max_results", String(MAX_RESULTS));
  url.searchParams.set("tweet.fields", "created_at,public_metrics,lang");
  url.searchParams.set("expansions", "author_id");
  url.searchParams.set("user.fields", "username");

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  // Do not retry a 429. The reset window is minutes long, far past any
  // sensible request timeout, and retrying just burns budget for nothing.
  if (res.status === 429) throw new RateLimited("x rate limited");
  if (res.status === 401 || res.status === 403) throw new AuthFailed(`x api ${res.status}`);
  if (!res.ok) throw new Error(`x api ${res.status}`);

  return (await res.json()) as XSearchResponse;
}

/* ---------------------------------------------------------- budget guard */

/** UTC day key, so the window is the same everywhere. */
export function budgetKey(now: Date = new Date()): string {
  return `xb:${now.toISOString().slice(0, 10)}`;
}

/**
 * Reserve one API call against today's budget.
 *
 * Increments first and checks after, so concurrent instances cannot both slip
 * through on a stale read. Fails CLOSED: a cache backend that cannot count is
 * treated as no budget, because overspending real money is worse than losing
 * an optional pillar.
 */
export async function reserveBudget(now: Date = new Date()): Promise<boolean> {
  const limit = dailyBudget();
  try {
    const used = await getCache().incrEx(budgetKey(now), 86_400);
    return used <= limit;
  } catch (err) {
    console.warn("[xpulse] budget counter unavailable, declining to spend:", err);
    return false;
  }
}

/* --------------------------------------------------------------- scoring */

/**
 * Words we will not put on screen.
 *
 * Matches a prefix plus any suffix, not a whole word: a trailing \b would let
 * every inflection through, so "fucking" and "shitty" would pass a filter that
 * blocks "fuck" and "shit". The leading \b still prevents matching inside an
 * innocent word, so "grape" and "scunthorpe" are safe.
 */
const BLOCKED_QUOTE =
  /\b(fuck|shit|cunt|bitch|nigg|fag|retard|whore|slut|rape|kys)\w*|\bkill yourself\b/i;

/**
 * Pick a pull quote: short, clean, no links, no pile-on of handles, and
 * carrying some actual sentiment rather than being filler.
 */
export function pickQuote(
  posts: readonly XPost[],
  usersById: ReadonlyMap<string, string>,
): { quote: string | null; author: string | null } {
  const candidates = posts
    .map((p) => ({ post: p, text: p.text.replace(/\s+/g, " ").trim() }))
    .filter(({ text }) => {
      if (text.length < 15 || text.length > 180) return false;
      if (/https?:\/\//.test(text)) return false;
      if ((text.match(/@\w+/g) ?? []).length > 2) return false;
      if (BLOCKED_QUOTE.test(text)) return false;
      return Math.abs(scoreText(text).score) > 0.6;
    })
    .sort((x, y) => {
      // Prefer the most engaged-with, then the most opinionated.
      const engagement = (p: XPost) =>
        (p.public_metrics?.like_count ?? 0) + (p.public_metrics?.retweet_count ?? 0);
      const diff = engagement(y.post) - engagement(x.post);
      return diff !== 0 ? diff : Math.abs(scoreText(y.text).score) - Math.abs(scoreText(x.text).score);
    });

  const best = candidates[0];
  if (!best) return { quote: null, author: null };

  const author = best.post.author_id ? (usersById.get(best.post.author_id) ?? null) : null;
  return { quote: best.text, author: author ? `@${author}` : null };
}

/** Turn a raw search response into one side's pulse. */
export function summarize(response: XSearchResponse): XPulseSide {
  const posts = response.data ?? [];
  const usersById = new Map(
    (response.includes?.users ?? []).map((u) => [u.id, u.username ?? ""] as const),
  );

  // One post is worth one, plus its amplification. A post nobody engaged with
  // still counts, but a post with a thousand likes counts far more.
  const volume = posts.reduce((sum, p) => {
    const m = p.public_metrics;
    return sum + 1 + (m?.like_count ?? 0) + (m?.retweet_count ?? 0) + (m?.quote_count ?? 0);
  }, 0);

  const { positivity } = aggregate(posts.map((p) => p.text));
  const { quote, author } = pickQuote(posts, usersById);

  return { volume, posts: posts.length, positivity, quote, quoteAuthor: author };
}

/** Combine two sides into 0-100 scores. */
export function scoreSides(a: XPulseSide, b: XPulseSide): { scoreA: number; scoreB: number } {
  const totalVolume = a.volume + b.volume;
  const buzzShareA = totalVolume === 0 ? 0.5 : a.volume / totalVolume;

  const totalPositivity = a.positivity + b.positivity;
  const positivityShareA = totalPositivity === 0 ? 0.5 : a.positivity / totalPositivity;

  const scoreA = 100 * (BUZZ_WEIGHT * buzzShareA + POSITIVITY_WEIGHT * positivityShareA);
  return { scoreA: Math.round(scoreA * 10) / 10, scoreB: Math.round((100 - scoreA) * 10) / 10 };
}

/* ---------------------------------------------------------- orchestration */

interface CachedSide extends XPulseSide {
  fetchedAt: string;
}

/**
 * Pulse for one entity, from cache when warm. Returns undefined when the call
 * could not be made or failed, so the caller degrades the whole pillar.
 */
async function sideFor(entity: string): Promise<{ side: XPulseSide; cached: boolean } | undefined> {
  const key = `xs:${entity.trim().toLowerCase()}`;

  const hit = await getJson<CachedSide>(key);
  if (hit) return { side: hit, cached: true };

  if (!(await reserveBudget())) throw new BudgetExceeded();

  const response = await searchRecent(entity);
  const side = summarize(response);
  await setJson(key, { ...side, fetchedAt: new Date().toISOString() }, cacheTtlSeconds());
  return { side, cached: false };
}

class BudgetExceeded extends Error {}

/**
 * Fetch the X Pulse for one matchup.
 *
 * Both sides are fetched sequentially rather than in parallel, so that when
 * the budget runs out mid-matchup the second call is never made.
 */
export async function getXPulse(a: string, b: string): Promise<XPulse> {
  if (process.env.X_PULSE_DISABLED === "1") return { available: false, reason: "disabled" };
  if (!process.env.X_BEARER_TOKEN) return { available: false, reason: "no_token" };

  try {
    const first = await sideFor(a);
    const second = await sideFor(b);
    if (!first || !second) return { available: false, reason: "fetch_failed" };

    const { scoreA, scoreB } = scoreSides(first.side, second.side);
    return {
      available: true,
      scoreA,
      scoreB,
      a: first.side,
      b: second.side,
      cached: first.cached && second.cached,
    };
  } catch (err) {
    if (err instanceof BudgetExceeded) {
      console.warn("[xpulse] daily budget exhausted, serving two pillars");
      return { available: false, reason: "budget_exceeded" };
    }
    if (err instanceof RateLimited) {
      console.warn("[xpulse] rate limited by X");
      return { available: false, reason: "rate_limited" };
    }
    if (err instanceof AuthFailed) {
      console.warn(`[xpulse] ${err.message} — check the token and the app's access tier`);
      return { available: false, reason: "auth_failed", detail: err.message };
    }
    console.warn("[xpulse] fetch failed:", err);
    return {
      available: false,
      reason: "fetch_failed",
      detail: err instanceof Error ? err.message : undefined,
    };
  }
}
