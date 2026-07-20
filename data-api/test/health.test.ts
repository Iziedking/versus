import { afterEach, describe, expect, it } from "vitest";
import handler from "../api/health.js";
import { fakeReq, fakeRes } from "./helpers.js";

const originalToken = process.env.X_BEARER_TOKEN;

afterEach(() => {
  if (originalToken === undefined) delete process.env.X_BEARER_TOKEN;
  else process.env.X_BEARER_TOKEN = originalToken;
});

describe("GET /api/health", () => {
  it("reports ok with the roster loaded", () => {
    const { res, captured } = fakeRes();
    handler(fakeReq(), res);

    expect(captured.statusCode).toBe(200);
    expect(captured.body).toMatchObject({
      ok: true,
      service: "versus-data-api",
      rosterSize: 29,
    });
    expect((captured.body as { categories: string[] }).categories).toEqual([
      "football",
      "crypto",
      "music",
      "movies",
    ]);
  });

  it("reports a version of dev when the commit sha is blank", () => {
    // Vercel sets this to "" rather than leaving it unset when there is no git
    // integration, so ?? would let an empty string through.
    const original = process.env.VERCEL_GIT_COMMIT_SHA;
    process.env.VERCEL_GIT_COMMIT_SHA = "";
    const { res, captured } = fakeRes();
    handler(fakeReq(), res);
    expect((captured.body as { version: string }).version).toBe("dev");
    if (original === undefined) delete process.env.VERCEL_GIT_COMMIT_SHA;
    else process.env.VERCEL_GIT_COMMIT_SHA = original;
  });

  it("reports X Pulse as unavailable when no token is configured", () => {
    delete process.env.X_BEARER_TOKEN;
    const { res, captured } = fakeRes();
    handler(fakeReq(), res);
    expect((captured.body as { pillars: { xPulse: boolean } }).pillars.xPulse).toBe(false);
  });

  it("reports X Pulse as available once a token is configured", () => {
    process.env.X_BEARER_TOKEN = "test-token";
    const { res, captured } = fakeRes();
    handler(fakeReq(), res);
    expect((captured.body as { pillars: { xPulse: boolean } }).pillars.xPulse).toBe(true);
  });

  it("reports X Pulse as unavailable when the kill switch is on, despite a token", () => {
    // Health must describe what will actually happen. A token plus a kill
    // switch is a disabled pillar, not an available one.
    process.env.X_BEARER_TOKEN = "test-token";
    process.env.X_PULSE_DISABLED = "1";
    const { res, captured } = fakeRes();
    handler(fakeReq(), res);
    expect((captured.body as { pillars: { xPulse: boolean } }).pillars.xPulse).toBe(false);
    delete process.env.X_PULSE_DISABLED;
  });

  it("never leaks the token value", () => {
    process.env.X_BEARER_TOKEN = "super-secret-value";
    const { res, captured } = fakeRes();
    handler(fakeReq(), res);
    expect(JSON.stringify(captured.body)).not.toContain("super-secret-value");
  });

  it("answers CORS preflight without a body", () => {
    const { res, captured } = fakeRes();
    handler(fakeReq({ method: "OPTIONS" }), res);
    expect(captured.statusCode).toBe(204);
    expect(captured.headers["Access-Control-Allow-Origin"]).toBe("*");
    expect(captured.body).toBeUndefined();
  });

  it("rejects a write method", () => {
    const { res, captured } = fakeRes();
    handler(fakeReq({ method: "POST" }), res);
    expect(captured.statusCode).toBe(405);
    expect(captured.headers["Allow"]).toBe("GET");
  });
});
