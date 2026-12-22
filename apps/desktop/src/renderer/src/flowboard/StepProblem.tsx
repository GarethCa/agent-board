// Why the last change to a step wasn't saved, in a box on that step: what happened, what it means, and a button that
// fixes it in one press.
import { useRef, useState, type CSSProperties } from 'react';
import { Button, ContextMenu, type MenuEntry } from '../ui';
import { FIX_LABEL, NOT_SAVED, type SaveProblem } from './flow-board-problems';

/** A step's problem as its box shows it, with what its buttons do; none when one press can't fix it. */
export interface ShownProblem extends Pick<SaveProblem, 'title' | 'text'> {
  fix: {
    /** Joins every line the problem is about to the flow's Your OK. */
    onYourOk(): void;
    /** What else can come next, as the + on a line offers it, and what that menu is called. */
    entries: MenuEntry[];
    label: string;
    /** What the button that opens that menu says. */
    pick: string;
  } | null;
}

export function StepProblem({ problem, className, style }: { problem: ShownProblem; className?: string; style?: CSSProperties }) {
  const { title, text, fix } = problem;
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const pick = useRef<HTMLSpanElement>(null);
  return (
    <div className={`flow-board-step-problem${className === undefined ? '' : ` ${className}`}`} style={style} data-testid="flow-board-step-problem">
      <div role="alert" className="flow-board-step-problem-words">
        <strong>{title}</strong>
        <span>
          {text} {NOT_SAVED}
        </span>
      </div>
      {fix !== null && (
        // A press is the box's own: kept from the step, which a click would open.
        <span ref={pick} className="flow-board-step-problem-fixes nodrag" onClick={(event) => event.stopPropagation()}>
          <Button variant="primary" size="sm" onClick={fix.onYourOk}>
            {FIX_LABEL}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-haspopup="menu"
            aria-expanded={at !== null}
            onClick={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              setAt({ x: box.left, y: box.bottom });
            }}
          >
            {fix.pick}
          </Button>
          {at !== null && (
            <ContextMenu
              at={at}
              label={fix.label}
              head={fix.label}
              entries={fix.entries}
              onClose={() => {
                setAt(null);
                pick.current?.querySelector<HTMLElement>('[aria-haspopup]')?.focus({ preventScroll: true });
              }}
            />
          )}
        </span>
      )}
    </div>
  );
}
