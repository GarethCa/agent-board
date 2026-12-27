// A whiteboard's sections, as its sheet steps through them, and who drew what is on it. No React here, so it is
// unit-tested.
import { STICKY_COLORS, colorSlotOf, type ColorSlot, type ConnectorSide, type WhiteboardChange, type WhiteboardConnectorData, type WhiteboardItem, type WhiteboardWho } from '@agent-board/daemon/protocol';
import { slotPaint, stickyPaint } from '../board-colors';
import { sidePoint } from '../board/connectors/endpoints';
import { clockTime, noteStamp } from '../board/items/agent-note';
import { centreOf, contains, type Point, type Rect } from '../geometry';

/** The sections, in the order they were made, whichever is in front; of those made in one change, the furthest back first. */
export const sectionsOf = (items: readonly WhiteboardItem[]): WhiteboardItem[] =>
  items.filter((item) => item.kind === 'section').sort((a, b) => a.madeAt.localeCompare(b.madeAt));

/** What a section is called where it is named. */
export const sectionTitleOf = ({ data }: WhiteboardItem): string => (typeof data.title === 'string' && data.title.trim() !== '' ? data.title : 'Untitled');

/** The ids of the things a connector's `data` joins. */
export const endsOf = (data: WhiteboardItem['data'] | undefined): string[] => [data?.from, data?.to].flatMap((end) => (end as { id?: string } | undefined)?.id ?? []);

/** What is in `section`, by their middles, a smaller section in it and what is in that too. A line is in with both its ends. */
export function inSection(section: WhiteboardItem, items: readonly WhiteboardItem[]): WhiteboardItem[] {
  const boxes = items.filter((item) => {
    if (item.kind === 'connector' || item.id === section.id || !contains(section, centreOf(item))) return false;
    return item.kind !== 'section' || item.width * item.height < section.width * section.height;
  });
  const ids = new Set(boxes.map((item) => item.id));
  return items.filter((item) => (item.kind === 'connector' ? endsOf(item.data).every((id) => ids.has(id)) : ids.has(item.id)));
}

/** The section `step` along from the one shown: from none, the first or the last; undefined past either end. */
export function steppedSection(sections: readonly WhiteboardItem[], shown: string | undefined, step: 1 | -1): WhiteboardItem | undefined {
  const at = sections.findIndex((section) => section.id === shown);
  return at < 0 ? sections.at(step > 0 ? 0 : -1) : sections[at + step];
}

/** Whether a sheet whose middle is at `centre` still shows `section`: until it is panned off it. */
export const stillShown = (section: WhiteboardItem | undefined, centre: Point): boolean => section !== undefined && contains(section, centre);

const TAB_COLORS = ['Blue', 'Yellow', 'Pink', 'Green', 'Violet', 'Orange'] as const;
type TabColor = (typeof STICKY_COLORS)[number]['name'];
const SLOT_TAB: Record<ColorSlot, TabColor> = {
  accent: 'Blue', blue: 'Blue', cyan: 'Blue', teal: 'Green', green: 'Green', yellow: 'Yellow', orange: 'Orange', red: 'Pink', pink: 'Pink', violet: 'Violet', grey: 'Grey', ink: 'Grey',
};

/** How a section's tab is painted: in its own colour, or for one with none the next of a few, by its place. */
export function tabPaint(section: WhiteboardItem, at: number): { color: string; ink: string } {
  const slot = typeof section.data.color === 'string' ? colorSlotOf(section.data.color) : null;
  const name = slot === null ? TAB_COLORS[at % TAB_COLORS.length]! : SLOT_TAB[slot];
  return stickyPaint(STICKY_COLORS.find((each) => each.name === name)!.value);
}

/** How far apart a section added from the tabs is from what is drawn already. */
const SECTION_GAP = 80;

/** Where the next section goes: to the right of everything, level with the last section. */
export function nextSectionAt(items: readonly WhiteboardItem[], { width, height }: { width: number; height: number }): Point {
  const drawn = items.filter((item) => item.kind !== 'connector');
  if (drawn.length === 0) return { x: 0, y: 0 };
  const right = Math.max(...drawn.map((item) => item.x + item.width));
  const top = sectionsOf(items).at(-1)?.y ?? Math.min(...drawn.map((item) => item.y));
  return { x: right + SECTION_GAP + width / 2, y: top + height / 2 };
}

/** One who draws on a whiteboard, among the others: an agent by its session, and the user. */
const authorKey = (who: WhiteboardWho): string => (who.kind === 'user' ? 'user' : who.sessionId);
export const authorName = (who: WhiteboardWho): string => (who.kind === 'user' ? 'You' : who.name);

const YOUR_INK: ColorSlot = 'blue';
const AGENT_INKS = ['orange', 'cyan', 'violet', 'green', 'pink', 'teal', 'red', 'yellow'] as const satisfies readonly ColorSlot[];
/** Each author's ink, by `authorKey`. */
export type Inks = ReadonlyMap<string, string>;

/**
 * The ink of everyone who drew: yours is one colour always, and each agent's the next, in the order they first drew
 * something still there, and then of those only the history has.
 */
export function authorInks(items: readonly WhiteboardItem[], changes: readonly WhiteboardChange[] = []): Inks {
  const first = (all: readonly { by: WhiteboardWho; at: string }[]) => all.toSorted((a, b) => a.at.localeCompare(b.at)).filter(({ by }) => by.kind === 'agent').map(({ by }) => authorKey(by));
  const agents = new Set([...first(items.map(({ madeBy, madeAt }) => ({ by: madeBy, at: madeAt }))), ...first(changes)]);
  return new Map([['user', slotPaint(YOUR_INK, '')], ...[...agents].map((key, at): [string, string] => [key, slotPaint(AGENT_INKS[at % AGENT_INKS.length]!, '')])]);
}
export const inkOf = (inks: Inks, who: WhiteboardWho): string => inks.get(authorKey(who)) ?? slotPaint('ink', '');

export interface Signature {
  key: string;
  name: string;
  count: number;
}

/** Who drew `items` and how many of them each, the agents by how many and then you. Sections only frame what was drawn. */
export function signaturesOf(items: readonly WhiteboardItem[]): Signature[] {
  const by = Map.groupBy(items.filter((item) => item.kind !== 'section'), (item) => authorKey(item.madeBy));
  return [...by]
    .map(([key, drawn]) => ({ key, name: key === 'user' ? 'you' : authorName(drawn.at(-1)!.madeBy), count: drawn.length }))
    .sort((a, b) => Number(a.key === 'user') - Number(b.key === 'user') || b.count - a.count);
}

/** When something was drawn, as short as it can be said: the time for today, with its day for before. */
export const whenDrawn = (iso: string, now: Date): string => noteStamp(iso, now).replace(/^Today /, '') || clockTime(iso);

/** Where a line's end meets `item`: the middle of its side, turned as it is. */
function meets(item: WhiteboardItem, side: ConnectorSide): Point {
  const [middle, at] = [centreOf(item), sidePoint(item, side, 0.5)];
  const turn = (item.rotation * Math.PI) / 180;
  const [dx, dy] = [at.x - middle.x, at.y - middle.y];
  return { x: middle.x + dx * Math.cos(turn) - dy * Math.sin(turn), y: middle.y + dx * Math.sin(turn) + dy * Math.cos(turn) };
}

/** Where `item` is: its own box, or for a line the one between its ends, clear of what it joins. */
export function outlineOf(item: WhiteboardItem, items: readonly WhiteboardItem[]): (Rect & { rotation: number }) | undefined {
  if (item.kind !== 'connector') return item;
  const { from, to } = item.data as unknown as WhiteboardConnectorData;
  const [source, target] = [from, to].map(({ id }) => items.find((each) => each.id === id));
  if (source === undefined || target === undefined) return undefined;
  const [a, b] = [meets(source, from.side), meets(target, to.side)];
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y), rotation: 0 };
}
