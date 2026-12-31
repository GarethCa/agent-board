import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Subagent } from '@agent-board/daemon/protocol';
import { LEAVE_MS } from '../board/perch';
import { followRow, listed, places, placesIn, reachOf, robotPose, robotWords, stand, TICK_MS, timeOf, TYPING_MS, type Standing } from './subagent-row';

const START = Date.parse('2026-01-01T10:00:00.000Z');
const at = (seconds: number) => new Date(START + seconds * 1_000).toISOString();
const sub = (id: string, more: Partial<Subagent> = {}): Subagent => ({ id, type: 'Explore', state: 'running', startedAt: at(Number(id)), endedAt: null, result: null, ...more });
const done = (id: string, more: Partial<Subagent> = {}) => sub(id, { state: 'done', endedAt: at(60), result: 'Found it.', ...more });
const ids = (standing: readonly Standing[]) => standing.map((one) => one.latest.id).join('');

describe('how many places a box has', () => {
  test.each([
    [0, 2],
    [120, 2],
    [300, 6],
    [575, 11],
    [576, 12],
    [2_000, 12],
  ])('%i px wide has %i', (width, most) => expect(placesIn(width)).toBe(most));

  const row = (...subagents: Subagent[]) => stand([], subagents, 0, { still: false, held: false });

  test('all of them while they fit, else one place fewer and the rest behind the +N', () => {
    const three = row(sub('1'), sub('2'), sub('3'));
    expect(places(three, 3)).toEqual({ shown: three, hidden: [] });
    const { shown, hidden } = places(row(sub('1'), sub('2'), sub('3'), sub('4')), 3);
    expect([ids(shown), ids(hidden)]).toEqual(['12', '34']);
  });

  test('one that needs you gets a place, in the order they started', () => {
    const { shown, hidden } = places(row(sub('1'), sub('2'), sub('3'), sub('4', { state: 'needs-permission' })), 3);
    expect([ids(shown), ids(hidden)]).toEqual(['14', '23']);
  });

  test('their list has those that need you first, and none on its way out', () => {
    const [one, two, three] = row(sub('1'), sub('2'), sub('3', { state: 'needs-permission' }));
    expect(listed([one!, { ...two!, leavingAt: 0 }, three!]).map(({ id }) => id)).toEqual(['3', '1']);
  });

  test('the one whose box is open keeps its place too', () => {
    const asking = { state: 'needs-permission' } as const;
    const { shown } = places(row(sub('1'), sub('2'), sub('3', asking), sub('4', asking)), 3, { open: '2' });
    expect(ids(shown)).toBe('23');
  });

  test('the one with the keyboard keeps its place as another needs you', () => {
    const asking = { state: 'needs-permission' } as const;
    const { shown } = places(row(sub('1'), sub('2'), sub('3', asking), sub('4', asking)), 3, { focused: '2' });
    expect(ids(shown)).toBe('23');
  });

  test('so does the one under the pointer', () => {
    const { shown } = places(row(sub('1'), sub('2'), sub('3', { state: 'needs-permission' })), 2, { pointed: '2' });
    expect(ids(shown)).toBe('2');
  });
});

describe('what the pointer and the keyboard hold', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test('the row, while the pointer is over it or a robot there has the keyboard', () => {
    expect(reachOf({ over: true }, ['1']).held).toBe(true);
    expect(reachOf({ over: false, focused: '1' }, ['1'])).toMatchObject({ focused: '1', held: true });
    expect(reachOf({ over: false, pointed: '1' }, ['1'])).toMatchObject({ pointed: '1', held: false });
  });

  test('nothing by a robot, or a +N, that is gone: the finished ones leave', () => {
    const followed = followRow();
    followed.list([sub('1'), sub('2')]);
    followed.hold(reachOf({ over: false, focused: '+' }, ['1', '+']).held);
    followed.list([done('1'), done('2')]);
    vi.advanceTimersByTime(TICK_MS + LEAVE_MS + 1_000);
    expect(ids(followed.get().standing)).toBe('12');
    const reach = reachOf({ over: false, pointed: '+', focused: '+' }, ['1', '2']);
    expect(reach).toEqual({ over: false, pointed: undefined, focused: undefined, held: false });
    followed.hold(reach.held);
    vi.advanceTimersByTime(LEAVE_MS + 100);
    expect(followed.get().standing).toEqual([]);
    followed.stop();
  });
});

describe('who stands on the box', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** A row, and what it shows: each one's id, with `~` once it fades. */
  const follow = () => {
    const row = followRow();
    return { ...row, shows: () => row.get().standing.map((one) => one.latest.id + (one.leavingAt === undefined ? '' : '~')).join(' ') };
  };

  test('a finished one shows its tick, fades, and is gone, though the board stops listing it', () => {
    const row = follow();
    row.list([sub('1'), sub('2')]);
    row.list([done('1'), sub('2')]);
    vi.advanceTimersByTime(TICK_MS - 1);
    expect(row.shows()).toBe('1 2');
    row.list([sub('2')]);
    expect(row.shows()).toBe('1 2');
    vi.advanceTimersByTime(1);
    expect(row.shows()).toBe('1~ 2');
    vi.advanceTimersByTime(LEAVE_MS);
    expect(row.shows()).toBe('2');
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a stopped one fades at once, and so does one the board drops with no end', () => {
    const row = follow();
    row.list([sub('1'), sub('2'), sub('3')]);
    row.list([done('1', { stopped: true, result: null }), sub('3')]);
    expect(row.shows()).toBe('1~ 2~ 3');
  });

  test('a failed one stays while the board lists it, then fades', () => {
    const row = follow();
    row.list([sub('1')]);
    const failed = done('1', { state: 'failed', result: null });
    row.list([failed]);
    vi.advanceTimersByTime(600_000);
    expect(row.shows()).toBe('1');
    row.list([]);
    expect(row.shows()).toBe('1~');
    // One that failed before the chat was opened is there to see too.
    const later = follow();
    later.list([failed, done('2')]);
    expect(later.shows()).toBe('1');
  });

  test('one started again as it fades stays', () => {
    const row = follow();
    row.list([sub('1')]);
    row.list([done('1')]);
    vi.advanceTimersByTime(TICK_MS);
    expect(row.shows()).toBe('1~');
    row.list([sub('1', { startedAt: at(70) })]);
    vi.advanceTimersByTime(LEAVE_MS * 2);
    expect(row.shows()).toBe('1');
  });

  test('nobody goes while the row is held, past the time the daemon tells of one', () => {
    const row = follow();
    row.list([sub('1')]);
    row.hold(true);
    row.list([done('1')]);
    vi.advanceTimersByTime(10_000);
    row.list([]);
    vi.advanceTimersByTime(60_000);
    expect(row.shows()).toBe('1');
    row.hold(false);
    expect(row.shows()).toBe('1~');
    // Too late to hold one already going.
    row.hold(true);
    vi.advanceTimersByTime(LEAVE_MS);
    expect(row.shows()).toBe('');
  });

  test('nobody comes, changes or goes until 1.5 s after the last key', () => {
    const row = follow();
    row.list([sub('1'), sub('3')]);
    row.typed('a');
    vi.advanceTimersByTime(TYPING_MS - 1);
    row.typed('ab');
    row.list([done('1', { stopped: true }), sub('2'), sub('3')]);
    vi.advanceTimersByTime(TYPING_MS - 1);
    expect(row.shows()).toBe('1 3');
    expect(row.get().standing[0]!.subagent.state).toBe('running');
    expect(row.get().still).toBe(true);
    vi.advanceTimersByTime(1);
    expect(row.get().still).toBe(false);
    expect(row.shows()).toBe('1~ 2 3');
  });

  test('one that comes and goes while the user types is never seen', () => {
    const row = follow();
    row.typed('a');
    row.list([sub('1')]);
    row.list([done('1')]);
    vi.advanceTimersByTime(TYPING_MS);
    expect(row.shows()).toBe('');
  });

  test('one that needs you shows it at once while the user types, and that it is answered', () => {
    const row = follow();
    row.list([sub('1')]);
    row.typed('a');
    row.list([sub('1', { state: 'needs-permission' }), sub('2', { state: 'waiting' }), sub('3')]);
    expect(row.shows()).toBe('1 2');
    expect(row.get().standing.map((one) => one.subagent.state)).toEqual(['needs-permission', 'waiting']);
    row.list([sub('1'), sub('2', { state: 'waiting' }), sub('3')]);
    expect(row.get().standing.map((one) => one.subagent.state)).toEqual(['running', 'waiting']);
  });

  test('the row is still while the skills are listed, and a message sent ends the typing', () => {
    const row = follow();
    row.skills(true);
    row.list([sub('1')]);
    vi.advanceTimersByTime(60_000);
    expect(row.shows()).toBe('');
    row.skills(false);
    expect(row.shows()).toBe('1');
    row.typed('go');
    row.list([sub('1'), sub('2')]);
    expect(row.shows()).toBe('1');
    row.typed('');
    expect(row.shows()).toBe('1 2');
  });

  test('it says nothing when nothing changed, and nothing once stopped', () => {
    const row = follow();
    const told = vi.fn();
    row.subscribe(told);
    const one = sub('1');
    row.list([one]);
    row.list([one]);
    expect(told).toHaveBeenCalledTimes(1);
    row.list([done('1')]);
    row.stop();
    vi.advanceTimersByTime(60_000);
    expect(told).toHaveBeenCalledTimes(2);
  });
});

describe('what each is drawn and described as', () => {
  const doing = (tool: string, detail?: string) => sub('1', { doing: { tool, ...(detail !== undefined && { detail }) } });

  test.each([
    [doing('Read', 'api.ts'), { pose: 'reading' }, 'Reading api.ts'],
    [doing('Grep', 'total'), { pose: 'reading', prop: 'magnifier' }, 'Searching for total'],
    [doing('WebSearch', 'rounding'), { pose: 'reading', prop: 'magnifier' }, 'Searching the web for rounding'],
    [doing('WebFetch', 'example.com'), { pose: 'reading', prop: 'magnifier' }, 'Reading example.com'],
    [doing('Edit', 'api.ts'), { pose: 'writing' }, 'Editing api.ts'],
    [doing('Write'), { pose: 'writing' }, 'Writing a file'],
    [doing('Bash', 'git status'), { pose: 'running' }, 'Running git status'],
    [doing('Bash', 'pnpm exec vitest run a.test.ts'), { pose: 'testing' }, 'Running pnpm exec vitest run a.test.ts'],
    [doing('Agent', 'Read the docs'), { pose: 'thinking' }, 'Waiting for Read the docs'],
    [doing('mcp__linear__get_issue'), { pose: 'running' }, 'Using get_issue'],
    [doing('Skill', 'tdd'), { pose: 'running' }, 'Using Skill: tdd'],
    [sub('1'), { pose: 'thinking' }, 'Working'],
    [sub('1', { state: 'idle' }), { pose: 'thinking' }, 'Working'],
    [sub('1', { state: 'rate-limited' }), { pose: 'rate-limited' }, 'Waiting for its usage limit'],
    [sub('1', { state: 'failed' }), { pose: 'failed' }, 'Failed'],
    [sub('1', { state: 'waiting' }), { pose: 'waiting' }, 'Needs you'],
    [sub('1', { state: 'needs-permission', doing: { tool: 'Bash', detail: 'rm -rf build' } }), { pose: 'needs-permission' }, 'Needs you: run rm -rf build'],
    [done('1'), { pose: 'done' }, 'Done'],
    [done('1', { stopped: true }), { pose: 'idle' }, 'Stopped'],
  ])('%#', (subagent, pose, words) => {
    expect(robotPose({ subagent })).toEqual(pose);
    expect(robotWords(subagent)).toBe(words);
  });

  test('a finished one hands off its result as it leaves, if it has one', () => {
    expect(robotPose({ subagent: done('1'), leavingAt: 0 })).toEqual({ pose: 'handing-off' });
    expect(robotPose({ subagent: done('1', { result: null }), leavingAt: 0 })).toEqual({ pose: 'done' });
  });

  test('its time runs on in whole seconds until it ends', () => {
    expect(timeOf(sub('1'), START + 5_900)).toBe('4s');
    expect(timeOf(sub('1'), START + 73_000)).toBe('1m 12s');
    expect(timeOf(done('1'), START + 900_000)).toBe('59s');
    expect(timeOf(sub('1'), START)).toBe('0s');
  });
});
