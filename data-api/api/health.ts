/**
 * GET /api/health
 *
 * Liveness plus an honest capability report. The X Pulse pillar is optional
 * and costs money per call, so the app needs to know whether it is configured
 * before it promises a third pillar in the UI. This never reveals the token,
 * only whether one is present.
 */
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { handledPreflightOrBadMethod } from "../lib/http.js";
import { CATEGORIES, ENTITIES } from "../lib/dataset.js";
import { xPulseEnabled } from "../lib/xsentiment.js";
import { loreEnabled } from "../lib/lore.js";

export default function handler(req: VercelRequest, res: VercelResponse): void {
  if (handledPreflightOrBadMethod(req, res, ["GET"])) return;

  const rosterSize = CATEGORIES.reduce((n, c) => n + ENTITIES[c].length, 0);

  res.status(200).json({
    ok: true,
    service: "versus-data-api",
    // `||` not `??`: with no git integration Vercel sets this to an empty
    // string rather than leaving it unset, and "" is not a useful version.
    version: process.env.VERCEL_GIT_COMMIT_SHA || "dev",
    categories: CATEGORIES,
    rosterSize,
    pillars: {
      dataJudge: true,
      pageviews: true,
      // Report what will actually happen, not merely whether a key exists. A
      // configured token with the pillar killed by X_PULSE_DISABLED must read
      // false here, or health cheerfully claims a pillar that never fires.
      xPulse: xPulseEnabled(),
      lore: loreEnabled(),
    },
  });
}
