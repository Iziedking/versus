/**
 * Assembles a full three-pillar verdict.
 *
 * Kept separate from the HTTP handler so it can be tested as a function and
 * reused by anything else that needs a verdict.
 *
 * Unseeded entities are first class. A user can type any name, and if
 * Wikipedia knows it we build a synthetic entity carrying only the pageviews
 * backbone. That matchup then scores as subjective, which is honest: we have
 * popularity and nothing else, so the crowd and the lore judge decide.
 */
import { findEntity, isCategory, type Category, type Entity } from "./dataset.js";
import { judgeEntities, type Verdict } from "./judge.js";
import { round1 } from "./num.js";
import { pageviewOverrides, type PageviewsResult } from "./pageviews.js";
import { marketCapOverrides } from "./marketdata.js";
import { getXPulse, type XPulse } from "./xsentiment.js";
import { applyLore, getLore, type Lore } from "./lore.js";
import { combine, type CrowdVotes, type VersusScore } from "./combine.js";

export interface VerdictRequest {
  category: string;
  a: string;
  b: string;
  /**
   * Explicitly `| undefined` because zod's .optional() emits that shape, and
   * exactOptionalPropertyTypes otherwise rejects the parsed result at the
   * handler boundary.
   */
  crowd?: CrowdVotes | undefined;
}

export interface ContenderInfo {
  name: string;
  /** False when the name was typed in rather than drawn from the roster. */
  seeded: boolean;
  /** The Wikipedia article the name resolved to, when it resolved. */
  article?: string;
  /** Live monthly pageviews, when available. */
  views?: number;
}

export interface FullVerdict {
  category: Category;
  a: string;
  b: string;
  contenders: { a: ContenderInfo; b: ContenderInfo };
  dataJudge: Verdict;
  /**
   * Only consulted when dataJudge.subjective is true. On every stat-backed
   * matchup this reports available:false with reason "not_subjective" and
   * costs nothing.
   */
  lore: Lore;
  xPulse: XPulse;
  crowd: CrowdVotes;
  versusScore: VersusScore;
  /** Month the pageview sample covers, as YYYYMM. */
  pageviewMonth?: string;
  /**
   * Contenders with no public record anywhere: not seeded, no Wikipedia
   * article. Present (possibly empty) on every verdict so clients can tell
   * "the data judge abstained" from "the data judge scored it close".
   */
  unscored: string[];
}

export class BadRequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "BadRequestError";
  }
}

function contenderInfo(
  name: string,
  seeded: boolean,
  pv: PageviewsResult | undefined,
): ContenderInfo {
  const info: ContenderInfo = { name, seeded };
  if (pv) {
    info.article = pv.article;
    info.views = pv.views;
  }
  return info;
}

export async function buildVerdict(req: VerdictRequest): Promise<FullVerdict> {
  const category = req.category?.trim().toLowerCase() ?? "";
  if (!isCategory(category)) {
    throw new BadRequestError("unknown_category", `unknown category: ${req.category}`);
  }

  const nameA = req.a?.trim() ?? "";
  const nameB = req.b?.trim() ?? "";
  if (!nameA || !nameB) {
    throw new BadRequestError("missing_contender", "both a and b are required");
  }
  if (nameA.toLowerCase() === nameB.toLowerCase()) {
    throw new BadRequestError("same_contender", "a and b must be different");
  }

  // An @handle is an X identity, not an encyclopedia subject. Sending it to
  // Wikipedia risks the worst kind of wrong answer: "@SamuelXeus" fuzzy-
  // matching to some Samuel with an article and being scored as him. Handles
  // skip resolution entirely; X Pulse is where they get matched, precisely.
  const wikipediaNames = [nameA, nameB].filter((name) => !name.startsWith("@"));

  // Live data for both sides, fetched together. Every source degrades to its
  // seeded value on failure rather than leaving a hole in the scorecard.
  const [{ overrides: pvOverrides, resolved }, capOverrides] = await Promise.all([
    pageviewOverrides(wikipediaNames),
    // Only crypto carries market_cap_usd, and it is the heaviest metric in the
    // engine, so it is the one seeded number worth refreshing on every verdict.
    category === "crypto"
      ? marketCapOverrides([nameA, nameB])
      : Promise.resolve<Record<string, Record<string, number>>>({}),
  ]);

  // Merge per entity: pageviews and market cap are different metrics on the
  // same contender, so a shallow spread would drop one of them.
  const overrides: Record<string, Record<string, number>> = {};
  for (const name of new Set([...Object.keys(pvOverrides), ...Object.keys(capOverrides)])) {
    overrides[name] = { ...pvOverrides[name], ...capOverrides[name] };
  }

  const seededA = findEntity(category, nameA);
  const seededB = findEntity(category, nameB);
  const pvA = resolved[nameA];
  const pvB = resolved[nameB];

  // A typed-in name becomes an entity carrying only the backbone metric, so
  // the judge scores it as subjective rather than refusing the matchup.
  const entityA: Entity = seededA ?? synthetic(nameA, pvA);
  const entityB: Entity = seededB ?? synthetic(nameB, pvB);

  // A name with no seed entry and no Wikipedia resolution is an ordinary
  // person, and that used to be a hard 400. It is not an error: it is every
  // friend-versus-friend matchup. The verdict proceeds with the data judge
  // abstaining (empty breakdown, dropped from the blend) and the crowd as the
  // operative judge, while the resolvable side keeps its provenance so the UI
  // can still show who the famous half is.
  const unscored: string[] = [];
  if (!seededA && !pvA) unscored.push(nameA);
  if (!seededB && !pvB) unscored.push(nameB);

  const dataJudge = judgeEntities(category, entityA, entityB, overrides);

  // The LLM patch, and only here. A subjective matchup means the deterministic
  // engine scored on pageviews alone, which measures fame rather than the
  // question asked. Anything stat-backed skips this entirely and spends
  // nothing. A matchup with an unscored side skips it too: the model knows
  // nothing about a private person, so any take it produced would be
  // fabricated, and it would fabricate one confidently.
  const lore: Lore =
    dataJudge.subjective && unscored.length === 0
      ? await getLore(category, entityA.name, entityB.name)
      : {
          available: false,
          reason: unscored.length > 0 ? "unknown_contender" : "not_subjective",
        };

  // Bounded: the deterministic score is the baseline and lore may only pull it
  // a capped distance. A failed or absent call leaves the verdict untouched.
  const judged: Verdict = lore.available
    ? withLoreApplied(dataJudge, applyLore(dataJudge.scoreA, lore))
    : dataJudge;

  const xPulse = await getXPulse(entityA.name, entityB.name);
  const crowd: CrowdVotes = req.crowd ?? { votesA: 0, votesB: 0 };
  const versusScore = combine(judged, xPulse, crowd);

  const result: FullVerdict = {
    category,
    a: entityA.name,
    b: entityB.name,
    contenders: {
      a: contenderInfo(entityA.name, Boolean(seededA), pvA),
      b: contenderInfo(entityB.name, Boolean(seededB), pvB),
    },
    dataJudge: judged,
    lore,
    xPulse,
    crowd,
    versusScore,
    unscored,
  };

  const month = pvA?.month ?? pvB?.month;
  if (month) result.pageviewMonth = month;
  return result;
}

function synthetic(name: string, pv: PageviewsResult | undefined): Entity {
  return pv ? { name, wiki_views_monthly: pv.viewsThousands } : { name };
}

/**
 * Rebuild a verdict around a lore-adjusted score. The breakdown is left alone
 * on purpose: it reports what the metrics actually said, and lore is not a
 * metric. Winner, margin, and confidence are recomputed so they stay
 * consistent with the score the UI shows.
 */
function withLoreApplied(verdict: Verdict, scoreA: number): Verdict {
  const scoreB = round1(100 - scoreA);
  const margin = round1(Math.abs(scoreA - scoreB));
  return {
    ...verdict,
    scoreA,
    scoreB,
    winner: scoreA >= scoreB ? verdict.a : verdict.b,
    margin,
    confidence: margin < 8 ? "toss-up" : margin < 20 ? "lean" : margin < 40 ? "clear" : "blowout",
  };
}
