import { describe, expect, it } from 'vitest';
import { fakeNtfy } from './fake-ntfy.ts';
import { expectNoLeaks, traces } from './notice-leaks.ts';

describe('the search for a secret', () => {
  it.each(['', 'a', 'ab', 'abc'])('finds it in the base64 of a text it follows %j in', (before) => {
    const text = Buffer.from(`${before}tk_LEAKMARK_7f3a","more":1}`).toString('base64');
    expect(traces('tk_LEAKMARK_7f3a').some((trace) => text.includes(trace))).toBe(true);
  });
});

describe('what an ntfy channel keeps secret', () => {
  it('is in no answer, event, log line or file, whatever fails', async () => {
    const server = await fakeNtfy();
    const token = 'tk_LEAKMARK_token_7f3a';
    const topic = 'LEAKMARK-topic-91bc';
    const channel = { kind: 'ntfy' as const, server: server.url, ownNetwork: true, topic, token };
    await expectNoLeaks({
      channel,
      refused: [
        { ...channel, token: `${token} ` },
        { ...channel, topic: `${topic}/x` },
        { ...channel, server: `https://user:${token}@ntfy.sh` },
        { ...channel, server: `https://ntfy.sh/${topic}` },
        { ...channel, server: `${token} ${topic}` },
      ],
      secrets: [token, topic],
      answer: (status) => server.answer(status, { location: `https://example.com/${topic}?${token}`, 'x-error': token }, JSON.stringify({ error: `${token} ${topic}` })),
      posts: () => server.received.length,
    });
  });
});

describe('what a webhook keeps secret', () => {
  it.each(['slack', 'discord', 'json'] as const)('is in no answer, event, log line or file, whatever fails, when it sends %s', async (sends) => {
    const server = await fakeNtfy();
    const path = 'LEAKMARK_T0_B0_4e1d';
    const channel = { kind: 'webhook' as const, url: `${server.url}/services/${path}`, sends, ownNetwork: true };
    await expectNoLeaks({
      channel,
      refused: [
        { ...channel, url: path },
        { ...channel, url: `https://user:${path}@example.com` },
        { ...channel, url: `http://example.com/${path}`, ownNetwork: false },
        { ...channel, url: `${channel.url}${path.repeat(150)}` },
        { ...channel, sends: path as 'json' },
      ],
      secrets: [path],
      answer: (status) => server.answer(status, { location: `https://example.com/${path}`, 'x-error': path }, `no_service ${path}`),
      posts: () => server.received.length,
    });
  });
});
