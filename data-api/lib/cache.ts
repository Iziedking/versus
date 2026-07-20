/**
 * Cache and counter storage, with a pluggable backend.
 *
 * Serverless instances are ephemeral, so an in-process Map resets on every
 * cold start. That is harmless for free Wikipedia lookups but wrong for the X
 * spend cap: each cold instance would restart its counter at zero and the
 * daily budget could be blown several times over. So when Upstash Redis is
 * configured the counter lives there, shared across every instance.
 *
 * Backend selection is by environment, never by flag:
 *   - Upstash REST credentials present -> Redis, shared and durable.
 *   - Otherwise                        -> in-process memory, per instance.
 *
 * Tests and local dev therefore need no network and no provisioning.
 *
 * Upstash REST contract (verified against upstash.com/docs 2026-07-20):
 *   POST <base>            body ["SET","k","v","EX",60]  -> {"result":"OK"}
 *   POST <base>/pipeline   body [["INCR","k"],["EXPIRE","k",60,"NX"]]
 *                                                        -> [{"result":1},...]
 */

export type CacheKind = "memory" | "upstash";

export interface CacheStore {
  readonly kind: CacheKind;
  get(key: string): Promise<string | null>;
  setEx(key: string, value: string, ttlSeconds: number): Promise<void>;
  /**
   * Atomically increment a counter and return its new value. The TTL is
   * applied only when the key has no expiry yet, so a rolling window is not
   * extended by later hits inside the same window.
   */
  incrEx(key: string, ttlSeconds: number): Promise<number>;
}

/* ------------------------------------------------------------------ memory */

interface MemoryEntry {
  value: string;
  expiresAt: number;
}

export class MemoryStore implements CacheStore {
  readonly kind = "memory" as const;
  private readonly map = new Map<string, MemoryEntry>();

  private live(key: string): MemoryEntry | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (hit.expiresAt <= Date.now()) {
      this.map.delete(key);
      return undefined;
    }
    return hit;
  }

  async get(key: string): Promise<string | null> {
    return this.live(key)?.value ?? null;
  }

  async setEx(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.map.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
  }

  async incrEx(key: string, ttlSeconds: number): Promise<number> {
    const hit = this.live(key);
    const next = (hit ? Number(hit.value) : 0) + 1;
    // Preserve the original expiry so the window does not slide.
    const expiresAt = hit ? hit.expiresAt : Date.now() + ttlSeconds * 1000;
    this.map.set(key, { value: String(next), expiresAt });
    return next;
  }

  /** Test seam. Not part of CacheStore. */
  clear(): void {
    this.map.clear();
  }
}

/* ----------------------------------------------------------------- upstash */

interface UpstashReply {
  result?: unknown;
  error?: string;
}

export class UpstashStore implements CacheStore {
  readonly kind = "upstash" as const;

  constructor(
    private readonly url: string,
    private readonly token: string,
  ) {}

  private async command(body: unknown, path = ""): Promise<UpstashReply | UpstashReply[]> {
    const res = await fetch(`${this.url}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) throw new Error(`upstash ${res.status}`);
    return (await res.json()) as UpstashReply | UpstashReply[];
  }

  async get(key: string): Promise<string | null> {
    const reply = (await this.command(["GET", key])) as UpstashReply;
    if (reply.error) throw new Error(reply.error);
    return typeof reply.result === "string" ? reply.result : null;
  }

  async setEx(key: string, value: string, ttlSeconds: number): Promise<void> {
    const reply = (await this.command(["SET", key, value, "EX", ttlSeconds])) as UpstashReply;
    if (reply.error) throw new Error(reply.error);
  }

  async incrEx(key: string, ttlSeconds: number): Promise<number> {
    // EXPIRE ... NX sets a TTL only when the key has none, which keeps the
    // day window anchored to the first call rather than the most recent.
    const replies = (await this.command(
      [
        ["INCR", key],
        ["EXPIRE", key, ttlSeconds, "NX"],
      ],
      "/pipeline",
    )) as UpstashReply[];

    const incr = replies[0];
    if (!incr || incr.error) throw new Error(incr?.error ?? "upstash pipeline: no INCR reply");
    return Number(incr.result);
  }
}

/* ----------------------------------------------------------------- factory */

let cached: CacheStore | undefined;

/**
 * Reads both the Vercel marketplace variable names and Upstash's own, because
 * which pair you get depends on how the integration was added.
 */
function upstashCredentials(): { url: string; token: string } | undefined {
  const url = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return undefined;
  return { url: url.replace(/\/$/, ""), token };
}

export function getCache(): CacheStore {
  if (cached) return cached;
  const creds = upstashCredentials();
  if (creds) {
    cached = new UpstashStore(creds.url, creds.token);
  } else {
    console.warn(
      "[cache] no Upstash credentials found, falling back to per-instance memory. " +
        "The X daily budget guard is approximate until KV_REST_API_URL is set.",
    );
    cached = new MemoryStore();
  }
  return cached;
}

/** Test seam: drop the memoized store so env changes take effect. */
export function resetCache(store?: CacheStore): void {
  cached = store;
}

/* ------------------------------------------------------------- JSON sugar */

/**
 * Read a cached JSON value. A cache miss and a cache failure are both
 * undefined on purpose: a degraded cache must never fail a request, it just
 * stops saving work. Corrupt entries are treated as a miss.
 */
export async function getJson<T>(key: string): Promise<T | undefined> {
  try {
    const raw = await getCache().get(key);
    if (raw === null) return undefined;
    return JSON.parse(raw) as T;
  } catch (err) {
    console.warn(`[cache] read failed for ${key}:`, err);
    return undefined;
  }
}

/** Write a JSON value. Failures are logged and swallowed for the same reason. */
export async function setJson(key: string, value: unknown, ttlSeconds: number): Promise<void> {
  try {
    await getCache().setEx(key, JSON.stringify(value), ttlSeconds);
  } catch (err) {
    console.warn(`[cache] write failed for ${key}:`, err);
  }
}

/**
 * Read a positive integer from the environment, falling back on anything
 * unparseable.
 *
 * `min` exists because zero is a meaningful value for a spend cap and a
 * meaningless one for a TTL. Defaulting min to 1 and rejecting 0 would turn
 * `X_DAILY_BUDGET=0`, which plainly means "spend nothing", into the 500-call
 * default. A kill switch that does not kill is worse than no kill switch.
 */
export function envInt(name: string, fallback: number, min = 1): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= min ? Math.floor(n) : fallback;
}
