import { describe, expect, it, vi } from 'vitest';
import { QUEUE_LATER, type HistoryVersion, type QueueJob } from '@agent-board/daemon/protocol';
import type { NeedsYouEntry } from '../../../../shared/needs-you';
import { chipText, fullAction, fullGroups, fullKey, groupCount, headCount, headingText, jobsMark, refocuser, refocusStep, lookPlace, nextRow, NO_FILTER, rowBy, rowsOf, sendAction, shownGroups, standing, whoWhen, type SentAction, type SentActs } from './queue-full';

const NOW = new Date(2026, 10, 5, 15, 0);
const at = (hour: number, day = 5) => new Date(2026, 10, day, hour).toISOString();
const lead = { kind: 'agent', sessionId: 'lead', name: 'lead' } as const;
const impl = { kind: 'agent', sessionId: 'impl', name: 'impl' } as const;

function job(id: string, more: Partial<QueueJob> = {}): QueueJob {
  return { id, queueId: 'q', kind: 'task', text: id, link: null, state: 'queued', result: null, hiddenUntil: null, takenBy: null, takenAt: null, drops: 0, doneBy: null, doneAt: null, madeBy: lead, changedBy: lead, lastChange: 'add', createdAt: at(9), updatedAt: at(9), ...more };
}

const asking = { agent: { sessionId: 's1', name: 'Fixer', zoneId: null }, kind: 'asks', since: at(11) } as unknown as NeedsYouEntry;

describe('fullGroups', () => {
  it("lists an agents' queue as taken, waiting in order with its jobs numbered, later and done", () => {
    const jobs = [job('t', { state: 'taken', takenBy: impl }), job('a'), job('note', { kind: 'info' }), job('b'), job('l', { hiddenUntil: QUEUE_LATER }), job('d', { state: 'done' })];
    const groups = fullGroups(jobs, [], 'agents', NOW);
    expect(groups.map((group) => [group.id, group.rows.map((row) => row.key)])).toEqual([
      ['taken', ['t']],
      ['waiting', ['a', 'note', 'b']],
      ['later', ['l']],
      ['done', ['d']],
    ]);
    expect(groups[1]!.rows.map((row) => (row.kind === 'job' ? row.place : undefined))).toEqual([1, undefined, 2]);
  });

  it("lists the user's queue as what agents ask, one group a kind, later, and only what was done today", () => {
    const jobs = [job('r', { kind: 'review' }), job('b', { kind: 'backlog' }), job('q', { kind: 'questions' }), job('i', { kind: 'info' }), job('today', { kind: 'review', state: 'done', doneAt: at(10) }), job('old', { kind: 'review', state: 'done', doneAt: at(10, 3) })];
    const groups = fullGroups(jobs, [asking], 'user', NOW);
    expect(groups.map((group) => [group.label, group.rows.map((row) => row.key)])).toEqual([
      ['Agents ask you', ['needs:s1:asks']],
      ['Review', ['r']],
      ['Questions', ['q']],
      ['Read', ['i']],
      ['Backlog', ['b']],
      ['Done today', ['today']],
    ]);
  });
});

describe('shownGroups', () => {
  const groups = fullGroups([job('Fix login'), job('Paginate orders'), job('x', { state: 'taken', text: 'Fix cart' })], [], 'agents', NOW);
  it('keeps the rows matching every word of the search', () => {
    expect(rowsOf(shownGroups(groups, { search: 'fix', group: null })).map((row) => row.key)).toEqual(['x', 'Fix login']);
  });
  it("keeps the chip's group alone", () => {
    expect(rowsOf(shownGroups(groups, { ...NO_FILTER, group: 'taken' })).map((row) => row.key)).toEqual(['x']);
  });
  it("shows every row when the chip's group has emptied", () => {
    expect(rowsOf(shownGroups(groups, { ...NO_FILTER, group: 'later' })).map((row) => row.key)).toEqual(['x', 'Fix login', 'Paginate orders']);
  });
});

describe('moving through the rows', () => {
  const rows = rowsOf(fullGroups([job('a'), job('b'), job('d', { state: 'done' }), job('e', { state: 'done' })], [], 'agents', NOW));
  it('↑↓ stay at either end, and start at the first row', () => {
    expect(rowBy(rows, undefined, 1)?.key).toBe('a');
    expect(rowBy(rows, 'a', -1)?.key).toBe('a');
    expect(rowBy(rows, 'a', 1)?.key).toBe('b');
    expect(rowBy(rows, 'e', 1)?.key).toBe('e');
  });
  it('Next steps to the next row still to do, and to none after the last', () => {
    expect(nextRow(rows, 'a')?.key).toBe('b');
    expect(nextRow(rows, 'b')).toBeUndefined();
  });
});

describe('fullKey', () => {
  const press = (key: string, more: { altKey?: boolean; metaKey?: boolean } = {}) => fullKey({ key, altKey: false, metaKey: false, ctrlKey: false, ...more });
  it('reads the keys at the foot', () => {
    expect(['ArrowUp', 'ArrowDown', 'd', 'L', 'h', 'e', 'n', '/'].map((key) => press(key))).toEqual(['up', 'down', 'done', 'later', 'hand', 'edit', 'add', 'search']);
    expect(press('ArrowUp', { altKey: true })).toBe('raise');
    expect(press('ArrowDown', { altKey: true })).toBe('lower');
  });
  it('leaves chords and other keys alone', () => {
    expect(press('d', { metaKey: true })).toBeUndefined();
    expect(press('x')).toBeUndefined();
  });
});

describe('whoWhen', () => {
  it('says what its history holds, oldest first', () => {
    const versions: HistoryVersion<QueueJob>[] = [
      { version: 3, action: 'done', value: job('a', { state: 'done' }), by: impl, at: at(12) },
      { version: 2, action: 'take', value: job('a', { state: 'taken' }), by: impl, at: at(11) },
      { version: 1, action: 'add', value: job('a'), by: { kind: 'user' }, at: at(10) },
    ];
    expect(whoWhen(job('a'), versions).map(({ who, what }) => `${who} ${what}`)).toEqual(['you queued it', 'impl took it', 'impl finished it']);
  });
  it('falls back on what the job holds before its history is read', () => {
    const done = job('a', { takenBy: impl, takenAt: at(10), state: 'done', doneBy: impl, doneAt: at(11), lastChange: 'done', updatedAt: at(11) });
    expect(whoWhen(done).map(({ who, what }) => `${who} ${what}`)).toEqual(['lead queued it', 'impl took it', 'impl finished it']);
  });
  it('names the flow that queued it, whoever added it for the flow, before its history is read and after', () => {
    const added: HistoryVersion<QueueJob> = { version: 1, action: 'add', value: job('a'), by: { kind: 'user' }, at: at(10) };
    const edited: HistoryVersion<QueueJob> = { version: 2, action: 'edit', value: job('a'), by: { kind: 'user' }, at: at(11) };
    expect(whoWhen(job('a'), [edited, added], 'Implementers').map(({ who }) => who)).toEqual(['Implementers', 'you']);
    expect(whoWhen(job('a'), undefined, 'Implementers')[0]?.who).toBe('Implementers');
    // Its history cut short of that, the flow's line is still first, and only that line is the flow's.
    expect(whoWhen(job('a'), [edited], 'Implementers').map(({ who, byFlow }) => [who, byFlow])).toEqual([['Implementers', true], ['you', undefined]]);
  });
});

describe('standing', () => {
  it('says where a job stands', () => {
    expect(standing(job('a'), 1, 'agents', NOW)).toBe('next: the first an agent takes');
    expect(standing(job('a'), 3, 'agents', NOW)).toBe('3rd in line');
    expect(standing(job('a', { kind: 'review' }), undefined, 'user', NOW)).toBe('yours: no agent takes it');
    expect(standing(job('a', { hiddenUntil: QUEUE_LATER }), undefined, 'agents', NOW)).toBe('waits till you move it up');
    expect(standing(job('a', { state: 'taken', takenBy: impl, takenAt: at(10) }), undefined, 'agents', NOW)).toBe('impl took it · 10:00');
    expect(standing(job('a', { kind: 'info' }), undefined, 'agents', NOW)).toBe('a note: read, never taken');
  });
});

describe('refocusStep', () => {
  const before = jobsMark([job('a'), job('b')]);
  const raised = jobsMark([job('b', { updatedAt: at(10) }), job('a')]);
  const lowered = jobsMark([job('b'), job('a', { updatedAt: at(10) })]);

  it('does nothing when no move asked for the focus', () => {
    expect(refocusStep(null, before, true)).toEqual({ focus: false, asked: null });
  });

  it('gives the focus back to the row picked when the move lost it, and clears', () => {
    expect(refocusStep(before, raised, true)).toEqual({ focus: true, asked: null });
  });

  it('waits while the jobs are as they were when the move was asked for', () => {
    expect(refocusStep(before, before, false)).toEqual({ focus: false, asked: before });
  });

  it('clears once a move up or down has come in with the focus kept, so a later redraw never takes it', () => {
    for (const after of [raised, lowered]) {
      const step = refocusStep(before, after, false);
      expect(step).toEqual({ focus: false, asked: null });
      expect(refocusStep(step.asked, after, true)).toEqual({ focus: false, asked: null });
    }
  });

  it('marks the jobs by their order and their last change', () => {
    expect(jobsMark([job('a'), job('b')])).not.toBe(jobsMark([job('b'), job('a')]));
    expect(jobsMark([job('a')])).not.toBe(jobsMark([job('a', { updatedAt: at(10) })]));
  });
});

describe('refocuser: the full screen\'s refocus, from the ask to the redraw', () => {
  const before = [job('a'), job('b')];
  const after = [job('b', { updatedAt: at(10) }), job('a')];
  const lost = () => true;
  const kept = () => false;

  it('gives the focus back once, on the redraw that brings the move in, when the move lost it', () => {
    const refocus = refocuser();
    refocus.ask(before);
    expect(refocus.redraw(after, lost)).toBe(true);
    expect(refocus.redraw(after, lost)).toBe(false);
  });

  it('lets go when the move comes in with the focus kept, so a later redraw that finds it lost leaves it be', () => {
    const refocus = refocuser();
    refocus.ask(before);
    expect(refocus.redraw(after, kept)).toBe(false);
    expect(refocus.redraw(after, lost)).toBe(false);
  });

  it('waits through redraws before the move comes in', () => {
    const refocus = refocuser();
    refocus.ask(before);
    expect(refocus.redraw(before, kept)).toBe(false);
    expect(refocus.redraw(after, lost)).toBe(true);
  });

  it('lets go of a move the queue turned down, though the jobs never change', async () => {
    const refocus = refocuser();
    await refocus.settle(refocus.ask(before), Promise.resolve(false));
    expect(refocus.redraw(before, lost)).toBe(false);
  });

  it('keeps waiting after a move that went through, or one that says nothing back', async () => {
    for (const moved of [Promise.resolve(true), undefined]) {
      const refocus = refocuser();
      await refocus.settle(refocus.ask(before), moved);
      expect(refocus.redraw(after, lost)).toBe(true);
    }
  });

  it("keeps a later ask when an earlier move on the same jobs is turned down", async () => {
    const refocus = refocuser();
    const first = refocus.ask(before);
    refocus.ask(before);
    await refocus.settle(first, false);
    expect(refocus.redraw(after, lost)).toBe(true);
  });

  it('reads the focus only while an ask waits', () => {
    const refocus = refocuser();
    const read = vi.fn(() => true);
    expect(refocus.redraw(after, read)).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });
});

describe('sendAction: what the full screen sends, and what the refocus is told', () => {
  const before = [job('a'), job('b')];
  const after = [job('b', { updatedAt: at(10) }), job('a')];
  const lost = () => true;
  const moving: readonly SentAction[] = [
    { op: 'move', job: before[0]!, before: null },
    { op: 'done', job: before[0]! },
    { op: 'later', job: before[0]! },
    { op: 'back', job: before[0]! },
    { op: 'drop', job: before[0]! },
  ];
  /** Every act answers `answer`, and logs what it was asked. */
  const actsAnswering = (answer: Promise<boolean> | undefined) => {
    const calls: string[] = [];
    const acts: SentActs = {
      onMove: (j, b) => (calls.push(`move ${j.id} before ${b?.id ?? 'end'}`), answer),
      onDone: (j) => (calls.push(`done ${j.id}`), answer),
      onDrop: (j) => (calls.push(`drop ${j.id}`), answer),
      onLater: (j, later) => (calls.push(`${later ? 'later' : 'back'} ${j.id}`), answer),
      onHand: (j) => void calls.push(`hand ${j.id}`),
    };
    return { acts, calls };
  };
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('sends each action to its own act', () => {
    const { acts, calls } = actsAnswering(Promise.resolve(true));
    for (const action of [...moving, { op: 'hand', job: before[1]! } as const]) sendAction(action, before, acts, refocuser());
    expect(calls).toEqual(['move a before end', 'done a', 'later a', 'back a', 'drop a', 'hand b']);
  });

  it.each(moving.map((action) => [action.op, action] as const))('lets the ask go when the queue turns down %s', async (_op, action) => {
    const refocus = refocuser();
    sendAction(action, before, actsAnswering(Promise.resolve(false)).acts, refocus);
    await settled();
    expect(refocus.redraw(before, lost)).toBe(false);
  });

  it.each(moving.map((action) => [action.op, action] as const))('gives the focus back once %s comes in', async (_op, action) => {
    const refocus = refocuser();
    sendAction(action, before, actsAnswering(Promise.resolve(true)).acts, refocus);
    await settled();
    expect(refocus.redraw(after, lost)).toBe(true);
  });

  it('asks nothing for Hand, which moves no row', () => {
    const refocus = refocuser();
    sendAction({ op: 'hand', job: before[0]! }, before, actsAnswering(undefined).acts, refocus);
    expect(refocus.redraw(after, lost)).toBe(false);
  });

  it('asks nothing for Later on a queue that has no Later', () => {
    const refocus = refocuser();
    sendAction({ op: 'later', job: before[0]! }, before, { ...actsAnswering(Promise.resolve(true)).acts, onLater: undefined }, refocus);
    expect(refocus.redraw(after, lost)).toBe(false);
  });
});

describe('the head', () => {
  it("counts what is left to do on an agents' queue: waiting and taken, never notes, Later or done", () => {
    expect(headCount([job('a'), job('b'), job('n', { kind: 'info' }), job('l', { hiddenUntil: QUEUE_LATER }), job('t', { state: 'taken' }), job('d', { state: 'done' })], NOW)).toBe('2 waiting · 1 taken');
    expect(headCount([job('d', { state: 'done' })], NOW)).toBe('Nothing waiting');
    expect(headCount([], NOW)).toBe('No jobs yet');
  });

  it('gives the same waiting number as the Waiting chip and heading: jobs only, never the notes among them', () => {
    const jobs = [job('a'), job('n', { kind: 'info' }), job('b'), job('c'), job('m', { kind: 'info' }), job('d'), job('l', { hiddenUntil: QUEUE_LATER }), job('t', { state: 'taken' })];
    const groups = fullGroups(jobs, [], 'agents', NOW);
    const waiting = groups.find((group) => group.id === 'waiting')!;
    expect(waiting.rows).toHaveLength(6);
    expect(groupCount(waiting)).toBe(4);
    expect(headCount(jobs, NOW)).toBe('4 waiting · 1 taken');
    expect(groups.map(chipText)).toEqual(['Taken 1', 'Waiting 4', 'Later 1']);
    expect(headingText(waiting)).toBe('Waiting, in order · 4');
  });

  it('leaves the number off a Waiting of notes alone, as the head says nothing waits', () => {
    const jobs = [job('n', { kind: 'info' })];
    const waiting = fullGroups(jobs, [], 'agents', NOW).find((group) => group.id === 'waiting')!;
    expect(groupCount(waiting)).toBe(0);
    expect(chipText(waiting)).toBe('Waiting');
    expect(headingText(waiting)).toBe('Waiting, in order');
    expect(headCount(jobs, NOW)).toBe('Nothing waiting');
  });

  it('counts every row of the other groups, the notes on the user queue too', () => {
    const groups = fullGroups([job('t', { state: 'taken' }), job('i', { kind: 'info' })], [], 'user', NOW);
    expect(groups.map((group) => [group.id, groupCount(group)])).toEqual([
      ['read', 1],
      ['backlog', 1],
    ]);
  });
  it("says how far through the user's queue a row is", () => {
    const groups = fullGroups([job('r', { kind: 'review' }), job('i', { kind: 'info' }), job('d', { kind: 'review', state: 'done', doneAt: at(10) })], [asking], 'user', NOW);
    expect(lookPlace(groups, 'i', 3)).toBe('3 of 3 to look at');
    expect(lookPlace(groups, 'd', 3)).toBeUndefined();
  });
});

describe('fullAction', () => {
  const all = { hand: true, later: true };
  const rowOf = (groups: ReturnType<typeof fullGroups>, key: string) => rowsOf(groups).find((row) => row.key === key);
  it('moves a waiting job among its own group, never past a taken one or out of its group', () => {
    const groups = fullGroups([job('t', { state: 'taken' }), job('a'), job('b'), job('c')], [], 'agents', NOW);
    expect(fullAction('raise', rowOf(groups, 'a'), groups, 'agents', all)).toBeUndefined();
    expect(fullAction('raise', rowOf(groups, 'b'), groups, 'agents', all)).toMatchObject({ op: 'move', job: { id: 'b' }, before: { id: 'a' } });
    expect(fullAction('lower', rowOf(groups, 'a'), groups, 'agents', all)).toMatchObject({ op: 'move', job: { id: 'a' }, before: { id: 'c' } });
    expect(fullAction('lower', rowOf(groups, 'b'), groups, 'agents', all)).toMatchObject({ op: 'move', before: null });
    expect(fullAction('lower', rowOf(groups, 'c'), groups, 'agents', all)).toBeUndefined();
  });
  it("moves a row of the user's queue within its kind, not into another", () => {
    const groups = fullGroups([job('r1', { kind: 'review' }), job('b', { kind: 'backlog' }), job('r2', { kind: 'review' })], [], 'user', NOW);
    expect(fullAction('lower', rowOf(groups, 'r1'), groups, 'user', all)).toMatchObject({ op: 'move', job: { id: 'r1' }, before: null });
    expect(fullAction('raise', rowOf(groups, 'b'), groups, 'user', all)).toBeUndefined();
  });
  it('finishes, marks Later, moves up, hands on and edits the picked job, where it can', () => {
    const groups = fullGroups([job('a'), job('n', { kind: 'info' }), job('l', { hiddenUntil: QUEUE_LATER }), job('d', { state: 'done' })], [], 'agents', NOW);
    expect(fullAction('done', rowOf(groups, 'a'), groups, 'agents', all)).toMatchObject({ op: 'done', job: { id: 'a' } });
    expect(fullAction('done', rowOf(groups, 'n'), groups, 'agents', all)).toBeUndefined();
    expect(fullAction('done', rowOf(groups, 'd'), groups, 'agents', all)).toBeUndefined();
    expect(fullAction('later', rowOf(groups, 'a'), groups, 'agents', all)).toMatchObject({ op: 'later', job: { id: 'a' } });
    expect(fullAction('later', rowOf(groups, 'l'), groups, 'agents', all)).toMatchObject({ op: 'back', job: { id: 'l' } });
    expect(fullAction('later', rowOf(groups, 'a'), groups, 'agents', { ...all, later: false })).toBeUndefined();
    expect(fullAction('hand', rowOf(groups, 'a'), groups, 'agents', all)).toMatchObject({ op: 'hand' });
    expect(fullAction('hand', rowOf(groups, 'l'), groups, 'agents', all)).toBeUndefined();
    expect(fullAction('hand', rowOf(groups, 'a'), groups, 'user', all)).toBeUndefined();
    expect(fullAction('edit', rowOf(groups, 'd'), groups, 'agents', all)).toMatchObject({ op: 'edit', job: { id: 'd' } });
  });
  it('does nothing on a request from an agent, or with no row', () => {
    const groups = fullGroups([], [asking], 'user', NOW);
    expect(fullAction('done', rowsOf(groups)[0], groups, 'user', all)).toBeUndefined();
    expect(fullAction('done', undefined, groups, 'user', all)).toBeUndefined();
  });
});
