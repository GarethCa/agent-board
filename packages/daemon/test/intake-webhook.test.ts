import { request as httpRequest } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import type { CredentialStore } from '@agent-board/tracker';
import { createMemoryCredentialStore } from '@agent-board/tracker/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startHookIngress, type HookIngress } from '../src/hook-ingress.ts';
import { createIntakeDryRunner } from '../src/intake-drafts.ts';
import { createIntakeEngine } from '../src/intake-engine.ts';
import { createIntakeStore, type IntakeStore } from '../src/intake-flows.ts';
import { checkWebhookAuth, createIntakeWebhooks, fillTemplate, signWebhook, webhookItem } from '../src/intake-webhook.ts';
import { migrate } from '../src/migrate.ts';
import type { IntakeFlow, IntakeGraph } from '../src/protocol.ts';
import { createFakeClock, type FakeClock } from './fake-clock.ts';
import { insertFlowBoard } from './helpers.ts';

/** Sorts what comes in by its kind: bugs start huddles, junk drops, and the rest waits. */
const GRAPH: IntakeGraph = {
  sources: [
    { id: 'hook', kind: 'webhook', name: 'Uptime Kuma', next: 'kind', config: { fields: { title: '$.alert.name', body: 'Down for $.alert.minutes minutes' } } },
    { id: 'gh', kind: 'github', name: 'GitHub', next: 'kind', config: {} },
  ],
  nodes: [
    { id: 'kind', kind: 'rule', name: 'What is it?', config: {}, next: { bug: 'huddle', junk: 'drop' } },
    { id: 'huddle', kind: 'outcome', name: 'Start a huddle', outcome: 'huddle', config: {} },
    { id: 'drop', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} },
  ],
};

const answering = { decide: (node: { id: string }, item: { fields: Record<string, unknown> }) => ({ answer: String(item.fields[node.id]), reason: `${node.id} is ${String(item.fields[node.id])}` }) };

const PAYLOAD = JSON.stringify({ kind: 'bug', alert: { name: 'API down', minutes: 3 } });

describe('the field map', () => {
  const payload = { alert: { name: 'API down', minutes: 3, tags: ['prod', 'eu'], 'the host': 'api-1' }, ok: false, none: null };

  it('fills each JSON path in a template, keeping the rest as written', () => {
    expect(fillTemplate('$.alert.name on $.alert["the host"] ($.alert.tags[1])', payload)).toBe('API down on api-1 (eu)');
    expect(fillTemplate('$.alert.minutes min, ok: $.ok, $.none.', payload)).toBe('3 min, ok: false, .');
    expect(fillTemplate('$.alert.tags', payload)).toBe('["prod","eu"]');
    expect(fillTemplate('$', { a: 1 })).toBe('{"a":1}');
    expect(fillTemplate('costs $5', payload)).toBe('costs $5');
  });

  it('gives nothing for a path the payload lacks, or one into its prototype', () => {
    expect(fillTemplate('[$.alert.missing.deeper]', payload)).toBe('[]');
    expect(fillTemplate('[$.alert.tags[9]]', payload)).toBe('[]');
    expect(fillTemplate('[$.constructor][$.alert.__proto__][$["toString"]]', payload)).toBe('[][][]');
  });

  it('gives nothing for a quoted key with an escape JSON has not, rather than throwing', () => {
    expect(fillTemplate('[$["\\u12"]][$.alert["\\x"]]', payload)).toBe('[][]');
    expect(fillTemplate('$.alert["the\\u0020host"]', payload)).toBe('api-1');
  });

  it("reads a field the map doesn't name from the payload's own key, and keeps only an http or https link", () => {
    const source = { config: { fields: { title: '$.alert.name' } } };
    expect(webhookItem(source, { alert: { name: 'Down' }, body: 'b', from: 'kuma', link: 'https://status.example.com/1' })).toEqual({
      title: 'Down',
      body: 'b',
      from: 'kuma',
      link: 'https://status.example.com/1',
      fields: { alert: { name: 'Down' }, body: 'b', from: 'kuma', link: 'https://status.example.com/1' },
    });
    expect(webhookItem({ config: {} }, { title: 't', link: 'javascript:alert(1)' }).link).toBeNull();
    expect(webhookItem({ config: {} }, { title: 't', link: 'not a url' }).link).toBeNull();
    expect(webhookItem({ config: {} }, { title: 't' })).toMatchObject({ title: 't', body: '', from: '', link: null });
  });
});

describe('checking a signature or token', () => {
  const now = Date.parse('2026-11-29T09:00:00Z');
  const body = Buffer.from(PAYLOAD);
  const signed = (secret: string, at: number, sent = body) => ({ 'x-signature-256': signWebhook(secret, Math.floor(at / 1000), sent), 'x-signature-timestamp': String(Math.floor(at / 1000)) });

  it('takes a good signature, fresh either way within five minutes, and refuses a stale one', () => {
    expect(checkWebhookAuth(signed('s3cret', now), body, 's3cret', now)).toEqual({ ok: true, signature: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(checkWebhookAuth(signed('s3cret', now - 4 * 60_000), body, 's3cret', now).ok).toBe(true);
    expect(checkWebhookAuth(signed('s3cret', now + 4 * 60_000), body, 's3cret', now).ok).toBe(true);
    expect(checkWebhookAuth(signed('s3cret', now - 6 * 60_000), body, 's3cret', now)).toEqual({ ok: false, reason: 'stale' });
    expect(checkWebhookAuth(signed('s3cret', now + 6 * 60_000), body, 's3cret', now)).toEqual({ ok: false, reason: 'stale' });
  });

  it('calls a timestamp in milliseconds stale, once its signature is good', () => {
    const headers = (key: string) => ({ 'x-signature-256': signWebhook(key, now, body), 'x-signature-timestamp': String(now) });
    expect(checkWebhookAuth(headers('s3cret'), body, 's3cret', now)).toEqual({ ok: false, reason: 'stale' });
    expect(checkWebhookAuth(headers('other'), body, 's3cret', now)).toEqual({ ok: false, reason: 'bad-signature' });
    expect(checkWebhookAuth({ ...signed('s3cret', now), 'x-signature-timestamp': '1.7e9' }, body, 's3cret', now)).toEqual({ ok: false, reason: 'bad-signature' });
  });

  it('refuses a signature with the wrong secret, of another body, without its time, or not hex', () => {
    expect(checkWebhookAuth(signed('other', now), body, 's3cret', now)).toEqual({ ok: false, reason: 'bad-signature' });
    expect(checkWebhookAuth(signed('s3cret', now, Buffer.from('{}')), body, 's3cret', now)).toEqual({ ok: false, reason: 'bad-signature' });
    expect(checkWebhookAuth({ 'x-signature-256': signed('s3cret', now)['x-signature-256'] }, body, 's3cret', now)).toEqual({ ok: false, reason: 'bad-signature' });
    expect(checkWebhookAuth({ ...signed('s3cret', now), 'x-signature-256': 'sha256=zz' }, body, 's3cret', now)).toEqual({ ok: false, reason: 'bad-signature' });
  });

  it('takes the secret as a bearer token, and refuses another token or none', () => {
    expect(checkWebhookAuth({ authorization: 'Bearer s3cret' }, body, 's3cret', now)).toEqual({ ok: true, signature: null });
    expect(checkWebhookAuth({ authorization: 'Bearer s3cre' }, body, 's3cret', now)).toEqual({ ok: false, reason: 'bad-token' });
    expect(checkWebhookAuth({}, body, 's3cret', now)).toEqual({ ok: false, reason: 'unsigned' });
  });
});

describe('a webhook source on the hook listener', () => {
  let db: DatabaseSync;
  let clock: FakeClock;
  let store: IntakeStore;
  let flow: IntakeFlow;
  let credentials: ReturnType<typeof createMemoryCredentialStore>;
  let webhooks: ReturnType<typeof createIntakeWebhooks>;
  /** A new module on the same database, as after a daemon restart: nothing in memory, the keychain as it is. */
  let restart: (keychain?: CredentialStore) => void;
  let ingress: HookIngress;
  /** Requests the listener has handed to the source. */
  let received = 0;
  let url: string;
  let secret: string;

  beforeEach(async () => {
    db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    migrate(db);
    insertFlowBoard(db);
    clock = createFakeClock(new Date('2026-11-29T09:00:00Z'));
    store = createIntakeStore(db, clock);
    flow = store.create('fb', 'Inbox', GRAPH, { kind: 'user' });
    credentials = createMemoryCredentialStore();
    // Not started: what comes in waits in the flow, for the test to read.
    const deciders = { rule: answering };
    const engine = createIntakeEngine({ store, clock, deciders, broadcast: () => undefined });
    const dry = createIntakeDryRunner(deciders, clock);
    restart = (keychain = credentials) => {
      webhooks = createIntakeWebhooks({ db, store, credentials: keychain, clock, port: () => ingress.port, put: engine.put, dry });
    };
    restart();
    ingress = await startHookIngress({
      sessionForToken: () => undefined,
      onHook: () => undefined,
      onIntake: (address, request, response) => {
        received += 1;
        void webhooks.serve(address, request, response);
      },
    });
    url = (await webhooks.handlers['intake.webhook']({ flowId: flow.id, sourceId: 'hook' }, undefined)).url;
    secret = (await webhooks.handlers['intake.webhookSecret']({ flowId: flow.id, sourceId: 'hook' }, undefined)).secret;
  });
  afterEach(async () => {
    await ingress.close();
    db.close();
  });

  const signedHeaders = (body: string, at = clock.now(), key = secret) => {
    const timestamp = Math.floor(at / 1000);
    return { 'content-type': 'application/json', 'x-signature-256': signWebhook(key, timestamp, body), 'x-signature-timestamp': String(timestamp) };
  };
  const post = (body: string, headers: Record<string, string> = signedHeaders(body), to = url) => fetch(to, { method: 'POST', headers, body });
  const items = () => store.items(flow.id, { limit: 50 });
  const samples = () => db.prepare('SELECT payload FROM intake_webhook_samples').all().map((row) => row.payload);
  const refused = async () => Object.fromEntries((await webhooks.handlers['intake.webhook']({ flowId: flow.id, sourceId: 'hook' }, undefined)).refused.map((each) => [each.reason, each.count]));

  it('gives the source an address of its name on the loopback listener, and a secret in the keychain', async () => {
    expect(url).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${ingress.port}/in/uptime-kuma-[0-9a-f]{6}$`));
    const address = url.split('/').at(-1)!;
    expect(credentials.secrets.get(`intake-webhook.${address}`)).toBe(secret);
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const again = await webhooks.handlers['intake.webhook']({ flowId: flow.id, sourceId: 'hook' }, undefined);
    expect(again).toEqual({ flowId: flow.id, sourceId: 'hook', url, secretEnd: secret.slice(-4), refused: [], samples: 0 });
    await expect(webhooks.handlers['intake.webhook']({ flowId: flow.id, sourceId: 'gh' }, undefined)).rejects.toThrow(/not a webhook source/);
  });

  it('takes a signed payload, mapping it into an item that waits in the flow, and keeps it as a sample', async () => {
    const response = await post(PAYLOAD);
    expect(response.status).toBe(202);
    const [item] = items();
    expect(await response.json()).toEqual({ item: item!.id });
    expect(item).toMatchObject({ title: 'API down', sourceId: 'hook', status: 'waiting' });
    expect(samples()).toEqual([PAYLOAD]);
  });

  it('takes the secret as a bearer token', async () => {
    const response = await post(PAYLOAD, { 'content-type': 'application/json; charset=utf-8', authorization: `Bearer ${secret}` });
    expect(response.status).toBe(202);
    expect(items()).toHaveLength(1);
  });

  it('refuses a replayed request, even with the same signature a minute later', async () => {
    const headers = signedHeaders(PAYLOAD);
    expect((await post(PAYLOAD, headers)).status).toBe(202);
    clock.advance(60_000);
    const replay = await post(PAYLOAD, headers);
    expect(replay.status).toBe(409);
    expect(items()).toHaveLength(1);
    expect(await refused()).toEqual({ replay: 1 });
  });

  it('takes a request with a query on its address', async () => {
    expect((await post(PAYLOAD, signedHeaders(PAYLOAD), `${url}?from=kuma`)).status).toBe(202);
  });

  it('refuses a request while the keychain has no secret, until the source is asked for one', async () => {
    await credentials.delete([...credentials.secrets.keys()][0]!);
    restart();
    const response = await post(PAYLOAD);
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('API down');
    // Asking for the source makes a new secret at once, without waiting out the minute the missing one is believed.
    const made = (await webhooks.handlers['intake.webhookSecret']({ flowId: flow.id, sourceId: 'hook' }, undefined)).secret;
    expect(made).not.toBe(secret);
    expect(await refused()).toEqual({ 'no-secret': 1 });
    expect((await post(PAYLOAD, signedHeaders(PAYLOAD, clock.now(), made))).status).toBe(202);
    expect(items()).toHaveLength(1);
  });

  it('takes only the new secret after a rotation that raced a request reading the old one, just after a start', async () => {
    // The keychain answers a read with what it held as the read began, but only after the write has landed.
    restart({
      get: async (account) => {
        const held = await credentials.get(account);
        await sleep(150);
        return held;
      },
      set: async (account, value) => {
        await sleep(50);
        await credentials.set(account, value);
      },
      delete: (account) => credentials.delete(account),
    });
    const rotating = webhooks.handlers['intake.webhookSecret']({ flowId: flow.id, sourceId: 'hook', rotate: true }, undefined);
    const during = post(PAYLOAD);
    const { secret: rotated } = await rotating;
    expect((await during).status).toBe(401);
    const later = JSON.stringify({ kind: 'bug', alert: { name: 'API still down', minutes: 9 } });
    expect((await post(later)).status).toBe(401);
    expect((await post(later, signedHeaders(later, clock.now(), rotated))).status).toBe(202);
  });

  it('refuses a request signed more than five minutes ago', async () => {
    const response = await post(PAYLOAD, signedHeaders(PAYLOAD, clock.now() - 6 * 60_000));
    expect(response.status).toBe(401);
    expect(await refused()).toEqual({ stale: 1 });
  });

  it('refuses each bad request with its reason counted, never echoing or keeping its body', async () => {
    const secretBody = JSON.stringify({ kind: 'bug', title: 'hunter2-in-the-body' });
    const cases: [string, Promise<Response>, number][] = [
      ['method', fetch(url, { method: 'PUT', headers: signedHeaders(secretBody), body: secretBody }), 405],
      ['content-type', post(secretBody, { ...signedHeaders(secretBody), 'content-type': 'text/plain' }), 415],
      ['unsigned', post(secretBody, { 'content-type': 'application/json' }), 401],
      ['bad-signature', post(secretBody, signedHeaders(secretBody, clock.now(), 'not-the-secret')), 401],
      ['bad-token', post(secretBody, { 'content-type': 'application/json', authorization: 'Bearer hunter2-in-the-body' }), 401],
      ['not-json', post('hunter2-in-the-body {', signedHeaders('hunter2-in-the-body {')), 400],
      ['not-an-object', post('["hunter2-in-the-body"]', signedHeaders('["hunter2-in-the-body"]')), 400],
    ];
    for (const [reason, sent, status] of cases) {
      const response = await sent;
      expect(response.status, reason).toBe(status);
      expect(await response.text(), reason).not.toContain('hunter2');
    }
    expect(await refused()).toEqual({ method: 1, 'content-type': 1, unsigned: 1, 'bad-signature': 1, 'bad-token': 1, 'not-json': 1, 'not-an-object': 1 });
    expect(items()).toEqual([]);
    expect(samples()).toEqual([]);
  });

  it('refuses a body over 64 KB by its declared length, and one streamed past it without', async () => {
    const big = JSON.stringify({ title: 'x', body: 'y'.repeat(70 * 1024) });
    expect((await post(big)).status).toBe(413);
    const streamed = await new Promise<number>((resolve, reject) => {
      const request = httpRequest(url, { method: 'POST', headers: { ...signedHeaders(big), 'transfer-encoding': 'chunked' } }, (response) => {
        response.resume();
        resolve(response.statusCode!);
      });
      request.on('error', (error: NodeJS.ErrnoException) => (error.code === 'ECONNRESET' || error.code === 'EPIPE' ? resolve(413) : reject(error)));
      for (let at = 0; at < big.length; at += 8 * 1024) request.write(big.slice(at, at + 8 * 1024));
      request.end();
    });
    expect(streamed).toBe(413);
    expect(await refused()).toEqual({ 'too-large': 2 });
    expect(samples()).toEqual([]);
  });

  it('refuses a payload that is too big to be an item once read', async () => {
    // Under 64 KB as sent; each 1e9 is ten digits once read, so its fields are past what an item keeps.
    const body = `{"title":"x","n":[${Array.from({ length: 15_000 }, () => '1e9').join(',')}]}`;
    expect(Buffer.byteLength(body)).toBeLessThan(64 * 1024);
    const response = await post(body);
    expect(response.status).toBe(422);
    expect(await refused()).toEqual({ unusable: 1 });
    expect(samples()).toEqual([]);
  });

  it('answers an address no source has with 404, counting nothing', async () => {
    const response = await post(PAYLOAD, signedHeaders(PAYLOAD), `http://127.0.0.1:${ingress.port}/in/nobody-000000`);
    expect(response.status).toBe(404);
    expect(await refused()).toEqual({});
  });

  it('holds each source to bursts of 10, then 60 an hour', async () => {
    for (let n = 0; n < 10; n += 1) {
      const body = JSON.stringify({ title: `t${n}`, kind: 'bug' });
      expect((await post(body)).status).toBe(202);
    }
    const body = JSON.stringify({ title: 'one too many' });
    const limited = await post(body);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await refused()).toEqual({ 'rate-limit': 1 });
    clock.advance(60_000);
    expect((await post(body)).status).toBe(202);
  });

  /**
   * Opens a POST to the source that sends its headers and part of its body, then waits until the listener has handed it
   * to the source. `finish` sends the rest; `cut` drops the connection, as a client that gives up.
   */
  const hanging = (body: string) =>
    new Promise<{ finish: () => Promise<number>; cut: () => void }>((resolve) => {
      let status: (code: number) => void;
      const answered = new Promise<number>((done) => (status = done));
      const request = httpRequest(url, { method: 'POST', headers: { ...signedHeaders(body), 'content-length': String(Buffer.byteLength(body)) } }, (response) => {
        response.resume();
        status(response.statusCode!);
      });
      // A connection the source cut, or the test did: nothing to answer.
      request.on('error', () => status(0));
      const before = received;
      request.write(body.slice(0, 5));
      request.flushHeaders();
      const taken = () => (received > before ? resolve({ finish: () => (request.end(body.slice(5)), answered), cut: () => request.destroy() }) : setTimeout(taken, 5));
      taken();
    });
  const holding = async (count: number) => {
    const held: Awaited<ReturnType<typeof hanging>>[] = [];
    for (let n = 0; n < count; n += 1) held.push(await hanging(JSON.stringify({ title: `slow ${n}` })));
    return held;
  };
  /** Waits until the source has counted what the listener is still settling. */
  const until = async (check: () => Promise<boolean>) => {
    while (!(await check())) await sleep(5);
  };

  it('turns a source away before reading a body, counting it nowhere on disk, once 30 refusals come at once', async () => {
    for (let n = 0; n < 30; n += 1) expect((await post(PAYLOAD, { 'content-type': 'application/json' })).status).toBe(401);
    const turnedAway = await post(PAYLOAD, signedHeaders(PAYLOAD));
    expect(turnedAway.status).toBe(429);
    expect(Number(turnedAway.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await post(PAYLOAD, { 'content-type': 'text/plain' })).status).toBe(429);
    expect(db.prepare("SELECT count FROM intake_webhook_refusals WHERE reason = 'unsigned'").get()).toEqual({ count: 30 });
    expect(await refused()).toEqual({ unsigned: 30, throttled: 2 });
    // A refusal a fifth of a second: a second on, a signed request is taken again.
    clock.advance(1000);
    expect((await post(PAYLOAD)).status).toBe(202);
  });

  it('lets a sender with the secret as its token past a flood of refusals', async () => {
    for (let n = 0; n < 30; n += 1) expect((await post(PAYLOAD, { 'content-type': 'application/json' })).status).toBe(401);
    expect((await post(PAYLOAD)).status).toBe(429);
    expect((await post(PAYLOAD, { 'content-type': 'application/json', authorization: 'Bearer not-the-secret' })).status).toBe(429);
    expect((await post(PAYLOAD, { 'content-type': 'application/json', authorization: `Bearer ${secret}` })).status).toBe(202);
    expect(await refused()).toEqual({ unsigned: 30, throttled: 2 });
  });

  it('never reads the keychain for a token before the throttle, so a flood of tokens costs no reads', async () => {
    let reads = 0;
    restart({ ...credentials, get: () => ((reads += 1), Promise.reject(new Error('the keychain is locked'))) });
    for (let n = 0; n < 30; n += 1) expect((await post(PAYLOAD, { 'content-type': 'application/json' })).status).toBe(503);
    const before = reads;
    for (let n = 0; n < 5; n += 1) expect((await post(PAYLOAD, { 'content-type': 'application/json', authorization: `Bearer ${secret}` })).status).toBe(429);
    expect(reads).toBe(before);
  });

  it('charges each request a refusal as it comes in, so a process holding every slot it can leaves a signed sender room', async () => {
    // A request is charged a refusal before it is read, and given it back once it proves the secret: 30 held at once
    // spend all 30.
    await holding(30);
    expect((await post(PAYLOAD)).status).toBe(429);
    clock.advance(5000);
    await until(async () => (await refused())['too-slow'] === 30);
    // Five seconds refilled 25, which the holder spends at once on 25 more.
    await holding(25);
    expect((await post(PAYLOAD)).status).toBe(429);
    // While it holds them, the next refusal refilled lets a signed sender in, and is given back, for the next.
    clock.advance(200);
    expect((await post(PAYLOAD)).status).toBe(202);
    expect((await post(JSON.stringify({ title: 'and another' }))).status).toBe(202);
    expect(await refused()).toEqual({ 'too-slow': 30, throttled: 2 });
  });

  it('reads at most 32 requests to a source at once, turning the next away without waiting for its body', async () => {
    await holding(30);
    clock.advance(1000);
    const held = await holding(2);
    // 3 refusals are left, but no slot.
    expect((await post(PAYLOAD)).status).toBe(429);
    expect(await refused()).toEqual({ throttled: 1 });
    // Their senders give up: each slot comes back, the refusal it was charged already spent.
    for (const each of held) each.cut();
    await until(async () => (await refused())['ended-early'] === 2);
    expect((await post(PAYLOAD)).status).toBe(202);
  });

  it('gives a slot back when it refuses a request', async () => {
    await holding(30);
    clock.advance(1000);
    const held = await holding(1);
    for (let n = 0; n < 3; n += 1) expect((await post(PAYLOAD, { 'content-type': 'application/json' })).status).toBe(401);
    expect((await post(PAYLOAD)).status).toBe(202);
    expect(await held[0]!.finish()).toBe(202);
  });

  it('cuts off a body still coming after 5 seconds, giving its slot back', async () => {
    await holding(30);
    clock.advance(1000);
    await holding(2);
    clock.advance(3999);
    expect((await post(PAYLOAD)).status).toBe(429);
    clock.advance(1);
    await until(async () => (await refused())['too-slow'] === 30);
    expect((await post(PAYLOAD)).status).toBe(202);
    clock.advance(1000);
    await until(async () => (await refused())['too-slow'] === 32);
    expect(await refused()).toEqual({ 'too-slow': 32, throttled: 1 });
  });

  it('keeps the newest 20 payloads as samples, newest first', async () => {
    for (let n = 0; n < 22; n += 1) {
      const body = JSON.stringify({ title: `t${n}` });
      expect((await post(body)).status).toBe(202);
      clock.advance(60_000);
    }
    const { samples: kept } = await webhooks.handlers['intake.samples']({ flowId: flow.id, sourceId: 'hook' }, undefined);
    expect(kept.map((each) => JSON.parse(each.payload).title)).toEqual(Array.from({ length: 20 }, (_, n) => `t${21 - n}`));
  });

  it('test-fires a sample or a pasted payload through the flow, starting and keeping nothing', async () => {
    await post(PAYLOAD);
    const [sample] = (await webhooks.handlers['intake.samples']({ flowId: flow.id, sourceId: 'hook' }, undefined)).samples;
    const fired = await webhooks.handlers['intake.webhookTestFire']({ flowId: flow.id, sourceId: 'hook', sample: sample!.id }, undefined);
    expect(fired.end).toEqual({ kind: 'outcome', nodeId: 'huddle', name: 'Start a huddle', outcome: 'huddle' });
    expect(fired.item).toMatchObject({ title: 'API down', sourceId: 'hook' });
    expect(fired.steps.map((step) => [step.kind, step.nodeId, step.answer])).toEqual([['rule', 'kind', 'bug']]);
    const pasted = await webhooks.handlers['intake.webhookTestFire']({ flowId: flow.id, sourceId: 'hook', payload: JSON.stringify({ kind: 'junk', alert: { name: 'Spam' } }) }, undefined);
    expect(pasted.end).toMatchObject({ kind: 'outcome', outcome: 'drop' });
    expect(items()).toHaveLength(1);
    expect(samples()).toHaveLength(1);
    await expect(webhooks.handlers['intake.webhookTestFire']({ flowId: flow.id, sourceId: 'hook', payload: '[1]' }, undefined)).rejects.toThrow(/JSON object/);
    await expect(webhooks.handlers['intake.webhookTestFire']({ flowId: flow.id, sourceId: 'hook', sample: 999 }, undefined)).rejects.toThrow(/no sample 999/);
    await expect(webhooks.handlers['intake.webhookTestFire']({ flowId: flow.id, sourceId: 'hook' }, undefined)).rejects.toThrow(/a sample or a payload/);
  });

  it('rotates the secret, logging it, after which only the new one is taken', async () => {
    const { secret: rotated } = await webhooks.handlers['intake.webhookSecret']({ flowId: flow.id, sourceId: 'hook', rotate: true }, undefined);
    expect(rotated).not.toBe(secret);
    expect(store.logLines(flow.id, 50).some((line) => line.kind === 'secret' && line.detail === 'you rotated the secret of Uptime Kuma')).toBe(true);
    expect((await post(PAYLOAD)).status).toBe(401);
    expect((await post(PAYLOAD, signedHeaders(PAYLOAD, clock.now(), rotated))).status).toBe(202);
  });

  it("lets go of a deleted flow's address and its secret in the keychain", async () => {
    await post(PAYLOAD);
    store.remove(flow.id);
    webhooks.onEvent({ type: 'intake.updated', flowId: flow.id, flow: null } as never);
    await webhooks.prune();
    expect(credentials.secrets.size).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM intake_webhook_samples').get()).toEqual({ n: 0 });
    expect((await post(PAYLOAD)).status).toBe(404);
  });

  /** Saves the flow with `sources`, telling the webhooks as the daemon does. */
  const saveSources = (sources: IntakeGraph['sources']) => {
    flow = store.save(flow.id, flow.version, flow.name, { ...GRAPH, sources }, { kind: 'user' });
    webhooks.onEvent({ type: 'intake.updated', flowId: flow.id, flow });
  };
  const addresses = () => (db.prepare('SELECT address FROM intake_webhooks').all() as { address: string }[]).map((row) => row.address);

  it.each([
    ['taken out of a flow that is kept', [GRAPH.sources[1]!]],
    ['turned into another kind', [{ ...GRAPH.sources[0]!, kind: 'github' as const, config: {} }, GRAPH.sources[1]!]],
  ])('lets go of the address and secret of a source %s, and gives its id new ones if it comes back', async (_, sources) => {
    await post(PAYLOAD);
    saveSources(sources);
    await expect.poll(() => credentials.secrets.size).toBe(0);
    await expect.poll(addresses).toEqual([]);
    expect(samples()).toEqual([]);

    saveSources(GRAPH.sources);
    const again = await webhooks.handlers['intake.webhook']({ flowId: flow.id, sourceId: 'hook' }, undefined);
    expect(again.url).not.toBe(url);
    expect(again.samples).toBe(0);
    expect((await webhooks.handlers['intake.webhookSecret']({ flowId: flow.id, sourceId: 'hook' }, undefined)).secret).not.toBe(secret);
    expect((await post(PAYLOAD)).status).toBe(404);
  });

  it('keeps the address and secret of a source its flow still has, whatever else is saved', async () => {
    saveSources([{ ...GRAPH.sources[0]!, name: 'Kuma', config: {} }]);
    await webhooks.prune();
    expect((await webhooks.handlers['intake.webhook']({ flowId: flow.id, sourceId: 'hook' }, undefined)).url).toBe(url);
    expect((await post(PAYLOAD)).status).toBe(202);
  });

  it('lets go of a source taken out while the daemon was stopped, at the next start', async () => {
    store.save(flow.id, flow.version, flow.name, { ...GRAPH, sources: [GRAPH.sources[1]!] }, { kind: 'user' });
    restart();
    await webhooks.prune();
    expect(credentials.secrets.size).toBe(0);
    expect(addresses()).toEqual([]);
  });

  it('gives a source put back while its old address is being let go a new one, not the one on its way out', async () => {
    restart({ ...credentials, delete: async (account) => (await sleep(50), credentials.delete(account)) });
    saveSources([GRAPH.sources[1]!]);
    await sleep(10);
    saveSources(GRAPH.sources);
    const again = await webhooks.handlers['intake.webhook']({ flowId: flow.id, sourceId: 'hook' }, undefined);
    expect(again.url).not.toBe(url);
    await webhooks.prune();
    expect(addresses()).toEqual([again.url.split('/in/')[1]]);
    expect(credentials.secrets.size).toBe(1);
  });

  it.each([
    ['', () => undefined],
    [', the daemon restarted since', () => restart()],
  ])('never gives a source put back the secret the keychain would not let go of%s', async (_, since) => {
    const locked = { value: true };
    const keychain = { ...credentials, delete: (account: string) => (locked.value ? Promise.reject(new Error('the keychain is locked')) : credentials.delete(account)) };
    restart(keychain);
    // The secret is in memory, as it is once a request has come.
    expect((await post(PAYLOAD)).status).toBe(202);
    saveSources([GRAPH.sources[1]!]);
    await webhooks.prune();
    expect(credentials.secrets.size).toBe(1);
    since();
    saveSources(GRAPH.sources);
    expect((await post(PAYLOAD, { ...signedHeaders(PAYLOAD, clock.now() + 1000) })).status).toBe(404);
    const again = await webhooks.handlers['intake.webhook']({ flowId: flow.id, sourceId: 'hook' }, undefined);
    expect(again.url).not.toBe(url);
    expect(again.samples).toBe(0);
    expect((await webhooks.handlers['intake.webhookSecret']({ flowId: flow.id, sourceId: 'hook' }, undefined)).secret).not.toBe(secret);

    // The old secret goes once the keychain lets it, though the source is back.
    locked.value = false;
    await webhooks.prune();
    expect(addresses()).toEqual([again.url.split('/in/')[1]]);
    expect([...credentials.secrets.values()]).not.toContain(secret);
    expect(credentials.secrets.size).toBe(1);
  });

  it.each([
    ['taken out of its flow', () => saveSources([GRAPH.sources[1]!]), true],
    ['turned into another kind', () => saveSources([{ ...GRAPH.sources[0]!, kind: 'github', config: {} }, GRAPH.sources[1]!]), true],
    [
      'gone with its flow',
      () => {
        store.remove(flow.id);
        webhooks.onEvent({ type: 'intake.updated', flowId: flow.id, flow: null });
      },
      false,
    ],
  ])('lets go of a source %s though the daemon died before the keychain deleted its secret', async (_, go, comesBack) => {
    // The delete never ends, as when the daemon dies in it.
    restart({ ...credentials, delete: () => new Promise<never>(() => {}) });
    go();
    // Off its flow and source at once, with nothing awaited.
    const address = url.split('/in/')[1]!;
    expect(db.prepare('SELECT address, flow_id, source_id FROM intake_webhooks').all()).toEqual([{ address, flow_id: '', source_id: address }]);
    restart();
    if (comesBack) flow = store.save(flow.id, flow.version, flow.name, GRAPH, { kind: 'user' });
    expect((await post(PAYLOAD)).status).toBe(404);

    await webhooks.prune();
    expect(addresses()).toEqual([]);
    expect(credentials.secrets.size).toBe(0);
    if (comesBack) expect((await webhooks.handlers['intake.webhook']({ flowId: flow.id, sourceId: 'hook' }, undefined)).url).not.toBe(url);
  });

  it('gives a source put back while the keychain is busy a new address, and lets go of the old one', async () => {
    restart({ ...credentials, get: async (account) => (await sleep(50), credentials.get(account)) });
    const reading = webhooks.handlers['intake.webhookSecret']({ flowId: flow.id, sourceId: 'hook' }, undefined);
    saveSources([GRAPH.sources[1]!]);
    saveSources(GRAPH.sources);
    const again = await webhooks.handlers['intake.webhook']({ flowId: flow.id, sourceId: 'hook' }, undefined);
    await reading;
    expect(again.url).not.toBe(url);
    await webhooks.prune();
    expect(addresses()).toEqual([again.url.split('/in/')[1]]);
    expect([...credentials.secrets.values()]).not.toContain(secret);
  });

  it('answers 404 at an address while the keychain lets go of its secret, the source back or not', async () => {
    restart({ ...credentials, delete: async (account) => (await sleep(200), credentials.delete(account)) });
    await webhooks.handlers['intake.webhookSecret']({ flowId: flow.id, sourceId: 'hook' }, undefined);
    saveSources([GRAPH.sources[1]!]);
    expect((await post(PAYLOAD)).status).toBe(404);
    saveSources(GRAPH.sources);
    expect((await post(PAYLOAD)).status).toBe(404);
    expect(credentials.secrets.size).toBe(1);
    expect(items()).toHaveLength(0);
    await webhooks.prune();
  });

  it('turns away a request still being checked as its source was taken out and put back', async () => {
    let checking = () => {};
    const started = new Promise<void>((resolve) => (checking = resolve));
    restart({ ...credentials, get: async (account) => (checking(), await sleep(50), credentials.get(account)) });
    const posting = post(PAYLOAD);
    await started;
    saveSources([GRAPH.sources[1]!]);
    saveSources(GRAPH.sources);
    expect((await posting).status).toBe(404);
    expect(items()).toHaveLength(0);
    await webhooks.prune();
  });

  it('leaves no secret behind when its flow is deleted while one is being made', async () => {
    await credentials.delete([...credentials.secrets.keys()][0]!);
    restart({ ...credentials, get: async (account) => (await sleep(50), credentials.get(account)) });
    const asking = webhooks.handlers['intake.webhookSecret']({ flowId: flow.id, sourceId: 'hook' }, undefined);
    store.remove(flow.id);
    // The delete waits its turn behind the make, so it deletes what the make wrote.
    await webhooks.prune();
    expect((await asking).secret).toMatch(/^[\w-]{43}$/);
    expect(credentials.secrets.size).toBe(0);
  });

  it("keeps a gone flow's address while the keychain won't let go of its secret, and tries again at the next prune", async () => {
    restart({ ...credentials, delete: () => Promise.reject(new Error('the keychain is locked')) });
    store.remove(flow.id);
    await webhooks.prune();
    expect(credentials.secrets.size).toBe(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM intake_webhooks').get()).toEqual({ n: 1 });
    restart();
    await webhooks.prune();
    expect(credentials.secrets.size).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM intake_webhooks').get()).toEqual({ n: 0 });
  });
});
