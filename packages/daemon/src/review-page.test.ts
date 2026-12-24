import { mkdtempSync, realpathSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MAX_BUTTON_ID,
  MAX_BUTTON_LABEL,
  MAX_CODE_LINE,
  MAX_DRAFT_COMMENT,
  MAX_FILE_NOTE,
  MAX_FINDING_CODE,
  MAX_FINDING_ID,
  MAX_FINDING_WHY,
  MAX_PAGE_TITLE,
  MAX_QUOTE_FROM,
  MAX_REVIEW_PATH,
  MAX_CODE_LINES,
  MAX_DRAFT_COMMENTS,
  MAX_FILE_ROWS,
  MAX_FINDING_BUTTONS,
  MAX_FINDING_TITLE,
  MAX_REVIEW_BUTTONS,
  MAX_REVIEW_FINDINGS,
  MAX_REVIEW_HISTORY,
  MAX_REVIEW_MARKDOWN,
  MAX_REVIEW_ROUND,
  MAX_REVIEW_TAB_BLOCKS,
  MAX_REVIEW_TAB_NAME,
  MAX_REVIEW_TABS,
  MAX_REVIEW_PRESSES,
  type AgentRecord,
  type ReviewPress,
  type ReviewPageUpdatedEvent,
} from './protocol.ts';
import { createReviewPageStore, keepReviewedCommit, reviewFor, reviewPullRequest } from './review-page.ts';

const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'review-page-')));

const finding = (fields: Record<string, unknown> = {}) => ({
  id: 'f1',
  severity: 'blocker',
  title: 'Retry charges twice',
  file: 'src/payments/charge.ts',
  line: 88,
  why: 'The retry has no idempotency key.',
  ...fields,
});
/** A review of one tab of `blocks`, with `fields` over its verdict. */
const review = (blocks: unknown[], fields: Record<string, unknown> = {}) => ({ verdict: 'changes', tabs: [{ name: 'Findings', icon: 'bug', blocks }], ...fields });
const refused = (value: Record<string, unknown>) => {
  try {
    reviewFor(cwd, value);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('not refused');
};
const times = <T>(count: number, make: (index: number) => T) => Array.from({ length: count }, (_, index) => make(index));

describe('a review page, as written', () => {
  it("keeps the page's blocks unchanged and a review's own, each with its fields, and buttons with no command", () => {
    const checked = reviewFor(cwd, {
      verdict: 'changes',
      round: 2,
      tabs: [
        {
          name: 'Overview',
          icon: 'compass',
          blocks: [
            { kind: 'figures', figures: [{ value: '3', label: 'findings' }] },
            { kind: 'markdown', title: 'What changed', text: '## Retries\nCharges now `retry`.' },
            { kind: 'quote', from: '@maya-okafor', text: 'Retries are safe now.' },
            { kind: 'rounds' },
          ],
        },
        {
          name: 'Findings',
          icon: 'bug',
          blocks: [
            { kind: 'findings', items: [finding({ code: '  await charge(card)\n', buttons: [{ id: 'ask-author/f1', label: 'Ask Maya' }] })] },
            { kind: 'code', file: 'src/payments/charge.ts', start: 86, end: 87, lines: [{ sign: 'context', text: 'try {' }, { sign: 'removed', text: '  charge()' }, { sign: 'added', text: '  charge(key)' }] },
            { kind: 'files', rows: [{ path: 'src/payments/charge.ts', added: 12, removed: 3, note: 'the retry' }, { path: 'README.md', added: 1, removed: 0 }] },
            { kind: 'draft', event: 'request_changes', body: 'Two things.', comments: [{ file: 'src/payments/charge.ts', line: 88, body: 'Add a key.' }] },
          ],
        },
      ],
      buttons: [{ id: 'request-changes', label: 'Request changes', primary: true, confirm: true }, { id: 'approve', label: 'Approve' }],
    });
    expect(checked).toEqual({
      verdict: 'changes',
      round: 2,
      tabs: [
        {
          name: 'Overview',
          icon: 'compass',
          blocks: [
            { kind: 'figures', title: null, icon: null, tone: 'neutral', figures: [{ value: '3', label: 'findings', icon: null, tone: 'neutral' }] },
            { kind: 'markdown', title: 'What changed', icon: null, text: '## Retries\nCharges now `retry`.' },
            { kind: 'quote', title: null, icon: null, from: '@maya-okafor', text: 'Retries are safe now.' },
            { kind: 'rounds', title: null, icon: null, rounds: [] },
          ],
        },
        {
          name: 'Findings',
          icon: 'bug',
          blocks: [
            {
              kind: 'findings',
              title: null,
              icon: null,
              items: [{ ...finding(), code: '  await charge(card)', buttons: [{ id: 'ask-author/f1', label: 'Ask Maya', primary: false, confirm: false }] }],
            },
            {
              kind: 'code',
              title: null,
              icon: null,
              file: 'src/payments/charge.ts',
              start: 86,
              end: 87,
              lines: [
                { sign: 'context', text: 'try {' },
                { sign: 'removed', text: '  charge()' },
                { sign: 'added', text: '  charge(key)' },
              ],
            },
            {
              kind: 'files',
              title: null,
              icon: null,
              rows: [
                { path: 'src/payments/charge.ts', added: 12, removed: 3, note: 'the retry' },
                { path: 'README.md', added: 1, removed: 0, note: null },
              ],
            },
            { kind: 'draft', title: null, icon: null, event: 'request_changes', body: 'Two things.', comments: [{ file: 'src/payments/charge.ts', line: 88, body: 'Add a key.' }] },
          ],
        },
      ],
      buttons: [
        { id: 'request-changes', label: 'Request changes', primary: true, confirm: true },
        { id: 'approve', label: 'Approve', primary: false, confirm: false },
      ],
    });
  });

  it('takes no round and no buttons as none', () => {
    expect(reviewFor(cwd, { verdict: 'none', tabs: [{ name: 'Notes', icon: 'eye', blocks: [{ kind: 'rounds' }] }] })).toMatchObject({ round: null, buttons: [] });
  });

  it('refuses a verdict, round or tab out of its limits', () => {
    expect(refused(review([{ kind: 'rounds' }], { verdict: 'lgtm' }))).toBe('verdict must be one of approve, changes, comment, none');
    expect(refused(review([{ kind: 'rounds' }], { round: 0 }))).toBe(`review: round must be a whole number from 1 to ${MAX_REVIEW_ROUND}`);
    expect(refused(review([{ kind: 'rounds' }], { round: MAX_REVIEW_ROUND + 1 }))).toBe(`review: round must be a whole number from 1 to ${MAX_REVIEW_ROUND}`);
    expect(refused({ verdict: 'none', tabs: [] })).toBe('tabs must be a list of at least one tab');
    expect(refused({ verdict: 'none', tabs: times(MAX_REVIEW_TABS + 1, () => ({ name: 'T', icon: 'eye', blocks: [{ kind: 'rounds' }] })) })).toBe(`at most ${MAX_REVIEW_TABS} tabs`);
    expect(refused({ verdict: 'none', tabs: [{ name: 'x'.repeat(MAX_REVIEW_TAB_NAME + 1), icon: 'eye', blocks: [{ kind: 'rounds' }] }] })).toBe(
      `tab 1: name is at most ${MAX_REVIEW_TAB_NAME} characters`,
    );
    expect(refused({ verdict: 'none', tabs: [{ name: 'T', icon: 'rocket-ship', blocks: [{ kind: 'rounds' }] }] })).toMatch(/^tab 1: icon must be one of /);
    expect(refused({ verdict: 'none', tabs: [{ name: 'T', blocks: [{ kind: 'rounds' }] }] })).toMatch(/^tab 1: icon must be one of /);
    expect(refused({ verdict: 'none', tabs: [{ name: 'T', icon: 'eye', blocks: [] }] })).toBe('tab 1: blocks must be a list of at least one block');
    expect(refused({ verdict: 'none', tabs: [{ name: 'T', icon: 'eye', blocks: times(MAX_REVIEW_TAB_BLOCKS + 1, () => ({ kind: 'rounds' })) }] })).toBe(
      `tab 1: at most ${MAX_REVIEW_TAB_BLOCKS} blocks`,
    );
    expect(refused(review([{ kind: 'rounds' }], { summary: 'x' }))).toBe('review: summary is not a field here; it takes verdict, round, tabs, buttons');
  });

  it("refuses a block of a kind it doesn't know, a field its kind doesn't take, and any tone or colour on a review's block", () => {
    expect(refused(review([{ kind: 'chart' }]))).toMatch(/^tab 1, block 1: kind must be one of heading, .*, markdown, findings, code, files, quote, draft, rounds$/);
    expect(refused(review([{ kind: 'markdown', text: 'x', tone: 'red' }]))).toBe('tab 1, block 1 (markdown): tone is not a field here; it takes kind, title, icon, text');
    expect(refused(review([{ kind: 'quote', from: 'a', text: 'b', color: '#f00' }]))).toBe('tab 1, block 1 (quote): color is not a field here; it takes kind, title, icon, from, text');
    expect(refused(review([{ kind: 'rounds', rounds: [] }]))).toBe('tab 1, block 1 (rounds): rounds is not a field here; it takes kind, title, icon');
  });

  it("checks a page block in a tab as the page checks it", () => {
    expect(refused(review([{ kind: 'heading', text: 'x' }]))).toBe('tab 1, block 1 (heading): title must not be empty');
  });

  it('refuses markdown and quotes past their limits', () => {
    expect(refused(review([{ kind: 'markdown', text: 'x'.repeat(MAX_REVIEW_MARKDOWN + 1) }]))).toBe(`tab 1, block 1 (markdown): text is at most ${MAX_REVIEW_MARKDOWN} characters`);
    expect(refused(review([{ kind: 'markdown' }]))).toBe('tab 1, block 1 (markdown): text must not be empty');
    expect(refused(review([{ kind: 'quote', text: 'x' }]))).toBe('tab 1, block 1 (quote): from must not be empty');
    expect(refused(review([{ kind: 'quote', from: 'x'.repeat(MAX_QUOTE_FROM + 1), text: 'x' }]))).toBe(`tab 1, block 1 (quote): from is at most ${MAX_QUOTE_FROM} characters`);
    expect(refused(review([{ kind: 'quote', from: 'Maya', text: 'x'.repeat(MAX_REVIEW_MARKDOWN + 1) }]))).toBe(`tab 1, block 1 (quote): text is at most ${MAX_REVIEW_MARKDOWN} characters`);
  });

  it("refuses a review block's title past the page's limit", () => {
    expect(refused(review([{ kind: 'markdown', title: 'x'.repeat(MAX_PAGE_TITLE + 1), text: 'x' }]))).toBe(`tab 1, block 1 (markdown): title is at most ${MAX_PAGE_TITLE} characters`);
  });

  it('refuses a finding out of its limits', () => {
    const at = 'tab 1, block 1 (findings), finding 1';
    const one = (fields: Record<string, unknown>) => refused(review([{ kind: 'findings', items: [finding(fields)] }]));
    expect(refused(review([{ kind: 'findings', items: [] }]))).toBe('tab 1, block 1 (findings): items must be a list of at least one');
    expect(refused(review([{ kind: 'findings', items: times(MAX_REVIEW_FINDINGS + 1, (index) => finding({ id: `f${index}` })) }]))).toBe(
      `tab 1, block 1 (findings): at most ${MAX_REVIEW_FINDINGS} items`,
    );
    expect(one({ severity: 'nit' })).toBe(`${at}: severity must be one of blocker, major, minor`);
    expect(one({ title: 'x'.repeat(MAX_FINDING_TITLE + 1) })).toBe(`${at}: title is at most ${MAX_FINDING_TITLE} characters`);
    expect(one({ line: 0 })).toBe(`${at}: line must be a whole number from 1`);
    expect(one({ line: '88' })).toBe(`${at}: line must be a whole number from 1`);
    expect(one({ why: undefined })).toBe(`${at}: why must not be empty`);
    expect(one({ id: 'has space' })).toBe(`${at}: id is letters, digits, and . _ / - after the first`);
    expect(one({ id: 'f'.repeat(MAX_FINDING_ID + 1) })).toBe(`${at}: id is at most ${MAX_FINDING_ID} characters`);
    expect(one({ why: 'x'.repeat(MAX_FINDING_WHY + 1) })).toBe(`${at}: why is at most ${MAX_FINDING_WHY} characters`);
    expect(one({ code: 'x'.repeat(MAX_FINDING_CODE + 1) })).toBe(`${at}: code is at most ${MAX_FINDING_CODE} characters`);
    expect(one({ file: 'x'.repeat(MAX_REVIEW_PATH + 1) })).toBe(`${at}: file is at most ${MAX_REVIEW_PATH} characters`);
    expect(one({ tone: 'red' })).toBe(`${at}: tone is not a field here; it takes id, severity, title, file, line, why, code, buttons`);
    expect(one({ buttons: times(MAX_FINDING_BUTTONS + 1, (index) => ({ id: `b${index}`, label: 'Go' })) })).toBe(`${at}: at most ${MAX_FINDING_BUTTONS} buttons`);
    expect(refused(review([{ kind: 'findings', items: [finding(), finding()] }]))).toBe('finding id f1 is used twice; each is unique within the review');
  });

  it('refuses a code block out of its limits', () => {
    const code = (fields: Record<string, unknown>) => refused(review([{ kind: 'code', file: 'a.ts', start: 1, end: 1, lines: [{ sign: 'added', text: 'x' }], ...fields }]));
    expect(code({ lines: times(MAX_CODE_LINES + 1, () => ({ sign: 'context', text: 'x' })) })).toBe(`tab 1, block 1 (code): at most ${MAX_CODE_LINES} lines`);
    expect(code({ lines: [{ sign: 'plus', text: 'x' }] })).toBe('tab 1, block 1 (code), line 1: sign must be one of added, removed, context');
    expect(code({ lines: [{ text: 'x' }] })).toBe('tab 1, block 1 (code), line 1: sign must be one of added, removed, context');
    expect(code({ lines: [{ sign: 'added', text: 'a\nb' }] })).toBe('tab 1, block 1 (code), line 1: text is one line');
    expect(code({ end: 0 })).toBe('tab 1, block 1 (code): end must be a whole number from 1');
    expect(code({ file: '' })).toBe('tab 1, block 1 (code): file must not be empty');
    expect(code({ file: 'x'.repeat(MAX_REVIEW_PATH + 1) })).toBe(`tab 1, block 1 (code): file is at most ${MAX_REVIEW_PATH} characters`);
    expect(code({ lines: [{ sign: 'added', text: 'x'.repeat(MAX_CODE_LINE + 1) }] })).toBe(`tab 1, block 1 (code), line 1: text is at most ${MAX_CODE_LINE} characters`);
    expect(code({ lines: [{ sign: 'added', text: '\n  x' }] })).toBe('tab 1, block 1 (code), line 1: text is one line');
  });

  it("refuses a code block whose range doesn't number its lines", () => {
    const lines = [{ sign: 'context', text: 'try {' }, { sign: 'removed', text: '  charge()' }, { sign: 'added', text: '  charge(key)' }];
    const code = (start: number, end: number, of = lines) => refused(review([{ kind: 'code', file: 'a.ts', start, end, lines: of }]));
    expect(code(5, 5)).toBe('tab 1, block 1 (code): start to end is 1 lines, but it numbers 2: its lines not removed, or all of them when every one is');
    expect(code(1, 1e9)).toMatch(/^tab 1, block 1 \(code\): start to end is 1000000000 lines, but it numbers 2/);
    const removed = [{ sign: 'removed', text: 'a' }, { sign: 'removed', text: 'b' }];
    expect(reviewFor(cwd, review([{ kind: 'code', file: 'a.ts', start: 10, end: 11, lines: removed }])).tabs[0]!.blocks[0]).toMatchObject({ start: 10, end: 11 });
    expect(code(10, 10, removed)).toMatch(/but it numbers 2/);
  });

  it('refuses a files block out of its limits', () => {
    const files = (rows: unknown[]) => refused(review([{ kind: 'files', rows }]));
    expect(files(times(MAX_FILE_ROWS + 1, () => ({ path: 'a', added: 1, removed: 1 })))).toBe(`tab 1, block 1 (files): at most ${MAX_FILE_ROWS} rows`);
    expect(files([{ path: 'a', added: -1, removed: 0 }])).toBe('tab 1, block 1 (files), row 1: added must be a whole number from 0');
    expect(files([{ path: 'a', added: 1 }])).toBe('tab 1, block 1 (files), row 1: removed must be a whole number from 0');
    expect(files([{ path: 'x'.repeat(MAX_REVIEW_PATH + 1), added: 1, removed: 1 }])).toBe(`tab 1, block 1 (files), row 1: path is at most ${MAX_REVIEW_PATH} characters`);
    expect(files([{ path: 'a', added: 1, removed: 1, note: 'x'.repeat(MAX_FILE_NOTE + 1) }])).toBe(`tab 1, block 1 (files), row 1: note is at most ${MAX_FILE_NOTE} characters`);
  });

  it('refuses a draft out of its limits', () => {
    const draft = (fields: Record<string, unknown>) => refused(review([{ kind: 'draft', event: 'comment', ...fields }]));
    expect(draft({ event: 'merge' })).toBe('tab 1, block 1 (draft): event must be one of approve, request_changes, comment');
    expect(draft({ comments: times(MAX_DRAFT_COMMENTS + 1, () => ({ file: 'a', line: 1, body: 'b' })) })).toBe(`tab 1, block 1 (draft): at most ${MAX_DRAFT_COMMENTS} comments`);
    expect(draft({ comments: [{ file: 'a', line: 1 }] })).toBe('tab 1, block 1 (draft), comment 1: body must not be empty');
    expect(draft({ body: 'x'.repeat(MAX_REVIEW_MARKDOWN + 1) })).toBe(`tab 1, block 1 (draft): body is at most ${MAX_REVIEW_MARKDOWN} characters`);
    expect(draft({ comments: [{ file: 'a', line: 1, body: 'x'.repeat(MAX_DRAFT_COMMENT + 1) }] })).toBe(`tab 1, block 1 (draft), comment 1: body is at most ${MAX_DRAFT_COMMENT} characters`);
    expect(draft({ comments: [{ file: 'x'.repeat(MAX_REVIEW_PATH + 1), line: 1, body: 'b' }] })).toBe(`tab 1, block 1 (draft), comment 1: file is at most ${MAX_REVIEW_PATH} characters`);
  });

  it('refuses buttons out of their limits, with a command, or with an id used twice', () => {
    const buttons = (list: unknown[]) => refused(review([{ kind: 'rounds' }], { buttons: list }));
    expect(buttons(times(MAX_REVIEW_BUTTONS + 1, (index) => ({ id: `b${index}`, label: 'Go' })))).toBe(`review: at most ${MAX_REVIEW_BUTTONS} buttons`);
    expect(buttons([{ id: 'b', label: 'x'.repeat(MAX_BUTTON_LABEL + 1) }])).toBe(`review, button 1: label is at most ${MAX_BUTTON_LABEL} characters`);
    expect(buttons([{ id: 'b', label: 'Go', command: 'gh pr merge' }])).toBe('review, button 1: command is not a field here; it takes id, label, primary, confirm');
    expect(buttons([{ id: 'b', label: 'Go', primary: 'yes' }])).toBe('review, button 1: primary must be true or false');
    expect(buttons([{ label: 'Go' }])).toBe('review, button 1: id must not be empty');
    expect(buttons([{ id: 'b'.repeat(MAX_BUTTON_ID + 1), label: 'Go' }])).toBe(`review, button 1: id is at most ${MAX_BUTTON_ID} characters`);
    expect(buttons([{ id: 'go', label: 'Go' }, { id: 'go', label: 'Again' }])).toBe('button id go is used twice; each is unique within the review');
    expect(
      refused(review([{ kind: 'findings', items: [finding({ buttons: [{ id: 'approve', label: 'Ask' }] })] }], { buttons: [{ id: 'approve', label: 'Approve' }] })),
    ).toBe('button id approve is used twice; each is unique within the review');
  });
});

describe("a review page's pull request", () => {
  const pr = (key: string, deletedAt: string | null = null): AgentRecord =>
    ({ kind: 'pr', key, url: `https://github.com/${key.replace('#', '/pull/')}`, title: null, recordedAt: '2026-01-01T00:00:00.000Z', deletedAt }) as AgentRecord;

  it('is owner/repo#n or a pull request URL, in lower case', () => {
    expect(reviewPullRequest('Northwind/Checkout#2184', [])).toBe('northwind/checkout#2184');
    expect(() => reviewPullRequest('a/b#99999999999999999999999', [])).toThrow(/^pr must be owner\/repo#n/);
    expect(() => reviewPullRequest('#99999999999999999999999', [pr('a/b#1')])).toThrow(/^pr must be owner\/repo#n/);
    expect(reviewPullRequest('https://github.com/northwind/checkout/pull/2184', [])).toBe('northwind/checkout#2184');
  });

  it("is #n or n of one the agent recorded, or the one it has when it gives none", () => {
    const records = [pr('northwind/checkout#2184'), pr('northwind/web#7')];
    expect(reviewPullRequest('#7', records)).toBe('northwind/web#7');
    expect(reviewPullRequest('2184', records)).toBe('northwind/checkout#2184');
    expect(reviewPullRequest(undefined, [pr('northwind/web#7'), pr('northwind/old#1', '2026-01-02T00:00:00.000Z')])).toBe('northwind/web#7');
  });

  it("is refused when it can't be told", () => {
    expect(() => reviewPullRequest(undefined, [])).toThrow('give pr, as owner/repo#n: you have no pull request recorded to review');
    expect(() => reviewPullRequest(undefined, [pr('a/b#1'), pr('a/c#2')])).toThrow('give pr: you have 2 pull requests, a/b#1, a/c#2');
    expect(() => reviewPullRequest('#9', [pr('a/b#1')])).toThrow('you have no pull request #9: give it as owner/repo#n');
    expect(() => reviewPullRequest('nowhere', [])).toThrow('pr must be owner/repo#n, a pull request URL, or #n of one you have, not "nowhere"');
  });
});

describe('a stored review page', () => {
  const store = () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE agent_records (session_id TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, data TEXT NOT NULL,
      recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), deleted_at TEXT, PRIMARY KEY (session_id, kind, key))`);
    const events: ReviewPageUpdatedEvent[] = [];
    const write = (data: unknown) => db.prepare("INSERT OR REPLACE INTO agent_records (session_id, kind, key, data) VALUES ('s', 'review', 'a/b#1', ?)").run(JSON.stringify(data));
    return { reviews: createReviewPageStore(db, (event) => events.push(event)), events, write };
  };
  const written = (blocks: unknown[], fields: Record<string, unknown> = {}) => reviewFor(cwd, review(blocks, fields));

  it('reads back as written, keyed by its pull request, and tells the windows', () => {
    const { reviews, events } = store();
    const page = reviews.put('s', 'a/b#1', written([{ kind: 'markdown', text: 'Fine.' }], { round: 1 }));
    expect(page).toMatchObject({ sessionId: 's', pr: 'a/b#1', verdict: 'changes', round: 1, writtenAt: expect.any(String), tabs: [{ blocks: [{ kind: 'markdown', text: 'Fine.' }] }] });
    expect(reviews.get('s', 'a/b#1')).toEqual(page);
    expect(reviews.list()).toEqual([page]);
    expect(reviews.list('other')).toEqual([]);
    expect(events).toEqual([{ type: 'reviewPage.updated', sessionId: 's', pr: 'a/b#1', review: page }]);
  });

  it('is replaced whole by a new write, and its rounds block lists the earlier writes', () => {
    const { reviews } = store();
    reviews.put('s', 'a/b#1', written([{ kind: 'findings', items: [finding(), finding({ id: 'f2', severity: 'minor' })] }], { round: 1 }));
    const second = reviews.put('s', 'a/b#1', written([{ kind: 'rounds' }], { verdict: 'approve', round: 2 }));
    expect(second.verdict).toBe('approve');
    expect(second.tabs).toEqual([
      {
        name: 'Findings',
        icon: 'bug',
        blocks: [
          { kind: 'rounds', title: null, icon: null, rounds: [{ verdict: 'changes', round: 1, findings: { blocker: 1, major: 0, minor: 1 }, writtenAt: expect.any(String) }] },
        ],
      },
    ]);
  });

  it(`remembers at most ${MAX_REVIEW_HISTORY} earlier writes`, () => {
    const { reviews } = store();
    for (let round = 1; round <= MAX_REVIEW_HISTORY + 2; round += 1) reviews.put('s', 'a/b#1', written([{ kind: 'rounds' }], { round }));
    const block = reviews.get('s', 'a/b#1')!.tabs[0]!.blocks[0]!;
    const rounds = block.kind === 'rounds' ? block.rounds : [];
    expect(rounds).toHaveLength(MAX_REVIEW_HISTORY);
    expect(rounds[0]!.round).toBe(2);
  });

  it("keeps one agent's review apart from another's on the same pull request, and each pull request apart", () => {
    const { reviews } = store();
    reviews.put('s', 'a/b#1', written([{ kind: 'markdown', text: 'Mine.' }]));
    reviews.put('t', 'a/b#1', written([{ kind: 'markdown', text: 'Theirs.' }], { verdict: 'approve' }));
    reviews.put('s', 'a/b#2', written([{ kind: 'markdown', text: 'Other.' }]));
    expect(reviews.get('s', 'a/b#1')!.verdict).toBe('changes');
    expect(reviews.get('t', 'a/b#1')!.verdict).toBe('approve');
    expect(reviews.list('s').map((page) => page.pr)).toEqual(['a/b#1', 'a/b#2']);
  });

  it('is dropped by clear, history and all', () => {
    const { reviews, events } = store();
    reviews.put('s', 'a/b#1', written([{ kind: 'rounds' }]));
    expect(reviews.clear('s', 'a/b#1')).toBe(true);
    expect(reviews.get('s', 'a/b#1')).toBeUndefined();
    expect(reviews.clear('s', 'a/b#1')).toBe(false);
    expect(events.at(-1)).toEqual({ type: 'reviewPage.updated', sessionId: 's', pr: 'a/b#1', review: null });
    const again = reviews.put('s', 'a/b#1', written([{ kind: 'rounds' }]));
    expect(again.tabs[0]!.blocks[0]).toMatchObject({ rounds: [] });
  });

  it("from a later daemon, drops what this one doesn't know and keeps the rest", () => {
    const { reviews, write } = store();
    write({
      verdict: 'maybe',
      round: 3,
      glow: true,
      tabs: [
        { name: 'Later', icon: 'future-icon', blocks: [{ kind: 'markdown', text: 'New icon.' }] },
        { name: 'Gone', icon: 'eye', blocks: [{ kind: 'chart' }] },
        { name: 'Kept', icon: 'eye', sparkle: 1, blocks: [{ kind: 'markdown', text: 'Kept.', shimmer: true }, { kind: 'chart', series: [1] }, { kind: 'findings', items: [{ id: 'f1' }] }] },
      ],
      buttons: [{ id: 'go', label: 'Go', command: 'later' }, { label: 'no id' }],
      history: [{ verdict: 'changes', round: 1, findings: { blocker: 2, trivial: 4 }, writtenAt: '2026-01-01T00:00:00.000Z' }, { junk: true }],
    });
    expect(reviews.get('s', 'a/b#1')).toMatchObject({
      verdict: 'none',
      round: 3,
      tabs: [
        { name: 'Later', icon: 'compass', blocks: [{ kind: 'markdown', text: 'New icon.' }] },
        { name: 'Kept', icon: 'eye', blocks: [{ kind: 'markdown', title: null, icon: null, text: 'Kept.' }] },
      ],
      buttons: [{ id: 'go', label: 'Go', primary: false, confirm: false }],
    });
    expect(reviews.get('s', 'a/b#1')!.tabs).toHaveLength(2);
    expect(reviews.get('s', 'a/b#1')!.tabs[1]!.blocks).toHaveLength(1);
  });

  it("from a later daemon with higher limits, keeps the tabs and blocks up to this one's", () => {
    const { reviews, write } = store();
    const tab = (index: number) => ({ name: `T${index}`, icon: 'eye', blocks: times(MAX_REVIEW_TAB_BLOCKS + 3, () => ({ kind: 'rounds' })) });
    write({ verdict: 'comment', tabs: times(MAX_REVIEW_TABS + 2, tab) });
    const page = reviews.get('s', 'a/b#1')!;
    expect(page.tabs).toHaveLength(MAX_REVIEW_TABS);
    expect(page.tabs[0]!.blocks).toHaveLength(MAX_REVIEW_TAB_BLOCKS);
  });

  const A = 'a'.repeat(40);

  it('keeps the commit it was written on across presses, and a new write starts with none', () => {
    const { reviews, events } = store();
    const page = reviews.put('s', 'a/b#1', written([{ kind: 'rounds' }]));
    expect(page.commit).toBeNull();
    reviews.keepCommit(page, A);
    expect(events.at(-1)).toEqual({ type: 'reviewPage.updated', sessionId: 's', pr: 'a/b#1', review: { ...page, commit: A } });
    expect(reviews.updatePresses('s', 'a/b#1', () => [press('0000000a')])!.commit).toBe(A);
    expect(reviews.put('s', 'a/b#1', written([{ kind: 'rounds' }])).commit).toBeNull();
  });

  it('never gives a commit to a page written again or cleared meanwhile, nor takes what is no commit', () => {
    const { reviews, events } = store();
    const page = reviews.put('s', 'a/b#1', written([{ kind: 'rounds' }]));
    const heard = events.length;
    reviews.keepCommit({ ...page, writtenAt: '2020-01-01T00:00:00.000Z' }, A);
    reviews.keepCommit(page, 'main');
    expect(reviews.get('s', 'a/b#1')!.commit).toBeNull();
    reviews.clear('s', 'a/b#1');
    reviews.keepCommit(page, A);
    expect(reviews.get('s', 'a/b#1')).toBeUndefined();
    expect(events).toHaveLength(heard + 1);
  });

  it('has no commit when its pull request can’t be read, and logs why', async () => {
    const { reviews } = store();
    const page = reviews.put('s', 'a/b#12', written([{ kind: 'rounds' }]));
    const logged: string[] = [];
    await keepReviewedCommit(reviews, page, () => Promise.reject(new Error('gh is not logged in')), (line) => logged.push(line));
    expect(logged).toEqual(['could not keep the commit of the review page of a/b#12: gh is not logged in']);
    expect(reviews.get('s', 'a/b#12')!.commit).toBeNull();
    await keepReviewedCommit(reviews, page, ({ repo, number }) => Promise.resolve(repo === 'a/b' && number === 12 ? A : ''), () => {});
    expect(reviews.get('s', 'a/b#12')!.commit).toBe(A);
  });

  it('reads a stored page with no commit, or one it can’t read, as having none', () => {
    const { reviews, write } = store();
    const data = { verdict: 'approve', tabs: [{ name: 'T', icon: 'eye', blocks: [{ kind: 'rounds' }] }] };
    write(data);
    expect(reviews.get('s', 'a/b#1')!.commit).toBeNull();
    write({ ...data, commit: 7 });
    expect(reviews.get('s', 'a/b#1')!.commit).toBeNull();
  });

  const press = (id: string, fields: Partial<ReviewPress> = {}): ReviewPress => ({
    id,
    buttonId: 'ask',
    findingId: null,
    label: 'Ask',
    note: null,
    state: 'sent',
    at: '2026-01-01T00:00:00.000Z',
    reply: null,
    ...fields,
  });

  it('keeps its presses, changed without a new write, across its writes', () => {
    const { reviews, events } = store();
    const page = reviews.put('s', 'a/b#1', written([{ kind: 'rounds' }]));
    expect(page.presses).toEqual([]);
    const pressed = reviews.updatePresses('s', 'a/b#1', (presses) => [...presses, press('0000000a')])!;
    expect(pressed.presses).toEqual([press('0000000a')]);
    expect(pressed.writtenAt).toBe(page.writtenAt);
    expect(events.at(-1)).toEqual({ type: 'reviewPage.updated', sessionId: 's', pr: 'a/b#1', review: pressed });
    const answered = reviews.updatePresses('s', 'a/b#1', (presses) => presses.map((one) => ({ ...one, state: 'answered' as const })))!;
    expect(answered.presses[0]!.state).toBe('answered');
    expect(reviews.put('s', 'a/b#1', written([{ kind: 'rounds' }], { round: 2 })).presses).toEqual([press('0000000a', { state: 'answered' })]);
    expect(reviews.updatePresses('s', 'a/b#9', (presses) => presses)).toBeUndefined();
  });

  it(`keeps at most ${MAX_REVIEW_PRESSES} presses, the newest`, () => {
    const { reviews } = store();
    reviews.put('s', 'a/b#1', written([{ kind: 'rounds' }]));
    const many = times(MAX_REVIEW_PRESSES + 2, (index) => press(index.toString(16).padStart(8, '0')));
    const page = reviews.updatePresses('s', 'a/b#1', () => many)!;
    expect(page.presses).toHaveLength(MAX_REVIEW_PRESSES);
    expect(page.presses[0]!.id).toBe('00000002');
  });

  it("reads stored presses, leaving out one this daemon can't read", () => {
    const { reviews, write } = store();
    write({
      verdict: 'approve',
      tabs: [{ name: 'T', icon: 'eye', blocks: [{ kind: 'rounds' }] }],
      presses: [
        press('0000000a', { reply: { text: 'Done', link: null, ok: true, at: '2026-01-01T00:01:00.000Z' }, state: 'answered' }),
        { ...press('0000000b'), state: 'later-state' },
        { id: 7 },
      ],
    });
    expect(reviews.get('s', 'a/b#1')!.presses).toEqual([
      press('0000000a', { reply: { text: 'Done', link: null, ok: true, at: '2026-01-01T00:01:00.000Z' }, state: 'answered' }),
    ]);
  });

  it('is none when no tab of it can be read, and keeps its rounds when written again', () => {
    const { reviews, write } = store();
    write({
      verdict: 'approve',
      tabs: [{ name: 'Later', icon: 'eye', blocks: [{ kind: 'chart' }] }],
      history: [{ verdict: 'changes', round: 1, findings: { blocker: 1, major: 0, minor: 0 }, writtenAt: '2026-01-01T00:00:00.000Z' }],
    });
    expect(reviews.get('s', 'a/b#1')).toBeUndefined();
    expect(reviews.list()).toEqual([]);
    const again = reviews.put('s', 'a/b#1', written([{ kind: 'rounds' }]));
    expect(again.tabs[0]!.blocks[0]).toMatchObject({ rounds: [{ verdict: 'changes', round: 1, findings: { blocker: 1 } }] });
  });
});
