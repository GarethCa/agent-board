import type { AgentChange } from '../../../preload/api';
import { TILE_DELETE_UNDO_MS } from '@agent-board/daemon/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DraftOf } from './drafts';

/** Every window's channel, so a message from one reaches the others, as between the app's windows. */
let channels: FakeChannel[] = [];
class FakeChannel {
  onmessage?: (event: { data: unknown }) => void;
  constructor() {
    channels.push(this);
  }
  postMessage(data: unknown) {
    for (const other of channels) if (other !== this) other.onmessage?.({ data: structuredClone(data) });
  }
}
let changed: ((change: AgentChange) => void)[] = [];
const agentChange = (change: object) => changed.forEach((heard) => heard(change as AgentChange));

/** The store as a window has it, from when it opens. */
async function openWindow() {
  vi.resetModules();
  const { followDrafts, draftOf, setDraft, DELETED_DRAFTS_MS } = await import('./drafts');
  followDrafts();
  return { draftOf, setDraft, DELETED_DRAFTS_MS };
}

const plan: DraftOf = { kind: 'document', sessionId: 'one', id: 'plan' };
const draft = { text: 'Mine.', from: 'Theirs.', base: 1 };

beforeEach(() => {
  channels = [];
  changed = [];
  vi.useFakeTimers();
  vi.stubGlobal('BroadcastChannel', FakeChannel);
  vi.stubGlobal('window', { agentBoard: { agents: { onChanged: (heard: (change: AgentChange) => void) => changed.push(heard) } } });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the drafts of an agent that is deleted', () => {
  it('go once the delete can’t be undone, and no other agent’s with them', async () => {
    const store = await openWindow();
    const other: DraftOf = { ...plan, sessionId: 'two', id: 'other' };
    store.setDraft(plan, draft);
    store.setDraft(other, draft);
    agentChange({ type: 'agent.removed', sessionId: 'one' });
    vi.advanceTimersByTime(TILE_DELETE_UNDO_MS);
    expect(store.draftOf(plan)).toEqual(draft);
    vi.advanceTimersByTime(store.DELETED_DRAFTS_MS);
    expect(store.draftOf(plan)).toBeUndefined();
    expect(store.draftOf(other)).toEqual(draft);
  });

  it('stay when the delete is undone', async () => {
    const store = await openWindow();
    store.setDraft(plan, draft);
    agentChange({ type: 'agent.removed', sessionId: 'one' });
    agentChange({ type: 'agent.updated', agent: { sessionId: 'one', docs: [] } });
    vi.advanceTimersByTime(2 * store.DELETED_DRAFTS_MS);
    expect(store.draftOf(plan)).toEqual(draft);
  });
});

describe('what the message box of an agent’s chat holds', () => {
  it('goes with the agent’s drafts, once its delete can’t be undone', async () => {
    const store = await openWindow();
    const { messageBoxOf } = await import('../session/message-box');
    for (const id of ['one', 'two']) messageBoxOf(id).set({ text: 'Half typed' });
    agentChange({ type: 'agent.removed', sessionId: 'one' });
    vi.advanceTimersByTime(TILE_DELETE_UNDO_MS);
    expect(messageBoxOf('one').get().text).toBe('Half typed');
    vi.advanceTimersByTime(store.DELETED_DRAFTS_MS);
    expect(messageBoxOf('one').get().text).toBe('');
    expect(messageBoxOf('two').get().text).toBe('Half typed');
  });
});

describe('the draft of a document passed to another agent', () => {
  it('is that agent’s: it stays when the first is deleted, and goes with the second', async () => {
    const store = await openWindow();
    store.setDraft(plan, draft);
    agentChange({ type: 'agent.updated', agent: { sessionId: 'two', docs: [{ id: 'plan' }] } });
    agentChange({ type: 'agent.removed', sessionId: 'one' });
    vi.advanceTimersByTime(store.DELETED_DRAFTS_MS);
    expect(store.draftOf(plan)).toEqual(draft);
    agentChange({ type: 'agent.removed', sessionId: 'two' });
    vi.advanceTimersByTime(store.DELETED_DRAFTS_MS);
    expect(store.draftOf(plan)).toBeUndefined();
  });
});

describe('the draft of a plan version', () => {
  const version: DraftOf = { kind: 'plan', sessionId: 'one', id: 'v1' };
  const ends = (outcome: string) => agentChange({ type: 'agent.updated', agent: { sessionId: 'one', docs: [], plan: { id: 'v1', decision: { outcome } } } });

  it.each(['approved', 'rejected', 'changes-requested'])('goes as the user decides it (%s), with no Plan tab open', async (outcome) => {
    const store = await openWindow();
    store.setDraft(version, draft);
    ends(outcome);
    expect(store.draftOf(version)).toBeUndefined();
  });

  it.each(['withdrawn', 'timed-out'])('stays when it ends without them (%s)', async (outcome) => {
    const store = await openWindow();
    store.setDraft(version, draft);
    ends(outcome);
    expect(store.draftOf(version)).toEqual(draft);
  });
});

describe('a draft between windows', () => {
  it('is in a window that opens after it was typed, and is typed on and dropped in both', async () => {
    const board = await openWindow();
    board.setDraft(plan, draft);
    const popped = await openWindow();
    expect(popped.draftOf(plan)).toEqual(draft);
    popped.setDraft(plan, { ...draft, text: 'Mine, and more.' });
    expect(board.draftOf(plan)?.text).toBe('Mine, and more.');
    popped.setDraft(plan, undefined);
    expect(board.draftOf(plan)).toBeUndefined();
  });

  it('is not the other window’s while nothing is changed', async () => {
    const board = await openWindow();
    const popped = await openWindow();
    board.setDraft(plan, { ...draft, text: draft.from });
    expect(popped.draftOf(plan)).toBeUndefined();
  });
});
