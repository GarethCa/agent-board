// The list of skills a / opens in the New agent card's task (`session/use-skill-list.ts`): what an agent started as the
// card stands would have. A name already in the task goes along as the card's harness, repo or role changes, and the card
// says when it would only go as plain text.
import { useRef, type ChangeEvent, type FocusEvent, type RefObject } from 'react';
import type { Harness } from '@agent-board/daemon/protocol';
import { useSkills, type NewAgentPlace } from '../session/agent-skills';
import { carriedName, ledBy, RUNNERS, SIGNS, type SkillEntry } from '../session/skill-list';
import { useSkillList, type BoxSkills } from '../session/use-skill-list';

/** What an agent's first message starts with, before its task. */
export type Before = 'role' | 'issue';

/** Whether a skill named at the start of the task runs: Claude Code reads one only at the very start of a message, Codex anywhere. */
export const taskLeads = (harness: Harness, first: Before | undefined): boolean => harness === 'codex' || first === undefined;

/**
 * What to do with a skill's name the task starts with, `known` being the last it was led by, as the card stands now: words
 * with its sign there, at once, and a note saying why it would, or may, go as plain text.
 */
export function taskNow({ text, known, harness, first, read }: { text: string; known: string | undefined; harness: Harness; first: Before | undefined; read: TaskRead }): { name?: string; text?: string; note?: string } {
  const entries = typeof read === 'string' ? undefined : read;
  const name = carriedName(text, known, entries);
  if (name === undefined) return {};
  const signed = SIGNS[harness] + text.slice(1);
  const note = noteOn();
  return { name, ...(signed !== text && { text: signed }), ...(note !== undefined && { note }) };

  function noteOn(): string | undefined {
    if (entries?.some((entry) => entry.name === name) === false) return `${RUNNERS[harness]} has no ${name} here. It would go as plain text.`;
    if (!taskLeads(harness, first)) return `The ${first === 'issue' ? 'issue goes' : 'role’s instructions go'} before the task, so ${name} would go as plain text.`;
    if (read === 'failed') return `${RUNNERS[harness]}’s skills couldn’t be read. If it has no ${name} here, it would go as plain text.`;
    return undefined;
  }
}

/** The card's list as read: its entries, or why there are none yet. */
type TaskRead = 'loading' | 'failed' | readonly SkillEntry[];

interface Task {
  place: NewAgentPlace;
  first: Before | undefined;
  text: string;
  /** The card's own state, as it is set while the card is drawn. */
  setText(text: string): void;
  field: RefObject<HTMLTextAreaElement | null>;
}

export interface TaskSkills extends Pick<BoxSkills, 'view' | 'led' | 'takes'> {
  /** Whether a / lists skills. */
  offered: boolean;
  /** The copy of the words that colours the name, to scroll with the task. */
  ink: RefObject<HTMLDivElement | null>;
  /** The name of the skill or command the task would start with, to count once it has. */
  named: string | undefined;
  /** Why the skill named in the task would not run. */
  note: string | undefined;
  changed(event: ChangeEvent<HTMLTextAreaElement>): void;
  onBlur(event: FocusEvent<HTMLTextAreaElement>): void;
}

/** Puts the task's words in its box with their new sign, one character for one, and the caret left where the user has it. */
function signIn(box: HTMLTextAreaElement | null, words: string): void {
  if (box === null) return;
  const { selectionStart, selectionEnd } = box;
  box.value = words;
  box.setSelectionRange(selectionStart, selectionEnd);
}

export function useTaskSkills({ place, first, text, setText, field }: Task): TaskSkills {
  const { harness } = place;
  const offered = taskLeads(harness, first);
  const ink = useRef<HTMLDivElement>(null);
  /** The last name the task was led by, on whichever harness. */
  const known = useRef<string>(undefined);
  const { view, led, entries, takes, changed } = useSkillList({ of: place, harness, sends: false, offered, text, setText, field });
  // A name picked for the other harness has its sign, and one the card can't run is looked for all the same.
  const { status } = useSkills(place, /^[/$]/.test(text));
  if (led !== undefined) known.current = led.name;
  const now = view === undefined ? taskNow({ text, known: known.current, harness, first, read: status === 'failed' ? status : (entries ?? 'loading') }) : {};
  if (now.name !== undefined) known.current = now.name;
  // Before the card is drawn, so that Start never sends the other harness's sign.
  if (now.text !== undefined) {
    signIn(field.current, now.text);
    setText(now.text);
  }
  return {
    view,
    led,
    offered,
    ink,
    named: offered ? ledBy(text, entries ?? [])?.name : undefined,
    note: now.note,
    takes,
    changed: (event) => changed(event.target.value, /^insertFrom(Paste|Drop)/.test((event.nativeEvent as InputEvent).inputType)),
    onBlur: (event) => {
      if (document.hasFocus() && event.relatedTarget?.closest('.skill-pop') == null) view?.onClose();
    },
  };
}
