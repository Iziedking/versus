/**
 * The Data Judge: a weighted, head-to-head scorecard over real metrics.
 *
 * Ported from reference/versus_judge.py. The reference implementation is the
 * spec, and test/judge.test.ts pins every verdict it produces. Four behaviours
 * are load-bearing and must not drift:
 *
 *   1. Only metrics present as finite numbers on BOTH entities are scored.
 *      A metric one side is missing is dropped, and the remaining weights
 *      renormalize over what is left.
 *   2. Equal values, including both-zero, split the metric evenly rather than
 *      handing it to one side. Two players on zero Ballon d'Ors is a draw on
 *      that metric, not a win for whoever is listed first.
 *   3. A matchup whose only usable metric is the pageviews backbone is
 *      subjective: there are no hard stats, so the app defers to the crowd
 *      vote and the lore judge.
 *   4. Confidence is banded off the ROUNDED margin, and the margin itself is
 *      computed from unrounded scores. Rounding once, at the end.
 */
import {
  BACKBONE_METRIC,
  WEIGHTS,
  findEntity,
  type Category,
  type Entity,
} from "./dataset.js";
import { round1 } from "./num.js";

export interface BreakdownRow {
  metric: string;
  /** Raw stat value for side A, after any live override. */
  a: number;
  b: number;
  /** Points this metric contributed, out of 100 across both sides. */
  aPts: number;
  bPts: number;
}

export type Confidence = "toss-up" | "lean" | "clear" | "blowout";

export interface Verdict {
  category: Category;
  a: string;
  b: string;
  scoreA: number;
  scoreB: number;
  winner: string;
  margin: number;
  confidence: Confidence;
  /** True when no hard stat separates the two, so the crowd decides. */
  subjective: boolean;
  breakdown: BreakdownRow[];
}

export class UnknownEntityError extends Error {
  constructor(
    readonly category: Category,
    readonly entityName: string,
  ) {
    super(`unknown entity in ${category}: ${entityName}`);
    this.name = "UnknownEntityError";
  }
}

/**
 * Live metric overrides, keyed by entity name then metric. Used by the
 * pageviews backbone to replace seeded wiki_views_monthly with a fresh
 * number. Values must already be in the metric's own unit: pageviews are
 * THOUSANDS per month, matching the seed.
 */
export type Overrides = Readonly<Record<string, Readonly<Record<string, number>>>>;


function statOf(entity: Entity, metric: string, overrides?: Overrides): number | undefined {
  const override = overrides?.[entity.name]?.[metric];
  if (typeof override === "number" && Number.isFinite(override)) return override;
  const raw = entity[metric];
  return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
}

function bandFor(margin: number): Confidence {
  if (margin < 8) return "toss-up";
  if (margin < 20) return "lean";
  if (margin < 40) return "clear";
  return "blowout";
}

/**
 * Score an already-resolved pair. Use this when the entities came from
 * somewhere other than the seed roster, such as a typed-in name whose stats
 * were fetched live.
 */
export function judgeEntities(
  category: Category,
  a: Entity,
  b: Entity,
  overrides?: Overrides,
): Verdict {
  const table = WEIGHTS[category];

  const usable = Object.entries(table).flatMap(([metric, { weight, higherWins }]) => {
    const va = statOf(a, metric, overrides);
    const vb = statOf(b, metric, overrides);
    return va === undefined || vb === undefined ? [] : [{ metric, weight, higherWins, va, vb }];
  });

  // Hard stats are everything except the universal pageviews backbone. With
  // none of them usable, popularity is all we have, which is not a verdict.
  const subjective = usable.every((m) => m.metric === BACKBONE_METRIC);

  const totalWeight = usable.reduce((sum, m) => sum + m.weight, 0) || 1;

  const breakdown: BreakdownRow[] = [];
  let scoreA = 0;
  let scoreB = 0;

  for (const { metric, weight, higherWins, va, vb } of usable) {
    let shareA: number;
    if (va === vb) {
      shareA = 0.5; // equal, including both zero, splits evenly
    } else {
      const denom = va + vb;
      shareA = higherWins ? va / denom : vb / denom;
    }
    const shareB = 1 - shareA;

    const aPts = (weight / totalWeight) * 100 * shareA;
    const bPts = (weight / totalWeight) * 100 * shareB;
    scoreA += aPts;
    scoreB += bPts;

    breakdown.push({ metric, a: va, b: vb, aPts: round1(aPts), bPts: round1(bPts) });
  }

  // With NOTHING comparable (one side has no public record at all), the
  // head-to-head is unscorable. 50/50 here is a placeholder for display, not
  // an opinion: combine() drops the pillar from the blend when the breakdown
  // is empty, so this number never moves the versus score.
  if (usable.length === 0) {
    scoreA = 50;
    scoreB = 50;
  }

  // Ties go to A, matching the reference. Margin comes off the unrounded
  // scores, then the band reads the rounded margin.
  const winner = scoreA >= scoreB ? a.name : b.name;
  const margin = round1(Math.abs(scoreA - scoreB));

  return {
    category,
    a: a.name,
    b: b.name,
    scoreA: round1(scoreA),
    scoreB: round1(scoreB),
    winner,
    margin,
    confidence: bandFor(margin),
    subjective,
    breakdown,
  };
}

/** Score two entities from the seed roster by name. */
export function judge(
  category: Category,
  nameA: string,
  nameB: string,
  overrides?: Overrides,
): Verdict {
  const a = findEntity(category, nameA);
  if (!a) throw new UnknownEntityError(category, nameA);
  const b = findEntity(category, nameB);
  if (!b) throw new UnknownEntityError(category, nameB);
  return judgeEntities(category, a, b, overrides);
}
