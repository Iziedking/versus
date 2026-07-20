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
import { pageviewOverrides, type PageviewsResult } from "./pageviews.js";
import { getXPulse, type XPulse } from "./xsentiment.js";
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
  xPulse: XPulse;
  crowd: CrowdVotes;
  versusScore: VersusScore;
  /** Month the pageview sample covers, as YYYYMM. */
  pageviewMonth?: string;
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

  // Live pageviews for both sides. Failures are absent rather than fatal.
  const { overrides, resolved } = await pageviewOverrides([nameA, nameB]);

  const seededA = findEntity(category, nameA);
  const seededB = findEntity(category, nameB);
  const pvA = resolved[nameA];
  const pvB = resolved[nameB];

  // A typed-in name becomes an entity carrying only the backbone metric, so
  // the judge scores it as subjective rather than refusing the matchup.
  const entityA: Entity = seededA ?? synthetic(nameA, pvA);
  const entityB: Entity = seededB ?? synthetic(nameB, pvB);

  if (!seededA && !pvA) {
    throw new BadRequestError("unresolvable_contender", `could not find anything for "${nameA}"`);
  }
  if (!seededB && !pvB) {
    throw new BadRequestError("unresolvable_contender", `could not find anything for "${nameB}"`);
  }

  const dataJudge = judgeEntities(category, entityA, entityB, overrides);
  const xPulse = await getXPulse(entityA.name, entityB.name);
  const crowd: CrowdVotes = req.crowd ?? { votesA: 0, votesB: 0 };
  const versusScore = combine(dataJudge, xPulse, crowd);

  const result: FullVerdict = {
    category,
    a: entityA.name,
    b: entityB.name,
    contenders: {
      a: contenderInfo(entityA.name, Boolean(seededA), pvA),
      b: contenderInfo(entityB.name, Boolean(seededB), pvB),
    },
    dataJudge,
    xPulse,
    crowd,
    versusScore,
  };

  const month = pvA?.month ?? pvB?.month;
  if (month) result.pageviewMonth = month;
  return result;
}

function synthetic(name: string, pv: PageviewsResult | undefined): Entity {
  return pv ? { name, wiki_views_monthly: pv.viewsThousands } : { name };
}
