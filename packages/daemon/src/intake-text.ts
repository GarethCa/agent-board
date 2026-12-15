// Text an intake item brought from outside, made safe to show or type at an agent: as data, on one line, or quoted.
import { cutText } from './text-words.ts';

/**
 * Text from outside as the board may type it at an agent (`orchestratorTextRefusal`): a control character or a line or
 * paragraph separator becomes a space, and every other invisible one (a zero-width joiner in an emoji, a soft hyphen,
 * a bidi mark, a byte order mark) goes. Tabs and line breaks stay. The board's mark brackets become look-alikes, so no
 * line of it reads as a sender's mark.
 */
export const asData = (text: string) =>
  text
    .replace(/\r\n?/g, '\n')
    .replace(/[^\P{Cc}\t\n]|[\u2028\u2029]/gu, ' ')
    .replace(/[^\P{C}\t\n]/gu, '')
    .replace(/⟨/g, '‹')
    .replace(/⟩/g, '›');

/** Text from outside on one line, as `asData` leaves it. */
export const oneLine = (text: string) => asData(text).replace(/\s+/g, ' ').trim();

/** `text` as a quote, cut to `room`: each line led by `> `, so a reader sees where the item's words start and end. */
export function quoted(text: string, room: number): string {
  const body = cutText(asData(text).trim(), room);
  return body === '' ? '> (no text)' : body.split('\n').map((line) => `> ${line}`.trimEnd()).join('\n');
}
