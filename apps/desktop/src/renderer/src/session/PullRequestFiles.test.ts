import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Finding } from '@agent-board/daemon/protocol';
import { PullRequestFilesView, type FindingNote } from './PullRequestFiles';

// Old lines 39 and 40 deleted; the new file's lines 36 to 39 shown.
const patch = '@@ -37,5 +36,4 @@\n first\n second\n-gone\n-also gone\n+third\n fourth';
const details = { files: [{ path: 'src/charge.ts', status: 'modified' as const, additions: 1, deletions: 2, patch }], filesShown: 1, changedFiles: 1, additions: 1, deletions: 2 };
const note = (id: string, line: number, severity: Finding['severity'], file = 'src/charge.ts'): FindingNote => ({
  sessionId: 's1',
  from: 'Review checkout',
  finding: { id, severity, title: `Finding ${id}`, file, line, why: 'Because.', code: null, buttons: [] },
});

/** The drawing as its parts in order: each line of the diff, and each finding, by its text. */
const draw = (notes: FindingNote[], jump?: { file: string; line: number }) => {
  const html = renderToStaticMarkup(createElement(PullRequestFilesView, { details, notes, visible: true, jump: jump && { ...jump, pr: 'acme/app#7', shown: true } }));
  const parts = [...html.matchAll(/<td class="pr-diff-text">(.*?)<\/td>|data-testid="pr-diff-finding">(.*?)<\/p>/gs)].map((match) => (match[1] ?? match[2]!).replace(/<[^>]*>/g, ''));
  return { html, parts };
};

describe("findings in a pull request's diff", () => {
  it('are each put under the line they are on', () => {
    expect(draw([note('a', 38, 'major')]).parts).toEqual(['@@ -37,5 +36,4 @@', ' first', ' second', '-gone', '-also gone', '+third', 'Major · from Review checkout · Finding a', ' fourth']);
  });

  it('are listed over the diff with their line when it isn’t shown, never on a deleted line of that number', () => {
    const { html, parts } = draw([note('a', 40, 'major')]);
    expect(parts).toEqual(['Major · from Review checkout · line 40 · Finding a', '@@ -37,5 +36,4 @@', ' first', ' second', '-gone', '-also gone', '+third', ' fourth']);
    expect(html).not.toContain('data-finding=');
  });

  it('share a line, which takes the colour of the most serious', () => {
    const both = draw([note('a', 38, 'minor'), note('b', 38, 'blocker')]);
    const colour = (html: string) => [...html.matchAll(/data-finding="([^"]+)"/g)].map((match) => match[1]);
    expect(both.parts.slice(5, 8)).toEqual(['+third', 'Minor · from Review checkout · Finding a', 'Blocker · from Review checkout · Finding b']);
    expect(colour(both.html)).toEqual(colour(draw([note('b', 38, 'blocker')]).html));
    expect(colour(both.html)).not.toEqual(colour(draw([note('a', 38, 'minor')]).html));
  });

  it('say when they are from an older commit, on their line or over the diff', () => {
    const older = (line: number) => ({ ...note('a', line, 'major'), olderCommit: `a7c31e0${'0'.repeat(33)}` });
    expect(draw([older(38)]).parts).toContain('Major · from Review checkout · on an older commit, a7c31e0 · Finding a');
    expect(draw([older(40)]).parts).toContain('Major · from Review checkout · on an older commit, a7c31e0 · line 40 · Finding a');
  });

  it('say when the diff shown may be older than their review', () => {
    expect(draw([{ ...note('a', 38, 'major'), newerCommit: `a7c31e0${'0'.repeat(33)}` }]).parts).toContain('Major · from Review checkout · on a7c31e0, which this diff may be older than · Finding a');
  });

  it('leave out one on a file that isn’t here', () => {
    expect(draw([note('a', 38, 'major', 'src/other.ts')]).html).not.toContain('pr-diff-finding');
  });
});

describe('a line asked for', () => {
  it('is marked, and said to be missing when the diff leaves it out', () => {
    expect(draw([], { file: 'src/charge.ts', line: 38 }).html).toMatch(/data-jumped="true">(?:<td class="pr-diff-number">\d*<\/td>)+<td class="pr-diff-text">\+third</);
    const missing = draw([], { file: 'src/charge.ts', line: 40 }).html;
    expect(missing).toContain('Line 40 isn’t in this diff.');
    expect(missing).not.toContain('data-jumped');
  });
});
