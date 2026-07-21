/**
 * Blends the three pillars into the ranking points that move leaderboards.
 *
 * The pillars are always shown separately in the UI. This blend exists only so
 * a battle can add points to a board, and so two matchups can be compared. When
 * the pillars disagree, that disagreement is the product, so nothing here
 * should hide it.
 *
 * Weights are tunable via env, defaulting to the plan's 45/30/25.
 *
 * An unavailable pillar is dropped and the remaining weights renormalize over
 * what is left. It is NOT scored as 50/50, because a neutral 50 is a real
 * claim ("the crowd is split") and silence is not that claim.
 *
 * That distinction is why zero votes counts as unavailable rather than a tie.
 * Every fresh battle starts at 0-0, and folding that in as a 50/50 crowd would
 * drag every verdict toward the middle before a single person had voted.
 */
import { round1 } from "./num.js";
import type { Verdict } from "./judge.js";
import type { XPulse } from "./xsentiment.js";

export interface CrowdVotes {
  votesA: number;
  votesB: number;
}

export type PillarKey = "dataJudge" | "crowd" | "xPulse";

export interface PillarContribution {
  pillar: PillarKey;
  /** Weight actually applied after renormalization, 0 to 1. */
  weight: number;
  scoreA: number;
  scoreB: number;
}

export interface VersusScore {
  a: number;
  b: number;
  /** Which pillars fed the blend, and how much each ended up counting. */
  contributions: PillarContribution[];
  /** Pillars that were dropped, so the UI can explain the shape. */
  omitted: PillarKey[];
}

function envWeight(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function pillarWeights(): Record<PillarKey, number> {
  return {
    dataJudge: envWeight("WEIGHT_DATA_JUDGE", 0.45),
    crowd: envWeight("WEIGHT_CROWD", 0.3),
    xPulse: envWeight("WEIGHT_X_PULSE", 0.25),
  };
}

/**
 * Crowd score from raw votes. Returns undefined when nobody has voted, which
 * keeps an unvoted battle from being pulled toward a fabricated tie.
 */
export function crowdScore(crowd: CrowdVotes | undefined): { scoreA: number; scoreB: number } | undefined {
  if (!crowd) return undefined;
  const a = Math.max(0, Math.floor(crowd.votesA));
  const b = Math.max(0, Math.floor(crowd.votesB));
  const total = a + b;
  if (total === 0) return undefined;
  const scoreA = (a / total) * 100;
  return { scoreA, scoreB: 100 - scoreA };
}

/**
 * Blend whichever pillars are available into ranking points out of 100.
 *
 * dataJudge is always present, so the result is always defined. If every
 * weight were somehow zero the blend falls back to an even split rather than
 * dividing by zero.
 */
export function combine(
  verdict: Pick<Verdict, "scoreA" | "scoreB"> & Partial<Pick<Verdict, "breakdown">>,
  xPulse: XPulse,
  crowd?: CrowdVotes,
): VersusScore {
  const weights = pillarWeights();
  const contributions: PillarContribution[] = [];
  const omitted: PillarKey[] = [];

  // An empty breakdown means the judge had nothing comparable to weigh, which
  // happens when a contender has no public record. A pillar with no opinion
  // is dropped, exactly like a dead X Pulse; blending its placeholder 50/50
  // would dilute the crowd, the one judge a friend fight actually has.
  if (verdict.breakdown != null && verdict.breakdown.length === 0) {
    omitted.push("dataJudge");
  } else {
    contributions.push({
      pillar: "dataJudge",
      weight: weights.dataJudge,
      scoreA: verdict.scoreA,
      scoreB: verdict.scoreB,
    });
  }

  const crowdPart = crowdScore(crowd);
  if (crowdPart) {
    contributions.push({ pillar: "crowd", weight: weights.crowd, ...crowdPart });
  } else {
    omitted.push("crowd");
  }

  if (xPulse.available) {
    contributions.push({
      pillar: "xPulse",
      weight: weights.xPulse,
      scoreA: xPulse.scoreA,
      scoreB: xPulse.scoreB,
    });
  } else {
    omitted.push("xPulse");
  }

  const totalWeight = contributions.reduce((sum, c) => sum + c.weight, 0);

  if (totalWeight <= 0) {
    return {
      a: 50,
      b: 50,
      contributions: contributions.map((c) => ({ ...c, weight: 0 })),
      omitted,
    };
  }

  let a = 0;
  let b = 0;
  const normalized = contributions.map((c) => {
    const weight = c.weight / totalWeight;
    a += weight * c.scoreA;
    b += weight * c.scoreB;
    return { ...c, weight: round1(weight * 100) / 100 };
  });

  return { a: round1(a), b: round1(b), contributions: normalized, omitted };
}
