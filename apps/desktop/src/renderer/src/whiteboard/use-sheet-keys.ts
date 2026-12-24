// The keys of a whiteboard drawn on, and what is dropped or pasted on it.
import { useEffect, useRef, useState, type RefObject } from 'react';
import { classifyPaste } from '../board/items/paste';
import type { Point } from '../geometry';
import { historyStep } from '../keys';
import { pressed } from '../keys/registry';
import { isTyping } from '../keys/typing';
import { mermaidIn } from './mermaid-source';
import type { SheetDrawing } from './use-sheet-editing';
import type { ShownSection } from './use-shown-section';

/** Space (pans) or Shift (picks more), while it is held with the keys the sheet's and nothing on it typed in. */
export function useHeldKeys(root: RefObject<HTMLDivElement | null>): 'Space' | 'Shift' | undefined {
  const [held, setHeld] = useState<'Space' | 'Shift'>();
  useEffect(() => {
    const onDown = (event: KeyboardEvent) => {
      if (root.current?.contains(event.target as Node | null) !== true || isTyping(event)) return;
      if (event.key === 'Shift') setHeld('Shift');
      // On a button, Space presses it.
      else if (event.key === ' ' && event.target === root.current) {
        event.preventDefault();
        setHeld('Space');
      }
    };
    // Let go anywhere, or with the window left, it is held no more.
    const onUp = (event: KeyboardEvent) => {
      if (event.key === 'Shift' || event.key === ' ') setHeld(undefined);
    };
    const onLeave = () => setHeld(undefined);
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp, true);
    window.addEventListener('blur', onLeave);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp, true);
      window.removeEventListener('blur', onLeave);
    };
  }, [root]);
  return held;
}

const NUDGES: Record<string, Point> = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 } };

/** How a section presented is stepped, as slides are. */
const SLIDES: Record<string, 1 | -1> = { ArrowRight: 1, ArrowDown: 1, PageDown: 1, ArrowLeft: -1, ArrowUp: -1, PageUp: -1 };

/** What a key does on the sheet, or undefined for one it leaves to the rest of the window. */
function keyStep(event: KeyboardEvent, root: HTMLElement, drawing: SheetDrawing, on: ShownSection): (() => void) | undefined {
  const section = pressed('window.previousSection', event) ? -1 : pressed('window.nextSection', event) ? 1 : undefined;
  if (section !== undefined && (on.presenting || on.sections.length > 1)) return () => on.step(section);
  const plain = !event.metaKey && !event.ctrlKey && !event.altKey;
  if (on.presenting) {
    const slide = plain ? (SLIDES[event.key] ?? (event.key === ' ' && event.target === root ? (event.shiftKey ? -1 : 1) : undefined)) : undefined;
    // Nothing is drawn or undone out of sight.
    if (slide === undefined) return historyStep(event) === undefined && !pressed('edit.selectAll', event) ? undefined : () => {};
    return () => on.step(slide);
  }
  const step = historyStep(event);
  if (step !== undefined) return () => void drawing[step]();
  if (pressed('edit.selectAll', event)) return drawing.selectAll;
  // In the history the arrows go from change to change.
  if (!plain || drawing.selected.length === 0 || (event.target as Element).closest('[role="tablist"]') !== null) return undefined;
  if (event.key === 'Backspace' || event.key === 'Delete') return drawing.removeSelected;
  const nudge = NUDGES[event.key];
  const far = event.shiftKey ? 10 : 1;
  if (nudge !== undefined) return () => drawing.nudge({ x: nudge.x * far, y: nudge.y * far });
  // On a button, Enter presses it.
  if (event.key === 'Enter' && event.target === root) return () => void drawing.typeInSelected();
  return undefined;
}

/**
 * The sheet's keys, the images dropped or pasted on it, and the Mermaid pasted. Heard on the sheet's own element, before the board's, which
 * listens on the window for the same ones; a menu or popover of the sheet's is outside it, with keys of its own.
 */
export function useSheetKeys(root: RefObject<HTMLDivElement | null>, drawing: SheetDrawing, on: ShownSection, added: { onImages(files: File[], at?: Point): void; onMermaid(source: string): void }) {
  const latest = useRef({ drawing, on, ...added });
  latest.current = { drawing, on, ...added };
  useEffect(() => {
    const sheet = root.current!;
    const take = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || isTyping(event)) return;
      const run = keyStep(event, sheet, latest.current.drawing, latest.current.on);
      if (run === undefined) return;
      take(event);
      run();
    };
    // On the window: with no words picked a paste goes to the page's body, wherever the focus is.
    const onPaste = (event: ClipboardEvent) => {
      const focused = document.activeElement;
      if (!sheet.contains(focused) || isTyping({ target: focused })) return;
      // Never the board's, out of sight under the sheet.
      event.stopPropagation();
      const pasted = classifyPaste({ files: [...(event.clipboardData?.files ?? [])], text: '' });
      const source = pasted.type === 'images' ? undefined : mermaidIn(event.clipboardData?.getData('text/plain') ?? '');
      if (pasted.type !== 'images' && source === undefined) return;
      event.preventDefault();
      if (pasted.type === 'images') latest.current.onImages(pasted.files);
      else if (source !== undefined) latest.current.onMermaid(source);
    };
    const onDragOver = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes('Files') === true) event.preventDefault();
    };
    const onDrop = (event: DragEvent) => {
      const files = [...(event.dataTransfer?.files ?? [])];
      if (files.length === 0) return;
      event.preventDefault();
      latest.current.onImages(files, { x: event.clientX, y: event.clientY });
    };
    sheet.addEventListener('keydown', onKey);
    window.addEventListener('paste', onPaste, true);
    sheet.addEventListener('dragover', onDragOver);
    sheet.addEventListener('drop', onDrop);
    return () => {
      sheet.removeEventListener('keydown', onKey);
      window.removeEventListener('paste', onPaste, true);
      sheet.removeEventListener('dragover', onDragOver);
      sheet.removeEventListener('drop', onDrop);
    };
  }, [root]);
}
