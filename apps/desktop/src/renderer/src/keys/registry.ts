// The key registry: every key the app answers to, in one list. The handlers match presses against it, and the cheat
// sheet, the tooltips and the menu hints write keys from it, so a key and what it says it is can't drift apart.
//
// Each entry is marked `today` (in the app before the registry), `new` (added since) or `fix` (an existing key changed
// to correct a bug). A `new` entry is inactive while the "Extended keyboard shortcuts" setting is off, so the app then
// behaves as it did before; `fix` entries stay, since they correct bugs.
// A later key is one more entry here.
import type { SizeChange } from '../../../shared/interface-size';
import { ROTATION_SNAP } from '../board/items/rotation';
import { extendedShortcuts } from './extended-shortcuts';
import { sizePress } from './size-press';

/** Whether this is macOS. */
export const isMac = navigator.platform.startsWith('Mac');
/** The same, where a parameter called `isMac` hides it. */
const mac = isMac;

/**
 * Where a key works: on the board, on the one tile selected, in a session window, anywhere with a terminal included, or
 * in the dialog, menu or popover with the focus.
 */
export type KeyScope = 'board' | 'tile' | 'window' | 'terminal-safe' | 'dialog';

/** Whether the key was in the app before the registry, is new, or fixes one that was. */
export type KeyStatus = 'today' | 'new' | 'fix';

/**
 * How a chord's modifiers are pressed. `command`: ⌘ on macOS, Ctrl elsewhere (the board's). `window`: ⌘ on macOS,
 * Ctrl+Shift elsewhere, where Ctrl and its keys are a terminal's (a session window's). `pane`: ⌘⌥, or Ctrl+Shift+Alt.
 * `move`: ⌃⌘, or Shift+Alt. `control`: Ctrl on every platform, ⌃ on macOS, as a browser's ⌃Tab. Without one, no modifier
 * but Shift.
 */
export type Modifier = 'command' | 'window' | 'pane' | 'move' | 'control';

export interface Chord {
  mod?: Modifier;
  /** Shift held too (`false`, the default, is Shift up); `'any'` matches either, for a key some layouts type with Shift. */
  shift?: boolean | 'any';
  /** `KeyboardEvent.key` (a letter in either case), for the keys matched by what they type: `n`, `\`, `Enter`, `F2`. */
  key?: string;
  /** `KeyboardEvent.code`, for the keys matched where they are: a window chord, whose key Shift would change. */
  code?: string;
  /** How it is written, when not `key` itself: `↵`, `Esc`, or a range no one press is (`1–9`, `←↑→↓`). */
  text?: string;
}

/** A heading on the cheat sheet. */
export type SectionId = 'tile' | 'move' | 'make' | 'edit' | 'window' | 'dialog';

export interface KeyBinding {
  /** `<section>.<action>`, never renamed: handlers, tests and later a remapping name it. */
  id: string;
  /** What it does, as the cheat sheet and Settings › General › Keyboard list it. */
  label: string;
  section: SectionId;
  scope: KeyScope;
  status: KeyStatus;
  /** Its default chords: any of them does it. None: picked from a menu only, so the cheat sheet leaves it out. */
  keys: readonly Chord[];
  /** Its default chords off macOS, where they are more than the modifier rule changes. */
  otherKeys?: readonly Chord[];
}

// Bare keys on the board: what they type, Shift or not, as the board's single keys have always taken.
const bare = (key: string, text = key.toUpperCase()): Chord => ({ key, text, shift: 'any' });

export const KEYS = [
  // The tile selected on the board.
  { id: 'tile.open', label: 'Open it, or type in a shape', section: 'tile', scope: 'tile', status: 'today', keys: [{ key: 'Enter', text: '↵' }] },
  { id: 'tile.full', label: 'Open it in full', section: 'tile', scope: 'tile', status: 'new', keys: [{ mod: 'command', key: 'Enter', text: '↵' }] },
  { id: 'tile.rename', label: 'Rename (or click its name, then pause)', section: 'tile', scope: 'tile', status: 'today', keys: [{ key: 'F2', shift: 'any' }] },
  { id: 'tile.delete', label: 'Delete or close (asks first if anything would be lost)', section: 'tile', scope: 'tile', status: 'today', keys: [{ text: '⌫' }] },
  // A simulator's screen with the keyboard: taps and typing go to the phone, and these keys are the tile's.
  { id: 'tile.phoneHome', label: 'Simulator, its screen clicked: press Home', section: 'tile', scope: 'tile', status: 'new', keys: [{ mod: 'command', shift: true, key: 'h', text: 'H' }] },
  { id: 'tile.phoneRotate', label: 'Simulator, its screen clicked: rotate the phone', section: 'tile', scope: 'tile', status: 'new', keys: [{ mod: 'command', key: 'ArrowRight', text: '→' }] },
  { id: 'tile.phoneScreenshot', label: 'Simulator, its screen clicked: save a screenshot', section: 'tile', scope: 'tile', status: 'new', keys: [{ mod: 'command', key: 's', text: 'S' }] },
  { id: 'tile.phoneLetGo', label: 'Simulator, its screen clicked: give the keyboard back to the board', section: 'tile', scope: 'tile', status: 'new', keys: [{ key: 'Escape', text: 'esc' }] },

  // Getting round the board, and the keys that work anywhere.
  { id: 'move.spotlight', label: 'Jump to a session, zone or setting', section: 'move', scope: 'terminal-safe', status: 'today', keys: [{ mod: 'window', code: 'KeyK', text: 'K' }] },
  { id: 'move.boardMenu', label: 'Board menu', section: 'move', scope: 'board', status: 'today', keys: [{ mod: 'command', key: '\\' }] },
  { id: 'move.allBoards', label: 'All boards', section: 'move', scope: 'board', status: 'new', keys: [{ mod: 'command', shift: true, key: 'b', text: 'B' }] },
  // The board's own ⌘1–9: in a session window, a pop-up or an expanded tile the focus is in, they pick its tabs first.
  { id: 'move.board', label: 'Board 1–9, in your order', section: 'move', scope: 'board', status: 'new', keys: [{ mod: 'command', text: '1–9' }] },
  { id: 'move.select', label: 'Select and move', section: 'move', scope: 'board', status: 'today', keys: [bare('v')] },
  { id: 'move.box', label: 'Box select', section: 'move', scope: 'board', status: 'today', keys: [bare('b')] },
  { id: 'move.hand', label: 'Pan the board', section: 'move', scope: 'board', status: 'today', keys: [bare('h')] },
  { id: 'move.connections', label: 'Cycle which connections are drawn', section: 'move', scope: 'board', status: 'today', keys: [{ key: 'e', text: 'E', shift: true }] },
  { id: 'move.cheatSheet', label: 'Keyboard shortcuts', section: 'move', scope: 'board', status: 'new', keys: [{ key: '?', shift: 'any' }] },
  { id: 'move.master', label: 'Open the Captain, its message box focused; in it, shut it', section: 'move', scope: 'terminal-safe', status: 'new', keys: [{ mod: 'window', shift: true, code: 'KeyM', text: 'M' }], otherKeys: [{ mod: 'window', code: 'KeyM', text: 'M' }] },
  { id: 'move.cheatSheetAnywhere', label: 'Keyboard shortcuts, from anywhere', section: 'move', scope: 'terminal-safe', status: 'new', keys: [{ mod: 'window', code: 'Slash', text: '/' }] },
  { id: 'move.hideControls', label: 'Hide everything but the board, and bring it back', section: 'move', scope: 'terminal-safe', status: 'new', keys: [{ mod: 'window', code: 'Period', text: '.' }] },
  { id: 'move.parkThought', label: 'Park a thought: a line at the back of your queue, from anywhere', section: 'move', scope: 'terminal-safe', status: 'new', keys: [{ mod: 'window', shift: true, code: 'KeyP', text: 'P' }], otherKeys: [{ mod: 'window', code: 'KeyP', text: 'P' }] },
  // Matched in interface-size-keys.ts. In a terminal the same keys are its text size's, below; Ctrl+Shift off macOS, as there.
  { id: 'move.interfaceSize', label: 'Interface size: larger, smaller or back to 100%, anywhere but in a terminal', section: 'move', scope: 'window', status: 'new', keys: [{ mod: 'window', text: '+' }, { mod: 'window', text: '-' }, { mod: 'window', text: '0' }] },
  // The app menu's own, from any window, as the Overview's below.
  { id: 'move.settings', label: 'Open Settings, from any window', section: 'move', scope: 'terminal-safe', status: 'today', keys: [{ mod: 'command', key: ',' }] },
  // macOS only, off ⌘W, which closes a tab (as in Safari); in a window with no tabs to close, ⌘W closes it too. Off
  // macOS Ctrl+Shift+W closes a tab, and the window has no key.
  {
    id: 'move.closeWindow',
    label: 'Close the window; ⌘W too, in one with no tabs',
    section: 'move',
    scope: 'terminal-safe',
    status: 'today',
    keys: [{ mod: 'command', shift: true, key: 'w', text: 'W' }, { mod: 'command', key: 'w', text: 'W' }],
    otherKeys: [],
  },

  // Putting things on the board.
  { id: 'make.agent', label: 'Agent: then click', section: 'make', scope: 'board', status: 'today', keys: [bare('a')] },
  { id: 'make.shell', label: 'Shell: then click', section: 'make', scope: 'board', status: 'today', keys: [bare('`')] },
  { id: 'make.moveTile', label: 'Agent or Shell in hand: move it (⇧ to the next zone)', section: 'make', scope: 'board', status: 'new', keys: [{ text: '←↑→↓' }] },
  { id: 'make.putDown', label: 'Agent or Shell in hand: put it down', section: 'make', scope: 'board', status: 'new', keys: [{ key: 'Enter', text: '↵' }] },
  { id: 'make.note', label: 'Sticky note at the pointer', section: 'make', scope: 'board', status: 'today', keys: [bare('n')] },
  { id: 'make.steps', label: 'Steps card at the pointer: questions and to-dos, in order', section: 'make', scope: 'board', status: 'today', keys: [bare('k')] },
  { id: 'make.queue', label: 'Queue at the pointer: jobs for agents to take', section: 'make', scope: 'board', status: 'today', keys: [bare('q')] },
  { id: 'make.simulator', label: 'Simulator: the booted one, or the first device', section: 'make', scope: 'board', status: 'today', keys: [bare('i')] },
  { id: 'make.text', label: 'Text: then click', section: 'make', scope: 'board', status: 'today', keys: [bare('t')] },
  { id: 'make.shape', label: 'Shape: then drag', section: 'make', scope: 'board', status: 'today', keys: [bare('s')] },
  { id: 'make.insert', label: 'Find a shape by name', section: 'make', scope: 'board', status: 'today', keys: [bare('/')] },
  { id: 'make.zone', label: 'Zone: drag out where it goes', section: 'make', scope: 'board', status: 'today', keys: [bare('z')] },
  { id: 'make.whiteboard', label: 'Whiteboard: then click, or drag out its size', section: 'make', scope: 'board', status: 'new', keys: [bare('w')] },
  { id: 'make.askClaude', label: 'Ask Claude about what is selected', section: 'make', scope: 'board', status: 'today', keys: [{ mod: 'command', shift: true, key: 'a', text: 'A' }] },

  // Changing what is selected.
  { id: 'edit.escape', label: 'Cancel the armed tool or Connect to…, or collapse the tile in front', section: 'edit', scope: 'board', status: 'today', keys: [{ key: 'Escape', text: 'esc', shift: 'any' }] },
  { id: 'edit.undo', label: 'Undo', section: 'edit', scope: 'board', status: 'today', keys: [{ mod: 'command', key: 'z', text: 'Z' }] },
  { id: 'edit.redo', label: 'Redo', section: 'edit', scope: 'board', status: 'today', keys: [{ mod: 'command', shift: true, key: 'z', text: 'Z' }, { mod: 'command', key: 'y', text: 'Y' }] },
  { id: 'edit.selectAll', label: 'Select all', section: 'edit', scope: 'board', status: 'today', keys: [{ mod: 'command', key: 'a', text: 'A' }] },
  { id: 'edit.duplicate', label: 'Duplicate', section: 'edit', scope: 'board', status: 'today', keys: [{ mod: 'command', key: 'd', text: 'D' }] },
  { id: 'edit.copy', label: 'Copy', section: 'edit', scope: 'board', status: 'today', keys: [{ mod: 'command', text: 'C' }] },
  { id: 'edit.cut', label: 'Cut', section: 'edit', scope: 'board', status: 'today', keys: [{ mod: 'command', text: 'X' }] },
  { id: 'edit.paste', label: 'Paste', section: 'edit', scope: 'board', status: 'today', keys: [{ mod: 'command', text: 'V' }] },
  { id: 'edit.front', label: 'Bring to front', section: 'edit', scope: 'board', status: 'today', keys: [{ key: ']' }] },
  { id: 'edit.back', label: 'Send to back', section: 'edit', scope: 'board', status: 'today', keys: [{ key: '[' }] },
  // No keys: ⌘[ and ⌘] belong to the window or whiteboard open, and never restack what is selected behind it.
  { id: 'edit.forward', label: 'Bring forward', section: 'edit', scope: 'board', status: 'today', keys: [] },
  { id: 'edit.backward', label: 'Send backward', section: 'edit', scope: 'board', status: 'today', keys: [] },
  { id: 'edit.nudge', label: 'Nudge 1px (⇧ 10px)', section: 'edit', scope: 'board', status: 'today', keys: [{ text: '←↑→↓' }] },
  { id: 'edit.swapDirection', label: 'Swap the direction of the arrow selected', section: 'edit', scope: 'board', status: 'new', keys: [{ key: 's', text: 'S', shift: true }] },
  { id: 'edit.resetRotation', label: 'Reset the rotation of what is selected', section: 'edit', scope: 'board', status: 'today', keys: [{ key: 'r', text: 'R', shift: true }] },
  { id: 'edit.snapTurn', label: `Hold while turning: ${ROTATION_SNAP}° steps`, section: 'edit', scope: 'board', status: 'today', keys: [{ text: '⇧' }] },
  { id: 'edit.handOffDrag', label: 'Hold while drawing an edge between agents: a hand-off', section: 'edit', scope: 'board', status: 'today', keys: [{ text: '⌥' }] },
  { id: 'edit.cleanUpZone', label: 'Tidy the zone under the pointer', section: 'edit', scope: 'board', status: 'new', keys: [{ mod: 'pane', code: 'KeyK', text: 'K' }] },
  { id: 'edit.arrangeBoard', label: 'Tidy the board', section: 'edit', scope: 'board', status: 'new', keys: [{ key: 'l', text: 'L', shift: true }] },
  { id: 'edit.delete', label: 'Delete (asks first for a zone, or if anything would be lost)', section: 'edit', scope: 'board', status: 'today', keys: [{ text: '⌫' }] },

  // A session window or an expanded tile: chords, so typing never fires one.
  { id: 'window.previous', label: 'Previous session in the group', section: 'window', scope: 'terminal-safe', status: 'today', keys: [{ mod: 'window', code: 'BracketLeft', text: '[' }] },
  { id: 'window.next', label: 'Next session in the group', section: 'window', scope: 'terminal-safe', status: 'today', keys: [{ mod: 'window', code: 'BracketRight', text: ']' }] },
  { id: 'window.tab', label: "Tab 1–9 of the focused pane, or of a pop-up's row", section: 'window', scope: 'terminal-safe', status: 'today', keys: [{ mod: 'window', text: '1–9' }] },
  { id: 'window.nextTab', label: "Next tab of a pop-up's row", section: 'window', scope: 'terminal-safe', status: 'new', keys: [{ mod: 'control', key: 'Tab' }] },
  { id: 'window.previousTab', label: "Previous tab of a pop-up's row", section: 'window', scope: 'terminal-safe', status: 'new', keys: [{ mod: 'control', shift: true, key: 'Tab' }] },
  { id: 'window.backTab', label: 'Back to the tab you came from, in a pop-up', section: 'window', scope: 'terminal-safe', status: 'new', keys: [{ mod: 'window', code: 'BracketLeft', text: '[' }] },
  { id: 'window.newTab', label: 'New shell tab', section: 'window', scope: 'terminal-safe', status: 'today', keys: [{ mod: 'window', code: 'KeyT', text: 'T' }] },
  // macOS only: off it Ctrl+Shift+T is New shell tab's, and a tab's menu has it with no key.
  { id: 'window.reopenTab', label: 'Reopen the last closed tab', section: 'window', scope: 'terminal-safe', status: 'today', keys: [{ mod: 'window', shift: true, code: 'KeyT', text: 'T' }], otherKeys: [] },
  { id: 'window.newWhiteboard', label: 'New whiteboard in the huddle', section: 'window', scope: 'terminal-safe', status: 'new', keys: [{ mod: 'pane', code: 'KeyW', text: 'W' }] },
  { id: 'window.previousSection', label: 'Previous section of the whiteboard', section: 'window', scope: 'terminal-safe', status: 'new', keys: [{ mod: 'window', code: 'BracketLeft', text: '[' }] },
  { id: 'window.nextSection', label: 'Next section of the whiteboard', section: 'window', scope: 'terminal-safe', status: 'new', keys: [{ mod: 'window', code: 'BracketRight', text: ']' }] },
  { id: 'window.closeTab', label: 'Close the tab', section: 'window', scope: 'terminal-safe', status: 'today', keys: [{ mod: 'window', code: 'KeyW', text: 'W' }] },
  { id: 'window.splitBeside', label: 'Split beside', section: 'window', scope: 'terminal-safe', status: 'today', keys: [{ mod: 'window', code: 'KeyD', text: 'D' }] },
  {
    id: 'window.splitBelow',
    label: 'Split below',
    section: 'window',
    scope: 'terminal-safe',
    status: 'today',
    keys: [{ mod: 'window', shift: true, code: 'KeyD', text: 'D' }],
    // Ctrl+Shift+D is already Split beside off macOS.
    otherKeys: [{ mod: 'pane', code: 'KeyD', text: 'D' }],
  },
  { id: 'window.paneFocus', label: 'Focus the pane that way', section: 'window', scope: 'terminal-safe', status: 'today', keys: [{ mod: 'pane', text: '←↑→↓' }] },
  // Both only in an agent's screen: a shell's window, and a page in it, keep them.
  { id: 'window.moveTab', label: 'Move the tab that way or split, in an agent’s screen', section: 'window', scope: 'terminal-safe', status: 'today', keys: [{ mod: 'move', text: '←↑→↓' }] },
  { id: 'window.biggerSide', label: 'Make a side bigger, in an agent’s screen', section: 'window', scope: 'terminal-safe', status: 'today', keys: [{ mod: 'window', shift: true, key: 'Enter', text: '↵' }] },
  // Ctrl+Shift+I off macOS, as plain Ctrl+I is Tab in a terminal.
  { id: 'window.details', label: 'Show or hide the details', section: 'window', scope: 'window', status: 'fix', keys: [{ mod: 'window', code: 'KeyI', text: 'I' }] },
  { id: 'window.runGate', label: 'Run the gate', section: 'window', scope: 'terminal-safe', status: 'today', keys: [{ mod: 'window', shift: true, code: 'KeyG', text: 'G' }], otherKeys: [{ mod: 'window', code: 'KeyG', text: 'G' }] },
  {
    id: 'window.textSize',
    label: 'Terminal text size',
    section: 'window',
    scope: 'terminal-safe',
    status: 'fix',
    keys: [{ mod: 'command', text: '+' }, { mod: 'command', text: '-' }, { mod: 'command', text: '0' }],
    // Ctrl+Shift off macOS, as plain Ctrl+- is undo in Claude Code and readline.
    otherKeys: [{ mod: 'window', text: '+' }, { mod: 'window', text: '-' }, { mod: 'window', text: '0' }],
  },
  // The app menu's Window › Overview has it, so it works from any window, with the extended keys on or off.
  { id: 'window.overview', label: 'Open the Overview: every agent by project and what it waits on', section: 'window', scope: 'terminal-safe', status: 'today', keys: [{ mod: 'command', shift: true, key: 'o', text: 'O' }] },
  { id: 'window.newLine', label: 'New line to the agent, in its terminal or message box', section: 'window', scope: 'terminal-safe', status: 'today', keys: [{ shift: true, text: '↵' }] },
  { id: 'window.openLink', label: 'Open a link in the terminal in a web tab', section: 'window', scope: 'window', status: 'today', keys: [{ mod: 'command', text: 'click' }] },
  { id: 'window.openLinkBrowser', label: 'Open an https link in the terminal in the browser', section: 'window', scope: 'window', status: 'today', keys: [{ mod: 'command', shift: true, text: 'click' }] },
  { id: 'window.openClaudeLink', label: 'Open a claude.ai link in the terminal in the browser', section: 'window', scope: 'window', status: 'today', keys: [{ text: 'click' }] },
  { id: 'window.send', label: 'Send the message box to the agent', section: 'window', scope: 'window', status: 'today', keys: [{ text: '↵' }] },
  { id: 'window.saveDoc', label: 'Save the document you are editing, and tell its agent', section: 'window', scope: 'window', status: 'new', keys: [{ mod: 'command', key: 's', text: 'S' }] },
  { id: 'window.find', label: 'Find in the document or web page you are reading', section: 'window', scope: 'window', status: 'new', keys: [{ mod: 'window', code: 'KeyF', text: 'F' }] },
  { id: 'window.readingRail', label: 'Show or hide the contents rail of the document you are reading', section: 'window', scope: 'window', status: 'new', keys: [{ mod: 'command', key: '\\' }] },
  { id: 'window.leaveDocEdit', label: 'Leave Edit in a document, dropping what is unsaved', section: 'window', scope: 'window', status: 'new', keys: [{ key: 'Escape', text: 'esc' }] },
  // The way out of a terminal, which owns every other key, Esc included: to the header, then Esc as anywhere else.
  { id: 'window.jumpOut', label: 'Leave the terminal for the header of its window or expanded tile', section: 'window', scope: 'terminal-safe', status: 'new', keys: [{ mod: 'window', code: 'KeyJ', text: 'J' }] },
  {
    id: 'window.regions',
    label: 'Next or previous region: terminal, tabs, details, message box, header, board',
    section: 'window',
    scope: 'terminal-safe',
    status: 'new',
    keys: [{ key: 'F6' }, { key: 'F6', shift: true }],
  },
  { id: 'window.backIn', label: 'Back into the terminal, from the header', section: 'window', scope: 'window', status: 'new', keys: [{ key: 'Enter', text: '↵' }] },
  { id: 'window.escape', label: 'Collapse the expanded tile or minimise the window, from its header: the focus goes to its tile', section: 'window', scope: 'window', status: 'new', keys: [{ key: 'Escape', text: 'esc' }] },
  { id: 'window.leave', label: 'Back to its tile, from anywhere in an expanded tile, a pop-up or a window, its terminal too', section: 'window', scope: 'terminal-safe', status: 'new', keys: [{ mod: 'window', key: 'Escape', text: 'esc' }] },

  // The dialog, menu or popover with the focus: its own keys, matched where it is drawn.
  { id: 'dialog.move', label: 'Move between the rows; in the inbox, from the focused row across its sections', section: 'dialog', scope: 'dialog', status: 'today', keys: [{ text: '↑' }, { text: '↓' }] },
  { id: 'dialog.column', label: 'Move between the columns, in the switcher', section: 'dialog', scope: 'dialog', status: 'today', keys: [{ text: '←' }, { text: '→' }] },
  { id: 'dialog.pick', label: 'Pick the row, or confirm; in the switcher, stay where you are: on the board, go to the session’s tile; in a chat or terminal, switch to the session; in the inbox, open the focused row', section: 'dialog', scope: 'dialog', status: 'today', keys: [{ text: '↵' }] },
  { id: 'dialog.close', label: 'Close, the focus back where it was', section: 'dialog', scope: 'dialog', status: 'today', keys: [{ text: 'esc' }] },
  { id: 'dialog.submit', label: 'Start it, in New agent', section: 'dialog', scope: 'dialog', status: 'today', keys: [{ mod: 'command', text: '↵' }] },
  { id: 'dialog.otherSide', label: 'Go to the other side, from the switcher: on the board, open the session’s chat or terminal; in a chat or terminal, go to its tile on the board', section: 'dialog', scope: 'dialog', status: 'today', keys: [{ shift: true, text: '↵' }] },
  { id: 'dialog.besideFromSwitcher', label: 'Open the row beside what is open, from the switcher; a session picked on the board opens on its own', section: 'dialog', scope: 'dialog', status: 'today', keys: [{ mod: 'command', text: '↵' }] },
  { id: 'dialog.openBeside', label: 'Open the row beside what is open, from the + menu', section: 'dialog', scope: 'dialog', status: 'today', keys: [{ shift: true, text: '↵' }] },
  { id: 'dialog.handOff', label: 'Make the new edge a hand-off, in its chooser', section: 'dialog', scope: 'dialog', status: 'today', keys: [{ text: 'H' }] },
  { id: 'dialog.answer', label: 'Answer an ask with option 1–9, in the inbox or on its focused row', section: 'dialog', scope: 'dialog', status: 'today', keys: [{ text: '1–9' }] },
  { id: 'dialog.dismiss', label: 'Dismiss the request on the focused row, or skip its question, in the inbox; in triage, the card\'s', section: 'dialog', scope: 'dialog', status: 'today', keys: [{ key: 'd', text: 'D' }] },
  { id: 'dialog.triage', label: 'Triage the inbox one card at a time, or resume the triage left', section: 'dialog', scope: 'dialog', status: 'today', keys: [{ key: 't', text: 'T' }] },
  { id: 'dialog.triageAnswer', label: 'Give the card\'s answer 1, 2 or 3, in triage; ↵ gives its main answer', section: 'dialog', scope: 'dialog', status: 'today', keys: [{ key: '1' }, { key: '2' }, { key: '3' }, { key: 'Enter', text: '↵' }] },
  { id: 'dialog.triageLater', label: 'Later: the card to the end of its section, in triage', section: 'dialog', scope: 'dialog', status: 'today', keys: [{ key: 'l', text: 'L' }] },
  { id: 'dialog.triageSkip', label: 'Skip the card, which stays in Needs you, in triage', section: 'dialog', scope: 'dialog', status: 'today', keys: [{ key: 's', text: 'S' }] },
  { id: 'dialog.triageOpen', label: 'Open the card\'s agent, in triage', section: 'dialog', scope: 'dialog', status: 'today', keys: [{ key: 'o', text: 'O' }] },
  { id: 'dialog.triageLeave', label: 'Leave triage, keeping its place to resume', section: 'dialog', scope: 'dialog', status: 'today', keys: [{ key: 'Escape', text: 'esc' }] },
] as const satisfies readonly KeyBinding[];

export type KeyId = (typeof KEYS)[number]['id'];

/** The bindings with a key to write: not those picked from a menu only. */
export type KeyedId = Exclude<(typeof KEYS)[number], { keys: readonly [] }>['id'];

/** The keys the app menu's own items hold, in every window: main runs them, never a window's handler. */
export const APP_MENU_KEYS = ['move.settings', 'move.closeWindow', 'window.overview'] as const satisfies readonly KeyId[];

const BY_ID = new Map<string, KeyBinding>(KEYS.map((binding) => [binding.id, binding]));

/** The registry's entry for `id`. */
export function binding(id: KeyId): KeyBinding {
  return BY_ID.get(id)!;
}

/**
 * Whether a binding is in use: always, unless it is `new` and the "Extended keyboard shortcuts" setting is off.
 */
export function isActive(entry: KeyBinding, extended = extendedShortcuts()): boolean {
  return entry.status !== 'new' || extended;
}

/** A binding's default chords on this platform. */
export function chordsOf(entry: KeyBinding, isMac = mac): readonly Chord[] {
  return (!isMac && entry.otherKeys) || entry.keys;
}

/** A chord as the platform writes it: `⌘⇧A` and `Ctrl+Shift+A`, `⌘⌥←` and `Ctrl+Shift+Alt+←`, `⇧E`. */
export function chordText(chord: Chord, isMac = mac): string {
  const key = chord.text ?? chord.key ?? '';
  const shifted = chord.shift === true;
  switch (chord.mod) {
    case 'command':
      return isMac ? `⌘${shifted ? '⇧' : ''}${key}` : `Ctrl+${shifted ? 'Shift+' : ''}${key}`;
    case 'window':
      // Off macOS the chord is Ctrl+Shift already.
      return isMac ? `⌘${shifted ? '⇧' : ''}${key}` : `Ctrl+Shift+${key}`;
    case 'pane':
      return isMac ? `⌘⌥${key}` : `Ctrl+Shift+Alt+${key}`;
    case 'move':
      return isMac ? `⌃⌘${key}` : `Shift+Alt+${key}`;
    case 'control':
      return isMac ? `⌃${shifted ? '⇧' : ''}${key}` : `Ctrl+${shifted ? 'Shift+' : ''}${key}`;
    case undefined:
      return `${shifted ? '⇧' : ''}${key}`;
  }
}

/** A binding's keys as the platform writes them, one per chord: `['⌘⇧Z', '⌘Y']`. */
export function keysText(id: KeyId, isMac = mac): string[] {
  return chordsOf(binding(id), isMac).map((chord) => chordText(chord, isMac));
}

/** A binding's first key as the platform writes it, for a tooltip or a menu row: `⌘D`, or `Ctrl+D`. */
export function keyText(id: KeyedId, isMac = mac): string {
  return keysText(id, isMac)[0]!;
}

/** A key press: its `key` where a chord goes by what it types, its `code` where it goes by the key's place. */
export type KeyPress = Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'> & { key?: string; code?: string };

/** Whether `event` is `chord`. A chord written only (a range, a held key) is never pressed. */
export function chordPressed(chord: Chord, event: KeyPress, isMac = mac): boolean {
  if (chord.code !== undefined ? event.code !== chord.code : chord.key === undefined || event.key?.toLowerCase() !== chord.key.toLowerCase()) return false;
  const command = isMac ? event.metaKey : event.ctrlKey;
  const shift = chord.shift ?? false;
  switch (chord.mod) {
    case undefined:
      return !command && !event.altKey && (shift === 'any' || event.shiftKey === shift);
    case 'command':
      return command && !event.altKey && (shift === 'any' || event.shiftKey === shift);
    case 'window':
      // Off macOS Shift is the chord's own, so a shifted window chord is the same press as its plain one.
      if (event.altKey) return false;
      if (isMac) return event.metaKey && !event.ctrlKey && (shift === 'any' || event.shiftKey === shift);
      return event.ctrlKey && event.shiftKey && !event.metaKey;
    case 'pane':
      return event.altKey && (isMac ? event.metaKey && !event.ctrlKey && !event.shiftKey : event.ctrlKey && event.shiftKey && !event.metaKey);
    case 'move':
      return isMac ? event.metaKey && event.ctrlKey && !event.altKey && !event.shiftKey : event.shiftKey && event.altKey && !event.ctrlKey && !event.metaKey;
    case 'control':
      return event.ctrlKey && !event.metaKey && !event.altKey && (shift === 'any' || event.shiftKey === shift);
  }
}

export interface PressOptions {
  isMac?: boolean;
  /** The "Extended keyboard shortcuts" setting, read from its store unless given. */
  extended?: boolean;
}

/**
 * What `event` does to the interface size, if it is one of its keys and they are on. Where the focus is, is the caller's
 * to check. On macOS these go by what is typed and most others by the key's place, which can be one key: ⌘- is where ⌘/
 * is on a German keyboard, and where ⌘6 is on a French one. It is the size key then, as its keycap says, and nothing else.
 */
export function interfaceSizePress(event: KeyPress, { isMac = mac, extended }: PressOptions = {}): SizeChange | undefined {
  return isActive(binding('move.interfaceSize'), extended) ? sizePress(event, isMac) : undefined;
}

/**
 * Whether `event` presses the binding `id` on this platform: one of its chords, and the binding active. Handlers keep
 * their own guards (typing, an overlay, what has the focus); this is only which key it is.
 * A size key is no other binding's.
 */
export function pressed(id: KeyId, event: KeyPress, { isMac = mac, extended }: PressOptions = {}): boolean {
  const entry = binding(id);
  if (interfaceSizePress(event, { isMac, extended }) !== undefined) return false;
  return isActive(entry, extended) && chordsOf(entry, isMac).some((chord) => chordPressed(chord, event, isMac));
}

/**
 * The digit, 1 to 9, `event` presses with `mod` held: the nth board (`command`) or tab (`window`). By the key's place,
 * as a French keyboard types a digit with Shift. A size key is no digit.
 */
export function digitPressed(mod: 'command' | 'window', event: KeyPress, { isMac = mac, extended }: PressOptions = {}): number | undefined {
  if (interfaceSizePress(event, { isMac, extended }) !== undefined) return undefined;
  return [1, 2, 3, 4, 5, 6, 7, 8, 9].find((digit) => chordPressed({ mod, code: `Digit${digit}` }, event, isMac));
}
