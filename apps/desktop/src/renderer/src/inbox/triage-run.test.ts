import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../crews/prefab-drafts', () => ({ usePrefabDrafts: () => ({ drafts: [], unreadable: [], failed: false }) }));
// The plan's decision bar reads the open editors, which a page rendered to a string has none of.
vi.mock('../plan/PlanTab', () => ({ PlanDecisionBar: () => null }));

const { Inbox } = await import('./Inbox');
const { cardDismiss, readySkip, triageKeyAction } = await import('./TriageRun');
const { leaveTriage, resetTriage, startOrResumeTriage, updateTriage, skipTriage, triageActive } = await import('./triage');
const { needsYouEffortSections } = await import('../../../shared/needs-you');
const { ToastProvider } = await import('../ui');
const { SECTION_AGENTS } = await import('./NeedsYouSectionsGallery');

const needsYouList = (agents = SECTION_AGENTS) =>
  renderToStaticMarkup(createElement(ToastProvider, null, createElement(Inbox, { agents, onOpen: () => undefined, onSettings: () => undefined })));
const listed = (agents = SECTION_AGENTS) => needsYouEffortSections(agents, 'explicit', new Set());

afterEach(() => resetTriage());

describe('triage in the Needs-you list', () => {
  it('offers Triage on T in the list head while anything waits', () => {
    const html = needsYouList();
    expect(html).toMatch(/data-testid="inbox-triage"[^]*Triage[^]*<kbd[^>]*>T<\/kbd>/);
    expect(needsYouList([])).not.toContain('inbox-triage');
  });

  it('draws the run in place of the list: its head, the oldest One click card, and the foot', () => {
    startOrResumeTriage(listed());
    const html = needsYouList();
    expect(triageActive()).toBe(true);
    expect(html).toContain('data-testid="triage-run"');
    expect(html).not.toContain('data-testid="inbox-item"');
    expect(html).toMatch(/data-testid="triage-count">1 of 5/);
    expect(html).toMatch(/data-testid="triage-card" data-session-id="gallery-stuck"/);
    expect(html).toContain('One click');
    expect(html).toContain('end of this section');
    expect(html).toContain('stays in Needs you');
    expect(html).toContain('not a real request');
  });

  it('numbers the outside card’s Copy and I’ve done it', () => {
    startOrResumeTriage(listed(SECTION_AGENTS.filter((agent) => agent.sessionId === 'gallery-auth')));
    const html = needsYouList();
    expect(html).toMatch(/data-answer="1"[^]*Copy[^]*<kbd[^>]*>1<\/kbd>/);
    expect(html).toMatch(/data-testid="triage-done-it"[^]*I&#x27;ve done it[^]*<kbd[^>]*>2<\/kbd>/);
  });

  it('tops the list with Resume once left, with its place and what is next', () => {
    const sections = listed();
    startOrResumeTriage(sections);
    updateTriage((run) => skipTriage(run, run.order[0]!));
    leaveTriage(sections);
    const html = needsYouList();
    expect(triageActive()).toBe(false);
    expect(html).toContain('data-testid="inbox-item"');
    expect(html).toMatch(/data-testid="triage-resume"[^]*Triage paused[^]*2 of 5[^]*next: /);
    expect(html).not.toContain('data-testid="inbox-triage"');
  });

  it('forgets a run left with nothing to answer', () => {
    const sections = listed();
    startOrResumeTriage(sections);
    leaveTriage([]);
    expect(needsYouList()).not.toContain('triage-resume');
  });

  it('ends on All clear when everything was answered', () => {
    startOrResumeTriage(listed());
    const html = needsYouList([]);
    expect(html).toContain('data-testid="triage-all-clear"');
    expect(html).toContain('All clear');
    expect(html).toContain('Nothing waits on you.');
  });
});

describe("a triage card's Dismiss", () => {
  const rowOf = (id: string) =>
    listed()
      .flatMap((section) => section.rows)
      .find((row) => row.agent.sessionId === id)!;

  it('clears a flag or a failure, skips a question, and is greyed on a plan', () => {
    expect(cardDismiss(rowOf('gallery-stuck')).what).toBe('flag');
    expect(cardDismiss(rowOf('gallery-crashed')).what).toBe('problem');
    expect(cardDismiss(rowOf('gallery-limits')).what).toBe('ask');
    expect(cardDismiss(rowOf('gallery-ledger'))).toEqual({ why: 'a plan: Reject it' });
  });

  it('leaves a question alone until its Skip takes a press', () => {
    const cardWith = (skip: object | null) => ({ querySelector: () => skip }) as unknown as HTMLElement;
    const ready = { disabled: false, closest: () => null };
    expect(readySkip(cardWith(ready))).toBe(ready);
    expect(readySkip(cardWith({ ...ready, closest: () => ({}) }))).toBeUndefined();
    expect(readySkip(cardWith({ ...ready, disabled: true }))).toBeUndefined();
    expect(readySkip(cardWith(null))).toBeUndefined();
    expect(readySkip(null)).toBeUndefined();
  });
});

describe('the keys inside a triage run', () => {
  const key = (k: string, target: Partial<HTMLElement> | null = null, extra = {}) =>
    triageKeyAction({ key: k, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, target: target as unknown as EventTarget, ...extra });
  const field = { tagName: 'TEXTAREA', isContentEditable: false, closest: () => null } as unknown as HTMLElement;
  const button = { tagName: 'BUTTON', isContentEditable: false, closest: () => ({}) } as unknown as HTMLElement;
  const card = { tagName: 'DIV', isContentEditable: false, closest: () => null } as unknown as HTMLElement;

  it('answers 1, 2, 3, and Return the main answer where no button has the focus', () => {
    expect(['1', '2', '3'].map((k) => key(k, card))).toEqual([1, 2, 3]);
    expect(key('Enter', card)).toBe('main');
    expect(key('Enter', button)).toBeUndefined();
  });

  it('takes Later, Skip, Dismiss and Open, but never from a field, where Esc still leaves', () => {
    expect(['l', 's', 'd', 'o'].map((k) => key(k, card))).toEqual(['later', 'skip', 'dismiss', 'open']);
    expect(['l', '1', 'Enter'].map((k) => key(k, field))).toEqual([undefined, undefined, undefined]);
    expect(key('Escape', field)).toBe('leave');
    expect(key('l', card, { metaKey: true })).toBeUndefined();
  });
});

describe('the triage gallery', () => {
  it('draws every state: a card, a dismissed card, the carry line, an outside card, Resume and All clear', async () => {
    const { TriageGallery } = await import('./TriageGallery');
    const html = renderToStaticMarkup(createElement(ToastProvider, null, createElement(TriageGallery)));
    expect(html.match(/data-testid="triage-card"/g)).toHaveLength(4);
    expect(html).toContain('data-testid="triage-carry"');
    expect(html).toContain('data-testid="triage-done-it"');
    expect(html).toContain('data-testid="triage-resume"');
    expect(html).toContain('data-testid="triage-all-clear"');
    expect(triageActive()).toBe(false);
  });
});
