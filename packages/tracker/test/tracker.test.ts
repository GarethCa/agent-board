import { describe, expect, it } from 'vitest';
import { issueBranchName, issuePrompt, type TrackerIssue } from '../src/index.ts';
import { createFakeTracker, FAKE_ISSUES, FAKE_TRACKER_USER } from '../src/testing.ts';
import { trackerContract } from './contract.ts';

const issue = (id: string, title: string): TrackerIssue => ({
  provider: 'linear',
  id,
  scope: id.split('-')[0]!,
  title,
  description: '',
  url: `https://linear.app/acme/issue/${id}`,
  state: 'Todo',
});

describe('issueBranchName', () => {
  it('is the lowercase issue ID and a slug of the title', () => {
    expect(issueBranchName(issue('ACME-12', 'Spawn agents in a PTY'))).toBe('acme-12-spawn-agents-in-a-pty');
  });

  it('cuts a long title at a word boundary', () => {
    const branch = issueBranchName(
      issue('ACME-7', 'Spawn a Claude agent in its own worktree with live state on its tile'),
    );
    expect(branch).toBe('acme-7-spawn-a-claude-agent-in-its-own-worktree');
    expect(branch.length).toBeLessThanOrEqual(50);
  });

  it('drops accents and punctuation, and falls back to the ID alone', () => {
    expect(issueBranchName(issue('ENG-3', 'Café: «fix» the naïve parser!'))).toBe('eng-3-cafe-fix-the-naive-parser');
    expect(issueBranchName(issue('ENG-4', '🙂 !!'))).toBe('eng-4');
  });

  it('makes a git-safe prefix of IDs such as #34', () => {
    expect(issueBranchName(issue('#34', 'Fix login'), 'gh')).toBe('gh-34-fix-login');
  });
});

describe('issuePrompt', () => {
  it('starts with the ID and title, links the issue and carries its description', () => {
    const prompt = issuePrompt({ ...issue('ACME-12', 'Spawn agents'), description: 'Use node-pty.\n\n- [ ] tests' });
    expect(prompt).toBe('ACME-12: Spawn agents\nhttps://linear.app/acme/issue/ACME-12\n\nUse node-pty.\n\n- [ ] tests');
  });

  it('leaves out an empty description', () => {
    expect(issuePrompt(issue('ACME-1', 'Spec'))).toBe('ACME-1: Spec\nhttps://linear.app/acme/issue/ACME-1');
  });
});

trackerContract('the fake tracker', () => {
  const tracker = createFakeTracker();
  return { tracker, scope: 'ACME', knownIssue: FAKE_ISSUES[0]!, searchTerm: 'keychain', inspect: tracker };
});

describe('the fake tracker, comments', () => {
  const [{ id: issue16 }, { id: issue12 }] = FAKE_ISSUES as [TrackerIssue, TrackerIssue];
  const missing = `${issue12}404`;

  it("keeps an issue's comments oldest first: a person's, a bot's, and its own", async () => {
    const tracker = createFakeTracker();
    tracker.addComment(issue12, 'Use the CDN', { author: 'Sam Rivera', at: '2026-11-01T09:00:00.000Z' });
    tracker.addComment(issue12, 'Deployed', { author: 'GitHub', bot: true, at: '2026-11-01T10:00:00.000Z' });
    await tracker.comment(issue12, 'Started');
    tracker.addComment(issue16, 'Elsewhere', { author: 'Sam Rivera' });
    const comments = await tracker.comments(issue12);
    expect(comments.map(({ author, body, bot }) => [author, body, bot])).toEqual([
      ['Sam Rivera', 'Use the CDN', false],
      ['GitHub', 'Deployed', true],
      [FAKE_TRACKER_USER, 'Started', false],
    ]);
    expect(comments.slice(0, 2).map((comment) => comment.at)).toEqual(['2026-11-01T09:00:00.000Z', '2026-11-01T10:00:00.000Z']);
    expect(new Set(comments.map((comment) => comment.id)).size).toBe(3);
    expect(tracker.sent).toEqual([{ id: issue12, body: 'Started' }]);
  });

  it('starts with the comments it is given, and refuses an issue it does not have', async () => {
    const seeded = { id: 'c1', author: 'Sam Rivera', body: 'Hi', at: '2026-11-01T09:00:00.000Z', bot: false, trusted: true };
    const tracker = createFakeTracker({ comments: { [issue12]: [seeded] } });
    expect(await tracker.comments(issue12)).toEqual([seeded]);
    expect(await tracker.comments(issue16)).toEqual([]);
    await expect(tracker.comments(missing)).rejects.toMatchObject({ kind: 'rejected' });
    expect(() => tracker.addComment(missing, 'Hi', { author: 'Sam Rivera' })).toThrow(`no issue ${missing}`);
  });
});
