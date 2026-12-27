import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Agent, BoardItem, LibraryPrefab, Zone } from '@agent-board/daemon/protocol';

/** A start under way, or one that failed. */
const action = vi.hoisted(() => ({ busy: false, error: undefined as string | undefined }));
vi.mock('../use-action', () => ({ useAction: () => ({ ...action, setError: () => undefined, run: () => undefined }) }));
// The stores these boxes read give no value to markup alone, which has no page to follow: here it is the one they have now.
vi.mock('react', async (original) => {
  const react = await original<typeof import('react')>();
  const useSyncExternalStore = <T,>(subscribe: (changed: () => void) => () => void, read: () => T) => react.useSyncExternalStore(subscribe, read, read);
  return { ...react, useSyncExternalStore };
});
// A dialog is drawn in a portal, which markup alone leaves out: here it is its body, in place.
vi.mock('../ui', async (original) => ({ ...(await original<typeof import('../ui')>()), Dialog: ({ children }: { children: ReactNode }) => children }));

import { CrewPromptDialog } from '../crews/CrewPromptDialog';
import { ChipLock, useChipOpen } from './chip-lock';
import { SelectedIssue } from './IssuePicker';
import { NewAgentDialog } from './NewAgentDialog';

const noop = () => undefined;
const group = { id: 'z1', name: 'Payments', repoRoot: null, defaultRepo: '/r/ledger', groupFolder: null, tracker: { provider: 'github' }, codexBypassHookTrust: true } as unknown as Zone;
const newAgent = (props: Partial<Parameters<typeof NewAgentDialog>[0]> = {}) =>
  renderToStaticMarkup(createElement(NewAgentDialog, { zone: group, agents: [] as Agent[], onStarted: noop, onCancel: noop, onZoneChanged: noop, onCrew: noop, onCrewLibrary: noop, ...props }));

const prefab = {
  name: 'Queue worker',
  roundLimit: 3,
  inputs: [{ kind: 'queue' }],
  members: [{ id: 'a', role: 'implementer', name: null, harness: 'claude', model: null, effort: null, template: null, subagents: [], starts: 'prompt' }],
} as unknown as LibraryPrefab;
const queues = [{ id: 'q1', kind: 'queue', zoneId: 'z1', data: { title: 'Ledger work' } }] as unknown as BoardItem[];
const crewBox = () => renderToStaticMarkup(createElement(CrewPromptDialog, { prefab, zones: [group], zone: undefined, queues, onAddZone: noop, onStarted: noop, onCancel: noop }));

/** Each chip drawn: what it is called, and whether it can be pressed. */
const chips = (html: string) =>
  [...html.matchAll(/<button([^>]*\bnew-agent-chip\b[^>]*)>(.*?)<\/button>/g)].map(([, attributes, inside]) => ({
    name: /aria-label="([^"]*)"/.exec(attributes!)?.[1] ?? inside!.replace(/<[^>]*>/g, ''),
    greyed: / disabled=""/.test(attributes!),
  }));
const usable = (html: string) => chips(html).filter((chip) => !chip.greyed).map((chip) => chip.name);

beforeEach(() => Object.assign(action, { busy: false, error: undefined }));

describe('the chips while a start is under way', () => {
  it('can all be pressed in New agent with none under way, the error of one that failed shown or not', () => {
    const all = ['Agent and model: Claude', 'Reasoning: Default', 'Role: No role', 'Repo: ledger', 'New branch from HEAD', 'Issue', 'Launch settings'];
    expect(usable(newAgent())).toEqual(all);
    action.error = 'No branch called main';
    expect(usable(newAgent())).toEqual(all);
  });

  it('are greyed in New agent, so why it failed is never shown under another repo', () => {
    action.busy = true;
    expect(usable(newAgent())).toEqual([]);
  });

  it('are greyed in the crew box too', () => {
    expect(usable(crewBox())).toEqual(['Zone: Payments', 'Queue: Ledger work', 'Repo: ledger', 'New branch from HEAD']);
    action.busy = true;
    expect(usable(crewBox())).toEqual([]);
  });

  it('shows the zone in the crew box with the icon Zone has in the toolbar', () => {
    const chip = /<button[^>]*aria-label="Zone: Payments"[^>]*>.*?<\/button>/.exec(crewBox())![0];
    expect(chip).toContain('lucide-square-dashed-mouse-pointer');
  });

  it.each([[false, 'open'], [true, 'closed']])('with a start under way %s, a card left open is %s', (locked, state) => {
    const Card = () => useChipOpen([true, noop])[0] ? 'open' : 'closed';
    expect(renderToStaticMarkup(createElement(ChipLock, { locked, children: createElement(Card) }))).toBe(state);
  });

  it.each([false, true])('with a start under way %s, the issue picked can be cleared only if not', (locked) => {
    const picked = createElement(SelectedIssue, { issue: { provider: 'github', id: '#12', title: 'Totals drift' }, onClear: noop });
    const clear = /<button[^>]*aria-label="Clear #12"[^>]*>/.exec(renderToStaticMarkup(createElement(ChipLock, { locked, children: picked })))![0];
    expect(/ disabled=""/.test(clear)).toBe(locked);
  });
});
