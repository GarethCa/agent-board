import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../crews/prefab-drafts', () => ({ usePrefabDrafts: () => ({ drafts: [], unreadable: [], failed: false }) }));
// The plan's decision bar reads the open editors, which a page rendered to a string has none of.
vi.mock('../plan/PlanTab', () => ({ PlanDecisionBar: () => null }));
// A real tooltip mounts only on hover; this one draws its content beside its trigger, so a test can read it.
vi.mock('../ui/Tooltip', () => ({
  Tooltip: ({ content, children }: { content: ReactNode; children: ReactNode }) => createElement('span', null, createElement('span', { 'data-tooltip': '' }, content), children),
}));

const { Inbox, rowAfter, rowKeyAction, sectionWait } = await import('./Inbox');
const { dismissLater, undoDismiss } = await import('./dismiss-later');
const { startSinceClock } = await import('../../../shared/needs-you');
const { ToastProvider } = await import('../ui');
const { SECTION_AGENTS } = await import('./NeedsYouSectionsGallery');

const needsYouList = (agents = SECTION_AGENTS) =>
  renderToStaticMarkup(createElement(ToastProvider, null, createElement(Inbox, { agents, onOpen: () => undefined, onSettings: () => undefined })));

/** The rows' agents in each section, in order, as drawn. */
function sections(html: string): [string, string[]][] {
  return html
    .split('<section class="inbox-group inbox-effort"')
    .slice(1)
    .map((section) => [/data-section="([^"]+)"/.exec(section)![1]!, [...section.matchAll(/data-testid="inbox-item" data-session-id="([^"]+)"/g)].map((match) => match[1]!)]);
}

/** Each row's markup, by its agent. */
function rows(html: string): Map<string, string> {
  return new Map(html.split('<li class="inbox-item"').slice(1).map((row) => [/data-session-id="([^"]+)"/.exec(row)![1]!, row.split('</li>')[0]!]));
}

describe('the Needs-you list in sections by what each request takes', () => {
  it('draws One click, Read then decide and Outside the app, each oldest first, with its count and oldest wait', () => {
    const html = needsYouList();
    expect(sections(html)).toEqual([
      ['one', ['gallery-stuck', 'gallery-crashed', 'gallery-limits']],
      ['read', ['gallery-ledger']],
      ['out', ['gallery-auth']],
    ]);
    expect(html).toContain('One click');
    expect(html).toContain('Read, then decide');
    expect(html).toContain('Outside the app');
    expect(html).toContain('aria-label="3 waiting"');
    expect(html).toMatch(/data-long="true"[^>]*>oldest 41 min ago/);
    expect(html).toContain('Explicit requests only');
  });

  it('hides an empty section', () => {
    expect(sections(needsYouList(SECTION_AGENTS.filter((agent) => agent.sessionId !== 'gallery-ledger'))).map(([id]) => id)).toEqual(['one', 'out']);
  });

  it('shows an outside request its command with Copy', () => {
    const row = rows(needsYouList()).get('gallery-auth')!;
    expect(row).toMatch(/data-testid="inbox-command"><code title="gh auth login">gh auth login<\/code>/);
    expect(row).toContain('aria-label="Copy Release notes&#x27;s command"');
  });

  it('offers Dismiss on a flag and a failure only: a question is skipped, a plan has none', () => {
    const all = rows(needsYouList());
    expect([...all].filter(([, row]) => row.includes('inbox-item-dismiss')).map(([id]) => id)).toEqual(['gallery-stuck', 'gallery-crashed', 'gallery-auth']);
    expect(all.get('gallery-limits')).toContain('inbox-ask-skip');
  });

  it("keeps Dismiss's word in a part a narrow row can fold away", () => {
    expect(rows(needsYouList()).get('gallery-stuck')).toContain('<span class="inbox-item-dismiss-label">Dismiss</span>');
  });

  it("names Dismiss and its D key in a tooltip, which shows on focus too, and has no native title to read twice", () => {
    const row = rows(needsYouList()).get('gallery-stuck')!;
    expect(row).toMatch(/<span data-tooltip="">Dismiss: not a real request <kbd[^>]*>D<\/kbd><\/span><button[^>]*inbox-item-dismiss/);
    expect(row).not.toMatch(/<button[^>]*inbox-item-dismiss[^>]*title=/);
  });
});

describe("a section head's oldest wait", () => {
  const at = '2026-01-01T09:00:00.000Z';
  const minutes = (count: number) => Date.parse(at) + count * 60_000;

  it('turns the waiting colour at 30 minutes', () => {
    expect(sectionWait(at, minutes(29.9))).toEqual({ text: 'oldest 29 min ago', long: false });
    expect(sectionWait(at, minutes(30))).toEqual({ text: 'oldest 30 min ago', long: true });
  });

  // The head's clock (useNowForSince) moves on its own, whatever the rows: a failure or a pull request never counts down.
  it('moves on its own clock, so a list of failures still reaches 30 minutes', () => {
    vi.useFakeTimers({ now: minutes(2) });
    try {
      let now = 0;
      const stop = startSinceClock(at, (time) => (now = time));
      expect(sectionWait(at, now).long).toBe(false);
      vi.advanceTimersByTime(28 * 60_000);
      expect(sectionWait(at, now)).toEqual({ text: 'oldest 30 min ago', long: true });
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the keys on a focused row', () => {
  it('opens with Return, answers 1–9, moves with ↑/↓, and dismisses with D, or skips a question', () => {
    expect(rowKeyAction({ key: 'Enter' }, true)).toBe('open');
    expect(rowKeyAction({ key: '3' }, false)).toBe(3);
    expect(rowKeyAction({ key: '0' }, false)).toBeUndefined();
    expect(rowKeyAction({ key: 'ArrowDown' }, false)).toBe('next');
    expect(rowKeyAction({ key: 'ArrowUp' }, false)).toBe('previous');
    expect(rowKeyAction({ key: 'd' }, true)).toBe('dismiss');
    expect(rowKeyAction({ key: 'D' }, false)).toBe('skip');
  });

  it('leaves a key with a modifier to the app', () => {
    expect(rowKeyAction({ key: 'd', metaKey: true }, true)).toBeUndefined();
    expect(rowKeyAction({ key: 'Enter', ctrlKey: true }, true)).toBeUndefined();
    expect(rowKeyAction({ key: '1', altKey: true }, true)).toBeUndefined();
  });

  it('moves across sections in list order, and stops at either end', () => {
    const order = sections(needsYouList()).flatMap(([, ids]) => ids);
    expect(rowAfter(order, 'gallery-limits', 'next')).toBe('gallery-ledger');
    expect(rowAfter(order, 'gallery-ledger', 'previous')).toBe('gallery-limits');
    expect(rowAfter(order, 'gallery-auth', 'next')).toBeUndefined();
    expect(rowAfter(order, 'gallery-stuck', 'previous')).toBeUndefined();
  });
});

describe('a row whose dismissal waits', () => {
  afterEach(() => undoDismiss('gallery-stuck'));

  it('is hidden from its section until Undo', () => {
    dismissLater('gallery-stuck', () => undefined);
    expect(sections(needsYouList())[0]).toEqual(['one', ['gallery-crashed', 'gallery-limits']]);
    undoDismiss('gallery-stuck');
    expect(sections(needsYouList())[0]![1]).toContain('gallery-stuck');
  });
});
