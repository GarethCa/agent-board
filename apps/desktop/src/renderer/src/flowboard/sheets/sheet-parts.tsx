// What a flow step's sheet and the bodies for each kind share: what they read, what they are given, and the parts
// they are built from. Kept apart from the sheet's frame, which imports each body, so imports go one way.
import { useEffect, useState, type ChangeEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { IntakeFlow, IntakeGraph, IntakeItem, IntakeLimitState, IntakeMade, IntakeNode, IntakeReplay, IntakeStepAnswer, IntakeTestFire, IntakeTrailStep } from '@agent-board/daemon/protocol';
import { Input } from '../../ui';
import type { InputProps } from '../../ui/Field';
import { errorMessage } from '../../../../shared/errors';
/** What a sheet reads and asks of the daemon: the window's intake calls, or the gallery's fakes. */
export interface SheetReads {
  /** A flow's limits as they stand: who holds a slot, who waits. */
  limits(flowId: string): Promise<IntakeLimitState[]>;
  /** A change replayed on the flow's last items, changing nothing, with what step `nodeId` answered each. */
  replay(flowId: string, graph: IntakeGraph, nodeId: string): Promise<IntakeReplay>;
  /** A step's last answers, newest first. */
  answers(flowId: string, nodeId: string): Promise<IntakeStepAnswer[]>;
  /** An item with every step it took and what was made for it. */
  trail(itemId: string): Promise<{ item: IntakeItem; steps: IntakeTrailStep[]; made: IntakeMade[] }>;
  /** An item run through a flow without anything done. */
  testFire(flowId: string, itemId: string): Promise<IntakeTestFire>;
  /** The step an item stopped at; null when it stopped at none in its flow. */
  stoppedAt(itemId: string): Promise<string | null>;
  /** Lets an item waiting at a limit through it now, once. */
  sendNow(itemId: string): Promise<unknown>;
  /** Lets an item held for the user's OK go on, or drops it. */
  ok(itemId: string, heldAt: string, version: number): Promise<unknown>;
  done(itemId: string, heldAt: string, version: number): Promise<unknown>;
  drop(itemId: string): Promise<unknown>;
  /** Calls `listener` with a flow's id when its items move or its live state changes. */
  onMoved(listener: (flowId: string) => void): () => void;
}

/** What every sheet's body is given: its flow as drawn, its step, and how to change it. */
export interface SheetProps<Step extends IntakeNode = IntakeNode> {
  flow: IntakeFlow;
  step: Step;
  /** Makes a change to the flow's graph and saves it as a new version; `make` returns null for none. */
  change(make: (graph: IntakeGraph) => IntakeGraph | null): void;
  /** Turns down what the user typed, saying why at the sheet's top; false, so a `SavedInput` puts its value back. */
  refuse(why: string): false;
  reads: SheetReads;
  /** The time words such as "waited 38 min" count from; now, but for the gallery. */
  now: number;
}

/** One part of a sheet: its small label (with words at its right), then what it holds. */
export function SheetSection({ label, end, children, testId }: { label: ReactNode; end?: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <section className="flow-sheet-section" data-testid={testId}>
      <div className="flow-sheet-label">
        <span>{label}</span>
        {end !== undefined && <span className="flow-sheet-label-end">{end}</span>}
      </div>
      {children}
    </section>
  );
}

/**
 * The props of a text box that saves when the user leaves it, not on each key: each save is a new version. Esc puts back
 * what it had, and so does a save `onSave` turns down (returns false). It shows the step's own value again whenever that
 * changes, but not over what the user is typing.
 */
export function useSavedText(value: string, onSave: (text: string) => unknown) {
  const [text, setText] = useState(value);
  const [was, setWas] = useState(value);
  const [typing, setTyping] = useState(false);
  if (was !== value) {
    setWas(value);
    if (!typing) setText(value);
  }
  return {
    value: text,
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setText(event.target.value),
    onFocus: () => setTyping(true),
    onBlur: () => {
      setTyping(false);
      if (text !== value && onSave(text) === false) setText(value);
    },
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setText(value);
    },
  };
}

/** A one-line text box that saves as `useSavedText` does, and when the user presses Return. */
export function SavedInput({ value, onSave, ...rest }: Omit<InputProps, 'value' | 'onChange' | 'onBlur' | 'onKeyDown' | 'onFocus'> & { value: string; onSave(text: string): unknown }) {
  const saved = useSavedText(value, onSave);
  return <Input {...rest} {...saved} onKeyDown={(event) => (event.key === 'Enter' ? event.currentTarget.blur() : saved.onKeyDown(event))} />;
}

/** `call` made once for each burst of `soon`s, `ms` after the first of them; `stop` drops the one due. */
export function gathered(call: () => void, ms: number): { soon(): void; stop(): void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    soon: () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        call();
      }, ms);
    },
    stop: () => clearTimeout(timer),
  };
}

/**
 * A count that goes up each time flow `flowId`'s items move, or once for all that move within `gather` ms: a key for
 * what to read again. And a call to count one more by hand, after the sheet moved one itself.
 */
export function useMoved(reads: SheetReads, flowId: string, gather = 0): [number, () => void] {
  const [moved, setMoved] = useState(0);
  useEffect(() => {
    const { soon, stop } = gathered(() => setMoved((count) => count + 1), gather);
    const off = reads.onMoved((each) => each === flowId && soon());
    return () => {
      off();
      stop();
    };
  }, [reads, flowId, gather]);
  return [moved, () => setMoved((count) => count + 1)];
}

/** Reads `read` while `key` stays the same, and again when it changes: its result, or why it failed. */
export function useRead<T>(key: string, read: () => Promise<T>): { value: T | undefined; problem: string | undefined } {
  const [state, setState] = useState<{ value?: T; problem?: string }>({});
  useEffect(() => {
    let live = true;
    read().then(
      (value) => live && setState({ value }),
      (error: unknown) => live && setState({ problem: errorMessage(error) }),
    );
    return () => {
      live = false;
    };
    // `read` is made fresh each render; `key` says when to read again.
  }, [key]);
  return { value: state.value, problem: state.problem };
}
