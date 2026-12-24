import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Agent, ReviewPage } from '@agent-board/daemon/protocol';
import type { HeadRead } from './review-page';
import { ReviewPageView } from './ReviewPageTab';

const page: ReviewPage = {
  sessionId: 's1',
  pr: 'acme/app#7',
  verdict: 'changes',
  round: 2,
  tabs: [
    {
      name: 'Findings',
      icon: 'bug',
      blocks: [{ kind: 'findings', title: null, icon: null, items: [{ id: 'f1', severity: 'blocker', title: 'Charged twice', file: 'src/charge.ts', line: 88, why: 'A retry charges again.', code: null, buttons: [] }] }],
    },
    { name: 'Notes', icon: 'eye', blocks: [{ kind: 'markdown', title: null, icon: null, text: 'Hidden until picked' }] },
  ],
  buttons: [{ id: 'approve', label: 'Approve it', primary: true, confirm: true }],
  writtenAt: '2026-01-01T09:00:00.000Z',
  commit: null,
  presses: [
    { id: 'aaaaaaaa', buttonId: 'old', findingId: null, label: 'Post it', note: 'Be kind', state: 'answered', at: '2026-01-01T08:00:00.000Z', reply: { text: 'Posted 3 comments', link: 'https://github.com/acme/app/pull/7', ok: true, at: '2026-01-01T08:01:00.000Z' } },
  ],
};
const agent = { name: 'Review checkout', endedAt: null, state: 'waiting', permissions: [], messagesWaiting: 0, ask: null, removeAsk: null, plan: null } as unknown as Agent;
const actions = { openLink() {}, openPullRequest() {}, openWeb() {}, revealFile() {}, copyFolder() {}, revealFolder() {} };
const draw = (extra: { agent?: Agent; page?: ReviewPage; head?: HeadRead; error?: string } = {}) =>
  renderToStaticMarkup(createElement(ReviewPageView, { page, agent, pullRequest: { title: 'Retry a failed charge', author: 'maya' }, actions, busy: false, onClearError() {}, onJump() {}, onPress() {}, ...extra }));

describe('a review page', () => {
  it('shows the verdict, the first tab with its count, and the buttons', () => {
    const html = draw();
    expect(html).toContain('Retry a failed charge');
    expect(html).toContain('by @maya · reviewed by this agent · round 2');
    expect(html).toContain('Changes requested');
    expect(html).toContain('<span class="ui-tab-count">1</span>');
    expect(html).toContain('Charged twice');
    expect(html).not.toContain('Hidden until picked');
    expect(html).toMatch(/data-primary="true"[^>]*>Approve it</);
  });

  it('shows the commit it was written on, and says when the pull request has moved on since', () => {
    const at = { ...page, commit: `a7c31e0${'0'.repeat(33)}` };
    const startedAt = Date.parse(page.writtenAt) + 60_000;
    const current = draw({ page: at, head: { commit: at.commit, startedAt } });
    expect(current).toContain('reviewed by this agent at a7c31e0 · round 2');
    expect(current).not.toContain('older commit');
    expect(draw({ page: at, head: { commit: 'b'.repeat(40), startedAt } })).toContain('These findings are from an older commit: the pull request is now at bbbbbbb.');
    expect(draw({ page: at, head: { commit: 'b'.repeat(40), startedAt: startedAt - 120_000 } })).not.toContain('older commit');
  });

  it('with no commit says nothing of one', () => {
    const html = draw({ head: { commit: 'b'.repeat(40), startedAt: Date.parse(page.writtenAt) + 60_000 } });
    expect(html).toContain('reviewed by this agent · round 2');
    expect(html).not.toContain('older commit');
  });

  it('says once, at the foot, why the buttons are off, and no longer that a press sends a message', () => {
    const html = draw({ agent: { ...agent, endedAt: '2026-01-01T10:00:00.000Z', state: 'done' } as Agent });
    expect(html).toContain('Review checkout has ended, so its buttons are off.');
    expect(html).not.toContain('A press sends');
    expect(draw()).toContain('A press sends it a message');
  });

  it('says it for a page whose only buttons are on its findings', () => {
    const [findings, notes] = page.tabs;
    const block = findings!.blocks[0] as Extract<ReviewPage['tabs'][number]['blocks'][number], { kind: 'findings' }>;
    const fix = { id: 'fix', label: 'Fix it', primary: false, confirm: false };
    const only: ReviewPage = { ...page, buttons: [], tabs: [{ ...findings!, blocks: [{ ...block, items: [{ ...block.items[0]!, buttons: [fix] }] }] }, notes!] };
    expect(draw({ page: only })).not.toContain('review-page-foot');
    expect(draw({ page: only, agent: { ...agent, endedAt: '2026-01-01T10:00:00.000Z', state: 'done' } as Agent })).toContain('so its buttons are off.');
  });

  it("sets why a press wasn't sent in its own row over the foot", () => {
    expect(draw({ error: 'The daemon is not running' })).toMatch(/class="review-page-notices"><p class="ui-error"[^>]*>The daemon is not running/);
    expect(draw()).not.toContain('review-page-notices');
  });

  it('lists what a press came to, with the note and the link', () => {
    const html = draw();
    expect(html).toContain('You pressed “Post it”');
    expect(html).toContain('Be kind');
    expect(html).toContain('Posted 3 comments');
    expect(html).toContain('View on GitHub');
  });

  it('still reads once its agent has ended, its buttons off and saying why', () => {
    const html = draw({ agent: { ...agent, endedAt: '2026-01-01T10:00:00.000Z', state: 'done' } as Agent });
    expect(html).toContain('Charged twice');
    expect(html).toMatch(/disabled=""[^>]*title="Review checkout has ended"/);
  });
});
