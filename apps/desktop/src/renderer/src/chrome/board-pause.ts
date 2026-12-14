import type { Agent, Board, BoardPausePreview } from '@agent-board/daemon/protocol';
import { stateAge } from '../board/tile-shows';

/** A sentence of the Pause board confirm: its count in bold, then the rest. */
export interface PauseSentence {
  strong: string;
  rest: string;
}

/**
 * What pausing a board does to its agents, as the confirm says it: how many pause now, how many when their turn ends,
 * and how many stay until you answer. The first sentence names them agents; a board with none awake says so.
 */
export function pauseAgentSentences({ pausesNow, midTurn, waitingOnYou }: Pick<BoardPausePreview, 'pausesNow' | 'midTurn' | 'waitingOnYou'>): PauseSentence[] {
  const sentences: { count: number; one: string; many: string }[] = [
    { count: pausesNow, one: ' pauses now.', many: ' pause now.' },
    { count: midTurn, one: ' is mid-turn and pauses when its turn ends.', many: ' are mid-turn and pause when their turns end.' },
    { count: waitingOnYou, one: ' is waiting on you, so it stays until you answer.', many: ' are waiting on you, so they stay until you answer.' },
  ].filter((sentence) => sentence.count > 0);
  if (sentences.length === 0) return [{ strong: 'No agent', rest: ' is awake on it.' }];
  return sentences.map(({ count, one, many }, index) => ({
    strong: index === 0 ? `${count} ${count === 1 ? 'agent' : 'agents'}` : String(count),
    rest: count === 1 ? one : many,
  }));
}

/** What pausing a board does to its clocks, or undefined when none has a run to hold. */
export function pauseClockSentence(clocks: number): PauseSentence | undefined {
  if (clocks === 0) return undefined;
  return clocks === 1
    ? { strong: '1 clock holds.', rest: " Its runs show as skipped and don't catch up." }
    : { strong: `${clocks} clocks hold.`, rest: " Their runs show as skipped and don't catch up." };
}

/** A board's agents that are resting: paused, by its pause or by hand. A paused agent's session has ended, so `endedAt` is set. */
export function restingOn(agents: readonly Agent[], boardId: string): number {
  return agents.filter((agent) => agent.boardId === boardId && agent.state === 'hibernated').length;
}

/** The paused board's bar: "Board paused · 4 resting · 2 clocks held", leaving out a part with nothing in it. */
export function pausedBarText(resting: number, clocks: number): string {
  return ['Board paused', resting > 0 && `${resting} resting`, clocks > 0 && `${clocks} ${clocks === 1 ? 'clock' : 'clocks'} held`].filter(Boolean).join(' · ');
}

/**
 * When a board was paused, as its Home card and its top bar's pill say it: "Paused 12 min ago", "Paused 2 days ago".
 * The tile's `stateAge` in words, with its days spelled out, as a pause can last days and "2 d" reads badly in a line.
 */
export function pausedAgo(pausedAt: string, now: number): string {
  if (!Number.isFinite(Date.parse(pausedAt))) return 'Paused';
  const age = stateAge(pausedAt, now, true);
  if (age === undefined) return 'Paused just now';
  return `Paused ${age.replace(/^(\d+) d$/, (_, days: string) => `${days} ${days === '1' ? 'day' : 'days'}`)} ago`;
}

/** The top bar's Paused pill beside the board's name: shown only while the board shown is paused. */
export function pausedPill(board: Pick<Board, 'pausedAt'> | undefined, now: number): { label: string; tooltip: string } | undefined {
  if (board?.pausedAt == null) return undefined;
  return { label: 'Paused', tooltip: `${pausedAgo(board.pausedAt, now)}: its agents rest, its clocks hold` };
}
