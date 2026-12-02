// Where a new agent goes as it starts: every start is a huddle, unless it is solo or a huddle takes it in.
import { describe, expect, it } from 'vitest';
import { startAskedError, startPlace, type HuddleOf, type StartAsked, type StartPlace } from '../src/start-place.ts';

const inNone: HuddleOf = { huddle: null };
const inside = (huddle: string): HuddleOf => ({ huddle, newAgentsOn: 'huddle' });
const toBoard = (huddle: string): HuddleOf => ({ huddle, newAgentsOn: 'board' });

const huddle: StartPlace = { kind: 'huddle' };
const solo: StartPlace = { kind: 'solo' };
const helperOf = (chat: string): StartPlace => ({ kind: 'helper', huddle: chat });

describe('startPlace', () => {
  const rows: [string, StartAsked, HuddleOf | null, HuddleOf | undefined, StartPlace][] = [
    ['the user’s start', {}, null, undefined, huddle],
    ['the user’s start with a role', { reviewer: false }, null, undefined, huddle],
    ['the user’s start on a plain branch', {}, null, inNone, huddle],
    ['the user’s solo start', { solo: true }, null, undefined, solo],
    ['a plain agent’s start (the Master’s among them)', {}, inNone, undefined, huddle],
    ['a plain agent’s solo start', { solo: true }, inNone, undefined, solo],
    ['a huddle’s chat’s start', {}, inside('chat'), undefined, helperOf('chat')],
    ['a helper’s start: flat, into the same huddle', {}, inside('chat'), undefined, helperOf('chat')],
    ['a start from a huddle set to the board (an orchestrator)', {}, toBoard('lead'), undefined, huddle],
    ['a start asked onto the board', { onBoard: true }, inside('chat'), undefined, huddle],
    ['a huddle’s solo start', { solo: true }, inside('chat'), undefined, solo],
    ['a non-reviewer on a huddle agent’s branch, by a plain agent', {}, inNone, inside('builder'), huddle],
    ['a reviewer of a huddle agent’s branch, by a plain agent (the Master’s)', { reviewer: true }, inNone, inside('builder'), helperOf('builder')],
    ['a reviewer of a huddle agent’s branch, by an orchestrator set to the board', { reviewer: true }, toBoard('lead'), inside('builder'), helperOf('builder')],
    ['a reviewer of a huddle agent’s branch, by the user', { reviewer: true }, null, inside('builder'), helperOf('builder')],
    ['a reviewer of a huddle agent’s branch, by its own chat', { reviewer: true }, inside('builder'), inside('builder'), helperOf('builder')],
    ['a reviewer of a huddle agent’s branch, asked onto the board', { reviewer: true, onBoard: true }, inNone, inside('builder'), huddle],
    ['a reviewer of a huddle agent’s branch, solo', { reviewer: true, solo: true }, inNone, inside('builder'), solo],
    ['a reviewer of a plain agent’s branch, by a plain agent', { reviewer: true }, inNone, inNone, huddle],
    ['a reviewer of a plain agent’s branch, by a huddle’s chat', { reviewer: true }, inside('chat'), inNone, helperOf('chat')],
  ];

  it.each(rows)('%s', (_, asked, starter, base, expected) => {
    expect(startAskedError(asked)).toBeNull();
    expect(startPlace(asked, starter, base)).toEqual(expected);
  });

  it('refuses a start that is both solo and on the board', () => {
    expect(startAskedError({ solo: true, onBoard: true })).toMatch(/^a plain agent \(solo\) is a tile of its own.*solo or on-board, not both/);
  });
});
