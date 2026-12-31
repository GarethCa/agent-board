import { describe, expect, it } from 'vitest';
import { cheatSheet, type SheetContext } from './cheat-sheet';
import { binding, chordPressed, isActive, keysText, keyText, KEYS, pressed, type KeyBinding } from './registry';

const press = (key: string, code: string, held: Partial<Record<'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey', boolean>> = {}) => ({
  key,
  code,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...held,
});

const MAC = { isMac: true, extended: true };
const OTHER = { isMac: false, extended: true };

/** Picked from the menus only: they have no key. */
const NO_KEY = ['edit.forward', 'edit.backward'];
/** On the sheet only with a card selected that answers to them. */
const CARD_KEYS = ['tile.full', 'tile.phoneHome', 'tile.phoneRotate', 'tile.phoneScreenshot', 'tile.phoneLetGo'];
const ON_THE_BOARD = (KEYS as readonly KeyBinding[]).filter((entry) => !NO_KEY.includes(entry.id) && !CARD_KEYS.includes(entry.id));

const ids = (sections: ReturnType<typeof cheatSheet>) => sections.flatMap((section) => section.rows.map((row) => row.id));

describe('the key registry', () => {
  it('has each id once, each in the form section.action, with a label and a key to write but for the two only the menus have', () => {
    const ids = KEYS.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const entry of KEYS as readonly KeyBinding[]) {
      expect(entry.id.startsWith(`${entry.section}.`), entry.id).toBe(true);
      expect(entry.label, entry.id).not.toBe('');
      expect(entry.keys.length === 0, entry.id).toBe(NO_KEY.includes(entry.id));
      for (const isMac of [true, false]) expect(keysText(entry.id as never, isMac).every((key) => key !== ''), entry.id).toBe(true);
    }
  });

  it('marks only the cheat sheet, boards, master, full screen, document editing, find, interface size, reading rail, arrow-swapping, zone clean-up, board-arranging, pop-up tab row, whiteboard, simulator and way-out keys new so far: the rest were in the app before it', () => {
    expect(KEYS.filter((entry) => entry.status === 'new').map((entry) => entry.id)).toEqual([
      'tile.full',
      'tile.phoneHome',
      'tile.phoneRotate',
      'tile.phoneScreenshot',
      'tile.phoneLetGo',
      'move.allBoards',
      'move.board',
      'move.cheatSheet',
      'move.master',
      'move.cheatSheetAnywhere',
      'move.hideControls',
      'move.parkThought',
      'move.interfaceSize',
      'make.whiteboard',
      'edit.swapDirection',
      'edit.cleanUpZone',
      'edit.arrangeBoard',
      'window.nextTab',
      'window.previousTab',
      'window.backTab',
      'window.newWhiteboard',
      'window.previousSection',
      'window.nextSection',
      'window.saveDoc',
      'window.find',
      'window.readingRail',
      'window.leaveDocEdit',
      'window.jumpOut',
      'window.regions',
      'window.backIn',
      'window.escape',
      'window.leave',
    ]);
  });

  it('parks a thought on ⌘⇧P, Ctrl+Shift+P elsewhere, never plain ⌘P or Ctrl+P', () => {
    const p = { key: 'p', code: 'KeyP', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
    expect(pressed('move.parkThought', { ...p, key: 'P', metaKey: true, shiftKey: true }, MAC)).toBe(true);
    expect(pressed('move.parkThought', { ...p, metaKey: true }, MAC)).toBe(false);
    expect(pressed('move.parkThought', { ...p, key: 'P', ctrlKey: true, shiftKey: true }, OTHER)).toBe(true);
    expect(pressed('move.parkThought', { ...p, ctrlKey: true }, OTHER)).toBe(false);
    expect([keyText('move.parkThought', true), keyText('move.parkThought', false)]).toEqual(['⌘⇧P', 'Ctrl+Shift+P']);
  });

  it('gives ⌘⇧P (Ctrl+Shift+P) to parking a thought alone', () => {
    const p = { key: 'P', code: 'KeyP', metaKey: false, ctrlKey: false, shiftKey: true, altKey: false };
    for (const [platform, held] of [[MAC, { metaKey: true }], [OTHER, { ctrlKey: true }]] as const) {
      const takers = KEYS.filter((entry) => pressed(entry.id as never, { ...p, ...held }, platform)).map((entry) => entry.id);
      expect(takers).toEqual(['move.parkThought']);
    }
  });

  it('takes ⌘J out of a terminal, Ctrl+Shift+J elsewhere, never plain Ctrl+J, which is a newline', () => {
    const j = { key: 'j', code: 'KeyJ', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
    expect(pressed('window.jumpOut', { ...j, metaKey: true }, MAC)).toBe(true);
    expect(pressed('window.jumpOut', { ...j, ctrlKey: true, shiftKey: true }, OTHER)).toBe(true);
    expect(pressed('window.jumpOut', { ...j, ctrlKey: true }, OTHER)).toBe(false);
    expect(keyText('window.jumpOut', false)).toBe('Ctrl+Shift+J');
  });

  it('takes F6 and ⇧F6 for the regions, and ⌘Esc (Ctrl+Shift+Esc) to leave a tile or window from its terminal', () => {
    const plain = { metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
    expect(pressed('window.regions', { ...plain, key: 'F6' }, MAC)).toBe(true);
    expect(pressed('window.regions', { ...plain, key: 'F6', shiftKey: true }, OTHER)).toBe(true);
    expect(pressed('window.leave', { ...plain, key: 'Escape', metaKey: true }, MAC)).toBe(true);
    expect(pressed('window.leave', { ...plain, key: 'Escape' }, MAC)).toBe(false);
    expect(pressed('window.escape', { ...plain, key: 'Escape', metaKey: true }, MAC)).toBe(false);
    expect(keysText('window.leave', true)).toEqual(['⌘esc']);
  });

  it('writes each key as the platform presses it', () => {
    expect([keyText('make.askClaude', true), keyText('make.askClaude', false)]).toEqual(['⌘⇧A', 'Ctrl+Shift+A']);
    expect([keyText('move.boardMenu', true), keyText('move.boardMenu', false)]).toEqual(['⌘\\', 'Ctrl+\\']);
    expect([keyText('move.spotlight', true), keyText('move.spotlight', false)]).toEqual(['⌘K', 'Ctrl+Shift+K']);
    expect([keyText('window.splitBelow', true), keyText('window.splitBelow', false)]).toEqual(['⌘⇧D', 'Ctrl+Shift+Alt+D']);
    expect([keyText('window.runGate', true), keyText('window.runGate', false)]).toEqual(['⌘⇧G', 'Ctrl+Shift+G']);
    expect([keyText('move.master', true), keyText('move.master', false)]).toEqual(['⌘⇧M', 'Ctrl+Shift+M']);
    expect([keyText('window.paneFocus', true), keyText('window.paneFocus', false)]).toEqual(['⌘⌥←↑→↓', 'Ctrl+Shift+Alt+←↑→↓']);
    expect([keyText('window.moveTab', true), keyText('window.moveTab', false)]).toEqual(['⌃⌘←↑→↓', 'Shift+Alt+←↑→↓']);
    expect([keyText('window.biggerSide', true), keyText('window.biggerSide', false)]).toEqual(['⌘⇧↵', 'Ctrl+Shift+↵']);
    expect(keysText('edit.redo', true)).toEqual(['⌘⇧Z', '⌘Y']);
    expect([keyText('make.note'), keyText('move.connections'), keyText('edit.resetRotation'), keyText('tile.open')]).toEqual(['N', '⇧E', '⇧R', '↵']);
  });
});

describe('pressing a key', () => {
  it('matches a board key by what it types, Shift or not, and never with a modifier', () => {
    expect(pressed('make.note', press('n', 'KeyN'), MAC)).toBe(true);
    expect(pressed('make.note', press('N', 'KeyN', { shiftKey: true }), MAC)).toBe(true);
    expect(pressed('make.note', press('n', 'KeyN', { metaKey: true }), MAC)).toBe(false);
    expect(pressed('make.note', press('n', 'KeyN', { altKey: true }), MAC)).toBe(false);
    expect(pressed('make.note', press('n', 'KeyN', { ctrlKey: true }), OTHER)).toBe(false);
    // ⇧E asks for Shift; plain E is nothing.
    expect(pressed('move.connections', press('E', 'KeyE', { shiftKey: true }), MAC)).toBe(true);
    expect(pressed('move.connections', press('e', 'KeyE'), MAC)).toBe(false);
  });

  it('takes the command key as ⌘ on macOS and Ctrl elsewhere, Shift told apart', () => {
    expect(pressed('make.askClaude', press('A', 'KeyA', { metaKey: true, shiftKey: true }), MAC)).toBe(true);
    expect(pressed('make.askClaude', press('a', 'KeyA', { metaKey: true }), MAC)).toBe(false);
    expect(pressed('edit.selectAll', press('a', 'KeyA', { metaKey: true }), MAC)).toBe(true);
  });

  it('takes a control chord as ⌃ on macOS and Ctrl elsewhere, never with ⌘ or plain', () => {
    expect(pressed('window.nextTab', press('Tab', 'Tab', { ctrlKey: true }), MAC)).toBe(true);
    expect(pressed('window.nextTab', press('Tab', 'Tab'), MAC)).toBe(false);
    expect(pressed('window.nextTab', press('Tab', 'Tab', { metaKey: true }), MAC)).toBe(false);
    expect(pressed('window.nextTab', press('Tab', 'Tab', { ctrlKey: true, shiftKey: true }), MAC)).toBe(false);
    expect(pressed('window.previousTab', press('Tab', 'Tab', { ctrlKey: true, shiftKey: true }), MAC)).toBe(true);
    expect(pressed('window.nextTab', press('Tab', 'Tab', { ctrlKey: true }), OTHER)).toBe(true);
    expect(keysText('window.nextTab', true)).toEqual(['⌃Tab']);
    expect(keysText('window.previousTab', false)).toEqual(['Ctrl+Shift+Tab']);
  });

  it('takes a window chord as ⌘ on macOS and Ctrl+Shift elsewhere, by where the key is', () => {
    expect(pressed('move.spotlight', press('k', 'KeyK', { metaKey: true }), MAC)).toBe(true);
    expect(pressed('move.spotlight', press('k', 'KeyK', { ctrlKey: true }), OTHER)).toBe(false);
    expect(pressed('move.spotlight', press('K', 'KeyK', { ctrlKey: true, shiftKey: true }), OTHER)).toBe(true);
    // Off macOS Ctrl+Shift+/ types ?, so the window chord goes by the key's place.
    expect(pressed('move.cheatSheetAnywhere', press('?', 'Slash', { ctrlKey: true, shiftKey: true }), OTHER)).toBe(true);
    expect(pressed('move.cheatSheetAnywhere', press('/', 'Slash', { metaKey: true }), MAC)).toBe(true);
    expect(pressed('window.runGate', press('G', 'KeyG', { metaKey: true, shiftKey: true }), MAC)).toBe(true);
    expect(pressed('window.runGate', press('g', 'KeyG', { metaKey: true }), MAC)).toBe(false);
    expect(pressed('window.splitBelow', press('D', 'KeyD', { ctrlKey: true, shiftKey: true }), OTHER)).toBe(false);
    expect(pressed('window.splitBelow', press('D', 'KeyD', { ctrlKey: true, shiftKey: true, altKey: true }), OTHER)).toBe(true);
    expect(pressed('window.splitBeside', press('D', 'KeyD', { ctrlKey: true, shiftKey: true }), OTHER)).toBe(true);
  });

  it('takes ⌘I for the details, Ctrl+Shift+I elsewhere, where plain Ctrl+I is Tab in a terminal', () => {
    expect(pressed('window.details', press('i', 'KeyI', { metaKey: true }), MAC)).toBe(true);
    expect(pressed('window.details', press('i', 'KeyI', { ctrlKey: true }), MAC)).toBe(false);
    expect(pressed('window.details', press('I', 'KeyI', { metaKey: true, shiftKey: true }), MAC)).toBe(false);
    expect(pressed('window.details', press('I', 'KeyI', { ctrlKey: true, shiftKey: true }), OTHER)).toBe(true);
    expect(pressed('window.details', press('i', 'KeyI', { ctrlKey: true }), OTHER)).toBe(false);
    expect(pressed('window.details', press('J', 'KeyJ', { ctrlKey: true, shiftKey: true }), OTHER)).toBe(false);
    expect([keyText('window.details', true), keyText('window.details', false)]).toEqual(['⌘I', 'Ctrl+Shift+I']);
    expect([keysText('window.textSize', true), keysText('window.textSize', false)]).toEqual([
      ['⌘+', '⌘-', '⌘0'],
      ['Ctrl+Shift++', 'Ctrl+Shift+-', 'Ctrl+Shift+0'],
    ]);
    for (const isMac of [true, false]) expect(keysText('move.interfaceSize', isMac)).toEqual(keysText('window.textSize', isMac));
  });

  it('never matches a key that is only written, such as a range', () => {
    for (const isMac of [true, false]) {
      for (const chord of binding('window.tab').keys) expect(chordPressed(chord, press('1', 'Digit1', { metaKey: true, ctrlKey: !isMac, shiftKey: !isMac }), isMac)).toBe(false);
    }
  });
});

describe('the Extended keyboard shortcuts setting', () => {
  it('turned off, leaves every new key inactive and every other one as it was', () => {
    for (const entry of KEYS as readonly KeyBinding[]) {
      expect(isActive(entry, true), entry.id).toBe(true);
      expect(isActive(entry, false), entry.id).toBe(entry.status !== 'new');
    }
  });

  it('turned off, stops a new key being pressed', () => {
    expect(pressed('move.cheatSheet', press('?', 'Slash', { shiftKey: true }), { isMac: true, extended: true })).toBe(true);
    expect(pressed('move.cheatSheet', press('?', 'Slash', { shiftKey: true }), { isMac: true, extended: false })).toBe(false);
    expect(pressed('move.cheatSheetAnywhere', press('/', 'Slash', { metaKey: true }), { isMac: true, extended: false })).toBe(false);
    expect(pressed('make.note', press('n', 'KeyN'), { isMac: true, extended: false })).toBe(true);
    // Saving a document with ⌘S, and esc leaving Edit, are new: off, the Save and Cancel buttons still do it.
    expect(pressed('window.saveDoc', press('s', 'KeyS', { metaKey: true }), MAC)).toBe(true);
    expect(pressed('window.saveDoc', press('s', 'KeyS', { ctrlKey: true }), OTHER)).toBe(true);
    expect(pressed('window.saveDoc', press('s', 'KeyS', { metaKey: true }), { isMac: true, extended: false })).toBe(false);
    expect(pressed('window.leaveDocEdit', press('Escape', 'Escape'), MAC)).toBe(true);
    expect(pressed('window.leaveDocEdit', press('Escape', 'Escape'), { isMac: true, extended: false })).toBe(false);
  });
});

describe('the cheat sheet', () => {
  it("in a pop-up, leaves out a session window's steps to the next session, and keeps the rest of the window's first", () => {
    const sheet = cheatSheet('pop-up', { extended: true });
    expect(sheet[0]?.id).toBe('window');
    expect(ids(sheet)).toContain('window.details');
    expect(ids(sheet)).toContain('window.runGate');
    expect(ids(sheet)).not.toContain('window.next');
    expect(ids(sheet)).not.toContain('window.previous');
    expect(ids(sheet)).toContain('window.newTab');
    expect(ids(cheatSheet('window', { extended: true }))).toContain('window.details');
  });

  it('lists every active key once, and leaves the new ones out with the setting off', () => {
    const on = ids(cheatSheet('board', { extended: true }));
    expect(on.toSorted()).toEqual(ON_THE_BOARD.map((entry) => entry.id).toSorted());
    const off = ids(cheatSheet('board', { extended: false }));
    expect(off.toSorted()).toEqual(ON_THE_BOARD.filter((entry) => entry.status !== 'new').map((entry) => entry.id).toSorted());
  });

  it('puts the sections for where it opened first, marked here', () => {
    const at = (context: 'board' | 'tile' | 'window') => cheatSheet(context, { extended: true }).map((section) => `${section.id}${section.here ? '*' : ''}`);
    expect(at('board')).toEqual(['move*', 'make*', 'edit*', 'tile', 'window', 'dialog']);
    expect(at('tile')).toEqual(['tile*', 'move', 'make', 'edit', 'window', 'dialog']);
    expect(at('window')).toEqual(['window*', 'move', 'make', 'edit', 'tile', 'dialog']);
  });

  it('lists under This tile what the one selected answers to: an agent, a simulator, a queue', () => {
    const thisTile = (context: SheetContext, extended = true) => {
      const section = cheatSheet(context, { extended, isMac: true }).find((each) => each.id === 'tile')!;
      expect(section.here, context).toBe(true);
      return section.rows.map((row) => [row.label, ...row.keys]);
    };
    expect(thisTile('tile')).toEqual([
      ['Open it', '↵'],
      ['Rename (or click its name, then pause)', 'F2'],
      ['Delete or close (asks first if anything would be lost)', '⌫'],
    ]);
    expect(thisTile('simulator')).toEqual([
      ['Open it in full', '⌘↵'],
      ['Delete', '⌫'],
      ['Simulator, its screen clicked: press Home', '⌘⇧H'],
      ['Simulator, its screen clicked: rotate the phone', '⌘→'],
      ['Simulator, its screen clicked: save a screenshot', '⌘S'],
      ['Simulator, its screen clicked: give the keyboard back to the board', 'esc'],
    ]);
    expect(thisTile('queue')).toEqual([
      ['Open it in full', '⌘↵'],
      ['Delete', '⌫'],
    ]);
    expect(thisTile('queue', false)).toEqual([['Delete', '⌫']]);
    expect(thisTile('whiteboard')).toEqual(thisTile('queue'));
    for (const context of ['todo', 'steps'] as const) expect(thisTile(context), context).toEqual([['Go into it, to type or answer', '↵'], ...thisTile('queue')]);
  });

  it('lists a card’s keys nowhere else', () => {
    for (const context of ['board', 'tile', 'window', 'pop-up'] as const) {
      for (const id of CARD_KEYS) expect(ids(cheatSheet(context, { extended: true })), `${id} on ${context}`).not.toContain(id);
    }
  });

  it('gives ⌘[ and ⌘] to the window or whiteboard open, never to restacking', () => {
    for (const [key, code] of [['[', 'BracketLeft'], [']', 'BracketRight']] as const) {
      const takers = KEYS.filter((entry) => pressed(entry.id, press(key, code, { metaKey: true }), MAC));
      expect(takers.map((entry) => entry.section), key).not.toContain('edit');
      expect(takers.map((entry) => entry.id), key).toContain(key === '[' ? 'window.previous' : 'window.next');
    }
    expect(pressed('edit.back', press('[', 'BracketLeft'), MAC)).toBe(true);
    expect(pressed('edit.front', press(']', 'BracketRight'), MAC)).toBe(true);
    for (const context of ['board', 'tile'] as const) for (const id of NO_KEY) expect(ids(cheatSheet(context, { extended: true })), id).not.toContain(id);
  });

  it("lists the board's ⇧↵ in ⌘K, showing the session picked there, with its keys from the registry", () => {
    const row = (isMac: boolean, extended = true) => cheatSheet('board', { extended, isMac }).flatMap((section) => section.rows).find((entry) => entry.id === 'dialog.showOnBoard');
    expect(row(true)?.label).toBe('Show the session’s tile on the board and open nothing, from the switcher on the board');
    expect(row(true)?.keys).toEqual(['⇧↵']);
    expect(row(false)?.keys).toEqual(['⇧↵']);
    expect(row(true, false)?.keys).toEqual(['⇧↵']);
  });

  it('filters by label or key, dropping sections left empty', () => {
    const split = cheatSheet('window', { extended: true, filter: 'split', isMac: true });
    expect(split.map((section) => section.id)).toEqual(['window']);
    expect(split[0]!.rows.map((row) => [row.label, row.keys])).toEqual([
      ['Split beside', ['⌘D']],
      ['Split below', ['⌘⇧D']],
      ['Move the tab that way or split, in an agent’s screen', ['⌃⌘←↑→↓']],
    ]);
    expect(ids(cheatSheet('board', { extended: true, filter: '⌘⇧', isMac: true }))).toEqual(['move.allBoards', 'move.master', 'move.parkThought', 'move.closeWindow', 'make.askClaude', 'edit.redo', 'window.reopenTab', 'window.splitBelow', 'window.biggerSide', 'window.runGate', 'window.overview', 'window.openLinkBrowser']);
    expect(cheatSheet('board', { extended: true, filter: 'nothing like this' })).toEqual([]);
  });
});
