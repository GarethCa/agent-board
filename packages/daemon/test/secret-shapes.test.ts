import { describe, expect, it } from 'vitest';
import { findSecret, isSecretName, secretShape } from '../src/secret-shapes.ts';

/** A made-up token, put together here so that no file holds one whole: `parts` joined, then `length` letters and digits. */
const madeUp = (parts: readonly string[], length: number) => parts.join('') + 'aB3dE5gH7j'.repeat(Math.ceil(length / 10)).slice(0, length);

const TOKENS: readonly (readonly [string, string])[] = [
  ['a GitHub token', madeUp(['gh', 'p_'], 36)],
  ['a GitHub token', madeUp(['github', '_pat_'], 82)],
  ['a Linear key', madeUp(['lin', '_api_'], 40)],
  ['an API key', madeUp(['sk', '-ant-', 'api03-'], 80)],
  ['an API key', madeUp(['sk', '-'], 48)],
  ['a Slack token', madeUp(['xo', 'xb-', '123456789012-'], 24)],
  ['a Slack webhook address', madeUp(['https://hooks.', 'slack.com', '/services/', 'T0/B0/'], 24)],
  ['an AWS key', madeUp(['AK', 'IA'], 16).toUpperCase()],
  ['a Google key', madeUp(['AI', 'za'], 35)],
  ['a GitLab token', madeUp(['gl', 'pat-'], 20)],
  ['an npm token', madeUp(['np', 'm_'], 36)],
  ['a Stripe key', madeUp(['sk', '_live_'], 24)],
  ['a signed token', [madeUp(['ey', 'J'], 20), madeUp(['ey', 'J'], 30), madeUp([], 43)].join('.')],
  ['a private key', ['-----BEGIN', 'OPENSSH', 'PRIVATE', 'KEY-----'].join(' ')],
  ['a bearer token', madeUp(['Authorization: Bear', 'er '], 32)],
  ['an address with a password', `https://sam:${madeUp([], 12)}@example.com/repo.git`],
  ['an address with a token', `https://example.com/hook?team=1&access_token=${madeUp([], 20)}`],
];

describe('secretShape', () => {
  it.each(TOKENS)('knows %s, alone and in a script', (kind, token) => {
    expect(secretShape(token)).toBe(kind);
    expect(secretShape(`const a = "\\n${token}";\nconsole.log(a);`)).toBe(kind);
  });

  it('knows one right after a line break written in a script', () => {
    expect(secretShape(`"\\nbearer ${madeUp([], 32)}"`)).toBe('a bearer token');
  });

  it.each([
    'Does it hold a token that starts with ghp_ or sk-ant-?',
    'fc58820be1c5f0e6d7a8b9c0d1e2f3a4b5c6d7e8',
    '3f2c1b9e-7a6d-4c5b-8e9f-0a1b2c3d4e5f',
    'sk-loading-spinner-container-wrapper-with-a-long-class-name',
    'https://sam@example.com/a:b@c',
    'https://example.com:8080/a@b',
    'https://x-access-token:${process.env.TOKEN}@example.com/repo.git',
    'https://<user>:<password>@example.com',
    'http://localhost:3000?email=sam@example.com',
    '"https://bot:"+token+"@example.com"',
    'https://bot:$TOKEN@example.com',
    'https://example.com/browse?key=ACME-1234&tokens=on',
    'https://example.com/?token=$.alert.token',
    'https://example.com/?token=${process.env.TOKEN}',
    'the bearer of this news',
    '$.issue.key',
  ])('leaves %s', (text) => {
    expect(secretShape(text)).toBeUndefined();
  });

  it.each(['eyJ', 'eyJ-', 'a.eyJaaaaaaaaaa', '://a:', '?token', '&x', 'xoxb-', 'bearer ', '-----BEGIN A ', 'hooks.slack.com/services/', 'sk-ant-', 'a'])('reads a long text of %s in one pass', (part) => {
    // A pattern that read on from every character would take seconds here: a config is at most 16 KB, this is 512.
    const text = part.repeat(Math.ceil((512 * 1024) / part.length));
    const start = performance.now();
    secretShape(text);
    expect(performance.now() - start).toBeLessThan(1_000);
  });
});

describe('isSecretName', () => {
  it.each(['token', 'apiKey', 'api_key', 'api-keys', 'APIKey', 'apikey', 'key', 'signingKey', 'clientSecret', 'webhook_secret', 'accesstoken', 'oauth2Token', 'PASSWORD', 'passphrase', 'credentials', 'authorization', 'pwd', 'dbPass', 'signingKeyV2', 'privateKeyPem', 'key_base64'])(
    'takes %s for a secret’s',
    (name) => expect(isSecretName(name)).toBe(true),
  );

  // Every setting a flow's sources and steps read today.
  it.each([
    ...['agentId', 'answers', 'atATime', 'authoredBy', 'builtin', 'cron', 'fields', 'freesWhen', 'ifGone', 'itemAgent', 'keptScript', 'labels', 'lane', 'laneFrom', 'maxCost', 'minutes', 'model'],
    ...['otherwise', 'perDay', 'perHour', 'pulls', 'question', 'queue', 'repos', 'rows', 'script', 'states', 'stuckMinutes', 'tag', 'teams', 'timeoutMs', 'timeoutSeconds', 'to', 'tz', 'zoneId'],
    ...['field', 'test', 'value', 'when', 'keywords', 'keyField', 'bypass', 'passIfNone', 'version', 'hex'],
  ])('leaves %s', (name) => expect(isSecretName(name)).toBe(false));
});

describe('findSecret', () => {
  const [, token] = TOKENS[0]!;

  it('says where it is and what it looks like, and never the text', () => {
    const found = findSecret({ otherwise: 'no', answers: [{ answer: 'yes', when: { field: 'title', value: ['a', token] } }] });
    expect(found).toEqual({ path: 'answers[0].when.value[1]', shape: 'a GitHub token' });
    expect(findSecret({ auth: { apiKey: 'hunter2' } })).toEqual({ path: 'auth.apiKey', shape: undefined });
    expect(findSecret({ credentials: { user: 'sam' } })).toEqual({ path: 'credentials', shape: undefined });
  });

  it('leaves a name that may hold the secret itself out of where it is', () => {
    expect(findSecret({ a: { [token]: 1 } })).toEqual({ path: 'a.…', shape: 'a GitHub token' });
    expect(findSecret({ 'password hunter2': 'x' })).toEqual({ path: '…', shape: undefined });
  });

  it('counts a secret’s name only when there is text in it', () => {
    expect(findSecret({ maxTokens: 4000, token: '', secret: null, password: false, key: [' '] })).toBeUndefined();
  });

  it('reads settings nested as deep as their size allows', () => {
    const deep = JSON.parse(`${'['.repeat(8_000)}"${token}"${']'.repeat(8_000)}`) as unknown;
    expect(findSecret({ deep })?.shape).toBe('a GitHub token');
  });
});
