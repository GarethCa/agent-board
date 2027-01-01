// The board's keys: which single keys are shortcuts, and where on the page a key or click belongs to something else.
import type { PointerMode } from '../chrome/toolbar-parts';
import { centreOf, type Point, type Rect } from '../geometry';
import { binding, isActive, pressed, type KeyId } from '../keys/registry';
import type { ArmedTool } from './ToolOverlay';
import { isTyping } from '../keys/typing';
import { inOverlay, OVERLAYS } from '../keys';

/** Where ⌫ belongs to what is shown, not to the selected tile: an expanded tile or a session window. */
export const SESSION_SURFACES = '.expanded-tile, [data-testid="session-window"]';
/**
 * Where the app's own keys (⌘K, ⌘/, ⌘⇧P) reach though it is a dialog: every view an agent is open in, the pop-up
 * too. Not where ⌫, a dropped tab or the board's blur go (`SESSION_SURFACES`), which leave the pop-up out.
 */
const APP_KEY_SURFACES = `${SESSION_SURFACES}, [data-testid="agent-popup"]`;

/** Whether a key of the app's own, pressed with the focus on `active`, is the app's: off any dialog or menu, or in a view an agent is open in. */
export function appKeysReach(active: Pick<Element, 'closest'> | null | undefined): boolean {
  return active?.closest(OVERLAYS) == null || active.closest(APP_KEY_SURFACES) != null;
}

/** Open over the board, these take ⌫ for themselves: a dialog, or a session window. */
const KEY_BLOCKERS = '[role="dialog"], [role="alertdialog"], [data-testid="session-window"]';

/**
 * Whether ⌫, an arrow or a paste is not for what is selected on the board: a dialog or a session window is open over
 * it, wherever the focus is, or the focus is in a menu.
 */
export function boardKeysBlocked(): boolean {
  return inOverlay() || document.querySelector(KEY_BLOCKERS) !== null;
}

/** Whether the Agent or Shell tool's tile takes the arrows and ↵ (`ToolOverlay`): it is armed, and those keys are on. */
export const carryingTile = (keysOn = isActive(binding('make.moveTile'))): boolean => keysOn && document.querySelector('.board-tool[data-places]') !== null;

/**
 * Takes the focus off a control on an island as a key arms a tool: a click left it there, and its own ↵ and arrows
 * would come before the tile's. Tab goes on from where it was.
 */
export function leaveIslands(active: Element | null = document.activeElement): void {
  if (active instanceof HTMLElement && active.closest('.ui-island') !== null) active.blur();
}

/** What a click on a node presses rather than the node itself: its buttons, fields and links, and what takes input. */
export const CONTROLS = 'button, a, input, textarea, select, [role="menuitem"], .nodrag, .editable-name';

/**
 * Whether Esc, with nothing nearer to undo, collapses the expanded tile in front: with the focus on nothing, or on the
 * board, but not on the tile ⌘K flew to and gave the focus (`picked`), away from the expanded one, which would close
 * out of sight.
 */
export function escapeCollapsesFront(active: Element | null, picked: Element | undefined): boolean {
  if (active === null || active.tagName === 'BODY') return true;
  return active !== picked && active.closest('.react-flow') !== null;
}

/** What each of the board's single keys asks of it, by its registry entry. */
const SHORTCUTS: readonly (readonly [KeyId, BoardShortcut])[] = [
  ['edit.escape', { kind: 'escape' }],
  ['make.insert', { kind: 'insert' }],
  ['move.connections', { kind: 'connections' }],
  ['make.note', { kind: 'note' }],
  ['make.steps', { kind: 'steps' }],
  ['make.queue', { kind: 'queue' }],
  ['make.simulator', { kind: 'simulator' }],
  ['make.text', { kind: 'tool', tool: 'text' }],
  ['make.shape', { kind: 'tool', tool: 'shape' }],
  ['make.whiteboard', { kind: 'tool', tool: 'whiteboard' }],
  ['make.zone', { kind: 'tool', tool: 'zone' }],
  ['make.agent', { kind: 'tool', tool: 'agent' }],
  ['make.shell', { kind: 'tool', tool: 'shell' }],
  ['move.select', { kind: 'mode', mode: 'select' }],
  ['move.box', { kind: 'mode', mode: 'box' }],
  ['move.hand', { kind: 'mode', mode: 'hand' }],
  ['move.cheatSheet', { kind: 'cheatSheet' }],
  ['edit.arrangeBoard', { kind: 'arrangeBoard' }],
];

/** What a single key asks of the board. */
export type BoardShortcut =
  | { kind: 'escape' }
  | { kind: 'note' }
  | { kind: 'steps' }
  | { kind: 'queue' }
  | { kind: 'simulator' }
  | { kind: 'tool'; tool: ArmedTool }
  | { kind: 'mode'; mode: PointerMode }
  | { kind: 'connections' }
  | { kind: 'insert' }
  | { kind: 'cheatSheet' }
  | { kind: 'arrangeBoard' };

/**
 * The shortcut a key press is, if any: N adds a note, K a steps card and Q a queue; I a simulator; T, S, W, Z, A and ` arm a tool; V selects, B box-selects and H pans;
 * ⇧E cycles which connections are drawn and ⇧C how a crew is shown; / opens the shape palette at the pointer; ? opens
 * the cheat sheet and ⇧L arranges the board (with the extended keys on); and Escape. Never with ⌘, Ctrl or ⌥ held, nor as the key repeats.
 */
export function boardShortcut(event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'repeat'>): BoardShortcut | undefined {
  if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return undefined;
  return SHORTCUTS.find(([id]) => pressed(id, event))?.[1];
}

/** The shortcut a key press on the board is: none while it types into a field, a note, a shape or a terminal. */
export function boardKey(event: Parameters<typeof boardShortcut>[0] & Pick<KeyboardEvent, 'target'>): BoardShortcut | undefined {
  return isTyping(event) ? undefined : boardShortcut(event);
}

/** Where on the screen the shape palette opens: at the pointer, or in the middle of the board when the pointer is off it. */
export const quickInsertAt = (pointer: Point | undefined, board: Rect): Point => pointer ?? centreOf(board);

