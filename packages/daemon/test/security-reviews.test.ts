import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PullRequest } from '@agent-board/tracker';
import type { Agent } from '../src/protocol.ts';
import { createSecurityReviewCheck } from '../src/security-reviews.ts';
import { remoteReposOf } from '../src/zone-sources.ts';
import { git, tempDataDir, tempRepo } from './helpers.ts';

const heading = (number: number) => `SECURITY: pass\n# Security review of ACME-1 (#${number})\n`;
const FILE = 'security-review-ACME-1.md';
const NO_ONE_NUMBER = { isOpen: false, why: expect.stringMatching(/^it holds a security review .* whose first heading doesn't name one pull request, as \(#123\), so /) };
const notChecked = (why: string) => ({ isOpen: false, why: `it holds the security review of pull request #41, and whether that is still open could not be checked: ${why}` });
const open = (number: number) => ({ isOpen: true, why: `it holds the security review of pull request #${number}, which is still open` });

/** An agent whose worktree has these files in its `.agent-board`, and the check over `repos`' pull requests in these states (`acme/app`'s by number alone). */
function holding(files: Record<string, string>, states: Record<string, PullRequest['state'] | Error> = {}, { ownsWorktree = true, repos = ['acme/app'] } = {}) {
  const worktree = tempDataDir();
  mkdirSync(join(worktree, '.agent-board'), { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(worktree, '.agent-board', name), text);
  const asked: string[] = [];
  const check = createSecurityReviewCheck({
    reposOf: async () => repos,
    view: async (ref) => {
      asked.push(`${ref.repo}#${ref.number}`);
      const state = states[ref.repo === 'acme/app' ? ref.number : `${ref.repo}#${ref.number}`];
      if (state instanceof Error) throw state;
      return state === undefined ? undefined : ({ number: ref.number, state } as PullRequest);
    },
  });
  return { worktree, asked, held: () => check({ name: 'advisor', worktree, ownsWorktree } as Agent) };
}

describe('a security review in an agent’s worktree', () => {
  it.each(['open', 'draft'] as const)('stays while its pull request is %s', async (state) => {
    const { held, asked } = holding({ [FILE]: heading(41) }, { 41: state });
    expect(await held()).toEqual(open(41));
    expect(asked).toEqual(['acme/app#41']);
  });

  it.each(['merged', 'closed'] as const)('may go once its pull request is %s', async (state) => {
    expect(await holding({ [FILE]: heading(41) }, { 41: state }).held()).toBeUndefined();
  });

  it('stays while any one of several is open, each asked about once', async () => {
    const files = { [FILE]: heading(41), 'security-review-ACME-2.md': heading(42), 'security-review-ACME-2b.md': heading(42) };
    expect(await holding(files, { 41: 'merged', 42: 'open' }).held()).toEqual(open(42));
    const over = holding(files, { 41: 'merged', 42: 'closed' });
    expect(await over.held()).toBeUndefined();
    expect(over.asked.sort()).toEqual(['acme/app#41', 'acme/app#42']);
  });

  it('stays while its number is open in any repo it may be in, and goes once it is over in one and in no other', async () => {
    const repos = ['me/app', 'acme/app', 'Acme/App'];
    const held = (states: Record<string, PullRequest['state'] | Error>) => holding({ [FILE]: heading(41) }, states, { repos });
    expect(await held({ 'me/app#41': 'merged', 41: 'open' }).held()).toEqual(open(41));
    expect(await held({ 'me/app#41': new Error('rate limited'), 41: 'open' }).held()).toEqual(open(41));
    expect(await held({ 'me/app#41': new Error('rate limited'), 41: 'merged' }).held()).toEqual(notChecked('rate limited'));
    expect(await held({ 'me/app#41': 'closed', 41: 'merged' }).held()).toEqual(notChecked('#41 is closed in me/app, but merged in acme/app'));
    const over = held({ 41: 'merged' });
    expect(await over.held()).toBeUndefined();
    expect(over.asked).toEqual(['me/app#41', 'acme/app#41']);
  });

  it('stays, saying why, when its pull request can’t be asked about', async () => {
    expect(await holding({ [FILE]: heading(41) }, {}, { repos: [] }).held()).toEqual(notChecked('its checkout has no remote on GitHub'));
    expect(await holding({ [FILE]: heading(41) }).held()).toEqual(notChecked('GitHub shows no #41 in acme/app'));
    expect(await holding({ [FILE]: heading(41) }, { 41: new Error('gh is not logged in') }).held()).toEqual(notChecked('gh is not logged in'));
  });

  it.each([
    ['no number', '# Security review of ACME-1\n'],
    ['no heading', 'SECURITY: pass\n'],
    ['a number only on a later line', '# Security review of ACME-1\n\n```sh\n# same as in (#12)\n```\n'],
    ['two numbers in its heading', '# Security review of ACME-1 (#41) after (#12)\n'],
    ['its number in another shape', '# Security review of ACME-1 (#41, follow-up of #12)\n'],
  ])('stays when it has %s, whatever state those are in', async (_, text) => {
    const { held, asked } = holding({ [FILE]: text }, { 12: 'merged', 41: 'merged' });
    expect(await held()).toEqual(NO_ONE_NUMBER);
    expect(asked).toEqual([]);
  });

  it.each(['# Security review of ACME-1 (#41), recheck\n', '# Security review of ACME-1 and ACME-2 (#41)\n\nAs in (#12).\n# More (#12)\n'])(
    'reads its pull request from a first heading such as %j',
    async (text) => {
      const { held, asked } = holding({ [FILE]: text }, { 41: 'merged' });
      expect(await held()).toBeUndefined();
      expect(asked).toEqual(['acme/app#41']);
    },
  );

  it('asks about no more than ten pull requests, and keeps reviews of more', async () => {
    const many = holding(Object.fromEntries(Array.from({ length: 11 }, (_, at) => [`security-review-${at}.md`, heading(at + 1)])));
    expect(await many.held()).toEqual({ isOpen: false, why: 'it holds the security reviews of more than 10 pull requests, too many to check' });
    expect(many.asked).toEqual([]);
  });

  it('asks nothing for an agent with none, or whose worktree doesn’t go with it', async () => {
    const other = holding({ 'review.md': heading(41), 'handover.md': heading(41) }, { 41: 'open' });
    symlinkSync(join(other.worktree, '.agent-board', 'review.md'), join(other.worktree, '.agent-board', FILE));
    expect(await other.held()).toBeUndefined();
    const adopted = holding({ [FILE]: heading(41) }, { 41: 'open' }, { ownsWorktree: false });
    expect(await adopted.held()).toBeUndefined();
    expect([...other.asked, ...adopted.asked]).toEqual([]);
  });
});

describe('the GitHub repos of a checkout’s remotes', () => {
  it('are each given once, whatever the remote is called, and no other host’s', async () => {
    const repo = tempRepo();
    expect(await remoteReposOf(repo)).toEqual([]);
    git(repo, 'remote', 'add', 'origin', 'git@github.com:me/app.git');
    git(repo, 'remote', 'add', 'upstream', 'https://github.com/Acme/app.git');
    git(repo, 'remote', 'add', 'again', 'https://github.com/acme/app');
    git(repo, 'remote', 'add', 'backup', 'https://example.com/acme/app.git');
    expect((await remoteReposOf(repo)).sort()).toEqual(['acme/app', 'me/app']);
  });
});
