// What an intake flow's tile says: its name, its sources as chips, today's counts, a health word with the time that
// goes with it, and at most one button. Held items are the only thing it asks the user about: an amber count and
// Review N, and no outline. Pure, so the rules are unit-tested; FlowTile draws them, in Classic and in Simplified.
import type { IntakeCounts, IntakeFlow, IntakeSourceKind } from '@agent-board/daemon/protocol';
import { sinceLabel, stateAge } from './tile-shows';

/** A flow tile's state, the first that holds: a draft, paused, a source down, items held, else running. */
export type FlowTileState = 'draft' | 'paused' | 'down' | 'held' | 'running';

/** What a flow tile is drawn from: the flow and today's counts, and what the board knows of its sources. */
export interface FlowTileFacts {
  flow: Pick<IntakeFlow, 'name' | 'paused' | 'graph'>;
  /** Today's counts; null until the first are read. */
  counts: IntakeCounts | null;
  /** Each source that stopped answering, by its id, with when it stopped. */
  down: Record<string, string>;
  /** When its last item came in; null before any has. */
  lastItemAt: string | null;
  /** A draft Claude made, not live yet, with how many of yesterday's items a test-fire would run on. */
  draft: { yesterday: number } | null;
  /** New tickets it started this hour, against its cap. */
  ticketsThisHour?: { used: number; cap: number };
}

export interface FlowChip {
  id: string;
  label: string;
  down: boolean;
}

/** How a count is drawn: as it is, amber for held items, or muted for nought held and for drops. */
export type FlowCountTone = 'plain' | 'held' | 'quiet';

export interface FlowCount {
  n: number;
  label: string;
  tone: FlowCountTone;
}

/** The colour of its health word: green while it runs, red with a source down, grey paused, accent for a draft. */
export type FlowWordTone = 'ok' | 'bad' | 'idle' | 'work';

export type FlowButtonKind = 'review' | 'fix' | 'resume' | 'keep';

export interface FlowTileFace {
  state: FlowTileState;
  name: string;
  chips: FlowChip[];
  /** How many sources the chips leave out, drawn as "+N"; 0 for none. */
  more: number;
  /** Today's in, routed, held and dropped; none for a draft. */
  counts: FlowCount[];
  /** A draft's line in the counts' place. */
  draftLine?: string;
  word: { text: string; tone: FlowWordTone };
  /** The time beside its word: since its last item, since a source stopped, what waits, or that it is not live. */
  when: string;
  button: { kind: FlowButtonKind; label: string } | null;
  /** Simplified's one grey line, led by its time. */
  calmLine: string;
  /** This hour's ticket cap used, 0 to 100, for Simplified's bar. */
  capUsed?: number;
}

/** The sources a tile names before the rest go into "+N". */
const CHIPS_SHOWN = 2;

/** The mark before a source's name on its chip: a channel's hash, an incident's bang. */
const CHIP_MARKS: Partial<Record<IntakeSourceKind, string>> = { slack: '# ', incidentio: '! ' };

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

function chipsOf(facts: FlowTileFacts): { chips: FlowChip[]; more: number } {
  const all = facts.flow.graph.sources.map((source) => ({
    id: source.id,
    label: `${CHIP_MARKS[source.kind] ?? ''}${source.name}`,
    down: facts.down[source.id] !== undefined,
  }));
  const chips = all.slice(0, CHIPS_SHOWN);
  // A down source past the chips takes the last chip's place, so its red chip always shows.
  const hiddenDown = all.slice(CHIPS_SHOWN).find((chip) => chip.down);
  if (hiddenDown !== undefined && !chips.some((chip) => chip.down)) chips[chips.length - 1] = hiddenDown;
  return { chips, more: all.length - chips.length };
}

function stateOf(facts: FlowTileFacts, downIds: string[]): FlowTileState {
  if (facts.draft !== null) return 'draft';
  if (facts.flow.paused) return 'paused';
  if (downIds.length > 0) return 'down';
  return (facts.counts?.held ?? 0) > 0 ? 'held' : 'running';
}

/** How long ago its last item came: "2 min ago", "just now" under a minute. */
function agoOf(lastItemAt: string, now: number): string {
  const age = stateAge(lastItemAt, now, true);
  return age === undefined ? 'just now' : `${age} ago`;
}

/** A flow tile's face from its facts, read at `now`. */
export function flowTile(facts: FlowTileFacts, now: number): FlowTileFace {
  const sources = facts.flow.graph.sources;
  const downIds = sources.filter((source) => facts.down[source.id] !== undefined).map((source) => source.id);
  const state = stateOf(facts, downIds);
  const counts = facts.counts ?? { in: 0, routed: 0, held: 0, dropped: 0, waiting: 0, stuck: 0 };
  const { chips, more } = chipsOf(facts);
  const ago = facts.lastItemAt === null ? null : agoOf(facts.lastItemAt, now);
  const todayLine = `${counts.in} in today, ${counts.routed} routed, ${counts.dropped} dropped.`;
  const cap = facts.ticketsThisHour;
  const face = {
    name: facts.flow.name,
    chips,
    more,
    counts:
      state === 'draft'
        ? []
        : [
            { n: counts.in, label: 'in today', tone: 'plain' as const },
            { n: counts.routed, label: 'routed', tone: 'plain' as const },
            { n: counts.held, label: 'held', tone: counts.held > 0 ? ('held' as const) : ('quiet' as const) },
            { n: counts.dropped, label: 'dropped', tone: 'quiet' as const },
          ],
    ...(cap !== undefined && cap.cap > 0 && { capUsed: Math.min(100, Math.floor((cap.used / cap.cap) * 100)) }),
  };
  switch (state) {
    case 'draft': {
      const drafted = `Claude's draft from your words: ${plural(sources.length, 'source')}, ${plural(facts.flow.graph.nodes.length, 'step')}.`;
      return {
        ...face,
        state,
        draftLine: `${drafted} Test-fire it on yesterday's ${plural(facts.draft?.yesterday ?? 0, 'item')} before it goes live.`,
        word: { text: 'Draft', tone: 'work' },
        when: 'not live yet',
        button: { kind: 'keep', label: 'Keep' },
        calmLine: `not live yet · ${drafted}`,
      };
    }
    case 'paused':
      return {
        ...face,
        state,
        word: { text: 'Paused', tone: 'idle' },
        when: `${counts.waiting} waiting`,
        button: { kind: 'resume', label: 'Resume' },
        calmLine: `${counts.waiting} waiting · Nothing moves on until you resume it.`,
      };
    case 'down': {
      // The first to stop, by its time, not its text: stamps may differ in offset or precision. One it can't read is left
      // out, and with none it can read, the tile says no time.
      const times = downIds.map((id) => Date.parse(facts.down[id] as string)).filter((time) => !Number.isNaN(time));
      const since = times.length > 0 ? sinceLabel(new Date(Math.min(...times)).toISOString(), now) : '';
      const names = sources.filter((source) => downIds.includes(source.id)).map((source) => source.name);
      const fine = sources.length - downIds.length;
      const stopped = `${names.join(' and ')} stopped answering.${fine > 0 ? ` The other ${plural(fine, 'source')} ${fine === 1 ? 'is' : 'are'} fine.` : ''}`;
      return {
        ...face,
        state,
        word: { text: `${plural(downIds.length, 'source')} down`, tone: 'bad' },
        when: since,
        button: { kind: 'fix', label: 'Fix…' },
        calmLine: since ? `${since} · ${stopped}` : stopped,
      };
    }
    case 'held':
    case 'running':
      return {
        ...face,
        state,
        word: { text: 'Running', tone: 'ok' },
        // Its last item's time, worded in full while there is no button beside it.
        when: ago === null ? 'no items yet' : state === 'held' ? ago : `last item ${ago}`,
        button: state === 'held' ? { kind: 'review', label: `Review ${counts.held}` } : null,
        calmLine: ago === null ? `no items yet · ${todayLine}` : `${ago} · ${todayLine}`,
      };
  }
}

/** What a row of a flow tile's ⋯ menu does. */
export type FlowMenuAction =
  | 'open'
  | 'whole-flow'
  | 'ask'
  | 'test-fire'
  | 'pause'
  | 'resume'
  | 'rename'
  | 'settings-sources'
  | 'settings-limits'
  | 'settings-agents'
  | 'copy-name'
  | 'copy-id'
  | 'delete';

/** A row of a flow tile's ⋯ menu that does something. */
export interface FlowMenuItem {
  action: FlowMenuAction;
  label: string;
  /** Muted words at the row's end. */
  detail?: string;
  danger?: boolean;
  disabled?: boolean;
  /** A line under the row, such as why it is greyed. */
  hint?: string;
}

/** A row that opens a submenu of its own. */
export interface FlowSubmenu {
  submenu: 'settings' | 'copy';
  label: string;
  entries: FlowMenuItem[];
}

export type FlowMenuRow = FlowMenuItem | FlowSubmenu;

/** A flow tile's ⋯ menu, top to bottom: Open, the switch to the whole flow under it, then the rest, Delete last. */
export function flowMenuRows(state: FlowTileState): (FlowMenuRow | 'separator')[] {
  return [
    { action: 'open', label: 'Open', detail: 'double-click' },
    { action: 'whole-flow', label: 'Show the whole flow', detail: 'Off', disabled: true, hint: 'Its steps on the board, in a band: not yet' },
    'separator',
    { action: 'ask', label: 'Ask Claude about this flow' },
    { action: 'test-fire', label: 'Test-fire…' },
    ...(state === 'draft' ? [] : [state === 'paused' ? { action: 'resume' as const, label: 'Resume flow' } : { action: 'pause' as const, label: 'Pause flow' }]),
    'separator',
    { action: 'rename', label: 'Rename' },
    {
      submenu: 'settings',
      label: 'Settings',
      entries: [
        { action: 'settings-sources', label: 'Sources…' },
        { action: 'settings-limits', label: 'Limits…' },
        { action: 'settings-agents', label: 'Quick agents…' },
      ],
    },
    {
      submenu: 'copy',
      label: 'Copy',
      entries: [
        { action: 'copy-name', label: 'Name' },
        { action: 'copy-id', label: 'Flow id' },
      ],
    },
    'separator',
    { action: 'delete', label: 'Delete flow…', danger: true },
  ];
}
