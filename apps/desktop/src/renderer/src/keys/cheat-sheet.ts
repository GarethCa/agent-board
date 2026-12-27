// What the cheat sheet lists: the registry's active keys by section, the sections for where it opened first.
import { chordsOf, chordText, isActive, isMac as mac, KEYS, type KeyBinding, type KeyId, type SectionId } from './registry';

/** The board's cards with keys of their own on the sheet. */
export type SheetCard = 'queue' | 'todo' | 'steps' | 'whiteboard' | 'simulator';

/** Where the sheet opened: the board, the board with one agent or shell tile or one such card selected, a session window, or a pop-up (on the board or popped out). */
export type SheetContext = 'board' | 'tile' | SheetCard | 'window' | 'pop-up';

/** What each card answers to while selected: "This tile" lists these for it, and no other row. */
const ON_CARD: Record<SheetCard, readonly KeyId[]> = {
  queue: ['tile.full', 'tile.delete'],
  todo: ['tile.open', 'tile.full', 'tile.delete'],
  steps: ['tile.open', 'tile.full', 'tile.delete'],
  whiteboard: ['tile.full', 'tile.delete'],
  simulator: ['tile.full', 'tile.delete', 'tile.phoneHome', 'tile.phoneRotate', 'tile.phoneScreenshot', 'tile.phoneLetGo'],
};

/** Rows only a card answers to: anywhere else the sheet leaves them out. */
const ONLY_ON_CARDS: ReadonlySet<string> = new Set(['tile.full', 'tile.phoneHome', 'tile.phoneRotate', 'tile.phoneScreenshot', 'tile.phoneLetGo']);

/** What a key does on a card, where its label is about a session or a shape: a card goes at once, and Undo brings it back. */
const CARD_LABELS: Partial<Record<KeyId, string>> = { 'tile.open': 'Go into it, to type or answer', 'tile.delete': 'Delete' };

/** What a key does on an agent's or a shell's tile, where its label is about a shape too. */
const TILE_LABELS: Partial<Record<KeyId, string>> = { 'tile.open': 'Open it' };

/** A row's own words for the tile or card selected, if its label says more than that one does. */
const labelOn = (id: KeyId, context: SheetContext): string | undefined => (isSheetCard(context) ? CARD_LABELS[id] : context === 'tile' ? TILE_LABELS[id] : undefined);

export const isSheetCard = (kind: string): kind is SheetCard => Object.hasOwn(ON_CARD, kind);

/** Whether the sheet opened in `context` lists `id`. */
function listed(id: KeyId, section: SectionId, context: SheetContext): boolean {
  if (context === 'pop-up' && NOT_IN_POP_UP.has(id)) return false;
  if (section !== 'tile') return true;
  return isSheetCard(context) ? ON_CARD[context].includes(id) : !ONLY_ON_CARDS.has(id);
}

/** A session window's keys a pop-up doesn't answer: its details, its gate, and the step to the previous or next session. */
const NOT_IN_POP_UP: ReadonlySet<string> = new Set(['window.previous', 'window.next']);

const TITLES: Record<SectionId, string> = {
  tile: 'This tile',
  move: 'Move around',
  make: 'Make',
  edit: 'Edit',
  window: 'In a session window',
  dialog: 'Menus and dialogs',
};

/** The sections for each place, its own first: those are the ones "here". A card's are a tile's. */
const ORDER: Record<Exclude<SheetContext, SheetCard>, { here: readonly SectionId[]; rest: readonly SectionId[] }> = {
  board: { here: ['move', 'make', 'edit'], rest: ['tile', 'window', 'dialog'] },
  tile: { here: ['tile'], rest: ['move', 'make', 'edit', 'window', 'dialog'] },
  window: { here: ['window'], rest: ['move', 'make', 'edit', 'tile', 'dialog'] },
  'pop-up': { here: ['window'], rest: ['move', 'make', 'edit', 'tile', 'dialog'] },
};

/** How the sheet names where it opened. */
export const CONTEXT_LABELS: Record<SheetContext, string> = {
  board: 'board',
  tile: 'board · tile selected',
  queue: 'board · queue selected',
  todo: 'board · to-do list selected',
  steps: 'board · steps selected',
  whiteboard: 'board · whiteboard selected',
  simulator: 'board · simulator selected',
  window: 'session window',
  'pop-up': 'pop-up',
};

export interface SheetRow {
  id: KeyId;
  label: string;
  keys: string[];
}

export interface SheetSection {
  id: SectionId;
  title: string;
  /** One of the sections for where it opened. */
  here: boolean;
  rows: SheetRow[];
}

interface SheetOptions {
  /** The "Extended keyboard shortcuts" setting: off, the `new` keys are left out. */
  extended: boolean;
  /** What was typed in its filter: rows whose label or keys have it. */
  filter?: string;
  isMac?: boolean;
}

/** The cheat sheet opened in `context`: each section with a row it keeps, the ones for `context` first. */
export function cheatSheet(context: SheetContext, { extended, filter = '', isMac = mac }: SheetOptions): SheetSection[] {
  const needle = filter.trim().toLowerCase();
  const rowOf = (entry: KeyBinding): SheetRow => ({
    id: entry.id as KeyId,
    label: labelOn(entry.id as KeyId, context) ?? entry.label,
    keys: chordsOf(entry, isMac).map((chord) => chordText(chord, isMac)),
  });
  const kept = (row: SheetRow) => needle === '' || row.label.toLowerCase().includes(needle) || row.keys.some((key) => key.toLowerCase().includes(needle));
  const { here, rest } = ORDER[isSheetCard(context) ? 'tile' : context];
  return [...here, ...rest]
    .map((id) => ({
      id,
      title: TITLES[id],
      here: here.includes(id),
      rows: KEYS.filter((entry) => entry.section === id && isActive(entry, extended) && listed(entry.id, id, context))
        .map(rowOf)
        // One with no key, or none on this platform (Close Window off macOS), has nothing to show.
        .filter((row) => row.keys.length > 0 && kept(row)),
    }))
    .filter((section) => section.rows.length > 0);
}
