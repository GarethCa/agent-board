import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useScrollFade } from '../board/items/CardSizing';
import type { AskedChange } from '../../../shared/asked-change';
import type { PermissionSentence } from '../../../shared/permission-sentence';
import { visibleText } from '../../../shared/visible-text';
import { ChangeLines } from './ChangeLines';

/** An input longer than this, or on several lines, has a way to open it before its line is measured. */
const LONG_AT = 60;

/**
 * What a permission prompt asks to run, whole, beside its Allow, with what else the call does under it (`rest`, a line
 * each), then every line a file tool would change (`change`), and hidden characters written out
 * (`visibleText`): past a few lines it scrolls in its box, and fades at an edge with more past it, so a part of it never
 * looks like all of it. The keyboard scrolls it too: Chromium gives a box that scrolls a tab stop, and one that shows
 * everything none. Key it by its prompt where one can follow another, or the next opens scrolled to where the last was
 * left.
 */
export function AskedInput({ text, rest = [], change, className = '', ...props }: { text: string; rest?: readonly string[]; change?: AskedChange; className?: string; 'data-testid'?: string; 'data-open'?: boolean }) {
  const fade = useScrollFade<HTMLElement>();
  return (
    <code ref={fade} className={`asked-input ${className}`.trimEnd()} {...props}>
      {visibleText(text)}
      {rest.map((line, index) => (
        <span key={index} className="asked-rest">
          {visibleText(line)}
        </span>
      ))}
      {change !== undefined && (
        <span className="asked-change">
          <ChangeLines lines={change.lines} />
        </span>
      )}
    </code>
  );
}

/** Where a call has no input to show (`permissionSentence` has no `detail`): said in words, so its Allow never stands alone. */
export function NoInput() {
  return <span className="asked-none">This call has no input.</span>;
}

/** A prompt's input in a list's row: one line until it is opened. */
export interface AskedLine {
  text: string;
  rest: readonly string[];
  change?: AskedChange;
  /** All of it but `change` on one line, each newline drawn as a mark. */
  closed: string;
  open: boolean;
  /** Whether the line can't show all of it as it is, as it never can a change, so the row offers to open it. */
  long: boolean;
  toggle(): void;
  onCut(cut: boolean): void;
}

export function useAskedLine({ detail: text, rest, change }: PermissionSentence): AskedLine {
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const closed = visibleText([text, ...rest].join(' · ')).replaceAll('\n', '⏎');
  const long = change !== undefined || cut || closed.length > LONG_AT || closed.includes('⏎');
  return { text, rest, change, closed, open, long, toggle: () => setOpen(!open), onCut: setCut };
}

/** Tells `onCut` whether the one line of text in the element is cut short, now and as its width changes. */
export function useCutLine(text: string, onCut: (cut: boolean) => void): RefObject<HTMLElement | null> {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    const measure = () => onCut(element.scrollWidth > element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, onCut]);
  return ref;
}

/** The input of `line`: cut to a line with an ellipsis, how much it changes whole after it, or opened to all of it (`AskedInput`). */
export function AskedRowInput({ line: { text, rest, change, closed, open, onCut } }: { line: AskedLine }) {
  if (open) return <AskedInput text={text} rest={rest} change={change} className="inbox-item-input" data-testid="inbox-tool-input" data-open />;
  if (change === undefined) return <ClosedRowInput line={closed} onCut={onCut} />;
  return (
    <span className="asked-closed">
      <ClosedRowInput line={closed} onCut={onCut} />
      <span className="asked-counts">{change.counts}</span>
    </span>
  );
}

function ClosedRowInput({ line, onCut }: { line: string; onCut(cut: boolean): void }) {
  const ref = useCutLine(line, onCut);
  return (
    <code ref={ref} className="inbox-item-input" data-testid="inbox-tool-input" title={line}>
      {line}
    </code>
  );
}
