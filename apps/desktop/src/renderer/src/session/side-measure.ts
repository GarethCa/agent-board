// Measures an agent's screen for `side-room.ts`: the part its sides share, and the terminals' cell in the font they are
// drawn in now, which is as true for a side with no terminal in it.
import { createContext } from 'react';
import { token, tokenNumber } from '../theme';
import type { ScreenRoom } from './side-room';
import { chosenFontSize } from './terminal-size';

/** How much bigger than now a screen will be, in px. */
export interface Growth {
  width: number;
  height: number;
}

/** How much a screen grows as another agent comes beside its own, from its size now: a pop-up does (`AgentPopup.tsx`), nothing else. */
export const GrowthContext = createContext<() => Growth>(() => NO_GROWTH);
const NO_GROWTH: Growth = { width: 0, height: 0 };

/** The scrollbar xterm's fit keeps room for, in px. */
const SCROLLBAR = 14;

let context: CanvasRenderingContext2D | null | undefined;

/**
 * A terminal's cell in px, measured as xterm measures its own. As wide as the glyph, which xterm's DOM renderer draws:
 * WebGL rounds it down to a whole device pixel, so a side with room for a line here has it whichever draws it.
 */
function terminalCell(element: Element): ScreenRoom['cell'] | undefined {
  context ??= document.createElement('canvas').getContext('2d');
  if (context === null) return undefined;
  context.font = `${Math.round(chosenFontSize() ?? tokenNumber('--font-size-md', element))}px ${token('--font-mono', element)}`;
  const { width, fontBoundingBoxAscent, fontBoundingBoxDescent } = context.measureText('W');
  const ratio = window.devicePixelRatio;
  return { width, height: Math.ceil((fontBoundingBoxAscent + fontBoundingBoxDescent) * ratio) / ratio };
}

/**
 * The room in `screen`, an agent's sides or, while a view covers them, that view, once it has grown by `growth`; undefined
 * while neither is drawn. Its layout size: the board's zoom changes nothing.
 */
export function screenRoom(screen: HTMLElement | null | undefined, growth: Growth = NO_GROWTH): ScreenRoom | undefined {
  const boxes = [screen?.querySelector<HTMLElement>(':scope > .session-panes'), screen?.parentElement?.querySelector<HTMLElement>(':scope > .session-window-covering')];
  const box = boxes.find((each) => each != null && each.offsetWidth > 0 && each.offsetHeight > 0);
  const cell = box == null ? undefined : terminalCell(box);
  if (box == null || cell === undefined) return undefined;
  return {
    width: box.offsetWidth + growth.width,
    height: box.offsetHeight + growth.height,
    cell,
    inset: { width: 2 * tokenNumber('--space-3', box) + SCROLLBAR, height: tokenNumber('--control-section', box) + 2 * tokenNumber('--space-2', box) },
  };
}
