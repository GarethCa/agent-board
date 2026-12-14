import { STUCK_MINUTES_RANGE, type StuckKind, type StuckWatchSettings } from '@agent-board/daemon/protocol';

/** One kind of stall's row in Settings: its switch's label, and what it means. */
export interface StuckRow {
  kind: StuckKind;
  label: string;
  hint: string;
}

/** The rows, in the order Settings shows them. */
export const STUCK_ROWS: readonly StuckRow[] = [
  {
    kind: 'notMoving',
    label: 'Working but not moving',
    hint: 'It shows as working, but has done nothing new: no hooks and nothing written to its chat. A long tool call is named in the flag; a Claude Code command, or waiting on the board, a plan or a question, counts only once it outlasts its own timeout.',
  },
  {
    kind: 'promptWaiting',
    label: 'A permission prompt left waiting',
    hint: 'A permission prompt, or a question to you, that nobody has answered.',
  },
  {
    kind: 'runEnded',
    label: 'A background run ended unseen',
    hint: 'Claude Code only. A command it left running in the background has ended, and it hasn’t taken up the result.',
  },
];

/** The minutes typed in a row's field, if they are a whole number Settings takes; else undefined. */
export function minutesFrom(text: string): number | undefined {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const minutes = Number(trimmed);
  return minutes >= STUCK_MINUTES_RANGE.min && minutes <= STUCK_MINUTES_RANGE.max ? minutes : undefined;
}

/** The whole setting with one kind switched on or off, or given new minutes; the other kinds as they were. */
export function withStuckKind(settings: StuckWatchSettings, kind: StuckKind, change: { on?: boolean; minutes?: number }): StuckWatchSettings {
  const was = settings[kind];
  return { ...settings, [kind]: { on: change.on ?? was.on, minutes: change.minutes ?? was.minutes } };
}
