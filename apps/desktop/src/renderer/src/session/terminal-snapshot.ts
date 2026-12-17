import type { Terminal } from '@xterm/xterm';

/** The escape sequence for a full reset (RIS): xterm runs its own `reset()` as it reads it. */
const RESET = '\x1bc';

/**
 * Shows `data`, a session's screen, in `terminal` in place of all it shows or has still to draw. `done` runs once it is
 * drawn.
 *
 * The reset is written, not called: xterm queues what it is sent and draws it later, while `reset()` clears at once. So
 * output still queued would be drawn after the clear, and stay above the snapshot.
 */
export function showSnapshot(terminal: Pick<Terminal, 'write'>, data: string, done?: () => void): void {
  terminal.write(RESET + data, done);
}
