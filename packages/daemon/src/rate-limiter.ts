/** A bucket's size and how fast it fills: `burst` calls at once, then `perSecond` a second. */
export interface RateLimit {
  perSecond: number;
  burst: number;
}

export type Take = { ok: true } | { ok: false; retryAfterMs: number };

export interface RateLimiter {
  /** Takes one call from `key`'s bucket, or says how long until there is one to take. */
  take(key: string): Take;
  /** Gives back a call taken from `key`'s bucket, never filling it past its burst. */
  give(key: string): void;
  /** Whether `key`'s bucket is empty, without taking from it. */
  empty(key: string): boolean;
  /** Forgets `key`, as when what it names is gone for good. */
  forget(key: string): void;
  /** How many keys have a bucket kept. */
  size(): number;
}

/** How many buckets are kept before the full ones are swept out. */
const SWEEP_AT = 1024;

/**
 * Token buckets, one for each key, filled by `now` (milliseconds). A bucket that has filled up again is dropped, when its
 * key is next read or when the buckets pass `SWEEP_AT`, so keys seen once and never again cost nothing for long. A clock
 * that steps back fills nothing, and empties nothing either.
 */
export function createRateLimiter(limit: RateLimit, now: () => number): RateLimiter {
  const buckets = new Map<string, { tokens: number; at: number }>();
  const filled = (bucket: { tokens: number; at: number }, at: number) =>
    Math.min(limit.burst, bucket.tokens + (Math.max(0, at - bucket.at) / 1000) * limit.perSecond);
  const level = (key: string): number => {
    const bucket = buckets.get(key);
    if (bucket === undefined) return limit.burst;
    const tokens = filled(bucket, now());
    if (tokens >= limit.burst) buckets.delete(key);
    return tokens;
  };
  const sweep = () => {
    const at = now();
    for (const [key, bucket] of buckets) if (filled(bucket, at) >= limit.burst) buckets.delete(key);
  };
  return {
    take(key) {
      const tokens = level(key);
      if (tokens < 1) return { ok: false, retryAfterMs: Math.ceil(((1 - tokens) / limit.perSecond) * 1000) };
      if (buckets.size >= SWEEP_AT && !buckets.has(key)) sweep();
      buckets.set(key, { tokens: tokens - 1, at: now() });
      return { ok: true };
    },
    give(key) {
      const tokens = level(key) + 1;
      if (tokens >= limit.burst) buckets.delete(key);
      else buckets.set(key, { tokens, at: now() });
    },
    empty: (key) => level(key) < 1,
    forget: (key) => void buckets.delete(key),
    size: () => buckets.size,
  };
}
