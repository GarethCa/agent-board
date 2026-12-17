// Who answers a Codex agent's permission prompts when no hook does: the user in its terminal, or Codex's own
// auto-reviewer (`approvals_reviewer`). Its hooks don't say, but its rollout does, on each turn's `turn_context` line.
import { closeSync, fstatSync, openSync, readSync, statSync } from 'node:fs';

/** The reviewers that answer in the user's place: `guardian_subagent` is the older name. */
const OWN_REVIEWERS: ReadonlySet<unknown> = new Set(['auto_review', 'guardian_subagent']);

const CHUNK_BYTES = 256 * 1024;

/** How far back from its end a rollout is read for its latest turn: past this, a turn has written more than any does. */
const MAX_BYTES = 32 * 1024 * 1024;

const TURN_LINE = Buffer.from('"turn_context"');
const NEWLINE = 0x0a;

/**
 * Whether Codex's auto-reviewer, not the user, answers the prompts of the session whose rollout is at `path`, as of its
 * latest turn. Undefined where the rollout doesn't say or can't be read. Read at once, from the end backwards, as a hook
 * waits on it.
 */
export function reviewsItself(path: string): boolean | undefined {
  let fd: number | undefined;
  try {
    // Looked at before it is opened: opening a pipe would wait for its other end.
    if (!statSync(path).isFile()) return undefined;
    fd = openSync(path, 'r');
    const { size } = fstatSync(fd);
    /** The parts read so far, latest first, of a line that begins in a chunk before: joined once its beginning is read. */
    let rest: Buffer[] = [];
    for (let end = size; end > 0 && size - end < MAX_BYTES; ) {
      const start = Math.max(0, end - CHUNK_BYTES);
      const chunk = Buffer.alloc(end - start);
      const read = readSync(fd, chunk, 0, chunk.length, start);
      rest.push(chunk.subarray(0, read));
      const newline = chunk.subarray(0, read).indexOf(NEWLINE);
      // With no newline in it, the line goes on into the chunk before.
      if (start === 0 || newline !== -1) {
        const bytes = Buffer.concat(rest.reverse());
        const whole = start === 0 ? 0 : newline + 1;
        const turn = latestTurn(bytes.subarray(whole));
        if (turn !== undefined) return turn.approvals_reviewer === undefined ? undefined : OWN_REVIEWERS.has(turn.approvals_reviewer);
        rest = [bytes.subarray(0, whole)];
      }
      end = start;
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** The payload of the last `turn_context` line in `bytes`, which hold whole lines. */
function latestTurn(bytes: Buffer): Record<string, unknown> | undefined {
  let start = bytes.length;
  for (;;) {
    const at = start === 0 ? -1 : bytes.lastIndexOf(TURN_LINE, start - 1);
    if (at === -1) return undefined;
    start = bytes.lastIndexOf(NEWLINE, at) + 1;
    const end = bytes.indexOf(NEWLINE, at);
    try {
      const line = JSON.parse(bytes.toString('utf8', start, end === -1 ? bytes.length : end)) as { type?: unknown; payload?: unknown } | null;
      if (line?.type === 'turn_context' && typeof line.payload === 'object' && line.payload !== null) return line.payload as Record<string, unknown>;
    } catch {
      // Half written: an older turn says.
    }
  }
}
