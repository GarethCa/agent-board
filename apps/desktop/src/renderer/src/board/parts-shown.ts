// The parts of the board that can be turned off, and the levels that turn several at once. Pure, so the rules are
// unit-tested; board-parts.ts saves them.
import { DEFAULT_DOCK, isDockMode, type DockMode } from '../../../shared/dock';
import type { MenuBarAction } from '../../../shared/menu-bar';

/** The parts with no setting of their own elsewhere: they show unless their name is saved as hidden. */
export const HIDEABLE_PARTS = ['tools', 'zones', 'help', 'zoom', 'minimap', 'zoneButtons', 'footers'] as const;
export type HideablePart = (typeof HIDEABLE_PARTS)[number];
/** The parts that had a saved setting before the rest did, and keep it. */
export const OWN_SETTING = { usage: 'usageOnBoard', tethers: 'tethers', marks: 'whiteboardMarks' } as const;
export type OwnPart = keyof typeof OWN_SETTING;
/** A part that is on or off; the dock, which is All, Pinned only or Off, is the other one. */
export type SwitchedPart = HideablePart | OwnPart;
export type BoardPart = SwitchedPart | 'dock';
/** What is listed to turn on or off: the parts, and the Captain, which is in no level and no mix. */
export type ListedPart = BoardPart | 'captain';

/** What shows: each part on or off, and what the dock holds. */
export type PartsShown = Readonly<Record<SwitchedPart, boolean> & { dock: DockMode }>;

export const isHideable = (part: ListedPart): part is HideablePart => (HIDEABLE_PARTS as readonly string[]).includes(part);

/** The names saved as hidden (view state, read back untyped): the ones it knows, in one order, each once. */
export function hiddenPartsFrom(saved: unknown): readonly HideablePart[] {
  return Array.isArray(saved) ? HIDEABLE_PARTS.filter((part) => saved.includes(part)) : [];
}

export const sameHidden = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((part, index) => part === b[index]);

/** The parts, by where they are, as Settings and the menu bar list them. */
export const PART_GROUPS: readonly { title: string; parts: readonly { part: ListedPart; label: string; hint?: string; action: MenuBarAction }[] }[] = [
  {
    title: 'Along the top',
    parts: [
      { part: 'tools', label: 'Drawing tools', hint: 'New agent and Shell stay, and the tools’ keys still work.', action: 'showTools' },
      { part: 'captain', label: 'Captain', hint: 'Off, its button and panel go. It keeps running, as an ordinary agent on the board.', action: 'showCaptain' },
    ],
  },
  {
    title: 'Along the bottom',
    parts: [
      { part: 'zones', label: 'Zone shortcuts', action: 'showZones' },
      { part: 'help', label: 'Help button', action: 'showHelp' },
      { part: 'dock', label: 'Dock', action: 'showDock' },
      { part: 'usage', label: 'Usage', action: 'showUsage' },
      { part: 'zoom', label: 'Zoom buttons', hint: 'The eye stays, and the zoom is still in the View menu.', action: 'showZoom' },
      { part: 'minimap', label: 'Minimap', action: 'minimap' },
    ],
  },
  {
    title: 'On the board',
    parts: [
      { part: 'zoneButtons', label: 'Zone buttons', hint: 'The zone’s name stays. Right-click it for what the buttons do.', action: 'showZoneButtons' },
      { part: 'footers', label: 'Tile footers', hint: 'A tile that needs you keeps its footer.', action: 'showFooters' },
      { part: 'tethers', label: 'Tethers', hint: 'The Captain’s, clocks’ and agent notes’ lines to their agents.', action: 'tethers' },
      { part: 'marks', label: 'Whiteboard marks', hint: 'Who drew what. An opened whiteboard always shows it.', action: 'whiteboardMarks' },
    ],
  },
];

/** What the settings say shows, with the dock's own. */
export function partsShown(settings: { hiddenParts: readonly HideablePart[] } & Record<(typeof OWN_SETTING)[OwnPart], boolean>, dock: DockMode): PartsShown {
  const shown = Object.fromEntries(HIDEABLE_PARTS.map((part) => [part, !settings.hiddenParts.includes(part)])) as Record<HideablePart, boolean>;
  return { ...shown, usage: settings.usageOnBoard, tethers: settings.tethers, marks: settings.whiteboardMarks, dock };
}

export const LEVELS = ['everything', 'calm'] as const;
export type Level = (typeof LEVELS)[number];
const SWITCHED = [...HIDEABLE_PARTS, ...(Object.keys(OWN_SETTING) as OwnPart[])] as const;
/** The switched parts that Calm keeps; the dock and New agent stay too. */
const CALM: ReadonlySet<SwitchedPart> = new Set<SwitchedPart>(['zones']);

/** What shows at `level`. Both have a dock: a dock that is on keeps what it holds, and one that is off holds everything again. */
export function partsAt(level: Level, dock: DockMode): PartsShown {
  const shown = Object.fromEntries(SWITCHED.map((part) => [part, level === 'everything' || CALM.has(part)])) as Record<SwitchedPart, boolean>;
  return { ...shown, dock: dock === 'off' ? DEFAULT_DOCK : dock };
}

export const sameParts = (a: PartsShown, b: PartsShown) => a.dock === b.dock && SWITCHED.every((part) => a[part] === b[part]);

/** The level `parts` are at, or undefined for the user's own mix. */
export const levelOf = (parts: PartsShown): Level | undefined => LEVELS.find((level) => sameParts(parts, partsAt(level, parts.dock)));

/** The mix saved as a level was pressed (view state, read back untyped), or null with none. */
export function myMixFrom(saved: unknown): PartsShown | null {
  if (typeof saved !== 'object' || saved === null) return null;
  const mix = saved as Record<string, unknown>;
  if (!isDockMode(mix.dock) || !SWITCHED.every((part) => typeof mix[part] === 'boolean')) return null;
  return { ...(Object.fromEntries(SWITCHED.map((part) => [part, mix[part]])) as Record<SwitchedPart, boolean>), dock: mix.dock };
}

/**
 * Whether `parts` are the user's own mix. A level with a part changed since is not, while a mix is kept: that one is what
 * Your mix goes back to, and trying one part from Calm must not cost it.
 */
export const isOwnMix = (parts: PartsShown, { myMix, fromLevel }: { myMix: PartsShown | null; fromLevel: boolean }): boolean =>
  levelOf(parts) === undefined && (!fromLevel || myMix === null || sameParts(parts, myMix));

export const sameMix = (a: PartsShown | null, b: PartsShown | null) => (a === null || b === null ? a === b : sameParts(a, b));
