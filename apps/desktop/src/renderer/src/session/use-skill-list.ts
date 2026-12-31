// The list of skills and commands a message box holds: whether it is open, what it shows and what a key, a press and a
// change to the box do to it. Its rules are `skill-list.ts`; `SkillList.tsx` draws it.
import { useId, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import type { Harness } from '@agent-board/daemon/protocol';
import { readSkills, useSkills, useSkillUses, type SkillsOf } from './agent-skills';
import { changedList, findSkills, firstSelected, FRESH, ledBy, mayLead, openedWith, pickedText, skillEntries, skillKey, takesNameOff, terminalEntries, typedName, type ListState, type SkillEntry, type SkillRow, type Uses } from './skill-list';

export type SkillListState = 'loading' | 'failed' | 'empty' | 'ready';

export interface SkillListView {
  /** What its rows' ids start with, for the box to point a screen reader at the one picked out. */
  id: string;
  harness: Harness;
  /** Enter in the box sends it, as a chat's does; in the New agent card it is a new line. */
  sends: boolean;
  state: SkillListState;
  rows: readonly SkillRow[];
  uses: Uses;
  selected: number;
  /** What is typed after the /. */
  typed: string;
  /** The keys moved it to its row, which is then scrolled to. A pointer leaves the list where it is. */
  byKey: boolean;
  onSelect(row: number): void;
  onPick(row: number): void;
  onRetry(): void;
  onClose(): void;
}

interface Box {
  /** Whose skills it lists. */
  of: SkillsOf;
  harness: Harness;
  /** Enter sends what the box holds. */
  sends: boolean;
  /** Whether there is a list to open. */
  offered: boolean;
  text: string;
  setText(text: string): void;
  field: RefObject<HTMLTextAreaElement | null>;
  /**
   * Shows the agent's terminal with a command typed there, or resolves with why it wasn't typed. Left out, no command
   * that only a terminal shows is listed.
   */
  inTerminal?(command: string): Promise<string | undefined>;
  /** Tells the user why a command wasn't typed. */
  notTyped?(command: string, why: string): void;
}

export interface BoxSkills {
  /** The list, while it is open. */
  view: SkillListView | undefined;
  /** The skill or command the box's words start with, once its name is whole and the list shut. */
  led: SkillEntry | undefined;
  /** All there is to list, once read; nothing before. */
  entries: readonly SkillEntry[] | undefined;
  /** Opens it from the +, what the box holds kept as the details. */
  open(): void;
  /** Hears a change to the box, before it is drawn. */
  changed(after: string, pasted: boolean): void;
  /** Types `command` in the terminal, as a pick of it does. */
  go(command: string): Promise<void>;
  /** Whether a key was the list's. */
  takes(event: KeyboardEvent<HTMLTextAreaElement>): boolean;
}

export function useSkillList({ of, harness, sends, offered, text, setText, field, inTerminal, notTyped }: Box): BoxSkills {
  const id = useId();
  // Shut over words kept from before: only typing opens it.
  const [list, setList] = useState<ListState>(text === '' ? FRESH : { shut: true });
  // However it was emptied, sending included, which no change to the box tells of.
  if (text === '' && list !== FRESH) setList(FRESH);
  const { shut, kept, picked } = list;
  /** The row moved to; none yet, the list's own first choice. */
  const [selected, setSelected] = useState<{ row?: number; byKey: boolean }>({ byKey: true });
  const read = useSkills(of, offered && (text.startsWith('/') || mayLead(text, harness)));
  const fresh = typeof of !== 'string';
  const entries = useMemo(() => skillEntries(read.status === 'ready' ? read.skills : [], harness, fresh), [read, harness, fresh]);
  const uses = useSkillUses();
  // Its pick empties the box, so not while that holds words of the user's.
  const goes = (kept?.details ?? '') === '' ? inTerminal : undefined;
  const listed = useMemo(() => (goes === undefined ? entries : [...entries, ...terminalEntries(harness, entries)]), [entries, harness, goes === undefined]);
  const typed = offered && !shut ? typedName(text, kept) : undefined;
  const open = typed !== undefined;
  const rows = useMemo(() => (typed === undefined || read.status !== 'ready' ? [] : findSkills(listed, typed, uses)), [listed, typed, uses, read]);
  const row = Math.min(selected.row ?? firstSelected(rows, typed ?? ''), Math.max(0, rows.length - 1));
  const led = !offered || open ? undefined : ledBy(text, entries);

  /** Puts words in the box with the caret in them. */
  const put = (words: string, [start, end]: [start: number, end: number]) => {
    const box = field.current;
    if (box !== null) {
      box.value = words;
      box.setSelectionRange(start, end);
    }
    setText(words);
    setSelected({ byKey: true });
  };
  /** Shut without a pick: what the box held as + opened it goes back as it was. */
  const close = () => {
    if (!open) return;
    setList({ shut: true });
    if (kept !== undefined) put(kept.text, kept.caret);
  };
  /** A command is on its way to the terminal: a second pick would type it twice. */
  const going = useRef(false);
  /** Types `command` in the terminal and empties the box; refused, the box holds it, listed again for another try. */
  const go = async (command: string) => {
    if (goes === undefined || going.current) return;
    going.current = true;
    const why = await goes(command);
    going.current = false;
    // Words typed meanwhile are the user's.
    if (field.current === null || field.current.value === text) {
      setList(FRESH);
      put(why === undefined ? '' : command, why === undefined ? [0, 0] : [command.length, command.length]);
    }
    if (why !== undefined) notTyped?.(command, why);
  };
  const pick = (at: number) => {
    const entry = rows[at]?.entry;
    if (entry === undefined) return;
    if (entry.source === 'terminal') return void go(pickedText(entry).trimEnd());
    const words = pickedText(entry, kept);
    setList({ shut: true, picked: entry.name });
    put(words, [words.length, words.length]);
  };

  return {
    view: open
      ? {
          id,
          harness,
          sends,
          state: read.status === 'ready' && read.skills.length === 0 ? 'empty' : read.status,
          rows,
          uses,
          selected: row,
          typed,
          byKey: selected.byKey,
          onSelect: (at) => setSelected({ row: at, byKey: false }),
          onPick: pick,
          onRetry: () => void readSkills(of),
          onClose: close,
        }
      : undefined,
    led,
    entries: read.status === 'ready' ? entries : undefined,
    open: () => {
      field.current?.focus({ preventScroll: true });
      const caret: [number, number] = [field.current?.selectionStart ?? text.length, field.current?.selectionEnd ?? text.length];
      // A name half typed is what to look for; a whole one gives way to the next picked, and keeps its details.
      if (led === undefined && text !== '' && typedName(text) !== undefined) {
        setList(FRESH);
        return put(text, [text.length, text.length]);
      }
      const words = { text, caret, details: (led === undefined ? text : text.slice(led.name.length + 1)).trimStart() };
      setList({ shut: false, kept: words });
      const next = openedWith(words);
      put(next.text, [next.caret, next.caret]);
    },
    go,
    changed: (after, pasted) => {
      setSelected({ byKey: true });
      setList(changedList(list, text, after, pasted));
    },
    takes: (event) => {
      const box = event.currentTarget;
      const caret: [number, number] = [box.selectionStart, box.selectionEnd];
      if (takesNameOff(event.nativeEvent, text, caret, picked)) {
        setList(FRESH);
        put('/', [1, 1]);
        return true;
      }
      if (typed === undefined) return false;
      // Taking off the / that + put there is going back.
      if (kept !== undefined && event.key === 'Backspace' && !event.nativeEvent.isComposing && caret[0] === caret[1] && caret[0] <= 1) {
        close();
        return true;
      }
      const key = skillKey(event.nativeEvent, { rows, selected: row, typed, sends });
      if (key === undefined) return false;
      if (key === 'close') close();
      else if (key === 'pick') pick(row);
      else setSelected({ row: (row + (key === 'down' ? 1 : -1) + rows.length) % rows.length, byKey: true });
      return true;
    },
  };
}
