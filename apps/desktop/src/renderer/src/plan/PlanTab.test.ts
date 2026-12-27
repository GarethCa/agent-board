import type { Agent, Plan } from '@agent-board/daemon/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountTab, type MountedTab } from '../mounted-tab';

vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('../mounted-tab')).hooks }));

const { PlanTab } = await import('./PlanTab');
const { hasUnsavedEdit } = await import('./unsaved-edits');
const { draftOf, setDraft } = await import('../doc/drafts');

const agent = { sessionId: 'one', name: 'Ada' } as Agent;
const plan = { id: 'v1', version: 1, title: 'Plan', format: 'markdown', author: 'agent', decision: null, body: 'As presented.', presentedAt: 0 } as unknown as Plan;
const copy = vi.fn();
vi.mock('../board/use-copy-text', () => ({ useCopyText: () => copy }));

const next = { ...plan, id: 'v2', version: 2, body: 'Another.' };
const ended = (outcome: string) => ({ ...plan, decision: { outcome, comments: '', decidedAt: 0 } }) as unknown as Plan;
let plans: Plan[];

const open = async (): Promise<MountedTab> => {
  const tab = mountTab(() => PlanTab({ agent, visible: true, onFocus: () => {}, onPaneKey: () => false }));
  await tab.settled();
  return tab;
};
const editor = (tab: MountedTab) => tab.find((props) => 'onLeave' in props) as { draft: string; onChange(text: string): void; onLeave(): void } | undefined;
/** The draft of a version that ended, shown to be read and copied. */
const kept = (tab: MountedTab) => tab.find((props) => props['aria-label'] === 'Your unsaved edit of v1') as { value: string } | undefined;
const shown = (tab: MountedTab) => tab.find((props) => props['data-testid'] === 'plan-body')?.['aria-label'];
const button = (tab: MountedTab, label: string) => tab.find((props) => props.children === label) as { onClick(): void } | undefined;
const mode = (tab: MountedTab) => tab.find((props) => props['aria-label'] === 'Read or edit') as { onChange(next: string): void } | undefined;

async function leftWith(text: string): Promise<void> {
  const tab = await open();
  mode(tab)!.onChange('edit');
  editor(tab)!.onChange(text);
  tab.unmount();
}

beforeEach(() => {
  plans = [plan];
  vi.stubGlobal('window', {
    agentBoard: { asks: { plans: async () => plans, markUnsavedEdit: async () => {} }, agents: { onChanged: () => () => {} } },
  });
});
afterEach(() => {
  for (const id of ['v1', 'v2']) setDraft({ kind: 'plan', sessionId: 'one', id }, undefined);
  vi.unstubAllGlobals();
});

describe('a plan’s unsaved draft', () => {
  it('is back in Edit with its text when its tab opens again', async () => {
    await leftWith('As I want it.');
    expect(editor(await open())?.draft).toBe('As I want it.');
  });

  it('holds a decision on the plan while its tab is away, and no longer once it is cancelled', async () => {
    await leftWith('As I want it.');
    expect(hasUnsavedEdit('one', 'v1')).toBe(true);
    editor(await open())!.onLeave();
    expect(hasUnsavedEdit('one', 'v1')).toBe(false);
  });

  it.each(['withdrawn', 'timed-out'] as const)('stands when its version is %s: the tab opens on the new one, says so, and shows it to copy or discard', async (outcome) => {
    await leftWith('As I want it.');
    plans = [ended(outcome), next];
    const tab = await open();
    expect(shown(tab)).toBe('Plan v2');
    expect(kept(tab)).toBeUndefined();
    expect(hasUnsavedEdit('one', 'v2')).toBe(false);

    button(tab, 'Show v1')!.onClick();
    expect(kept(tab)).toMatchObject({ value: 'As I want it.', readOnly: true });
    expect(tab.find((props) => 'data-unsaved' in props)).toBeUndefined();
    button(tab, 'Copy')!.onClick();
    expect(copy).toHaveBeenCalledWith('As I want it.', expect.any(String));
    button(tab, 'Discard')!.onClick();
    expect(kept(tab)).toBeUndefined();
    tab.unmount();
    expect(button(await open(), 'Show v1')).toBeUndefined();
  });

  it('is shown as the tab opens when its version ended and there is no newer one', async () => {
    await leftWith('As I want it.');
    plans = [ended('timed-out')];
    const tab = await open();
    expect(kept(tab)?.value).toBe('As I want it.');
    expect(button(tab, 'Show v1')).toBeUndefined();
  });

  it('goes once its version is decided, though another is on screen', async () => {
    await leftWith('As I want it.');
    plans = [{ ...plan, decision: { outcome: 'approved', decidedAt: 0 } } as unknown as Plan, next];
    const tab = await open();
    (tab.find((props) => props['data-testid'] === 'plan-version' && props['aria-current'] === true) as { onClick(): void }).onClick();
    await tab.settled();
    expect(hasUnsavedEdit('one', 'v1')).toBe(false);
    expect(draftOf({ kind: 'plan', sessionId: 'one', id: 'v1' })).toBeUndefined();
  });

  it('goes once its version is decided', async () => {
    await leftWith('As I want it.');
    plans = [{ ...plan, decision: { outcome: 'approved', decidedAt: 0 } } as unknown as Plan];
    const tab = await open();
    expect(editor(tab)).toBeUndefined();
    expect(hasUnsavedEdit('one', 'v1')).toBe(false);
  });
});
