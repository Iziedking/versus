/**
 * The Lore Judge: a narrow LLM patch for the one case the deterministic engine
 * genuinely cannot score.
 *
 * When a matchup is `subjective` the Data Judge has no hard stats and falls
 * back to Wikipedia pageviews alone, which measures fame rather than the
 * question being asked. Batman vs Spider-Man becomes a popularity contest.
 * This asks a model to weigh the lore instead, and blends that in.
 *
 * Cost is the binding constraint, so the design is shaped around it:
 *
 *   - It fires ONLY when dataJudge.subjective is true. Every stat-backed
 *     matchup, which is the overwhelming majority, never calls it.
 *   - Cached per matchup pair for 30 days. Lore does not change week to week,
 *     and the pair key is order-independent, so A-vs-B and B-vs-A share one
 *     entry.
 *   - Haiku, tiny max_tokens, structured output. No thinking, no tools, no
 *     retries. A call costs well under a tenth of a cent.
 *   - A shared daily budget counter, checked before spending, failing CLOSED.
 *
 * The LLM never owns the verdict. The deterministic pageviews score sets the
 * baseline, the model can only pull it a bounded distance from there, and any
 * failure at all leaves the deterministic score exactly as it was.
 */
import Anthropic from "@anthropic-ai/sdk";
import { envInt, getCache, getJson, setJson } from "./cache.js";
import { clamp, round1 } from "./num.js";

/**
 * Haiku 4.5, deliberately. The house default is Opus, and model choice is the
 * caller's to make, but "lowest cost possible" was the explicit instruction
 * and this is a one-line taste judgement on fictional characters, not work
 * that needs a frontier model. Override with LORE_MODEL to change it.
 */
const DEFAULT_MODEL = "claude-haiku-4-5";

/** Enough for a score and one short sentence. Nothing else is wanted. */
const MAX_TOKENS = 200;
const REQUEST_TIMEOUT_MS = 8000;

/** Lore is stable. Cache it for a month. */
const LORE_TTL_SECONDS = 30 * 24 * 3600;

/** Structured output. Numeric bounds are clamped in code, not in the schema. */
const LORE_SCHEMA = {
  type: "object",
  properties: {
    scoreA: {
      type: "integer",
      description:
        "Share of the matchup that belongs to A, 0 to 100. 50 means a genuine coin flip.",
    },
    reason: {
      type: "string",
      description: "One sentence, under 25 words, explaining the call.",
    },
  },
  required: ["scoreA", "reason"],
  additionalProperties: false,
} as const;

const SYSTEM_PROMPT = [
  "You settle fictional and subjective matchups for a head-to-head app.",
  "Weigh feats, powers, track record, and how the fight or contest would actually go.",
  "Ignore which one is more famous or has more merchandise. Popularity is measured separately.",
  "A genuine toss-up is 50. Be willing to commit past 50 when the lore is clear.",
  "Your reason is shown to users, so keep it specific and under 25 words.",
].join(" ");

export type LoreReason =
  | "not_subjective"
  | "no_key"
  | "budget_exceeded"
  | "disabled"
  | "fetch_failed"
  /**
   * A contender has no public record at all. The model knows nothing about a
   * private person, so asking would produce a confident fabrication about
   * someone's actual friend.
   */
  | "unknown_contender";

export interface LoreUnavailable {
  available: false;
  reason: LoreReason;
}

export interface LoreAvailable {
  available: true;
  /** The model's raw read of the matchup, 0 to 100 for A. */
  scoreA: number;
  /** One sentence, surfaced in the UI. */
  reason: string;
  model: string;
  cached: boolean;
}

export type Lore = LoreAvailable | LoreUnavailable;

export function loreModel(): string {
  return process.env.LORE_MODEL?.trim() || DEFAULT_MODEL;
}

export function loreEnabled(): boolean {
  if (process.env.LORE_DISABLED === "1") return false;
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

export function loreDailyBudget(): number {
  // min 0 so LORE_DAILY_BUDGET=0 is an honoured kill switch, same as X Pulse.
  return envInt("LORE_DAILY_BUDGET", 200, 0);
}

/** How far the lore judge may pull the deterministic score, in points. */
export function loreMaxShift(): number {
  return envInt("LORE_MAX_SHIFT", 20, 0);
}

/** Order-independent cache key, so A-vs-B and B-vs-A share one paid call. */
export function lorePairKey(a: string, b: string): string {
  const [x, y] = [a.trim().toLowerCase(), b.trim().toLowerCase()].sort();
  return `lore:${x}|${y}`;
}

export function budgetKey(now: Date = new Date()): string {
  return `lb:${now.toISOString().slice(0, 10)}`;
}

/**
 * Reserve one call against today's budget. Increments first and checks after,
 * and fails CLOSED when the counter is unreadable, for the same reason the X
 * Pulse guard does: overspending is worse than losing an optional flourish.
 */
export async function reserveBudget(now: Date = new Date()): Promise<boolean> {
  try {
    return (await getCache().incrEx(budgetKey(now), 86_400)) <= loreDailyBudget();
  } catch (err) {
    console.warn("[lore] budget counter unavailable, declining to spend:", err);
    return false;
  }
}

let client: Anthropic | undefined;
function anthropic(): Anthropic {
  // Reused across warm invocations so the connection is not rebuilt per call.
  client ??= new Anthropic({ timeout: REQUEST_TIMEOUT_MS, maxRetries: 0 });
  return client;
}

/** Test seam. */
export function resetLoreClient(next?: Anthropic): void {
  client = next;
}

interface CachedLore {
  scoreA: number;
  reason: string;
  model: string;
}

/**
 * Ask the model who wins. Returns unavailable on any failure, which leaves the
 * deterministic verdict untouched.
 */
export async function getLore(
  category: string,
  a: string,
  b: string,
): Promise<Lore> {
  if (process.env.LORE_DISABLED === "1") return { available: false, reason: "disabled" };
  if (!process.env.ANTHROPIC_API_KEY) return { available: false, reason: "no_key" };

  const key = lorePairKey(a, b);
  const hit = await getJson<CachedLore>(key);
  if (hit) {
    // The cache key is order-independent, so a hit may have been written with
    // the sides reversed. Flip it back if so.
    const [first] = [a.trim().toLowerCase(), b.trim().toLowerCase()].sort();
    const flipped = first !== a.trim().toLowerCase();
    return {
      available: true,
      scoreA: flipped ? 100 - hit.scoreA : hit.scoreA,
      reason: hit.reason,
      model: hit.model,
      cached: true,
    };
  }

  if (!(await reserveBudget())) {
    console.warn("[lore] daily budget exhausted, serving the deterministic verdict");
    return { available: false, reason: "budget_exceeded" };
  }

  const model = loreModel();
  try {
    const response = await anthropic().messages.create({
      model,
      max_tokens: MAX_TOKENS,
      system: SYSTEM_PROMPT,
      output_config: { format: { type: "json_schema", schema: LORE_SCHEMA } },
      messages: [
        {
          role: "user",
          content: `Category: ${category}. Who wins, ${a} (A) or ${b} (B)?`,
        },
      ],
    });

    const text = response.content.find((block) => block.type === "text");
    if (!text || text.type !== "text") return { available: false, reason: "fetch_failed" };

    const parsed = JSON.parse(text.text) as { scoreA?: unknown; reason?: unknown };
    const scoreA = Number(parsed.scoreA);
    if (!Number.isFinite(scoreA)) return { available: false, reason: "fetch_failed" };

    const result: CachedLore = {
      // The schema cannot express numeric bounds, so clamp here.
      scoreA: clamp(Math.round(scoreA), 0, 100),
      reason: typeof parsed.reason === "string" ? parsed.reason.trim().slice(0, 200) : "",
      model,
    };

    // Store under the sorted key, in sorted orientation.
    const [first] = [a.trim().toLowerCase(), b.trim().toLowerCase()].sort();
    const flipped = first !== a.trim().toLowerCase();
    await setJson(key, { ...result, scoreA: flipped ? 100 - result.scoreA : result.scoreA }, LORE_TTL_SECONDS);

    return { available: true, ...result, cached: false };
  } catch (err) {
    console.warn("[lore] call failed:", err);
    return { available: false, reason: "fetch_failed" };
  }
}

/**
 * Blend the lore read into the deterministic score, bounded.
 *
 * The pageviews score is the baseline and the model may pull it at most
 * `LORE_MAX_SHIFT` points. Even a maximally confident model cannot flip a
 * lopsided popularity result on its own, and a broken or adversarial response
 * has a hard ceiling on the damage it can do.
 */
export function applyLore(deterministicScoreA: number, lore: Lore): number {
  if (!lore.available) return deterministicScoreA;
  const shift = clamp(lore.scoreA - deterministicScoreA, -loreMaxShift(), loreMaxShift());
  return round1(clamp(deterministicScoreA + shift, 0, 100));
}
