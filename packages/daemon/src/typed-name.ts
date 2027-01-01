// An agent's name inside what the board types at another agent. A name may be the title of an issue or an intake item,
// which anyone may have written, so it stands in quotation marks: a reader sees where it starts and ends, and that
// "The user" is an agent called that, not the user. Only typed text has them: saved names and the app's own text don't.
// Pure, no Node APIs, so the app's windows can load it.
import { MAX_NAME_LENGTH } from './protocol.ts';
import { cutText, oneLine } from './text-words.ts';

/** Double quotation marks, straight, curly and the look-alikes: any of them in a name could seem to end it. */
const DOUBLE_QUOTES = /["“”„‟«»″‶❝❞〝〞＂]/g;

/** Control characters but for white space, which `oneLine` folds, and the marks that turn the direction of text, which could show the closing mark elsewhere. */
// eslint-disable-next-line no-control-regex -- dropping control characters is the point
const CONTROLS = /[\x00-\x08\x0e-\x1f\x7f-\x84\x86-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * `name` as it is typed: in curly quotation marks, on one line, cut to the longest a name may be, its own double
 * quotation marks as single ones, and none of the sender mark's brackets. A blank one is `none`, the board's own words.
 */
export function typedName(name: string, none = 'an agent'): string {
  const clean = oneLine(name.replace(CONTROLS, '').replace(/[⟨⟩]/g, ' ').replace(DOUBLE_QUOTES, "'"));
  return clean === '' ? none : `“${cutText(clean, MAX_NAME_LENGTH)}”`;
}

/** The name `typedName` typed, without its quotation marks. One typed before they were added is as it is. */
export const readTypedName = (typed: string): string => /^“([^“”]+)”$/.exec(typed)?.[1] ?? typed;

/** `line`, a hand-off's head or a send's closing line, with the quotation marks off the name after its "from". */
export const withoutNameQuotes = (line: string): string => line.replace(/^(Hand-off from |\[agent-board\] From )“([^“”]+)”(?= \()/, '$1$2');
