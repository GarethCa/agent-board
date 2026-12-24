// The picture that follows the pointer while a simulator's tab is dragged onto the board: the tile it becomes, tilted,
// over a line that says what letting go does.

/** Room round the tilted tile, in px, so its corners and ring aren't cut off the picture. */
const MARGIN = 16;

const element = (tag: string, className: string, ...inside: (Node | string)[]): HTMLElement => {
  const made = document.createElement(tag);
  made.className = className;
  made.append(...inside);
  return made;
};

/** The phone as the pop-up draws it now, copied, so the drag opens no stream of its own; undefined while none is drawn. */
function phonePicture(udid: string): HTMLCanvasElement | undefined {
  const screen = document.querySelector<HTMLImageElement>(`[data-simulator="${CSS.escape(udid)}"] .simulator-screen`);
  if (screen === null || screen.naturalWidth === 0) return undefined;
  const canvas = document.createElement('canvas');
  canvas.width = screen.naturalWidth;
  canvas.height = screen.naturalHeight;
  canvas.getContext('2d')?.drawImage(screen, 0, 0);
  return canvas;
}

/** The drag's picture for the simulator `udid`, called `name`, its icon and dot copied from its `tab`; the caller puts it on the page. */
export function simulatorGhost(udid: string, name: string, tab: Element): { ghost: HTMLElement; grip: { x: number; y: number } } {
  const copy = (selector: string) => {
    const found = tab.querySelector(selector);
    return found === null ? [] : [found.cloneNode(true)];
  };
  const head = element('span', 'simulator-ghost-head', ...copy('.session-tab-icon svg'), element('b', '', name), ...copy('.session-tab-live'));
  const well = element('span', 'simulator-ghost-well', phonePicture(udid) ?? copy('.session-tab-icon svg')[0] ?? '');
  const ghost = element('div', 'simulator-ghost', element('div', 'simulator-ghost-tile', head, well), element('span', 'simulator-ghost-hint', 'Let go on the board to put it beside its huddle'));
  // Held by its head, as a tile is.
  return { ghost, grip: { x: MARGIN + 24, y: MARGIN + 16 } };
}
