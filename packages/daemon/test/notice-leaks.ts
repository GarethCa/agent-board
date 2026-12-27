import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, vi } from 'vitest';
import type { CredentialStore } from '@agent-board/tracker';
import { createMemoryCredentialStore } from '@agent-board/tracker/testing';
import type { DaemonEvent, DaemonMethods, NoticeEvent } from '../src/protocol.ts';
import { connectTestClient, tempDataDir } from './helpers.ts';
import { agentOn, startNoticesDaemon } from './notice-agents.ts';

/** Every way `secret` can be written down: as it is, and as base64 wherever in a longer text it starts. */
export function traces(secret: string): string[] {
  const base64 = [0, 1, 2].map((offset) => {
    const encoded = Buffer.from(' '.repeat(offset) + secret).toString('base64');
    // Without the characters at either end that also hold what is beside it.
    return encoded.slice(Math.ceil((offset * 8) / 6), Math.floor(((offset + secret.length) * 8) / 6));
  });
  return [secret, ...base64, ...base64.map((each) => each.replaceAll('+', '-').replaceAll('/', '_'))];
}

const holds = (text: string, secrets: readonly string[]) => secrets.some((secret) => traces(secret).some((trace) => text.includes(trace)));

function filesIn(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? filesIn(join(folder, entry.name)) : entry.isFile() ? [join(folder, entry.name)] : []));
}

type NewChannel = DaemonMethods['notices.addChannel']['params']['channel'];

export interface LeakCase {
  /** A channel whose secrets are all in `secrets`. */
  channel: NewChannel;
  /** Details of the kind that are refused, with a secret in each. */
  refused: NewChannel[];
  /** The secrets, each long enough to be found in base64. */
  secrets: string[];
  /** Makes the server answer with a status, and its secrets in all it says. */
  answer(status: number): void;
  /** How many posts the server has had. */
  posts(): number;
}

/**
 * Adds, tests, changes, fails and removes a kind's channel, with every step failing in turn and each failure holding
 * the secrets, then looks for them in what the daemon answered, told its clients, logged and wrote to its data dir.
 * Only `notices.get` may give one back: the app's own window shows the user what to subscribe to.
 */
export async function expectNoLeaks({ channel, refused, secrets, answer, posts }: LeakCase): Promise<void> {
  const dataDir = tempDataDir();
  const said: { where: string; text: string }[] = [];
  const keychain = createMemoryCredentialStore();
  let failing = false;
  const guarded = <T>(run: () => Promise<T>) => (failing ? Promise.reject(new Error(`security: ${secrets.join(' ')}`)) : run());
  const credentials: CredentialStore = {
    get: (account) => guarded(() => keychain.get(account)),
    set: (account, secret) => guarded(() => keychain.set(account, secret)),
    delete: (account) => guarded(() => keychain.delete(account)),
  };
  const daemon = await startNoticesDaemon(dataDir, { credentials, noticePost: { allowThisMac: true }, log: (line) => void said.push({ where: 'the log', text: line }) });
  const client = await connectTestClient(daemon);
  client.onEvent((event: DaemonEvent) => void said.push({ where: `the event ${event.type}`, text: JSON.stringify(event) }));
  await client.call('notices.get', { banners: 'by-switch' });

  /** Keeps what a call answers or how it fails; gives whether it went through. */
  const call = async (method: string, answer: Promise<unknown>): Promise<boolean> => {
    try {
      said.push({ where: method, text: JSON.stringify(await answer) });
      return true;
    } catch (error) {
      said.push({ where: `${method}'s error`, text: `${String(error)} ${JSON.stringify(error)}` });
      return false;
    }
  };
  /** Reads every file of the data dir as it is now. */
  const look = () => {
    for (const file of filesIn(dataDir)) said.push({ where: file.slice(dataDir.length + 1), text: readFileSync(file, 'latin1') });
  };
  const events: NoticeEvent[] = ['needs-you', 'finished'];

  for (const each of refused) {
    expect(await call('notices.test', client.call('notices.test', { channel: each }))).toBe(false);
    expect(await call('notices.addChannel', client.call('notices.addChannel', { channel: each, events }))).toBe(false);
  }
  failing = true;
  expect(await call('notices.addChannel', client.call('notices.addChannel', { channel, events }))).toBe(false);
  failing = false;
  expect(await call('notices.addChannel', client.call('notices.addChannel', { channel, events }))).toBe(true);
  const channelId = (await client.call('notices.get')).channels.at(-1)!.id;
  for (const status of [200, 307, 401, 404, 413, 429, 500]) {
    answer(status);
    const before = posts();
    expect(await call('notices.test', client.call('notices.test', { channel }))).toBe(true);
    expect(await call('notices.test', client.call('notices.test', { channelId }))).toBe(true);
    expect(posts()).toBe(before + 2);
  }
  failing = true;
  expect(await call('notices.updateChannel', client.call('notices.updateChannel', { channelId, name: 'Other' }))).toBe(false);
  failing = false;
  expect(await call('notices.updateChannel', client.call('notices.updateChannel', { channelId, name: 'Phone' }))).toBe(true);

  // A real notification, whose send fails each way there is until it is let through.
  const state = async () => (await client.call('notices.get')).channels.at(-1)!;
  const { token, connection } = await agentOn(daemon, client);
  answer(500);
  await connection.call('board.needsYou', { token, reason: 'The build is red.' });
  await vi.waitFor(async () => expect(await state()).toMatchObject({ state: 'trying', reason: 'server-error' }));
  for (const [status, reason] of [[401, 'refused'], [307, 'redirected']] as const) {
    answer(status);
    await call('notices.retry', client.call('notices.retry', { channelId }));
    await vi.waitFor(async () => expect(await state()).toMatchObject({ state: 'refused', reason }));
  }
  look();
  answer(200);
  await call('notices.retry', client.call('notices.retry', { channelId }));
  await vi.waitFor(async () => expect(await state()).toMatchObject({ state: 'ok', waiting: [] }));
  await call('notices.setQuietHours', client.call('notices.setQuietHours', { on: false }));

  // The keychain has them, so the search below would find them if they were anywhere else.
  expect(holds([...keychain.secrets.values()].join(' '), secrets)).toBe(true);
  look();
  failing = true;
  expect(await call('notices.removeChannel', client.call('notices.removeChannel', { channelId }))).toBe(true);
  await daemon.stop();
  look();

  expect(said.some(({ where }) => where.endsWith('.db') || where.endsWith('.sqlite'))).toBe(true);
  expect(said.some(({ where }) => where === 'the log')).toBe(true);
  expect([...new Set(said.filter(({ text }) => holds(text, secrets)).map(({ where }) => where))]).toEqual([]);
}
