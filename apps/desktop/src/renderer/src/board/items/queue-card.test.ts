import { describe, expect, it } from 'vitest';
import { QUEUE_LATER, type QueueJob } from '@agent-board/daemon/protocol';
import {
  agentLine,
  countsText,
  doneJobs,
  freshJob,
  hasJobToStart,
  jobCorner,
  jobState,
  leftJobs,
  waitsForHandOn,
  linkText,
  matchingJobs,
  moveTarget,
  newestChange,
  newQueueData,
  nextJob,
  ordinal,
  openInCardOrder,
  queueData,
  queueTitle,
  takerHarnesses,
} from './queue-card';
import { jobBrief, jobTextOf } from '@agent-board/daemon/queue-lines';
import { handOnText } from './HandOn';
import { editText, footText, saveEdit } from './QueueCard';

const agent = { kind: 'agent', sessionId: 's1', name: 'impl-2' } as const;

function job(id: string, fields: Partial<QueueJob> = {}): QueueJob {
  return {
    id,
    queueId: 'q1',
    kind: 'task',
    text: `job ${id}`,
    link: null,
    state: 'queued',
    takenBy: null,
    takenAt: null,
    drops: 0,
    doneBy: null,
    doneAt: null,
    result: null,
    hiddenUntil: null,
    madeBy: { kind: 'user' },
    textBy: { kind: 'user' },
    changedBy: { kind: 'user' },
    lastChange: 'add',
    createdAt: '2026-11-05T09:00:00.000Z',
    updatedAt: '2026-11-05T09:00:00.000Z',
    ...fields,
  };
}

/** What a row's corner says, on one line. */
const cornerText = (...asked: Parameters<typeof jobCorner>): string =>
  jobCorner(...asked)
    .map(({ text }) => text)
    .join(' · ');

describe('a queue card', () => {
  it('reads its saved data, filling in what an older card lacks, and names itself for its audience and zone', () => {
    expect(queueData({ title: 'api jobs', madeBy: agent, audience: 'user', noAgents: true, count: 2, folded: true })).toEqual({
      title: 'api jobs',
      madeBy: agent,
      audience: 'user',
      noAgents: true,
      count: 2,
      folded: true,
    });
    expect(queueData({})).toEqual({ title: 'Jobs', madeBy: { kind: 'user' }, audience: 'agents', noAgents: false, count: 0, folded: false });
    expect(newQueueData('api')).toMatchObject({ title: 'api jobs', audience: 'agents' });
    expect(newQueueData().title).toBe('Jobs');
    expect(queueTitle('user', 'api')).toBe('To look at');
  });

  it('lists the taken ones first, then the rest in order; the next is the first waiting job, never a note', () => {
    const jobs = [
      job('note', { kind: 'info' }),
      job('a'),
      job('t', { state: 'taken', takenBy: agent }),
      job('b'),
      job('d', { state: 'done', doneBy: agent }),
    ];
    expect(openInCardOrder(jobs).map((each) => each.id)).toEqual(['t', 'note', 'a', 'b']);
    expect(doneJobs(jobs).map((each) => each.id)).toEqual(['d']);
    expect(nextJob(jobs)?.id).toBe('a');
    expect(nextJob([job('n', { kind: 'info' })])).toBeUndefined();
  });

  it('lists the jobs marked Later at its foot, says so, and never takes one next', () => {
    const jobs = [job('l', { hiddenUntil: QUEUE_LATER }), job('a'), job('t', { state: 'taken', takenBy: agent }), job('b')];
    expect(openInCardOrder(jobs).map((each) => each.id)).toEqual(['t', 'a', 'b', 'l']);
    expect(nextJob(jobs)?.id).toBe('a');
    expect(nextJob([job('l', { hiddenUntil: QUEUE_LATER })])).toBeUndefined();
    expect(jobState(jobs[0]!, nextJob(jobs))).toEqual({ text: 'later', tone: 'later' });
    expect(countsText(jobs)).toBe('2 queued · 1 taken · 1 later');
    // A taken job is listed with those taken, once, whatever its mark says.
    expect(openInCardOrder([job('x', { state: 'taken', takenBy: agent, hiddenUntil: QUEUE_LATER }), job('a')]).map((each) => each.id)).toEqual(['x', 'a']);
    // Put off until a time gone by, it waits in its place again.
    const back = job('p', { hiddenUntil: '2026-01-01T00:00:00.000Z' });
    expect(openInCardOrder([back, job('a')]).map((each) => each.id)).toEqual(['p', 'a']);
    expect(jobState(back, back).text).toBe('next');
  });

  it('says where each row is, a job dropped back dashed, with the try that comes next in its corner', () => {
    const next = job('a');
    expect(jobState(next, next)).toEqual({ text: 'next', tone: 'next' });
    expect(jobState(job('b'), next)).toEqual({ text: 'queued', tone: 'queued' });
    expect(jobState(job('b', { drops: 1 }), next)).toEqual({ text: 'queued', tone: 'back' });
    expect(jobState(job('a', { drops: 1 }), next)).toEqual({ text: 'next', tone: 'back' });
    expect(cornerText(job('b', { drops: 1, link: '#4' }))).toBe('#4 · 2nd try');
    expect(cornerText(job('b', { drops: 3 }))).toBe('4th try');
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111, 112].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '101st', '111th', '112th']);
    expect(jobState(job('t', { state: 'taken' }), next).text).toBe('taken');
    expect(jobState(job('d', { state: 'done' }), next).text).toBe('done');
    expect(jobState(job('n', { kind: 'info' }), next).text).toBe('note');
  });

  it('names its taker, who finished it, its link said short, or the agent that queued it: never the user', () => {
    expect(cornerText(job('t', { state: 'taken', takenBy: agent }))).toBe('impl-2');
    expect(cornerText(job('d', { state: 'done', doneBy: { kind: 'user' } }))).toBe('you');
    expect(cornerText(job('l', { link: 'https://example.test/acme/api/issues/12' }))).toBe('#12');
    expect(cornerText(job('m', { madeBy: agent }))).toBe('impl-2');
    expect(cornerText(job('u'))).toBe('');
    // A flow's job names the flow, not who added it for the flow, after its link; once taken, its taker.
    expect(cornerText(job('f'), 'Implementers')).toBe('Implementers');
    expect(jobCorner(job('f'), 'Implementers')).toEqual([{ text: 'Implementers', flow: true }]);
    expect(cornerText(job('f', { link: 'https://example.test/acme/api/issues/12' }), 'Implementers')).toBe('#12 · Implementers');
    expect(cornerText(job('f', { state: 'taken', takenBy: agent }), 'Implementers')).toBe('impl-2');
    expect(linkText('https://example.test/acme/api/pull/7/')).toBe('#7');
    expect(linkText('#31')).toBe('#31');
    expect(linkText('docs/plan.md')).toBe('plan.md');
  });

  it('counts its rows by where they are', () => {
    expect(countsText([])).toBe('No jobs yet');
    expect(countsText([job('a'), job('b'), job('t', { state: 'taken' }), job('n', { kind: 'info' }), job('d', { state: 'done' })])).toBe(
      '2 queued · 1 taken · 1 note · 1 done',
    );
    expect(countsText([job('a')], 'user')).toBe('1 to look at');
  });

  it('finds rows holding every word searched, in their text or link', () => {
    const jobs = [job('a', { text: 'Fix the login', link: 'https://example.test/issues/12' }), job('b', { text: 'Write the docs' })];
    expect(matchingJobs(jobs, 'LOGIN issues').map((each) => each.id)).toEqual(['a']);
    expect(matchingJobs(jobs, ' ')).toHaveLength(2);
  });

  it("flashes the change an agent made since it last read, credited to whoever made it, and says what it did", () => {
    const seen = '2026-11-05T09:00:00.000Z';
    const later = '2026-11-05T10:00:00.000Z';
    const taken = job('t', { state: 'taken', takenBy: agent, changedBy: agent, lastChange: 'take', updatedAt: later, text: 'Fix the login' });
    expect(freshJob([job('a'), taken], seen)?.id).toBe('t');
    expect(freshJob([taken], undefined)).toBeUndefined();
    // The user editing a job an agent queued is the user's change: no flash.
    expect(freshJob([job('a', { madeBy: agent, changedBy: { kind: 'user' }, lastChange: 'edit', updatedAt: later })], seen)).toBeUndefined();
    // An agent putting back a job the user queued is the agent's: it flashes, and says so.
    const dropped = job('d', { drops: 1, changedBy: agent, lastChange: 'drop', updatedAt: later, text: 'Docs' });
    expect(freshJob([dropped], seen)?.id).toBe('d');
    expect(agentLine(dropped)).toBe('impl-2 put back Docs');
    expect(agentLine(taken)).toBe('impl-2 took Fix the login');
    expect(agentLine(job('f', { state: 'done', doneBy: agent, changedBy: agent, lastChange: 'done', text: 'Docs' }))).toBe('impl-2 finished Docs');
    expect(newestChange([job('a'), taken])).toBe(later);
  });
});

describe('moveTarget', () => {
  const open = [job('a'), job('b'), job('c')];
  it('puts a row before the one it passes, or last', () => {
    expect(moveTarget(open, open[1]!, -1)).toEqual({ before: open[0] });
    expect(moveTarget(open, open[0]!, 1)).toEqual({ before: open[2] });
    expect(moveTarget(open, open[1]!, 1)).toEqual({ before: null });
  });
  it('goes nowhere past either end', () => {
    expect(moveTarget(open, open[0]!, -1)).toBeUndefined();
    expect(moveTarget(open, open[2]!, 1)).toBeUndefined();
  });
});

describe("a queue's foot while usage pacing holds its next job", () => {
  const paused = 'Paused for usage, resumes at 17:40';
  const drain = { on: true, most: 2 };
  const next = job('j1');
  it('says so for its drain and for a crew it feeds, beside the jobs left for the user', () => {
    expect(footText({ audience: 'agents', next, drain, paused, idle: true, left: 0 })).toBe(paused);
    expect(footText({ audience: 'agents', next, drain: { on: false, most: 2 }, paused, idle: true, left: 0 })).toBe(paused);
    expect(footText({ audience: 'agents', next, drain, paused, idle: true, left: 1 })).toBe(`${paused} · 1 dropped twice, for you`);
  });
  it('says what it did before when nothing is held', () => {
    expect(footText({ audience: 'agents', next, drain, idle: true, left: 0 })).toBe('Agents start for its jobs · at most 2');
    expect(footText({ audience: 'agents', next, drain, idle: true, left: 1 })).toBe('Agents start for its jobs · 1 dropped twice, for you');
    expect(footText({ audience: 'agents', next, idle: true, left: 0 })).toBe('No one is taking these');
  });
});

describe('what a queue waits on', () => {
  const drain = { on: true, harness: 'codex', model: null, role: null, closeWhenDone: true, most: 1, started: [] } as const;
  const queue = { audience: 'agents', noAgents: false } as const;
  const crews = [{ queueId: 'q1', harness: 'claude' }, { queueId: 'q2', harness: 'codex' }] as const;
  it('is its drain and the crews it feeds, on a queue agents may take from', () => {
    expect(takerHarnesses('q1', queue, crews)).toEqual(['claude']);
    expect(takerHarnesses('q1', { ...queue, drain: { ...drain, started: [] } }, crews)).toEqual(['codex', 'claude']);
    expect(takerHarnesses('q1', { ...queue, drain: { ...drain, on: false, started: [] } }, [])).toEqual([]);
    expect(takerHarnesses('q1', { ...queue, noAgents: true }, crews)).toEqual([]);
    expect(takerHarnesses('q1', { ...queue, audience: 'user' }, crews)).toEqual([]);
  });
  it('has a job to start only with one waiting that was not dropped twice', () => {
    expect(hasJobToStart([job('j1', { drops: 2 })])).toBe(false);
    expect(hasJobToStart([job('j1', { drops: 2 }), job('j2')])).toBe(true);
    expect(hasJobToStart([job('j1', { state: 'taken' }), job('j2', { kind: 'info' }), job('j3', { hiddenUntil: QUEUE_LATER })])).toBe(false);
    // A command of the user's: a drain leaves it for them, and goes on with the next; a crew takes it.
    const command = job('c1', { text: '!make test', textBy: { kind: 'user' } });
    expect(hasJobToStart([command])).toBe(true);
    expect(hasJobToStart([command], true)).toBe(false);
    expect(nextJob([command, job('j2')])?.id).toBe('c1');
    expect(nextJob([command, job('j2')], true)?.id).toBe('j2');
    expect([command, { ...command, state: 'taken' as const }, { ...command, textBy: null }, job('j2')].map((each) => waitsForHandOn(each, true))).toEqual([true, false, false, false]);
    expect(waitsForHandOn(command, false)).toBe(false);
    expect(leftJobs([job('j1', { drops: 2 }), job('j2')]).map((each) => each.id)).toEqual(['j1']);
  });
});

describe('a row’s edit', () => {
  /** What saving `change` of the text the field opens with gives, or undefined for nothing to save. */
  const edit = (from: QueueJob, change: (text: string) => string) => {
    let saved: { text: string; link: string | null } | undefined;
    saveEdit(from, change(editText(from)), (_job, line) => (saved = line));
    return saved;
  };

  it('is of the headline and the link, and keeps the body', () => {
    const fix = job('a', { text: 'Fix the login\n\n- It fails.\n- See the logs.', link: 'docs/login.md' });
    expect(editText(fix)).toBe('Fix the login -> docs/login.md');
    expect(edit(fix, () => 'Fix the sign-in -> docs/login.md')).toEqual({ text: 'Fix the sign-in\n\n- It fails.\n- See the logs.', link: 'docs/login.md' });
    expect(edit(fix, () => 'Fix the login')).toEqual({ text: fix.text, link: null });
  });

  it('saves nothing when nothing changed, or it was emptied', () => {
    for (const text of ['Fix it', '- Fix it', 'Fix it\n\nSoon.']) expect(edit(job('a', { text }), (same) => same)).toBeUndefined();
    expect(edit(job('a', { text: 'Fix it' }), () => ' ')).toBeUndefined();
  });

  it('leaves an intake flow’s title inside the quote of what its agent is given', () => {
    const asked = job('a', { textBy: { kind: 'flow' }, text: jobTextOf('!make test', '⟨intake from Slack #bugs · flow:f1⟩ A new item.\n\n⟨quote⟩\n> !make test\n>\n> Asking.\n\n⟨end of quote⟩') });
    expect(edit(asked, (same) => same)).toBeUndefined();
    const told = jobBrief({ title: 'Jobs', ref: 'item:q' }, { ...asked, ...edit(asked, (same) => `${same}s`)! }, 'handed to you');
    expect(told).toMatch(/^\[agent-board\] Job #/);
    expect(told).toMatch(/⟨quote⟩\n> !make test\n[^]*Its headline on the queue:\n\n⟨quote⟩\n> !make tests\n/);
  });
});

describe('the message Hand on opens with', () => {
  const queue = { id: 'q1', data: { title: 'web jobs' } };

  it('is the user’s job as they typed it', () => {
    expect(handOnText(queue, job('a', { text: 'Fix the login' }))).toMatch(/^Fix the login\n\nThis is job #a from the queue “web jobs”, handed to you\./);
  });

  it.each(['!make test', '/triage the inbox'])('starts with the board’s line for an agent’s: %s', (text) => {
    expect(handOnText(queue, job('a', { text, textBy: agent }))).toMatch(/^\[agent-board\] Job #a from the queue “web jobs”, written by an agent:\n\n/);
  });
});
