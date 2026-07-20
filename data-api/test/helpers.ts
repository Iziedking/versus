/**
 * Minimal fakes for the Vercel request and response objects, so handlers can
 * be exercised as plain functions. Running the real thing needs `vercel dev`
 * and an authenticated CLI, which is too much ceremony for a unit test.
 */
import type { VercelRequest, VercelResponse } from "@vercel/node";

export interface CapturedResponse {
  statusCode: number;
  body: unknown;
  headers: Record<string, string>;
  ended: boolean;
}

export function fakeRes(): { res: VercelResponse; captured: CapturedResponse } {
  const captured: CapturedResponse = { statusCode: 200, body: undefined, headers: {}, ended: false };

  const res = {
    setHeader(key: string, value: string | number | readonly string[]) {
      captured.headers[key] = String(value);
      return res;
    },
    status(code: number) {
      captured.statusCode = code;
      return res;
    },
    json(body: unknown) {
      captured.body = body;
      captured.ended = true;
      return res;
    },
    send(body: unknown) {
      captured.body = body;
      captured.ended = true;
      return res;
    },
    end() {
      captured.ended = true;
      return res;
    },
  } as unknown as VercelResponse;

  return { res, captured };
}

/* --------------------------------------------------------- wikipedia mock */

export interface WikiMockConfig {
  /** Views keyed by canonical article title, underscored. */
  views?: Record<string, number>;
  /** Canonical title keyed by the input name. Defaults to the name slugged. */
  canonical?: Record<string, string>;
  /** Search results keyed by query. */
  search?: Record<string, string>;
  /** Views returned for any article not listed. Omit to 404 instead. */
  defaultViews?: number;
  /** Names that resolve to nothing at all. */
  missing?: string[];
}

const ok = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: () => Promise.resolve(body),
  }) as unknown as Response;

const status = (code: number): Response =>
  ({ ok: false, status: code, headers: { get: () => null } }) as unknown as Response;

/**
 * A fetch mock that routes by URL rather than by call order.
 *
 * Call-order mocks bake in the exact sequence of requests, so any change to
 * how a name is resolved breaks every test whether or not the behaviour
 * regressed. Routing by URL means the tests assert what was asked for, not
 * the order it happened to be asked in.
 */
export function wikiFetchMock(config: WikiMockConfig = {}) {
  const { views = {}, canonical = {}, search = {}, defaultViews, missing = [] } = config;
  const isMissing = (name: string) => missing.some((m) => m.toLowerCase() === name.toLowerCase());

  return (input: string | URL): Promise<Response> => {
    const url = String(input);

    // Pageviews: .../per-article/en.wikipedia/all-access/all-agents/<article>/monthly/<start>/<end>
    const pv = /\/all-agents\/([^/]+)\/monthly\//.exec(url);
    if (pv) {
      const article = decodeURIComponent(pv[1]!);
      const count = views[article] ?? defaultViews;
      if (count === undefined) return Promise.resolve(status(404));
      return Promise.resolve(ok({ items: [{ views: count }] }));
    }

    const parsed = new URL(url);

    // Search
    if (parsed.searchParams.get("list") === "search") {
      const query = parsed.searchParams.get("srsearch") ?? "";
      const title = search[query];
      return Promise.resolve(ok(title ? { query: { search: [{ title }] } } : { query: { search: [] } }));
    }

    // Canonical title lookup
    if (parsed.searchParams.get("redirects") === "1") {
      const name = parsed.searchParams.get("titles") ?? "";
      if (isMissing(name)) {
        return Promise.resolve(ok({ query: { pages: { "-1": { title: name, missing: "" } } } }));
      }
      const title = canonical[name] ?? name.replace(/\s+/g, "_");
      return Promise.resolve(ok({ query: { pages: { "1": { pageid: 1, title } } } }));
    }

    return Promise.resolve(status(404));
  };
}

export function fakeReq(init: Partial<VercelRequest> = {}): VercelRequest {
  return {
    method: "GET",
    query: {},
    cookies: {},
    body: undefined,
    headers: {},
    ...init,
  } as VercelRequest;
}
