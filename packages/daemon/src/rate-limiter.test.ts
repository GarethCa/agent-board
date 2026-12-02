import { describe, expect, it } from 'vitest';
import { createRateLimiter } from './rate-limiter.ts';

describe('createRateLimiter', () => {
  it('allows a burst, then refuses with when to retry, then refills at its rate', () => {
    let now = 0;
    const limiter = createRateLimiter({ perSecond: 20, burst: 60 }, () => now);
    for (let call = 0; call < 60; call++) expect(limiter.take('phone')).toEqual({ ok: true });
    expect(limiter.take('phone')).toEqual({ ok: false, retryAfterMs: 50 });
    expect(limiter.empty('phone')).toBe(true);
    now += 50;
    expect(limiter.take('phone')).toEqual({ ok: true });
    expect(limiter.take('phone')).toMatchObject({ ok: false });
  });

  it('keeps one bucket for each key', () => {
    const limiter = createRateLimiter({ perSecond: 1, burst: 1 }, () => 0);
    expect(limiter.take('a')).toEqual({ ok: true });
    expect(limiter.take('a')).toMatchObject({ ok: false });
    expect(limiter.take('b')).toEqual({ ok: true });
  });

  it('never fills past its burst, however long a key is idle', () => {
    let now = 0;
    const limiter = createRateLimiter({ perSecond: 5 / 60, burst: 5 }, () => now);
    for (let call = 0; call < 5; call++) limiter.take('1.2.3.4');
    now += 3_600_000;
    for (let call = 0; call < 5; call++) expect(limiter.take('1.2.3.4')).toEqual({ ok: true });
    expect(limiter.take('1.2.3.4')).toEqual({ ok: false, retryAfterMs: 12_000 });
  });

  it('gives a call back, never past the burst', () => {
    const limiter = createRateLimiter({ perSecond: 1, burst: 2 }, () => 0);
    limiter.take('a');
    limiter.take('a');
    limiter.give('a');
    expect(limiter.take('a')).toEqual({ ok: true });
    expect(limiter.take('a')).toMatchObject({ ok: false });
    limiter.give('a');
    limiter.give('a');
    limiter.give('a');
    expect(limiter.take('a')).toEqual({ ok: true });
    expect(limiter.take('a')).toEqual({ ok: true });
    expect(limiter.take('a')).toMatchObject({ ok: false });
  });

  it('starts a forgotten key full', () => {
    const limiter = createRateLimiter({ perSecond: 1, burst: 1 }, () => 0);
    limiter.take('a');
    limiter.forget('a');
    expect(limiter.take('a')).toEqual({ ok: true });
  });

  it('neither locks a key out nor fills it when the clock steps back', () => {
    let now = 3_600_000;
    const limiter = createRateLimiter({ perSecond: 20, burst: 60 }, () => now);
    expect(limiter.take('phone')).toEqual({ ok: true });
    now -= 3_600_000;
    for (let call = 0; call < 59; call++) expect(limiter.take('phone')).toEqual({ ok: true });
    expect(limiter.take('phone')).toEqual({ ok: false, retryAfterMs: 50 });
    now += 50;
    expect(limiter.take('phone')).toEqual({ ok: true });
  });

  it('sweeps out the buckets of keys that have filled up and not come back', () => {
    let now = 0;
    const limiter = createRateLimiter({ perSecond: 1, burst: 1 }, () => now);
    for (let key = 0; key < 1024; key++) limiter.take(`old ${key}`);
    expect(limiter.size()).toBe(1024);
    now += 1_000;
    limiter.take('new');
    expect(limiter.size()).toBe(1);
  });
});
