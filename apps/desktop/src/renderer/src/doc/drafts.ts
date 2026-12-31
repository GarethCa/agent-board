// The text the user has typed in a Document or Plan tab and not saved. It is kept here and not in the tab, so whatever
// takes its window's place loses none of it: the tab opens again in Edit, with the text as it was. Only ever in memory:
// it goes once it is saved or cancelled, once its agent is deleted for good, and as the app quits. Every window of the
// app has the same drafts, so one popped out, or put back on the board, has its draft with it.
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { TILE_DELETE_UNDO_MS, type PlanDecision } from '@agent-board/daemon/protocol';
import { markUnsavedEdit } from '../plan/unsaved-edits';
import { dropMessageBox } from '../session/message-box';

export interface Draft {
  text: string;
  /** The text it began from. */
  from: string;
  /** The version it began from. */
  base: number;
}

/** What a draft is of: a document, or one version of an agent's plan. `sessionId` is whose it is now: a document can be passed on. */
export interface DraftOf {
  kind: 'document' | 'plan';
  sessionId: string;
  id: string;
}

/**
 * How long a deleted agent's drafts are kept: past the time its delete can be undone, with a minute for the daemon to
 * refuse the delete, which puts the agent back too.
 */
export const DELETED_DRAFTS_MS = TILE_DELETE_UNDO_MS + 60_000;

interface Kept {
  of: DraftOf;
  draft: Draft;
}

/** What windows tell each other: a draft as it is now (none once it has gone), or, as one opens, to be told them all. */
type Message = { of: DraftOf; draft: Draft | undefined } | 'tell me';

const drafts = new Map<string, Kept>();
const listeners = new Set<() => void>();
const keyOf = ({ kind, id }: DraftOf) => `${kind}:${id}`;
export const edited = (draft: Draft | undefined): draft is Draft => draft !== undefined && draft.text !== draft.from;

function put(of: DraftOf, draft: Draft | undefined): void {
  const key = keyOf(of);
  const before = drafts.get(key)?.draft;
  if (draft === undefined) drafts.delete(key);
  else drafts.set(key, { of, draft });
  // An edited plan holds every decision on it, wherever it is made, until the edit is saved or dropped.
  if (of.kind === 'plan' && edited(before) !== edited(draft)) markUnsavedEdit(of.sessionId, of.id, edited(draft));
  for (const listener of listeners) listener();
}

let others: BroadcastChannel | undefined;

/** Starts hearing the other windows' drafts, and which agents are deleted: as a window opens, so it misses none. */
export function followDrafts(): void {
  if (others !== undefined) return;
  others = new BroadcastChannel('agent-board.drafts');
  others.onmessage = ({ data }: MessageEvent<Message>) => {
    if (data !== 'tell me') put(data.of, data.draft);
    else for (const { of, draft } of drafts.values()) if (edited(draft)) tell(of, draft);
  };
  others.postMessage('tell me' satisfies Message);
  const going = new Map<string, ReturnType<typeof setTimeout>>();
  window.agentBoard.agents.onChanged((change) => {
    const sessionId = change.type === 'agent.removed' ? change.sessionId : change.agent.sessionId;
    clearTimeout(going.get(sessionId));
    going.delete(sessionId);
    if (change.type === 'agent.updated') {
      const { docs, plan } = change.agent;
      ownDocs(sessionId, docs);
      if (plan && !undecided(plan.decision)) setDraft({ kind: 'plan', sessionId, id: plan.id }, undefined);
    }
    // Told as the delete begins; put back by an undo, the agent is heard of again.
    if (change.type === 'agent.removed') going.set(sessionId, setTimeout(() => dropDraftsOf(sessionId), DELETED_DRAFTS_MS));
  });
}

const tell = (of: DraftOf, draft: Draft | undefined) => others?.postMessage({ of, draft } satisfies Message);

export const draftOf = (of: DraftOf): Draft | undefined => drafts.get(keyOf(of))?.draft;

/** Keeps the draft as it is now; undefined drops it. */
export function setDraft(of: DraftOf, draft: Draft | undefined): void {
  const before = draftOf(of);
  if (draft === undefined && before === undefined) return;
  put(of, draft);
  // Only an edited one is the other windows' too: Edit pressed in one opens nothing in another.
  if (edited(draft)) tell(of, draft);
  else if (edited(before)) tell(of, undefined);
}

/** Whether the user has not decided a plan version: it waits on them, or ended without them (withdrawn, or out of time). */
export const undecided = (decision: PlanDecision | null): boolean => decision === null || decision.outcome === 'withdrawn' || decision.outcome === 'timed-out';

/** A document passed to another agent takes its draft along, so that agent's delete is the one that drops it. */
function ownDocs(sessionId: string, docs: readonly { id: string }[]): void {
  for (const { id } of docs) {
    const kept = drafts.get(keyOf({ kind: 'document', sessionId, id }));
    if (kept !== undefined) kept.of = { ...kept.of, sessionId };
  }
}

function dropDraftsOf(sessionId: string): void {
  for (const { of } of [...drafts.values()]) if (of.sessionId === sessionId) setDraft(of, undefined);
  dropMessageBox(sessionId);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The draft of a document or a plan, live, and what sets it. A tab left in Edit with nothing changed has nothing to
 * keep: it opens again to read.
 */
export function useDraft({ kind, sessionId, id }: DraftOf): [Draft | undefined, (draft: Draft | undefined) => void] {
  const now = () => draftOf({ kind, sessionId, id });
  const draft = useSyncExternalStore(subscribe, now, now);
  const set = useCallback((next: Draft | undefined) => setDraft({ kind, sessionId, id }, next), [kind, sessionId, id]);
  useEffect(
    () => () => {
      if (!edited(draftOf({ kind, sessionId, id }))) set(undefined);
    },
    [kind, sessionId, id, set],
  );
  return [draft, set];
}
