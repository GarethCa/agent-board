import { describe, expect, it } from 'vitest';
import type { Agent } from '@agent-board/daemon/protocol';
import type { NeedsYouEffort, NeedsYouEffortSection, NeedsYouRow, NeedsYouRowKind } from '../../../shared/needs-you';
import { acceptLater, undoAccept } from './accept-later';
import { acceptTriage, resetTriage, startOrResumeTriage, updateTriage, dismissTriage, laterTriage, skipTriage, startTriage, syncTriage, triageKey, triageView, undoTriage, type TriageRun } from './triage';

const TITLES: Record<NeedsYouEffort, string> = { one: 'One click', read: 'Read, then decide', out: 'Outside the app' };

const row = (sessionId: string, kind: NeedsYouRowKind = 'asks', minutes = 10): NeedsYouRow => ({
  agent: { sessionId, name: sessionId } as Agent,
  kind,
  since: new Date(Date.UTC(2026, 11, 13, 12, 60 - minutes)).toISOString(),
});

/** The live list: each section's rows, as `needsYouEffortSections` gives them. */
const list = (rows: Partial<Record<NeedsYouEffort, NeedsYouRow[]>>): NeedsYouEffortSection[] =>
  (['one', 'read', 'out'] as const).filter((id) => (rows[id]?.length ?? 0) > 0).map((id) => ({ id, title: TITLES[id], rows: rows[id]! }));

const a = row('a');
const b = row('b');
const c = row('c');
const plan = row('plan', 'plan');
const out = row('out', 'flagged');
const SIX = list({ one: [a, b, c], read: [plan], out: [out] });

const keysOf = (run: TriageRun, sections: NeedsYouEffortSection[]) => triageView(run, sections).groups.map((group) => group.items.map((item) => `${item.key.split(':')[0]}:${item.step}`));

describe('a triage run through the Needs-you list', () => {
  it('starts on the oldest of One click and goes section by section', () => {
    const run = startTriage(SIX);
    const view = triageView(run, SIX);
    expect(view.current?.row.agent.sessionId).toBe('a');
    expect(view.at).toBe(1);
    expect(view.of).toBe(5);
    expect(view.groups.map((group) => [group.id, group.state])).toEqual([
      ['one', 'now'],
      ['read', 'next'],
      ['out', 'next'],
    ]);
    expect(keysOf(run, SIX)).toEqual([['a:now', 'b:next', 'c:next'], ['plan:next'], ['out:next']]);
  });

  it('drops an answered item out live, and moves on to the next', () => {
    const run = startTriage(SIX);
    const after = list({ one: [b, c], read: [plan], out: [out] });
    const view = triageView(run, after);
    expect(view.current?.row.agent.sessionId).toBe('b');
    expect(view.at).toBe(2);
    expect(view.of).toBe(5);
    expect(keysOf(run, after)[0]).toEqual(['a:done', 'b:now', 'c:next']);
  });

  it('sends Later to the end of its own section, never past the next section', () => {
    const run = laterTriage(startTriage(SIX), triageKey(a));
    expect(keysOf(run, SIX)).toEqual([['b:now', 'c:next', 'a:later'], ['plan:next'], ['out:next']]);
  });

  it('keeps a skipped item in the list but moves the run past it', () => {
    const run = skipTriage(startTriage(SIX), triageKey(a));
    const view = triageView(run, SIX);
    expect(view.current?.row.agent.sessionId).toBe('b');
    expect(view.at).toBe(2);
    expect(keysOf(run, SIX)[0]).toEqual(['a:skipped', 'b:now', 'c:next']);
  });

  it('counts a dismissed item apart, and takes it back only on its Undo', () => {
    const f = row('f', 'flagged');
    const both = list({ one: [f, b] });
    const run = dismissTriage(startTriage(both), triageKey(f));
    expect(keysOf(run, list({ one: [b] }))[0]).toEqual(['f:dismissed', 'b:now']);
    expect(keysOf(syncTriage(run, both), both)[0]).toEqual(['f:dismissed', 'b:now']);
    expect(keysOf(undoTriage(run, 'f', 'dismissed'), both)[0]).toEqual(['f:now', 'b:next']);
  });

  it('keeps a dismissal as it lands: the row listed again on its way to the daemon, then gone', () => {
    const f = row('f', 'flagged');
    const run = dismissTriage(startTriage(list({ one: [f, b] })), triageKey(f));
    const answered = syncTriage(run, list({ one: [] }));
    const landing = syncTriage(answered, list({ one: [f] }));
    expect(triageView(landing, list({ one: [f] })).current).toBeUndefined();
    const landed = syncTriage(landing, list({ one: [] }));
    const view = triageView(landed, list({ one: [] }));
    expect(view.dismissed).toBe(1);
    expect(view.answered).toEqual([{ id: 'one', title: 'One click', count: 1 }]);
  });

  it("never brings back a question dismissed with its Skip, which has no Undo", () => {
    const run = dismissTriage(startTriage(list({ one: [a, b] })), triageKey(a));
    const kept = undoTriage(run, 'a', 'dismissed');
    expect(keysOf(kept, list({ one: [a, b] }))[0]).toEqual(['a:dismissed', 'b:now']);
  });

  it('adds a request that arrives mid-run to the end of its section', () => {
    const run = startTriage(SIX);
    const d = row('d', 'asks', 60);
    const more = list({ one: [d, a, b, c], read: [plan], out: [out] });
    const synced = syncTriage(run, more);
    expect(keysOf(synced, more)[0]).toEqual(['a:now', 'b:next', 'c:next', 'd:next']);
    expect(triageView(synced, more).of).toBe(6);
  });

  it('keeps the same run when nothing new arrives, so a store need not change', () => {
    const run = startTriage(SIX);
    expect(syncTriage(run, SIX)).toBe(run);
  });

  it('counts an accepted item answered until its row goes, past the Undo, as its merge runs', () => {
    const accept = row('acc', 'accept');
    const sections = list({ read: [accept, plan] });
    const run = acceptTriage(startTriage(sections), 'acc');
    const view = triageView(run, sections);
    expect(view.current?.row.agent.sessionId).toBe('plan');
    expect(view.groups[0]!.items.map((item) => item.step)).toEqual(['done', 'now']);
    const merged = triageView(run, list({ read: [] }));
    expect(merged.current).toBeUndefined();
    expect(merged.answered).toEqual([{ id: 'read', title: 'Read, then decide', count: 2 }]);
  });

  it("brings an accepted card back on its Undo, and counts only the agent's accept, not its other requests", () => {
    const accept = row('acc', 'accept');
    const sections = list({ one: [row('acc', 'asks')], read: [accept] });
    const run = acceptTriage(startTriage(sections), 'acc');
    expect(keysOf(run, sections)).toEqual([['acc:now'], ['acc:done']]);
    expect(keysOf(undoTriage(run, 'acc', 'accepted'), sections)).toEqual([['acc:now'], ['acc:next']]);
  });

  it('says a section is done as the run carries on into the next, with what was answered and dismissed there', () => {
    let run = startTriage(SIX);
    run = dismissTriage(run, triageKey(c));
    const after = list({ read: [plan], out: [out] });
    const view = triageView(run, after);
    expect(view.current?.row.agent.sessionId).toBe('plan');
    expect(view.carry).toEqual({ from: 'One click', to: 'Read, then decide', answered: 2, dismissed: 1, skipped: 0 });
    expect(view.groups.map((group) => group.state)).toEqual(['done', 'now', 'next']);
  });

  it('has no carry-on line once the new section is under way, or on the first section', () => {
    expect(triageView(startTriage(SIX), SIX).carry).toBeUndefined();
    const run = laterTriage(startTriage(list({ read: [plan, row('plan2', 'plan')] })), triageKey(plan));
    expect(triageView(run, list({ read: [plan, row('plan2', 'plan')] })).carry).toBeUndefined();
  });

  it('ends on All clear with what was answered in each section and how many were dismissed', () => {
    let run = startTriage(SIX);
    run = dismissTriage(run, triageKey(b));
    run = skipTriage(run, triageKey(out));
    const left = list({ out: [out] });
    const view = triageView(run, left);
    expect(view.current).toBeUndefined();
    expect(view.left).toBe(0);
    expect(view.answered).toEqual([
      { id: 'one', title: 'One click', count: 2 },
      { id: 'read', title: 'Read, then decide', count: 1 },
    ]);
    expect(view.dismissed).toBe(1);
    expect(view.skipped).toBe(1);
  });

  it('keeps an item that changes section in the run, drawn in its new one', () => {
    const run = startTriage(SIX);
    const moved = list({ one: [a, b], read: [plan], out: [out, c] });
    expect(keysOf(run, moved)).toEqual([['a:now', 'b:next'], ['plan:next'], ['c:next', 'out:next']]);
  });

  it('counts an accept already waiting on its Undo answered when a run starts', () => {
    const accept = row('acc', 'accept');
    const sections = list({ read: [accept, plan] });
    acceptLater('acc', () => undefined, 60_000);
    try {
      startOrResumeTriage(sections);
      let run: TriageRun | undefined;
      updateTriage((each) => (run = each));
      expect(triageView(run!, sections).current?.row.agent.sessionId).toBe('plan');
    } finally {
      undoAccept('acc');
      resetTriage();
    }
  });
});
