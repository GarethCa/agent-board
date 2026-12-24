// An intake flow's webhook sources (ADR-0029): each has an address of its own on the daemon's 127.0.0.1 hook listener,
// `/in/<address>`, and a secret in the keychain. Anything that can send a webhook posts JSON to it, signed with the
// secret or bearing it. A request is checked (method, content type, size, then its signature, age and the source's
// rate) before its JSON is read; one refused is counted by why, and its body is never kept nor echoed. One taken is
// kept as a sample (the newest 20), made into an item by the source's field map, and put into the flow.
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import type { CredentialStore } from '@agent-board/tracker';
import type { Clock } from './clock.ts';
import { readBodyBytes, reply } from './hook-ingress.ts';
import type { IntakeDryRunner } from './intake-drafts.ts';
import { intakeItemInput, type IntakeStore } from './intake-flows.ts';
import { invalidParams, optionalBooleanParam, optionalCountParam, optionalStringParam, paramsObject, stringParam } from './params.ts';
import {
  MAX_INTAKE_WEBHOOK_BYTES,
  MAX_INTAKE_WEBHOOK_SAMPLES,
  type DaemonEvent,
  type DaemonMethods,
  type IntakeItem,
  type IntakeItemInput,
  type IntakeItemSummary,
  type IntakeSample,
  type IntakeSource,
  type IntakeTestFire,
  type IntakeWebhook,
  type IntakeWebhookRefusal,
} from './protocol.ts';
import { createRateLimiter } from './rate-limiter.ts';
import type { RpcHandlers } from './rpc.ts';

type WebhookMethods = Pick<DaemonMethods, 'intake.webhook' | 'intake.webhookSecret' | 'intake.samples' | 'intake.webhookTestFire'>;

/** The signature header: `sha256=<hex>`, the HMAC-SHA256 with the secret of `<timestamp>.<body>`. */
const SIGNATURE_HEADER = 'x-signature-256';
/** When the request was signed, in whole seconds since the epoch; signed with the body, so it can't be changed. */
const TIMESTAMP_HEADER = 'x-signature-timestamp';
/** How far a signature's time may be from now, either way; one already taken in it is a replay. */
const REPLAY_WINDOW_MS = 5 * 60 * 1000;
/** Each source's rate: bursts of 10, then 60 an hour. */
const WEBHOOK_RATE = { burst: 10, perSecond: 60 / 3600 };
/**
 * Each source's refusals: past bursts of 30, then 5 a second, its requests are turned away before anything of them is
 * read or written, so a process without the secret can't make each one cost a body, a signature check and a write. A
 * request is charged one as it comes in, and given it back once it proves the secret, so a request being read has paid.
 */
const REFUSAL_RATE = { burst: 30, perSecond: 5 };
/** How long a request may take to send its body, once the source has started reading it. */
const READ_DEADLINE_MS = 5_000;
/**
 * The requests to one source read at once. Each was charged a refusal as it came in and is cut off at the deadline, so
 * holding them all would take more refusals each deadline than the source refills: a process can hold about 25 of
 * them, and does so only by spending every refusal, as a flood does.
 */
const MAX_IN_FLIGHT = 32;
/** What the keychain files a source's secret under, with its address after. */
const KEYCHAIN_PREFIX = 'intake-webhook.';
/** How long a secret the keychain didn't have is taken as missing, so a flood of requests reads the keychain once. */
const MISSING_SECRET_MS = 60_000;
const ADDRESS = /^[a-z0-9][a-z0-9-]{0,63}$/;
const DEFAULT_FIELDS = { title: '$.title', body: '$.body', from: '$.from', link: '$.link' } as const;
type FieldName = keyof typeof DEFAULT_FIELDS;

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const iso = (ms: number) => new Date(ms).toISOString();

/** The signature a sender puts in `X-Signature-256` for `body`, signed at `timestamp` (seconds since the epoch). */
export function signWebhook(secret: string, timestamp: number | string, body: string | Buffer): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.`).update(body).digest('hex')}`;
}

// --- The field map ---------------------------------------------------------------------------------------------------

/** A JSON path in a field's template: `$` then `.key`, `[0]` or `["any key"]`, one or more times. */
const PATH = /\$((?:\.[A-Za-z_][\w-]*|\[\d+\]|\["(?:[^"\\]|\\.)*"\])+)/g;
const SEGMENT = /\.([A-Za-z_][\w-]*)|\[(\d+)\]|\["((?:[^"\\]|\\.)*)"\]/g;

/** A `["…"]` segment's key, its escapes read as JSON's; undefined for an escape JSON has not (`\u12`, `\x`). */
function quotedKey(quoted: string): string | undefined {
  try {
    return JSON.parse(`"${quoted}"`) as string;
  } catch {
    return undefined;
  }
}

/** The value at `path` (as `PATH` matches it, without its `$`) in `payload`; only its own keys, never its prototype's. */
function jsonPathValue(payload: unknown, path: string): unknown {
  let at: unknown = payload;
  for (const [, key, index, quoted] of path.matchAll(SEGMENT)) {
    if (index !== undefined) {
      at = Array.isArray(at) ? at[Number(index)] : undefined;
    } else {
      const name = key ?? quotedKey(quoted!);
      at = name !== undefined && isObject(at) && Object.hasOwn(at, name) ? at[name] : undefined;
    }
    if (at === undefined) return undefined;
  }
  return at;
}

const asText = (value: unknown): string => {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
};

/**
 * A field's template filled from `payload`: each JSON path in it (`$.alert.name`, `$.tags[0]`, `$["a key"]`) gives way
 * to the value there, as text; the rest is kept as written. `$` alone is the whole payload.
 */
export function fillTemplate(template: string, payload: unknown): string {
  if (template.trim() === '$') return asText(payload);
  return template.replace(PATH, (_, path: string) => asText(jsonPathValue(payload, path)));
}

/** A link an item may carry: http or https only, so nothing else is ever opened from one. */
function webLink(text: string): string | null {
  try {
    const url = new URL(text.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/** Text cut to at most `max` bytes of UTF-8, at a character's end. */
function cutBytes(text: string, max: number): string {
  if (Buffer.byteLength(text) <= max) return text;
  let cut = Buffer.from(text).subarray(0, max).toString('utf8');
  while (Buffer.byteLength(cut) > max || cut.endsWith('�')) cut = cut.slice(0, -1);
  return cut;
}

/** A source's field map: a template for each of an item's title, body, from and link. */
export type IntakeFieldMap = Record<FieldName, string>;

/** The field map in effect for a source: its config's `fields`, each it doesn't set taken from `defaults`. */
export function fieldMapOf(config: Record<string, unknown>, defaults: IntakeFieldMap): IntakeFieldMap {
  const map = isObject(config.fields) ? config.fields : {};
  const field = (name: FieldName) => (typeof map[name] === 'string' ? map[name] : defaults[name]);
  return { title: field('title'), body: field('body'), from: field('from'), link: field('link') };
}

/**
 * What a source makes of a payload by its field map (`fieldMapOf`). The whole payload is the item's fields, for rules
 * to test. A link that isn't http or https is left out.
 */
export function mappedItem(map: IntakeFieldMap, payload: Record<string, unknown>): IntakeItemInput {
  return {
    title: fillTemplate(map.title, payload),
    body: cutBytes(fillTemplate(map.body, payload), MAX_INTAKE_WEBHOOK_BYTES),
    from: fillTemplate(map.from, payload),
    link: webLink(fillTemplate(map.link, payload)),
    fields: payload,
  };
}

/**
 * What a webhook source makes of a payload, by the field map in its config (`fields`: a template for each of title,
 * body, from and link). A field it doesn't map is read from the payload's own key of that name.
 */
export function webhookItem(source: Pick<IntakeSource, 'config'>, payload: Record<string, unknown>): IntakeItemInput {
  return mappedItem(fieldMapOf(source.config, DEFAULT_FIELDS), payload);
}

// --- Checking a request ----------------------------------------------------------------------------------------------

/** Whether a request carries the secret: its signature good and fresh (with the signature, for the replay check), or the secret as its bearer token. */
export type WebhookAuth = { ok: true; signature: string | null } | { ok: false; reason: IntakeWebhookRefusal };

const header = (headers: IncomingHttpHeaders, name: string) => {
  const value = headers[name];
  return typeof value === 'string' ? value : undefined;
};

const sameBytes = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);
const digest = (text: string) => createHash('sha256').update(text).digest();

/**
 * Checks a request's signature or bearer token against `secret`. A signature is `sha256=<hex>` of `<timestamp>.<body>`,
 * its timestamp in `X-Signature-Timestamp` in Unix seconds, no more than 5 minutes from `now` either way. Any other
 * number, one in milliseconds too, is stale. Compared in constant time.
 */
export function checkWebhookAuth(headers: IncomingHttpHeaders, body: Buffer, secret: string, now: number): WebhookAuth {
  const signature = header(headers, SIGNATURE_HEADER);
  if (signature !== undefined) {
    const given = /^sha256=([0-9a-f]{64})$/i.exec(signature.trim())?.[1];
    const timestamp = header(headers, TIMESTAMP_HEADER)?.trim();
    if (given === undefined || timestamp === undefined || !/^\d+$/.test(timestamp)) return { ok: false, reason: 'bad-signature' };
    const expected = Buffer.from(signWebhook(secret, timestamp, body).slice('sha256='.length), 'hex');
    if (!sameBytes(Buffer.from(given, 'hex'), expected)) return { ok: false, reason: 'bad-signature' };
    if (Math.abs(now - Number(timestamp) * 1000) > REPLAY_WINDOW_MS) return { ok: false, reason: 'stale' };
    return { ok: true, signature: given.toLowerCase() };
  }
  const token = /^Bearer (\S+)$/i.exec(header(headers, 'authorization') ?? '')?.[1];
  if (token === undefined) return { ok: false, reason: 'unsigned' };
  // Digests first, so the comparison takes as long whatever the token's length.
  if (!sameBytes(digest(token), digest(secret))) return { ok: false, reason: 'bad-token' };
  return { ok: true, signature: null };
}

const isJson = (contentType: string | undefined) => (contentType ?? '').split(';')[0]!.trim().toLowerCase() === 'application/json';

/** A new secret: 32 random bytes, as base64url, which the keychain takes as it is. */
const newSecret = () => randomBytes(32).toString('base64url');

/** A source's address: its name as a slug, then six random hex digits, so it can't be guessed from the name. */
function newAddress(name: string): string {
  const slug =
    name
      .normalize('NFKD')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+/, '')
      .slice(0, 32)
      .replace(/-+$/, '') || 'webhook';
  return `${slug}-${randomBytes(3).toString('hex')}`;
}

// --- The sources ---------------------------------------------------------------------------------------------------

interface WebhookRow {
  address: string;
  flow_id: string;
  source_id: string;
}

export interface IntakeWebhooksOptions {
  db: DatabaseSync;
  store: IntakeStore;
  /** Where each source's secret is kept: the keychain. */
  credentials: CredentialStore;
  clock: Clock;
  /** The hook listener's port, for a source's URL. */
  port(): number;
  /** Puts an item into a flow (the engine's `put`). */
  put(flowId: string, sourceId: string, input: IntakeItemInput): IntakeItemSummary;
  /** Runs an item through a flow with nothing stored, routed or started, as `intake.testFire` does. */
  dry: IntakeDryRunner;
  log?(message: string): void;
}

export function createIntakeWebhooks(options: IntakeWebhooksOptions) {
  const { db, store, credentials, clock } = options;
  const selectByAddress = db.prepare('SELECT address, flow_id, source_id FROM intake_webhooks WHERE address = ?');
  const selectBySource = db.prepare('SELECT address, flow_id, source_id FROM intake_webhooks WHERE flow_id = ? AND source_id = ?');
  const selectAll = db.prepare('SELECT address, flow_id, source_id FROM intake_webhooks');
  const insertWebhook = db.prepare('INSERT INTO intake_webhooks (address, flow_id, source_id, created_at) VALUES (?, ?, ?, ?)');
  // No flow has an empty id, and its own address keeps the row unique. An older daemon reads it as a row whose flow has
  // gone: nothing is at its address, and its next prune deletes the secret and the row.
  const letGo = db.prepare("UPDATE intake_webhooks SET flow_id = '', source_id = address WHERE address = ?");
  const deleteWebhook = db.prepare('DELETE FROM intake_webhooks WHERE address = ?');
  const countRefusal = db.prepare(
    'INSERT INTO intake_webhook_refusals (address, reason, count, last_at) VALUES (?, ?, 1, ?) ON CONFLICT (address, reason) DO UPDATE SET count = count + 1, last_at = excluded.last_at',
  );
  const selectRefusals = db.prepare('SELECT reason, count, last_at FROM intake_webhook_refusals WHERE address = ? ORDER BY reason');
  const insertSample = db.prepare('INSERT INTO intake_webhook_samples (address, at, payload) VALUES (?, ?, ?)');
  const trimSamples = db.prepare(
    'DELETE FROM intake_webhook_samples WHERE address = ? AND id NOT IN (SELECT id FROM intake_webhook_samples WHERE address = ? ORDER BY id DESC LIMIT ?)',
  );
  const selectSamples = db.prepare('SELECT id, at, payload FROM intake_webhook_samples WHERE address = ? ORDER BY id DESC');
  const selectSample = db.prepare('SELECT id, at, payload FROM intake_webhook_samples WHERE address = ? AND id = ?');
  const sampleCount = db.prepare('SELECT COUNT(*) AS n FROM intake_webhook_samples WHERE address = ?');

  const limiter = createRateLimiter(WEBHOOK_RATE, () => clock.now());
  const refusals = createRateLimiter(REFUSAL_RATE, () => clock.now());
  /** Each source's requests being read now. */
  const inFlight = new Map<string, number>();
  /** Each source's requests turned away by `refusals` or `MAX_IN_FLIGHT`: in memory, as writing them is what they save. */
  const throttled = new Map<string, { count: number; at: number }>();
  /** Each source's secret as last read from or put in the keychain, so a request costs no keychain read. */
  const secrets = new Map<string, string>();
  /** Each source's signatures taken in the replay window, with when each may be forgotten. */
  const seen = new Map<string, Map<string, number>>();
  /** Addresses the keychain had no secret for, with until when that is believed. */
  const missing = new Map<string, number>();
  /** The keychain read, write or delete under way for an address: one at a time, so none undoes a later one. */
  const pending = new Map<string, Promise<unknown>>();

  const account = (address: string) => `${KEYCHAIN_PREFIX}${address}`;

  /** The flow's webhook source `sourceId`, or a refusal saying why there is none. */
  const webhookSource = (flowId: string, sourceId: string) => {
    const flow = store.mustFlow(flowId);
    const source = flow.graph.sources.find((each) => each.id === sourceId);
    if (source === undefined) throw invalidParams(`the flow ${flow.name} has no source ${sourceId}`);
    if (source.kind !== 'webhook') throw invalidParams(`${source.name} is not a webhook source`);
    return { flow, source };
  };

  /** The source's address, made the first time it is asked for. */
  const addressOf = (flowId: string, source: IntakeSource): string => {
    const row = selectBySource.get(flowId, source.id) as WebhookRow | undefined;
    if (row !== undefined) return row.address;
    for (;;) {
      const address = newAddress(source.name);
      if (selectByAddress.get(address) !== undefined) continue;
      insertWebhook.run(address, flowId, source.id, clock.now());
      return address;
    }
  };

  /** The source at `address`, if its flow still has it as a webhook source. */
  const sourceAt = (address: string) => {
    const row = selectByAddress.get(address) as WebhookRow | undefined;
    const flow = row === undefined ? undefined : store.flow(row.flow_id);
    const source = flow?.graph.sources.find((each) => each.id === row!.source_id);
    return source?.kind === 'webhook' ? { flowId: flow!.id, source } : undefined;
  };

  /**
   * Runs `work` on the keychain for `address` once nothing else is: a read that started before a rotation can't then
   * put the old secret back in memory over the new one, and a delete can't race a new secret in.
   */
  const keychainTurn = async <T>(address: string, work: () => Promise<T>): Promise<T> => {
    for (let busy = pending.get(address); busy !== undefined; busy = pending.get(address)) await busy.catch(() => undefined);
    const turn = work().finally(() => pending.get(address) === turn && pending.delete(address));
    pending.set(address, turn);
    return turn;
  };

  /** The secret at `address` if memory knows it, or that the keychain has none; undefined when it must be read. */
  const remembered = (address: string, make: boolean): { secret: string | undefined } | undefined => {
    const known = secrets.get(address);
    if (known !== undefined) return { secret: known };
    if (!make && (missing.get(address) ?? 0) > clock.now()) return { secret: undefined };
    return undefined;
  };

  /** The secret at `address`: from memory, else the keychain; with `make`, a new one if the keychain has none. */
  const secretAt = async (address: string, make: boolean): Promise<string | undefined> => {
    const known = remembered(address, make);
    if (known !== undefined) return known.secret;
    return keychainTurn(address, async () => {
      // Another turn may have read or made it while this one waited.
      const since = remembered(address, make);
      if (since !== undefined) return since.secret;
      let secret = await credentials.get(account(address));
      if (secret === undefined && make) {
        secret = newSecret();
        await credentials.set(account(address), secret);
      }
      if (secret === undefined) {
        missing.set(address, clock.now() + MISSING_SECRET_MS);
      } else {
        secrets.set(address, secret);
        missing.delete(address);
      }
      return secret;
    });
  };

  const refuse = (address: string, reason: IntakeWebhookRefusal) => {
    try {
      countRefusal.run(address, reason, clock.now());
    } catch (error) {
      // The source went as the request came in: nothing to count it on.
      options.log?.(`could not count a refused intake webhook request: ${(error as Error).message}`);
    }
  };

  /** Whether `signature` was taken at `address` in the replay window; forgets the ones past it. */
  const replayed = (address: string, signature: string) => {
    const taken = seen.get(address);
    if (taken === undefined) return false;
    const now = clock.now();
    for (const [each, until] of taken) if (until <= now) taken.delete(each);
    return taken.has(signature);
  };
  const remember = (address: string, signature: string) => {
    const taken = seen.get(address) ?? new Map<string, number>();
    // A timestamp may be up to the window ahead of now, so keep it twice as long as the window.
    taken.set(signature, clock.now() + 2 * REPLAY_WINDOW_MS);
    seen.set(address, taken);
  };

  /**
   * Deletes the secret of an address let go of, then its row, samples and counts. The row stays until the keychain has
   * let go too, so a failed delete is tried again at the next prune.
   */
  const forget = (address: string) =>
    keychainTurn(address, async () => {
      await credentials.delete(account(address));
      deleteWebhook.run(address);
      secrets.delete(address);
      missing.delete(address);
      seen.delete(address);
      limiter.forget(address);
      refusals.forget(address);
      throttled.delete(address);
    }).catch((error: unknown) => options.log?.(`could not delete the secret of intake webhook ${address}: ${(error as Error).message}`));

  /**
   * Forgets every source whose flow has gone, or no longer has it as a webhook source. Each row is first taken off its
   * flow and source, before anything is awaited: from then on nothing is at its address, and a source put back under
   * the same id gets a new one, however long the keychain takes or if it refuses.
   */
  const prune = async (): Promise<void> => {
    try {
      const gone = (selectAll.all() as unknown as WebhookRow[]).filter((row) => sourceAt(row.address) === undefined);
      for (const row of gone) letGo.run(row.address);
      await Promise.all(gone.map((row) => forget(row.address)));
    } catch (error) {
      // The database closed as the daemon stopped: the next start prunes.
      options.log?.(`could not prune intake webhooks: ${(error as Error).message}`);
    }
  };

  /**
   * Whether a request's bearer token is the source's secret, which its headers alone show. Such a sender is let past
   * the source's refusals and its cap on requests at once; a signature needs the body, so a signed one is not. Only a
   * secret already in memory is used: the keychain is read behind the throttle, never before it.
   */
  const holdsSecret = (address: string, headers: IncomingHttpHeaders): boolean => {
    const secret = secrets.get(address);
    if (secret === undefined || header(headers, SIGNATURE_HEADER) !== undefined || !/^Bearer /i.test(header(headers, 'authorization') ?? '')) return false;
    return checkWebhookAuth(headers, Buffer.alloc(0), secret, clock.now()).ok;
  };

  /**
   * A request to `address`, as the hook listener got it. A source past its refusals, or reading as many requests as it
   * may at once, turns it away first, unless its token is the secret. Then its method, content type and declared size
   * are checked before its body is read, and a body still coming after 5 seconds is cut off; its signature or token
   * and the source's rate are checked before its JSON is. A refusal says why in a line and never holds the body.
   */
  async function serve(address: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const at = ADDRESS.test(address) ? sourceAt(address) : undefined;
    if (at === undefined) return reply(response, 404, 'no intake source has this address');
    const trusted = holdsSecret(address, request.headers);
    const reading = inFlight.get(address) ?? 0;
    if (!trusted && (reading >= MAX_IN_FLIGHT || !refusals.take(address).ok)) {
      throttled.set(address, { count: (throttled.get(address)?.count ?? 0) + 1, at: clock.now() });
      return reply(response, 429, 'too many requests: try again later', { 'retry-after': '1' });
    }
    inFlight.set(address, reading + 1);
    try {
      await read(address, at, request, response, !trusted);
    } finally {
      const left = (inFlight.get(address) ?? 1) - 1;
      if (left > 0) inFlight.set(address, left);
      else inFlight.delete(address);
    }
  }

  /** `charged`: whether the request was charged a refusal as it came in, to be given back once it proves the secret. */
  async function read(
    address: string,
    at: NonNullable<ReturnType<typeof sourceAt>>,
    request: IncomingMessage,
    response: ServerResponse,
    charged: boolean,
  ): Promise<void> {
    const refused = (reason: IntakeWebhookRefusal, status: number, message: string, headers?: Record<string, string>) => {
      refuse(address, reason);
      reply(response, status, message, headers);
    };
    if (request.method !== 'POST') return refused('method', 405, 'use POST', { allow: 'POST' });
    if (!isJson(request.headers['content-type'])) return refused('content-type', 415, 'send JSON, as application/json');
    const declared = Number(request.headers['content-length']);
    if (declared > MAX_INTAKE_WEBHOOK_BYTES) return refused('too-large', 413, `the body is over ${MAX_INTAKE_WEBHOOK_BYTES / 1024} KB`);
    let late = false;
    const cancel = clock.setTimer(() => {
      late = true;
      // Answered first, then the connection dropped, so the slot comes back whatever the sender does next.
      response.once('finish', () => request.destroy());
      reply(response, 408, `the body took over ${READ_DEADLINE_MS / 1000} seconds`);
    }, READ_DEADLINE_MS);
    let body: Buffer;
    try {
      body = await readBodyBytes(request, MAX_INTAKE_WEBHOOK_BYTES);
    } catch (error) {
      if ((error as Error).message === 'too large') return refused('too-large', 413, `the body is over ${MAX_INTAKE_WEBHOOK_BYTES / 1024} KB`);
      if (late) return refuse(address, 'too-slow');
      return refused('ended-early', 400, 'the request ended early');
    } finally {
      cancel();
    }
    // The deadline answered it already: a body that ended as the 408 went out is not taken.
    if (late) return refuse(address, 'too-slow');
    let secret: string | undefined;
    try {
      secret = await secretAt(address, false);
    } catch (error) {
      options.log?.(`could not read the secret of intake webhook ${address}: ${(error as Error).message}`);
    }
    // Its source went while the body or the secret was read: one put back since has another address and secret.
    if (sourceAt(address) === undefined) return reply(response, 404, 'no intake source has this address');
    if (secret === undefined) return refused('no-secret', 503, 'this source has no secret to check requests by');
    const auth = checkWebhookAuth(request.headers, body, secret, clock.now());
    if (!auth.ok) return refused(auth.reason, 401, auth.reason === 'stale' ? 'the signature is more than 5 minutes from now' : 'the signature or token is not right');
    if (auth.signature !== null && replayed(address, auth.signature)) return refused('replay', 409, 'this request was taken already');
    if (charged) refusals.give(address);
    let payload: unknown;
    try {
      payload = JSON.parse(body.toString('utf8'));
    } catch {
      return refused('not-json', 400, 'the body is not JSON');
    }
    if (!isObject(payload)) return refused('not-an-object', 400, 'the body must be a JSON object');
    const take = limiter.take(address);
    if (!take.ok) return refused('rate-limit', 429, 'too many requests: try again later', { 'retry-after': String(Math.ceil(take.retryAfterMs / 1000)) });
    if (auth.signature !== null) remember(address, auth.signature);
    let item: IntakeItemSummary;
    try {
      item = options.put(at.flowId, at.source.id, webhookItem(at.source, payload));
    } catch (error) {
      // The item was refused as too big once mapped, or the flow went: say only that, never what was sent.
      options.log?.(`intake webhook ${address} could not put an item: ${(error as Error).message}`);
      return refused('unusable', 422, 'the payload could not be made into an item');
    }
    insertSample.run(address, clock.now(), body.toString('utf8'));
    trimSamples.run(address, address, MAX_INTAKE_WEBHOOK_SAMPLES);
    if (!response.headersSent) response.writeHead(202, { 'content-type': 'application/json' }).end(JSON.stringify({ item: item.id }));
  }

  const sourceParams = (params: unknown) => {
    const fields = paramsObject(params);
    return { fields, ...webhookSource(stringParam(fields, 'flowId'), stringParam(fields, 'sourceId')) };
  };

  const handlers: RpcHandlers<WebhookMethods, unknown> = {
    'intake.webhook': async (params): Promise<IntakeWebhook> => {
      const { flow, source } = sourceParams(params);
      const address = addressOf(flow.id, source);
      const secret = await secretAt(address, true);
      const refused = selectRefusals.all(address) as unknown as { reason: IntakeWebhookRefusal; count: number; last_at: number }[];
      return {
        flowId: flow.id,
        sourceId: source.id,
        url: `http://127.0.0.1:${options.port()}/in/${address}`,
        secretEnd: secret === undefined ? null : secret.slice(-4),
        refused: [
          ...refused.map((row) => ({ reason: row.reason, count: row.count, lastAt: iso(row.last_at) })),
          ...[throttled.get(address)].flatMap((each) => (each === undefined ? [] : [{ reason: 'throttled' as const, count: each.count, lastAt: iso(each.at) }])),
        ],
        samples: (sampleCount.get(address) as { n: number }).n,
      };
    },
    'intake.webhookSecret': async (params) => {
      const { fields, flow, source } = sourceParams(params);
      const address = addressOf(flow.id, source);
      if (optionalBooleanParam(fields, 'rotate') !== true) return { secret: (await secretAt(address, true))! };
      const secret = await keychainTurn(address, async () => {
        const made = newSecret();
        await credentials.set(account(address), made);
        secrets.set(address, made);
        missing.delete(address);
        seen.delete(address);
        return made;
      });
      store.log(flow.id, 'secret', { kind: 'user' }, `you rotated the secret of ${source.name}`);
      return { secret };
    },
    'intake.samples': (params) => {
      const { flow, source } = sourceParams(params);
      const row = selectBySource.get(flow.id, source.id) as WebhookRow | undefined;
      const rows = row === undefined ? [] : (selectSamples.all(row.address) as unknown as { id: number; at: number; payload: string }[]);
      return { samples: rows.map((each): IntakeSample => ({ id: each.id, at: iso(each.at), payload: each.payload })) };
    },
    'intake.webhookTestFire': async (params) => {
      const { fields, flow, source } = sourceParams(params);
      const sampleId = optionalCountParam(fields, 'sample');
      const pasted = optionalStringParam(fields, 'payload');
      if ((sampleId === undefined) === (pasted === undefined)) throw invalidParams('give a sample or a payload to test-fire');
      let text = pasted;
      if (sampleId !== undefined) {
        const row = selectBySource.get(flow.id, source.id) as WebhookRow | undefined;
        const sample = row === undefined ? undefined : (selectSample.get(row.address, sampleId) as { payload: string } | undefined);
        if (sample === undefined) throw invalidParams(`${source.name} keeps no sample ${sampleId}`);
        text = sample.payload;
      }
      if (Buffer.byteLength(text!) > MAX_INTAKE_WEBHOOK_BYTES) throw invalidParams(`a payload is at most ${MAX_INTAKE_WEBHOOK_BYTES / 1024} KB`);
      let payload: unknown;
      try {
        payload = JSON.parse(text!);
      } catch {
        throw invalidParams('the payload is not JSON');
      }
      if (!isObject(payload)) throw invalidParams('the payload must be a JSON object');
      let input: IntakeItemInput;
      try {
        input = intakeItemInput(webhookItem(source, payload));
      } catch (error) {
        throw invalidParams((error as Error).message);
      }
      const now = iso(clock.now());
      const item: IntakeItem = { ...input, id: `intake-sample:${randomUUID()}`, flowId: flow.id, sourceId: source.id, status: 'waiting', version: null, outcome: null, reason: null, receivedAt: now, endedAt: null, waitingAt: null };
      const result: IntakeTestFire = { flowId: flow.id, version: flow.version, item: { title: item.title, from: item.from, sourceId: item.sourceId }, ...(await options.dry.run(flow, item)) };
      return result;
    },
  };

  return {
    serve,
    handlers,
    /** Lets go of every source that has gone from its flow, or with it, as the daemon starts. */
    prune,
    /** Lets go of a deleted flow's sources, and of those a saved flow no longer has. */
    onEvent(event: DaemonEvent) {
      if (event.type === 'intake.updated' && event.live === undefined) void prune();
    },
  };
}
