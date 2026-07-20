/**
 * Shared HTTP plumbing for the Vercel functions.
 *
 * The Higgsfield app is a browser client on a different origin, so every
 * endpoint answers CORS preflight and sends permissive read headers. These are
 * public, unauthenticated, read-mostly endpoints, so keep responses small and
 * never echo anything the caller sent back into a header.
 */
import type { VercelRequest, VercelResponse } from "@vercel/node";

export const CORS_HEADERS: Readonly<Record<string, string>> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};

export function applyCors(res: VercelResponse): void {
  for (const [key, value] of Object.entries(CORS_HEADERS)) res.setHeader(key, value);
}

/**
 * Handles CORS preflight and method gating. Returns true when the request has
 * already been answered and the caller should stop.
 */
export function handledPreflightOrBadMethod(
  req: VercelRequest,
  res: VercelResponse,
  allowed: readonly string[],
): boolean {
  applyCors(res);

  if (req.method === "OPTIONS") {
    res.status(204).end();
    return true;
  }

  if (!allowed.includes(req.method ?? "")) {
    res.setHeader("Allow", allowed.join(", "));
    res.status(405).json({ error: "method_not_allowed", allowed });
    return true;
  }

  return false;
}

export function jsonError(
  res: VercelResponse,
  status: number,
  code: string,
  message: string,
  extra?: Record<string, unknown>,
): void {
  res.status(status).json({ error: code, message, ...extra });
}
