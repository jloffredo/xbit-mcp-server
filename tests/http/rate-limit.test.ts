import { describe, expect, it } from "vitest";
import { createFixedWindowLimiter } from "../../src/http/rate-limit.js";

function limiter(limit: number, maxKeys = 100) {
  let t = 1_000_000;
  const l = createFixedWindowLimiter({
    limit,
    windowMs: 60_000,
    maxKeys,
    now: () => t,
  });
  return {
    l,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

describe("createFixedWindowLimiter", () => {
  it("allows `limit` takes in a window and limits the next one", () => {
    const { l } = limiter(3);
    expect([1, 2, 3].map(() => l.take("a").limited)).toEqual([
      false,
      false,
      false,
    ]);
    expect(l.take("a")).toEqual({ limited: true, retryAfterSeconds: 60 });
  });

  it("counts keys independently", () => {
    const { l } = limiter(1);
    expect(l.take("a").limited).toBe(false);
    expect(l.take("b").limited).toBe(false);
    expect(l.take("a").limited).toBe(true);
  });

  it("resets exactly when the window ends", () => {
    const { l, advance } = limiter(1);
    l.take("a");
    advance(59_999);
    expect(l.take("a")).toEqual({ limited: true, retryAfterSeconds: 1 });
    advance(1);
    expect(l.take("a").limited).toBe(false);
  });

  it("reports retryAfterSeconds rounded up to the window end", () => {
    const { l, advance } = limiter(1);
    l.take("a");
    advance(30_500);
    expect(l.take("a").retryAfterSeconds).toBe(30);
    advance(400);
    expect(l.take("a").retryAfterSeconds).toBe(30);
  });

  it("check() reports without counting", () => {
    const { l } = limiter(1);
    expect(l.check("a").limited).toBe(false);
    expect(l.check("a").limited).toBe(false);
    l.take("a");
    expect(l.check("a").limited).toBe(false); // exactly at the limit
    l.take("a");
    expect(l.check("a")).toEqual({ limited: true, retryAfterSeconds: 60 });
  });

  it("never tracks more than maxKeys, evicting the oldest window first", () => {
    const { l, advance } = limiter(1, 3);
    for (const key of ["a", "b", "c"]) {
      l.take(key);
      advance(1);
    }
    l.take("d");
    expect(l.size()).toBe(3);
    // Adding "d" evicted "a", so "a" starts a fresh window (evicting "b").
    expect(l.take("a").limited).toBe(false);
    expect(l.check("c").limited).toBe(false);
    expect(l.take("d").limited).toBe(true);
  });

  it("drops a key whose window has ended when it is seen again", () => {
    const { l, advance } = limiter(1, 2);
    l.take("a");
    l.take("b");
    advance(60_000);
    l.take("a"); // new window for "a", which moves to the newest position
    l.take("c"); // evicts the oldest, which is now "b"
    expect(l.take("a").limited).toBe(true);
    expect(l.take("b").limited).toBe(false);
  });
});
