// What a flow step's sheet and the bodies for each kind share: what they read, what they are given, and the parts
// they are built from. Kept apart from the sheet's frame, which imports each body, so imports go one way.
import { useEffect, useState, type ReactNode } from 'react';
import type { IntakeFlow, IntakeGraph, IntakeLimitState, IntakeNode, IntakeReplay, IntakeStepAnswer } from '@agent-board/daemon/protocol';
import { Input } from '../../ui';
import type { InputProps } from '../../ui/Field';
/** What a sheet reads and asks of the daemon: the window's intake calls, or the gallery's fakes. */
export interface SheetReads {
  /** A flow's limits as they stand: who holds a slot, who waits. */
  limits(flowId: string): Promise<IntakeLimitState[]>;
  /** A change replayed on the flow's last items, changing nothing, with what step `nodeId` answered each. */
  replay(flowId: string, graph: IntakeGraph, nodeId: string): Promise<IntakeReplay>;
  /** A step's last answers, newest first. */
  answers(flowId: string, nodeId: string): Promise<IntakeStepAnswer[]>;
  /** Lets an item waiting at a limit through it now, once. */
  sendNow(itemId: string): Promise<unknown>;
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
 * A text box that saves when the user leaves it or presses Return, not on each key: each save is a new version. Esc
 * puts back what it had, and so does a save `onSave` turns down (returns false). It shows the step's own value
 * again whenever that changes, but not over what the user is typing.
 */
export function SavedInput({ value, onSave, ...rest }: Omit<InputProps, 'value' | 'onChange' | 'onBlur' | 'onKeyDown' | 'onFocus'> & { value: string; onSave(text: string): unknown }) {
  const [text, setText] = useState(value);
  const [was, setWas] = useState(value);
  const [typing, setTyping] = useState(false);
  if (was !== value) {
    setWas(value);
    if (!typing) setText(value);
  }
  return (
    <Input
      {...rest}
      value={text}
      onChange={(event) => setText(event.target.value)}
      onFocus={() => setTyping(true)}
      onBlur={() => {
        setTyping(false);
        if (text !== value && onSave(text) === false) setText(value);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        else if (event.key === 'Escape') {
          event.preventDefault();
          setText(value);
        }
      }}
    />
  );
}

/** The name each step of a flow goes by, by its id, for where a line goes. */
export const stepNames = (graph: IntakeGraph) => new Map(graph.nodes.map((node) => [node.id, node.name]));

/**
 * A count that goes up each time flow `flowId`'s items move, a key for what to read again; and a call to count one
 * more by hand, after the sheet moved one itself.
 */
export function useMoved(reads: SheetReads, flowId: string): [number, () => void] {
  const [moved, setMoved] = useState(0);
  useEffect(() => reads.onMoved((each) => each === flowId && setMoved((count) => count + 1)), [reads, flowId]);
  return [moved, () => setMoved((count) => count + 1)];
}

/** Reads `read` while `key` stays the same, and again when it changes: its result, or why it failed. */
export function useRead<T>(key: string, read: () => Promise<T>): { value: T | undefined; problem: string | undefined } {
  const [state, setState] = useState<{ key: string; value?: T; problem?: string }>({ key: '' });
  useEffect(() => {
    let live = true;
    read().then(
      (value) => live && setState({ key, value }),
      (error: unknown) => live && setState({ key, problem: error instanceof Error ? error.message : String(error) }),
    );
    return () => {
      live = false;
    };
    // `read` is made fresh each render; `key` says when to read again.
  }, [key]);
  return { value: state.value, problem: state.problem };
}
