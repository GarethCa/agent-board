import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import type { ShellOutput, WorkflowRun } from '@agent-board/daemon/protocol';
import { FixedNow } from '../inbox/use-now';
import type { CommandShell, Shell, Workflow } from './shells';
import type { ShellCardState } from './shell-card';
import { ShellLines } from './ShellsCard';
import { ShelfShells, ShellTray } from './ShellTray';
import type { CardPlace } from './use-shell-tray';
import type { ShellOutputs, WorkflowRuns } from './use-shell-output';

const NOW = Date.parse('2026-10-10T10:12:04.000Z');
const shell = (id: string, command: string, over: Partial<CommandShell> = {}): Shell => ({
  kind: 'shell',
  id,
  toolUseId: id,
  command,
  state: 'running',
  since: '2026-10-10T10:00:00.000Z',
  inChat: true,
  recent: true,
  rerun: false,
  ...over,
});
const dev = shell('dev', 'pnpm dev');
const watch = shell('watch', 'pnpm test --watch', { since: '2026-10-10T10:02:26.000Z' });
const failed = shell('dev', 'pnpm dev', { state: 'failed', since: undefined, exitCode: 1 });

const NOTHING_READ: ShellOutputs = { lastOf: () => undefined, subscribe: () => () => {}, watch: () => () => {} };
const NO_FOCUS = { card: { current: null }, bar: { current: null }, onFocus() {}, onBlur() {} };
const NO_RUNS: WorkflowRuns = { lastOf: () => undefined, subscribe: () => () => {}, watch: () => () => {} };
const drawn = (Part: typeof ShellTray | typeof ShelfShells, shells: Shell[], card: ShellCardState, place: CardPlace, runs = NO_RUNS) =>
  renderToStaticMarkup(
    createElement(FixedNow.Provider, { value: NOW }, createElement(Part, { outputs: NOTHING_READ, runs, shells, card, place, focus: NO_FOCUS, onBar() {}, onRow() {}, onClose() {}, onShow() {} })),
  );
const draw = (shells: Shell[], card: ShellCardState = { open: false }, place: CardPlace = 'above-bar') => drawn(ShellTray, shells, card, place);
const drawShelf = (shells: Shell[], card: ShellCardState, place: CardPlace = 'now') => drawn(ShelfShells, shells, card, place);

/** The words of some markup, each piece of text apart. */
const words = (html: string) => [...html.matchAll(/>([^<]+)</g)].map(([, text]) => text);
const barOf = (html: string) => /<div class="shell-bar"[\s\S]*$/.exec(html)?.[0] ?? '';
const cardOf = (html: string) => html.slice(0, html.length - barOf(html).length);
const shown = (html: string) => [...html.matchAll(/class="shell-row-line" aria-expanded="(true|false)"[^>]*title="([^"]*)"/g)].map(([, open, command]) => `${command}${open === 'true' ? ' *' : ''}`);

describe('the bar above the message box', () => {
  test('is not there with nothing running', () => {
    expect(draw([])).toBe('');
    expect(draw([shell('seed', 'pnpm seed', { state: 'finished', ms: 1_000 })])).toBe('');
  });

  test('closed, says what runs and for how long, and offers to show it', () => {
    const html = draw([dev]);
    expect(words(html)).toEqual(['1 shell running', 'pnpm dev', '12m 4s', 'Show']);
    expect(html).toContain('aria-expanded="false"');
    expect(html.match(/<button/g)).toHaveLength(1);
  });

  test('closed over several, names them and gives no time', () => {
    expect(words(draw([dev, watch]))).toEqual(['2 shells running', 'pnpm dev · pnpm test --watch', 'Show']);
  });

  test('says a shell failed', () => {
    const html = draw([failed]);
    expect(words(html)).toEqual(['Shell failed, exit 1', 'pnpm dev', 'Show']);
    expect(html).toContain('data-state="failed"');
  });

  test('beside running ones, marks only the failure as one', () => {
    const html = draw([shell('dev', 'pnpm dev', { state: 'failed', since: undefined, exitCode: 1 }), watch]);
    expect(html).toContain('<b>1 shell running, <span class="shell-bar-failed">1 failed</span></b>');
    expect(html).toContain('data-state="failed"');
  });

  test('open, says only the count and Hide', () => {
    const bar = barOf(draw([dev], { open: true, at: 'dev' }));
    expect(words(bar)).toEqual(['1 shell running', 'Hide']);
    expect(bar).toContain('aria-expanded="true"');
  });
});

describe('the Background card', () => {
  test('lists each shell with its time or how it ended, the lines of one at a time', () => {
    const seed = shell('seed', 'pnpm seed', { state: 'finished', since: undefined, ms: 112_000 });
    const build = shell('build', 'pnpm build', { state: 'failed', since: undefined, exitCode: 2 });
    const html = cardOf(draw([dev, watch, seed, build], { open: true, at: 'watch' }));
    expect(shown(html)).toEqual(['pnpm dev', 'pnpm test --watch *', 'pnpm seed', 'pnpm build']);
    expect(words(html)).toEqual(expect.arrayContaining(['12m 4s', '9m 38s', '1m 52s', 'exit 2']));
    expect(html.match(/data-testid="shell-lines"/g)).toHaveLength(1);
  });

  test("says each shell's state in words, for who can't see its mark", () => {
    const row = (over: Partial<CommandShell>) => words(/<button[^>]*shell-row-line[\s\S]*?<\/button>/.exec(draw([shell('dev', 'pnpm dev', over)], { open: true, at: 'dev' }))?.[0] ?? '').join('');
    expect(row({})).toBe('pnpm dev, running 12m 4s');
    expect(row({ state: 'finished', ms: 112_000 })).toBe('pnpm dev, finished in 1m 52s');
    expect(row({ state: 'failed', exitCode: 1 })).toBe('pnpm dev, failed, exit 1');
    expect(row({ state: 'stopped' })).toBe('pnpm dev, stopped');
  });

  test('says how one ended when no time or exit code is known', () => {
    const bare = { since: undefined, ms: undefined, exitCode: undefined };
    const html = cardOf(draw([dev, shell('a', 'a', { state: 'finished', ...bare }), shell('b', 'b', { state: 'failed', ...bare }), shell('c', 'c', { state: 'stopped', ...bare })], { open: true }));
    expect(words(html)).toEqual(expect.arrayContaining(['finished', 'failed', 'stopped']));
  });

  test('offers to show a command in the chat only if the chat holds it', () => {
    expect(cardOf(draw([dev], { open: true, at: 'dev' }))).toContain('aria-label="Show in chat"');
    expect(cardOf(draw([{ ...dev, inChat: false }], { open: true, at: 'dev' }))).not.toContain('Show in chat');
  });

  test('stays without the bar once what it shows has finished', () => {
    const html = draw([shell('dev', 'pnpm dev', { state: 'finished', ms: 1_000 })], { open: true, at: 'dev' });
    expect(barOf(html)).toBe('');
    expect(shown(html)).toEqual(['pnpm dev *']);
  });

  test('lists an older shell whose badge was pressed', () => {
    const old = shell('old', 'pnpm old', { state: 'finished', recent: false });
    expect(shown(draw([old, dev], { open: true, at: 'dev' }))).toEqual(['pnpm dev *']);
    expect(shown(draw([old, dev], { open: true, at: 'old', added: ['old'] }))).toEqual(['pnpm old *', 'pnpm dev']);
  });
});

describe("the Background card in the sidebar's Now", () => {
  const open: ShellCardState = { open: true, at: 'watch' };

  test('is there and not above the bar, which offers to hide it', () => {
    expect(drawShelf([dev, watch], open)).toContain('data-testid="shells-card"');
    const tray = draw([dev, watch], open, 'now');
    expect(tray).not.toContain('data-testid="shells-card"');
    expect(words(tray)).toEqual(['2 shells running', 'Hide']);
  });

  test('is above the bar, and not there, with no sidebar open beside the chat', () => {
    expect(drawShelf([dev, watch], open, 'above-bar')).toBe('');
    expect(draw([dev, watch], open)).toContain('data-testid="shells-card"');
  });

  test('on another shelf, is offered by the bar as one not showing is', () => {
    const tray = draw([dev, watch], open, 'other-shelf');
    expect(tray).not.toContain('data-testid="shells-card"');
    expect(words(tray).at(-1)).toBe('Show');
    expect(tray).toContain('aria-expanded="false"');
  });

  test('is not there while closed', () => {
    expect(drawShelf([dev, watch], { open: false })).toBe('');
  });

  test("shows every shell's lines, so its rows are no buttons", () => {
    const html = drawShelf([dev, watch], open);
    expect(html.match(/data-testid="shell-lines"/g)).toHaveLength(2);
    expect(html).not.toMatch(/<button[^>]*shell-row-line/);
    expect(html).toContain('title="pnpm test --watch"');
    expect(html.match(/aria-label="Show in chat"/g)).toHaveLength(2);
  });
});

describe("a shell's last lines", () => {
  const lines = (output: ShellOutput | undefined, over: { alone?: boolean; running?: boolean } = {}) =>
    renderToStaticMarkup(createElement(ShellLines, { output, alone: true, running: true, ...over }));
  const eight: ShellOutput = { status: 'ok', lines: ['1', '2', '3', '4', '5', '6', '7', '8'] };

  test('are six for one alone, three for one of several', () => {
    expect(lines(eight)).toContain('>3\n4\n5\n6\n7\n8<');
    expect(lines(eight, { alone: false })).toContain('>6\n7\n8<');
  });

  test('are plain text, never markup or a link', () => {
    const html = lines({ status: 'ok', lines: ['<b>x</b> https://example.com'] });
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt; https://example.com');
    expect(html).not.toContain('<a');
  });

  test('with none to show, says why, and never that nothing was printed', () => {
    expect(words(lines({ status: 'ok', lines: [] }))).toEqual(['No line to show yet']);
    expect(words(lines({ status: 'ok', lines: [] }, { running: false }))).toEqual(['No line to show']);
    expect(words(lines({ status: 'gone' }))).toEqual(['Its output is no longer kept']);
    expect(words(lines({ status: 'unreadable' }))).toEqual(['Its output can&#x27;t be shown']);
    expect(words(lines(undefined))).toEqual([]);
  });
});

describe('a workflow', () => {
  const review: Workflow = { kind: 'workflow', id: 'w', toolUseId: 'w', name: 'review-checkout', state: 'running', since: '2026-10-10T10:04:00.000Z', inChat: true, recent: true, rerun: false };
  const docs: Workflow = { ...review, id: 'd', toolUseId: 'd', name: 'write-docs', since: '2026-10-10T10:09:54.000Z' };
  const AT: Record<string, WorkflowRun> = {
    w: {
      status: 'ok',
      phases: [
        { title: 'Find', running: 0, done: 5, unfinished: 0 },
        { title: 'Check', running: 1, done: 2, unfinished: 0 },
        { title: 'Write up', running: 0, done: 0, unfinished: 0 },
      ],
      agents: [
        { label: 'Check: discount', done: false, startedAt: '2026-10-10T10:09:30.000Z', call: { name: 'Read', input: { file_path: '/shop/src/cart/discount.ts' } } },
        { label: 'Prices', done: true, startedAt: null, call: null },
      ],
    },
    d: { status: 'ok', phases: [{ title: 'Read', running: 4, done: 0, unfinished: 0 }], agents: [{ label: 'Cart', done: false, startedAt: null, call: null }] },
  };
  const reading = (runs: Record<string, WorkflowRun>): WorkflowRuns => ({ ...NO_RUNS, lastOf: (id) => runs[id] });
  const trayOf = (shells: Shell[], card: ShellCardState = { open: false }, runs = AT) => drawn(ShellTray, shells, card, 'above-bar', reading(runs));
  const PHASES = ['Find', '5 done', 'Check', '1 running, 2 done', 'Write up', 'planned'];

  test("closed, the bar names the phase it is at after the workflow's name", () => {
    expect(words(trayOf([review]))).toEqual(['1 workflow running', 'review-checkout · Check', '8m 4s', 'Show']);
    expect(words(trayOf([review], { open: false }, {}))).toEqual(['1 workflow running', 'review-checkout', '8m 4s', 'Show']);
    expect(words(trayOf([review, dev]))).toEqual(['1 workflow, 1 shell running', 'review-checkout · pnpm dev', 'Show']);
  });

  test('open alone, shows its phases, the agents running with what each does, and those done folded', () => {
    const card = words(cardOf(trayOf([review], { open: true, at: 'w' }))).filter((each) => each?.trim() !== '');
    expect(card).toEqual(['Background', 'review-checkout', ', running ', '8m 4s', ...PHASES, 'Check: discount', 'Read src/cart/discount.ts', '2m 34s', '7 done']);
  });

  test('beside others, each keeps its phases in sight, and only the open one its agents', () => {
    const card = words(cardOf(trayOf([review, docs], { open: true, at: 'd' })));
    expect(card).toEqual(expect.arrayContaining([...PHASES, 'Read', '4 running', 'Cart']));
    expect(card).not.toContain('Check: discount');
  });

  test('in the sidebar all of them show their agents', () => {
    const shelf = words(drawn(ShelfShells, [review, docs], { open: true, at: 'd' }, 'now', reading(AT)));
    expect(shelf).toEqual(expect.arrayContaining(['Check: discount', 'Cart']));
  });

  test('ended, counts the agents each phase ran and says what it came to, with no agent listed', () => {
    const over: Workflow = { ...review, state: 'failed', agents: 10, failed: 2, tokens: 910_000, ms: 372_000 };
    const card = words(cardOf(trayOf([{ ...over, since: undefined } as unknown as Workflow], { open: true, at: 'w' })));
    expect(card).toEqual(expect.arrayContaining(['Find', '5', 'Check', '3', 'Write up', 'never ran', '2 failed']));
    expect(card.join(' ')).toMatch(/10 agents.*6m 12s · 910k tokens/);
    expect(card).not.toContain('Check: discount');
  });

  test("still names itself where what it is at can't be read, or no agent has started", () => {
    const open = { open: true, at: 'w' };
    expect(words(cardOf(trayOf([review], open, { w: { status: 'unreadable' } })))).toEqual(['Background', 'review-checkout', ', running ', '8m 4s', "What it did can&#x27;t be shown"]);
    expect(words(cardOf(trayOf([review], open, { w: { status: 'ok', phases: [], agents: [] } })))).toContain('No agent has started yet');
  });

  test('draws what its script and agents wrote as plain text', () => {
    const odd: WorkflowRun = { status: 'ok', phases: [{ title: '<img src=x>', running: 1, done: 0, unfinished: 0 }], agents: [{ label: '<b>hi</b>', done: false, startedAt: null, call: null }] };
    const html = trayOf([review], { open: true, at: 'w' }, { w: odd });
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;b&gt;hi&lt;/b&gt;');
  });
});
