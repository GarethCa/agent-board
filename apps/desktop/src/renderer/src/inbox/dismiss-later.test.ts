import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Agent } from '@agent-board/daemon/protocol';
import { problemKey } from '../../../shared/needs-you';
import { SECTION_AGENTS } from './NeedsYouSectionsGallery';
import { DISMISS_AFTER_MS, startDismissal, undoDismiss, type DismissTo } from './dismiss-later';

const stuck = SECTION_AGENTS.find((agent) => agent.sessionId === 'gallery-stuck')!;
const crashed = SECTION_AGENTS.find((agent) => agent.sessionId === 'gallery-crashed')!;

function target(dismissFlag: DismissTo['dismissFlag'] = vi.fn(() => Promise.resolve())) {
  const to = { dismissFlag: vi.fn(dismissFlag), dismissProblem: vi.fn(), toast: { show: vi.fn(() => 'id'), dismiss: vi.fn() } };
  return to;
}

/** The Undo on the toast the dismissal showed, as the user would press it. */
const undoOn = (to: ReturnType<typeof target>) => (to.toast.show.mock.calls[0] as unknown as [{ action: { label: string; onClick(): void } }])[0].action;

describe('dismissing a row, with Undo for five seconds', () => {
  beforeEach(() => vi.useFakeTimers({ now: 1_000 }));
  afterEach(() => {
    for (const agent of [stuck, crashed]) undoDismiss(agent.sessionId);
    vi.useRealTimers();
  });

  it('clears the flag once, five seconds after the click, with the id it had', () => {
    const to = target();
    startDismissal(stuck, 'flag', to);
    expect(to.toast.show).toHaveBeenCalledWith(expect.objectContaining({ id: 'dismiss-gallery-stuck', lingerMs: DISMISS_AFTER_MS }));
    vi.advanceTimersByTime(DISMISS_AFTER_MS - 1);
    expect(to.dismissFlag).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(to.dismissFlag).toHaveBeenCalledTimes(1);
    expect(to.dismissFlag).toHaveBeenCalledWith('gallery-stuck', stuck.flag!.id);
    expect(to.toast.dismiss).toHaveBeenCalledWith('dismiss-gallery-stuck');
    expect(to.dismissProblem).not.toHaveBeenCalled();
  });

  it("sends nothing when the toast's Undo is pressed in time", () => {
    const to = target();
    startDismissal(stuck, 'flag', to);
    const undo = undoOn(to);
    expect(undo.label).toBe('Undo');
    vi.advanceTimersByTime(DISMISS_AFTER_MS - 100);
    undo.onClick();
    vi.advanceTimersByTime(DISMISS_AFTER_MS * 3);
    expect(to.dismissFlag).not.toHaveBeenCalled();
  });

  it("keeps a failed agent's problem out of the list, by its key, and tells the daemon nothing", () => {
    const to = target();
    startDismissal(crashed, 'problem', to);
    vi.advanceTimersByTime(DISMISS_AFTER_MS);
    expect(to.dismissProblem).toHaveBeenCalledTimes(1);
    expect(to.dismissProblem).toHaveBeenCalledWith(problemKey(crashed));
    expect(to.dismissFlag).not.toHaveBeenCalled();
  });

  it('shows an error toast when the flag could not be cleared', async () => {
    const to = target(() => Promise.reject(new Error('no such flag')));
    startDismissal(stuck, 'flag', to);
    await vi.advanceTimersByTimeAsync(DISMISS_AFTER_MS);
    expect(to.toast.show).toHaveBeenLastCalledWith(expect.objectContaining({ tone: 'error', message: expect.stringContaining('no such flag') as string }));
  });

  it('sends nothing for a flag that is already gone', () => {
    const to = target();
    startDismissal({ ...stuck, flag: null } as Agent, 'flag', to);
    vi.advanceTimersByTime(DISMISS_AFTER_MS);
    expect(to.dismissFlag).not.toHaveBeenCalled();
  });
});
