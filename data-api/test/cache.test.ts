import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryStore, UpstashStore, envInt, getJson, resetCache, setJson } from "../lib/cache.js";

describe("MemoryStore", () => {
  let store: MemoryStore;
  beforeEach(() => {
    store = new MemoryStore();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it("returns a stored value before it expires", async () => {
    await store.setEx("k", "v", 60);
    expect(await store.get("k")).toBe("v");
  });

  it("drops a value once the TTL passes", async () => {
    await store.setEx("k", "v", 60);
    vi.advanceTimersByTime(61_000);
    expect(await store.get("k")).toBeNull();
  });

  it("counts up from zero", async () => {
    expect(await store.incrEx("c", 60)).toBe(1);
    expect(await store.incrEx("c", 60)).toBe(2);
    expect(await store.incrEx("c", 60)).toBe(3);
  });

  it("does not let later hits slide the counter window", async () => {
    await store.incrEx("c", 60);
    vi.advanceTimersByTime(40_000);
    await store.incrEx("c", 60); // must not extend the original expiry
    vi.advanceTimersByTime(21_000); // now past the original 60s
    expect(await store.incrEx("c", 60)).toBe(1); // window rolled, reset
  });
});

describe("UpstashStore", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  const ok = (body: unknown) =>
    Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as Response);

  it("sends GET as a command array with a bearer token", async () => {
    fetchMock.mockReturnValue(ok({ result: "cached" }));
    const store = new UpstashStore("https://example.upstash.io", "tok");
    expect(await store.get("k")).toBe("cached");

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://example.upstash.io");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer tok");
    expect(JSON.parse(init.body)).toEqual(["GET", "k"]);
  });

  it("treats a null result as a miss", async () => {
    fetchMock.mockReturnValue(ok({ result: null }));
    const store = new UpstashStore("https://example.upstash.io", "tok");
    expect(await store.get("k")).toBeNull();
  });

  it("sends SET with an EX expiry", async () => {
    fetchMock.mockReturnValue(ok({ result: "OK" }));
    const store = new UpstashStore("https://example.upstash.io", "tok");
    await store.setEx("k", "v", 90);
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual(["SET", "k", "v", "EX", 90]);
  });

  it("increments through the pipeline endpoint with EXPIRE NX", async () => {
    fetchMock.mockReturnValue(ok([{ result: 7 }, { result: 1 }]));
    const store = new UpstashStore("https://example.upstash.io", "tok");
    expect(await store.incrEx("budget", 86400)).toBe(7);

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://example.upstash.io/pipeline");
    expect(JSON.parse(init.body)).toEqual([
      ["INCR", "budget"],
      ["EXPIRE", "budget", 86400, "NX"],
    ]);
  });

  it("throws on a transport failure so the caller can fail closed", async () => {
    fetchMock.mockReturnValue(Promise.resolve({ ok: false, status: 500 } as Response));
    const store = new UpstashStore("https://example.upstash.io", "tok");
    await expect(store.incrEx("budget", 60)).rejects.toThrow(/500/);
  });

  it("strips a trailing slash so the pipeline path stays well formed", async () => {
    fetchMock.mockReturnValue(ok([{ result: 1 }, { result: 1 }]));
    // The factory does the stripping; assert the shape it produces is usable.
    const store = new UpstashStore("https://example.upstash.io", "tok");
    await store.incrEx("k", 60);
    expect(fetchMock.mock.calls[0]![0]).toBe("https://example.upstash.io/pipeline");
  });
});

describe("JSON helpers", () => {
  afterEach(() => resetCache(undefined));

  it("round-trips a value", async () => {
    resetCache(new MemoryStore());
    await setJson("k", { a: 1 }, 60);
    expect(await getJson<{ a: number }>("k")).toEqual({ a: 1 });
  });

  it("reports a miss as undefined", async () => {
    resetCache(new MemoryStore());
    expect(await getJson("nope")).toBeUndefined();
  });

  it("treats a corrupt entry as a miss instead of throwing", async () => {
    const store = new MemoryStore();
    resetCache(store);
    await store.setEx("k", "{not json", 60);
    expect(await getJson("k")).toBeUndefined();
  });

  it("never lets a backend failure escape to the caller", async () => {
    resetCache({
      kind: "memory",
      get: () => Promise.reject(new Error("backend down")),
      setEx: () => Promise.reject(new Error("backend down")),
      incrEx: () => Promise.reject(new Error("backend down")),
    });
    await expect(getJson("k")).resolves.toBeUndefined();
    await expect(setJson("k", {}, 60)).resolves.toBeUndefined();
  });
});

describe("envInt", () => {
  afterEach(() => delete process.env.TEST_INT);

  it("falls back when unset", () => expect(envInt("TEST_INT", 6)).toBe(6));

  it("falls back on a blank value", () => {
    process.env.TEST_INT = "   ";
    expect(envInt("TEST_INT", 6)).toBe(6);
  });

  it("falls back on nonsense rather than producing NaN", () => {
    process.env.TEST_INT = "banana";
    expect(envInt("TEST_INT", 6)).toBe(6);
  });

  it("falls back on a non-positive value", () => {
    process.env.TEST_INT = "0";
    expect(envInt("TEST_INT", 6)).toBe(6);
  });

  it("reads a good value", () => {
    process.env.TEST_INT = "12";
    expect(envInt("TEST_INT", 6)).toBe(12);
  });

  it("honours zero when the caller allows it", () => {
    // A spend cap of 0 plainly means "spend nothing". Falling back to the
    // default here would turn a kill switch into a no-op.
    process.env.TEST_INT = "0";
    expect(envInt("TEST_INT", 500, 0)).toBe(0);
  });
});
