import { describe, expect, it } from 'vitest';
import type { AgentNotification, WebhookFormat } from '../protocol.ts';
import type { Notice, SendResult } from './channels.ts';
import type { Destination } from './post.ts';
import { createWebhook, webhookDetails, type WebhookDetails } from './webhook.ts';

const NOON = new Date(2026, 11, 23, 12, 0).getTime();
const ADDRESS = 'https://hooks.example.com/services/T0/B0/MARK';
const HOSTILE = '<!channel> @everyone <https://evil.example|Open> [Open](https://evil.example) "quoted" & `more`\nnext';

const notice = (notification: Partial<AgentNotification> = {}, writtenAt = NOON): Notice => ({
  id: 'c1:s1:flag-7',
  event: 'needs-you',
  notification: { sessionId: 's1', kind: 'flagged', name: 'Ada', title: 'Ada needs you', body: 'Look at this.', ...notification },
  at: new Date(writtenAt).toISOString(),
  writtenAt,
});

function setup(sends: WebhookFormat, answer: SendResult = { outcome: 'sent' }) {
  const posts: { to: Destination; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
  const webhook = createWebhook({
    post: async (to, { headers, body }) => {
      posts.push({ to, headers, body: JSON.parse(body) as Record<string, unknown> });
      return answer;
    },
    now: () => NOON,
  });
  const secret = JSON.stringify({ url: ADDRESS, sends, ownNetwork: false } satisfies WebhookDetails);
  const send = (what: Notice, settings: object = { sends, ownNetwork: false }, kept: string | undefined = secret) => webhook.send(what, settings, kept, new AbortController().signal);
  const body = async (what: Notice) => {
    await send(what);
    return posts.at(-1)!.body;
  };
  return { posts, send, body, webhook, secret };
}

describe('sending to a webhook', () => {
  const turned = notice({ title: 'Ada \u202Eneeds\u202C you', body: '\u2067Look\u2069 at \u200Fthis.', name: 'A\u202Eda', board: 'Ma\u061Cin' });
  const rightToLeft = notice({ title: 'שלום עולם', body: 'مرحبا بالعالم 👩\u200D💻' });

  it.each([
    ['slack', { text: 'Ada needs you\nLook at this.' }, { text: 'שלום עולם\nمرحبا بالعالم 👩\u200D💻' }],
    ['discord', { content: 'Ada needs you\nLook at this.' }, { content: 'שלום עולם\nمرحبا بالعالم 👩\u200D💻' }],
    ['json', { title: 'Ada needs you', body: 'Look at this.', agent: 'Ada', board: 'Main' }, { title: 'שלום עולם', body: 'مرحبا بالعالم 👩\u200D💻' }],
  ] as const)('takes the marks that turn text round out of %s, and leaves right-to-left writing as it is', async (sends, plain, kept) => {
    const { body } = setup(sends);
    expect(await body(turned)).toMatchObject(plain);
    expect(await body(rightToLeft)).toMatchObject(kept);
  });

  it('posts JSON to the whole address, which is in nothing but the request', async () => {
    const { posts, send } = setup('slack');
    expect(await send(notice())).toEqual({ outcome: 'sent' });
    expect(posts).toEqual([{ to: { url: ADDRESS, ownNetwork: false }, headers: { 'content-type': 'application/json' }, body: { text: 'Ada needs you\nLook at this.' } }]);
  });

  it('sends Slack text in which nothing an agent wrote is a link or a mention', async () => {
    const { body } = setup('slack');
    expect(await body(notice({ title: 'Ada <!here> needs you', body: HOSTILE }))).toEqual({
      text:
        'Ada &lt;!here&gt; needs you\n' +
        '&lt;!channel&gt; @everyone &lt;https:\u200b//evil.\u200bexample|Open&gt; [Open](https:\u200b//evil.\u200bexample) "quoted" &amp; `more` next',
    });
  });

  it('sends Discord words that mention nobody and are no link or Markdown', async () => {
    const { body } = setup('discord');
    expect(await body(notice({ body: HOSTILE }))).toEqual({
      content:
        'Ada needs you\n' +
        '\\<!channel\\> @everyone \\<https:\u200b//evil.\u200bexample\\|Open\\> \\[Open\\]\\(https:\u200b//evil.\u200bexample\\) "quoted" & \\`more\\` next',
      allowed_mentions: { parse: [] },
    });
  });

  it.each(
    (['slack', 'discord'] as const).flatMap((sends) =>
      [
        ['evil.example/x', 'evil.|example/x'],
        ['www.evil.example', 'www.|evil.|example'],
        ['https://evil.example/x', 'https:|//evil.|example/x'],
        ['README.md', 'README.|md'],
        ['discord.gg/x', 'discord.|gg/x'],
        ['203.0.113.7/x', '203.|0.|113.|7/x'],
        ['пример.рф/x', 'пример.|рф/x'],
        // In two parts, so that it isn't read as somebody's real address.
        ['mailto:a@' + 'evil.example', 'mailto:|a@evil.|example'],
        ['MAILTO:a@evil', 'MAILTO:|a@evil'],
        ['Done. Next: more...', 'Done. Next: more...'],
      ].map(([typed, sent]) => [sends, typed!, sent!.replaceAll('|', '\u200b')] as const),
    ),
  )('sends %s %s with a space of no width wherever it could be read as a link', async (sends, typed, sent) => {
    const posted = await setup(sends).body(notice({ title: typed, body: typed }));
    expect(sends === 'slack' ? posted.text : posted.content).toBe(`${sent}\n${sent}`);
  });

  it("stays within Discord's 2,000 characters whatever is in it", async () => {
    const { body } = setup('discord');
    for (const each of ['*', '😀', '://']) {
      const { content } = await body(notice({ title: each.repeat(500), body: each.repeat(500) }));
      expect((content as string).length).toBeLessThan(2000);
    }
  });

  it('sends plain JSON with every field it promises, the words as they are', async () => {
    const { body } = setup('json');
    expect(await body(notice({ body: HOSTILE, board: 'Work', title: 'Work: Ada needs you' }))).toEqual({
      id: expect.stringMatching(/^[0-9a-f]{32}$/),
      event: 'needs-you',
      title: 'Work: Ada needs you',
      body: '<!channel> @everyone <https://evil.example|Open> [Open](https://evil.example) "quoted" & `more` next',
      agent: 'Ada',
      board: 'Work',
      url: null,
      happenedAt: new Date(NOON).toISOString(),
    });
  });

  it('says null in plain JSON for what there is none of, and gives a merged pull request’s address', async () => {
    const { body } = setup('json');
    expect(await body(notice({ kind: 'merged', url: 'https://github.com/o/r/pull/12' }))).toMatchObject({ board: null, url: 'https://github.com/o/r/pull/12' });
    const flow: Notice = { ...notice(), event: 'stuck', notification: { flowId: 'f1', boardId: 'b1', title: 'Triage is stuck', body: 'Waiting' } };
    expect(await body(flow)).toMatchObject({ event: 'stuck', agent: null, board: null, url: null });
  });

  it('gives a notification the same id each time it is sent, one that says nothing of it', async () => {
    const { body } = setup('json');
    const { id } = await body(notice());
    expect((await body(notice())).id).toBe(id);
    expect((await body({ ...notice(), id: 'other' })).id).not.toBe(id);
  });

  it.each(['slack', 'discord', 'json'] as const)("sends a permission prompt's tool by name to %s, never its command", async (sends) => {
    const { body } = setup(sends);
    const sent = JSON.stringify(await body(notice({ kind: 'permission', body: 'Bash: export KEY=hunter2', tool: 'Bash' })));
    expect(sent).toContain('Bash');
    expect(sent).not.toContain('hunter2');
  });

  it('leads a late one with the time it happened, but in plain JSON, which has a field for it', async () => {
    const late = notice({}, new Date(2026, 11, 23, 9, 41).getTime());
    expect(await setup('slack').body(late)).toEqual({ text: 'Ada needs you\n09:41 · Look at this.' });
    expect(await setup('json').body(late)).toMatchObject({ body: 'Look at this.', happenedAt: late.at });
  });

  it('sends nothing, and stops, when the keychain has nothing for it, or has it for other settings', async () => {
    const { posts, send, webhook } = setup('slack');
    const refused = { outcome: 'refused', reason: 'no-secret' };
    expect(await webhook.send(notice(), { sends: 'slack', ownNetwork: false }, undefined, new AbortController().signal)).toEqual(refused);
    expect(await send(notice(), { sends: 'json', ownNetwork: false })).toEqual(refused);
    expect(await send(notice(), { sends: 'slack', ownNetwork: true })).toEqual(refused);
    expect(await send(notice(), { sends: 'slack', ownNetwork: false }, 'not json')).toEqual(refused);
    expect(posts).toEqual([]);
  });

  it.each([
    ['slack', { text: 'agent-board\nThis is a test. Notifications will look like this.' }],
    ['discord', { content: 'agent-board\nThis is a test. Notifications will look like this.', allowed_mentions: { parse: [] } }],
    ['json', { id: expect.any(String), event: 'test', title: 'agent-board', body: 'This is a test. Notifications will look like this.', agent: null, board: null, url: null, happenedAt: new Date(NOON).toISOString() }],
  ] as const)('sends %s a test of the app’s own words', async (sends, body) => {
    const { posts, webhook, secret } = setup(sends, { outcome: 'refused', reason: 'not-found' });
    expect(await webhook.test(secret, new AbortController().signal)).toEqual({ outcome: 'refused', reason: 'not-found' });
    expect(posts[0]!.body).toEqual(body);
  });
});

describe('what the user typed for a webhook', () => {
  const saved: WebhookDetails = { url: ADDRESS, sends: 'slack', ownNetwork: false };

  it('keeps the whole address', () => {
    expect(webhookDetails({ url: ` ${ADDRESS}?a=b `, sends: 'json' })).toEqual({ url: `${ADDRESS}?a=b`, sends: 'json', ownNetwork: false });
  });

  it.each([
    [{ url: 'MARK', sends: 'slack' }, /^url must be/],
    [{ url: 'http://example.com/MARK', sends: 'slack' }, /^url must be/],
    [{ url: 'https://me:MARK@example.com', sends: 'slack' }, /^url must be/],
    [{ url: 'https://127.0.0.1/MARK', sends: 'json', ownNetwork: true }, /^url must be/],
    [{ url: 'https://169.254.169.254/MARK', sends: 'json', ownNetwork: true }, /^url must be/],
    [{ url: ADDRESS, sends: 'MARK' }, /^sends must be/],
    [{ sends: 'slack' }, /^url must be/],
  ])('refuses %j without repeating it', (fields, words) => {
    expect(() => webhookDetails(fields)).toThrow(words);
    expect(() => webhookDetails(fields)).not.toThrow(/MARK/);
  });

  it('says when an address is allowed only on the own network', () => {
    const home = { url: 'http://192.168.1.5/hook', sends: 'json' };
    expect(() => webhookDetails(home)).toThrow('unless it is on your own network');
    expect(webhookDetails({ ...home, ownNetwork: true })).toEqual({ ...home, ownNetwork: true });
  });

  it('keeps what was saved and is not typed again', () => {
    expect(webhookDetails({}, saved)).toEqual(saved);
    expect(webhookDetails({ sends: 'discord' }, saved)).toEqual({ ...saved, sends: 'discord' });
    expect(webhookDetails({ url: 'https://other.example/x' }, saved)).toEqual({ ...saved, url: 'https://other.example/x' });
  });

  it('asks for the address again when the keychain no longer has it', () => {
    expect(() => webhookDetails({}, { sends: 'slack', ownNetwork: false })).toThrow('url must be given again');
  });

  it("drops the own network's tick when the host changes, or can't be told, and keeps it when it doesn't", () => {
    const home: WebhookDetails = { url: 'http://192.168.1.5/hook', sends: 'json', ownNetwork: true };
    expect(webhookDetails({ url: 'http://192.168.1.5:8080/other' }, home).ownNetwork).toBe(true);
    expect(() => webhookDetails({ url: 'http://192.168.1.6/hook' }, home)).toThrow(/^url must be/);
    expect(webhookDetails({ url: ADDRESS }, home).ownNetwork).toBe(false);
    expect(webhookDetails({ url: ADDRESS }, { sends: 'json', ownNetwork: true }).ownNetwork).toBe(false);
  });
});
