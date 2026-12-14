// The message a press of a review page's button sends its agent, and the chat's reading of it back. It carries the
// button's label and ids, the finding's id and the user's note, never the page's own text: what the agent wrote stays
// on its page, so nothing it wrote comes back to it as the user's words.
import type { PressMessage } from './protocol.ts';

/** What a press is typed in: who pressed, the button, the finding, the user's note. */
export interface PressText {
  id: string;
  pr: string;
  buttonId: string;
  findingId: string | null;
  label: string;
  note: string | null;
}

/** Who presses, as a steps' Send names the user. */
const PRESSER = 'The user';

/**
 * The press's message: its first line names the button, the finding and the press, a quoted note follows, and the
 * last line asks for `review_reply`. The label and the note are JSON strings, so neither can break the line.
 */
export function pressText(press: PressText): string {
  const on = press.findingId === null ? '' : `finding ${press.findingId} of `;
  return [
    `[agent-board] ${PRESSER} pressed ${JSON.stringify(press.label)} on ${on}your review of ${press.pr} (button ${press.buttonId}, press:${press.id}).`,
    ...(press.note === null ? [] : [`Note: ${JSON.stringify(press.note)}`]),
    `Do what the button asks, then answer with review_reply press:${press.id}.`,
  ].join('\n');
}

const PRESS_LINE =
  /^\[agent-board\] The user pressed ("(?:[^"\\\n]|\\.)*") on (?:finding ([A-Za-z0-9][\w./-]*) of )?your review of (\S+) \(button ([A-Za-z0-9][\w./-]*), press:([0-9a-f]{8})\)\.(?:\n|$)/;

/** The press a message the chat reads carries, if it is one (`pressText`'s first line); undefined for any other. */
export function readPress(text: string): PressMessage | undefined {
  const line = PRESS_LINE.exec(text);
  if (line === null) return undefined;
  const [, quoted, findingId, pr, buttonId, id] = line as unknown as [string, string, string | undefined, string, string, string];
  let label: unknown;
  try {
    label = JSON.parse(quoted);
  } catch {
    return undefined;
  }
  if (typeof label !== 'string') return undefined;
  return { id, pr, buttonId, findingId: findingId ?? null, label };
}
