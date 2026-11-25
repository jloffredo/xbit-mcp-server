export interface LimitResult {
  limited: boolean;
  /** Seconds until this key's window ends (rounded up); 0 when not tracked. */
  retryAfterSeconds: number;
}

export interface FixedWindowLimiter {
  /** Counts one hit; limited once the count in this window exceeds `limit`. */
  take(key: string | number): LimitResult;
  /** Reports whether the key is already over `limit`, without counting. */
  check(key: string | number): LimitResult;
  /** Number of keys currently tracked (never more than `maxKeys`). */
  size(): number;
}

interface Window {
  start: number;
  count: number;
}

/**
 * In-memory, per-process fixed-window counter (SPEC-http-transport.md,
 * assumption 8). A key's window starts at its first hit. Memory is bounded:
 * a Map keeps insertion order, a key that starts a new window is re-inserted
 * at the end, so the first entry always has the oldest window and is the one
 * evicted when `maxKeys` is reached.
 */
export function createFixedWindowLimiter(options: {
  limit: number;
  windowMs: number;
  maxKeys?: number;
  now?: () => number;
}): FixedWindowLimiter {
  const { limit, windowMs, maxKeys = 10_000, now = Date.now } = options;
  const windows = new Map<string | number, Window>();

  function current(key: string | number, t: number): Window | undefined {
    const w = windows.get(key);
    if (w && t - w.start >= windowMs) {
      windows.delete(key);
      return undefined;
    }
    return w;
  }

  function result(w: Window | undefined, t: number): LimitResult {
    if (!w) return { limited: false, retryAfterSeconds: 0 };
    return {
      limited: w.count > limit,
      retryAfterSeconds: Math.ceil((w.start + windowMs - t) / 1000),
    };
  }

  return {
    take(key) {
      const t = now();
      let w = current(key, t);
      if (!w) {
        if (windows.size >= maxKeys) {
          const oldest = windows.keys().next();
          if (!oldest.done) windows.delete(oldest.value);
        }
        w = { start: t, count: 0 };
        windows.set(key, w);
      }
      w.count++;
      return result(w, t);
    },
    check(key) {
      const t = now();
      return result(current(key, t), t);
    },
    size: () => windows.size,
  };
}
