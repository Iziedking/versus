/**
 * POST /api/verdict
 *
 * The endpoint the Higgsfield app calls once per battle. Returns all three
 * pillars separately plus the blended ranking points.
 *
 * This is public and unauthenticated, so inputs are length-capped and
 * validated before anything reaches the network or the roster.
 */
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { z } from "zod";
import { handledPreflightOrBadMethod, jsonError } from "../lib/http.js";
import { BadRequestError, buildVerdict } from "../lib/verdict.js";
import { CATEGORIES } from "../lib/dataset.js";

/** Long enough for any real name, short enough to be a poor abuse vector. */
const MAX_NAME = 80;

const VoteCount = z.number().int().min(0).max(100_000_000);

const RequestSchema = z.object({
  category: z.string().min(1).max(40),
  a: z.string().min(1).max(MAX_NAME),
  b: z.string().min(1).max(MAX_NAME),
  crowd: z
    .object({ votesA: VoteCount, votesB: VoteCount })
    .optional(),
});

function parseBody(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (handledPreflightOrBadMethod(req, res, ["POST"])) return;

  const parsed = RequestSchema.safeParse(parseBody(req.body));
  if (!parsed.success) {
    jsonError(res, 400, "invalid_request", "request body did not validate", {
      issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      categories: CATEGORIES,
    });
    return;
  }

  try {
    const verdict = await buildVerdict(parsed.data);
    // Pageviews refresh daily at most, so a short shared cache absorbs the
    // burst when a battle gets shared and many spectators load it at once.
    res.setHeader("Cache-Control", "public, s-maxage=300, stale-while-revalidate=3600");
    res.status(200).json(verdict);
  } catch (err) {
    if (err instanceof BadRequestError) {
      jsonError(res, 400, err.code, err.message, { categories: CATEGORIES });
      return;
    }
    // Never leak an internal message to a public caller.
    console.error("[verdict] unexpected failure:", err);
    jsonError(res, 500, "verdict_failed", "could not build a verdict, try again");
  }
}
