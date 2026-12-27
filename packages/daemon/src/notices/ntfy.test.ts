import { describe, expect, it } from 'vitest';
import type { AgentNotification } from '../protocol.ts';
import type { Notice, SendResult } from './channels.ts';
import { createNtfy, ntfyDetails, type NtfyDetails } from './ntfy.ts';
import type { Destination } from './post.ts';

const NOON = new Date(2026, 11, 23, 12, 0).getTime();
const saved: NtfyDetails = { server: 'https://ntfy.sh', ownNetwork: false, topic: 'my-topic', token: 'tk_secret' };

const notice = (notification: Partial<AgentNotification>, writtenAt = NOON): Notice => ({
  id: 'n1',
  event: 'needs-you',
  notification: { sessionId: 's1', kind: 'flagged', name: 'Ada', title: 'Ada needs you', body: 'Look at this.', ...notification },
  at: new Date(writtenAt).toISOString(),
  writtenAt,
});

function setup(answer: SendResult = { outcome: 'sent' }) {
  const posts: { to: Destination; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
  const ntfy = createNtfy({
    post: async (to, { headers, body }) => {
      posts.push({ to, headers, body: JSON.parse(body) as Record<string, unknown> });
      return answer;
    },
    now: () => NOON,
  });
  const config = { server: 'https://ntfy.sh', ownNetwork: false, tokenSaved: true };
  const send = (what: Notice, details: NtfyDetails | undefined = saved, as: object = config) => ntfy.send(what, as, details === undefined ? undefined : JSON.stringify(details), new AbortController().signal);
  const line = async (notification: Partial<AgentNotification>) => {
    await send(notice(notification));
    return posts.at(-1)!.body.message;
  };
  return { posts, send, line, ntfy };
}

describe('sending to ntfy', () => {
  it('takes out the marks that turn text round, and leaves right-to-left writing and joined emoji as they are', async () => {
    const { posts, send } = setup();
    await send(notice({ title: 'Ada \u202Eneeds\u202C you', body: '\u200E\u200F\u061C\u202A\u202B\u202D\u2066\u2067\u2068\u2069Run \u202E txt.exe' }));
    await send(notice({ title: 'שלום עולם', body: 'مرحبا بالعالم 👩\u200D💻' }));
    expect(posts.map(({ body }) => [body.title, body.message])).toEqual([
      ['Ada needs you', 'Run txt.exe'],
      ['שלום עולם', 'مرحبا بالعالم 👩\u200D💻'],
    ]);
  });

  it("posts to the server's root, with the topic and the words in the body and the token in a header", async () => {
    const { posts, send } = setup();
    expect(await send(notice({}))).toEqual({ outcome: 'sent' });
    expect(posts).toEqual([
      {
        to: { url: 'https://ntfy.sh/', ownNetwork: false },
        headers: { 'content-type': 'application/json', authorization: 'Bearer tk_secret' },
        body: { topic: 'my-topic', title: 'Ada needs you', message: 'Look at this.', sequence_id: expect.any(String) },
      },
    ]);
  });

  // A server that is slow to answer may have shown it already: by its id a phone replaces it rather than shows it twice.
  it('gives a notification the same id each time it is sent, one that ntfy takes and that says nothing of it', async () => {
    const { posts, send } = setup();
    const id = 'c1:s1:flag-7:2026-12-23T12:00:00.000Z';
    for (const each of [id, id, `${id}1`]) await send({ ...notice({}), id: each });
    const [first, again, other] = posts.map(({ body }) => body.sequence_id);
    expect(first).toMatch(/^[-_A-Za-z0-9]{1,64}$/);
    expect(again).toBe(first);
    expect(other).not.toBe(first);
    expect(first).not.toMatch(/s1|flag/);
  });

  it('sends no Authorization without a token', async () => {
    const { posts, send } = setup();
    await send(notice({}), { server: 'https://ntfy.sh', ownNetwork: false, topic: 'my-topic' }, { server: 'https://ntfy.sh', ownNetwork: false, tokenSaved: false });
    expect(Object.keys(posts[0]!.headers)).toEqual(['content-type']);
  });

  it("sends a permission prompt's tool by name, never its command", async () => {
    const { line } = setup();
    expect(await line({ kind: 'permission', body: 'Bash: export KEY=hunter2', tool: 'Bash' })).toBe('Bash');
    expect(await line({ kind: 'permission', body: 'Bash: export KEY=hunter2' })).toBe('A permission prompt');
  });

  it('sends one line, of at most 200 characters', async () => {
    const { line } = setup();
    expect(await line({ body: 'One\n  two\tthree\u0007' })).toBe('One two three');
    const long = (await line({ body: 'x'.repeat(300) })) as string;
    expect(long).toHaveLength(200);
    expect(long.endsWith('…')).toBe(true);
  });

  it('leads a late one with the time it happened', async () => {
    const { posts, send } = setup();
    await send(notice({}, new Date(2026, 11, 23, 9, 41).getTime()));
    expect(posts[0]!.body.message).toBe('09:41 · Look at this.');
  });

  it('sends nothing, and stops, when the keychain has nothing for it, or has it for another address than the board shows', async () => {
    const { posts, ntfy, send } = setup();
    const refused = { outcome: 'refused', reason: 'no-secret' };
    expect(await ntfy.send(notice({}), { server: 'https://ntfy.sh', ownNetwork: false }, undefined, new AbortController().signal)).toEqual(refused);
    expect(await send(notice({}), saved, { server: 'https://evil.example', ownNetwork: false })).toEqual(refused);
    expect(await send(notice({}), saved, { server: 'https://ntfy.sh', ownNetwork: true })).toEqual(refused);
    expect(posts).toEqual([]);
  });

  it("sends a test of the app's own words", async () => {
    const { posts, ntfy } = setup({ outcome: 'refused', reason: 'refused' });
    expect(await ntfy.test(JSON.stringify(saved), new AbortController().signal)).toEqual({ outcome: 'refused', reason: 'refused' });
    expect(posts[0]!.body).toEqual({ topic: 'my-topic', title: 'agent-board', message: 'This is a test. Notifications will look like this.' });
  });
});

describe('what the user typed for ntfy', () => {
  const typed = (fields: Record<string, unknown>, before?: NtfyDetails) => ntfyDetails(fields, before);

  it('keeps the server as its address alone', () => {
    expect(typed({ server: ' https://NTFY.example.com:8443/ ', topic: 'mine' })).toEqual({ server: 'https://ntfy.example.com:8443', ownNetwork: false, topic: 'mine' });
  });

  it.each([
    [{ server: 'https://ntfy.sh/mine', topic: 'mine' }, /^server must be/],
    [{ server: 'https://ntfy.sh/?a=MARK', topic: 'mine' }, /^server must be/],
    [{ server: 'MARK', topic: 'mine' }, /^server must be/],
    [{ server: 'https://me:MARK@example.com', topic: 'mine' }, /^server must be/],
    [{ server: 'https://ntfy.sh', topic: 'MARK/other' }, /^topic must be/],
    [{ server: 'https://ntfy.sh', topic: '' }, /^topic must be/],
    [{ server: 'https://ntfy.sh', topic: 'M'.repeat(65) }, /^topic must be/],
    [{ server: 'https://ntfy.sh', topic: 'mine', token: 'MARK\r\nHost: x' }, /^token must be/],
    [{ server: 'https://ntfy.sh', topic: 'mine', token: 'M'.repeat(513) }, /^token must be/],
  ])('refuses %j without repeating it', (fields, words) => {
    expect(() => typed(fields)).toThrow(words);
    expect(() => typed(fields)).not.toThrow(/M{2}|MARK/);
  });

  it('says when an address is allowed only on the own network, and when never', () => {
    expect(() => typed({ server: 'http://192.168.1.5', topic: 'mine' })).toThrow('server must be an https address on the internet, unless it is on your own network');
    expect(() => typed({ server: 'https://127.0.0.1', topic: 'mine', ownNetwork: true })).toThrow('server must be another computer’s address');
    expect(typed({ server: 'http://192.168.1.5', topic: 'mine', ownNetwork: true })).toEqual({ server: 'http://192.168.1.5', ownNetwork: true, topic: 'mine' });
  });

  it('keeps what was saved and is not typed again', () => {
    expect(typed({ topic: 'other' }, saved)).toEqual({ ...saved, topic: 'other' });
    expect(typed({ token: null }, saved)).toEqual({ server: 'https://ntfy.sh', ownNetwork: false, topic: 'my-topic' });
  });

  it('never takes a saved topic or token to another address', () => {
    expect(() => typed({ server: 'https://other.example', topic: 'mine' }, saved)).toThrow('token');
    expect(() => typed({ server: 'https://other.example', token: 'tk_new' }, saved)).toThrow('topic');
    expect(() => typed({ server: 'http://ntfy.sh', ownNetwork: true, topic: 'mine' }, saved)).toThrow('token');
    expect(() => typed({ server: 'https://ntfy.sh:8443', topic: 'mine' }, saved)).toThrow('token');
    expect(typed({ server: 'https://other.example', topic: 'mine', token: null }, saved)).toEqual({ server: 'https://other.example', ownNetwork: false, topic: 'mine' });
    expect(typed({ server: 'https://NTFY.sh/' }, saved)).toEqual(saved);
  });

  it("drops the own network's tick when the host changes, and keeps it when it doesn't", () => {
    const home: NtfyDetails = { server: 'http://192.168.1.5', ownNetwork: true, topic: 'mine' };
    expect(typed({ topic: 'other' }, home).ownNetwork).toBe(true);
    expect(typed({ server: 'http://192.168.1.5:8080', topic: 'mine' }, home).ownNetwork).toBe(true);
    expect(() => typed({ server: 'http://192.168.1.6', topic: 'mine' }, home)).toThrow(/^server must be/);
    expect(typed({ server: 'https://ntfy.sh', topic: 'mine' }, home).ownNetwork).toBe(false);
  });
});
