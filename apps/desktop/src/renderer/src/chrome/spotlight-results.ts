// What the ⌘K switcher lists: grouped before anything is typed, one ranked fuzzy list after. Pure, so the
// grouping and the ranking are unit-tested.
import { ago, plural } from '@agent-board/daemon/text-words';
import { needsYouNow, permissionPrompt, planPending, pullRequestKey, pullRequestOfUrl, questionPrompt, REQUEST_WORDS, type Agent, type Board, type BoardItem, type ChatSearchHit, type ChatSearchResult, type LibraryPrefab, type NeedsYouShows, type OpenPullRequest, type PullRequestRef, type Shell, type Zone } from '@agent-board/daemon/protocol';
import type { Placement, SessionWindows } from '../windows/session-windows';
import { extendedShortcuts } from '../keys/extended-shortcuts';
import { binding, isActive, keyText, type KeyId } from '../keys/registry';
import { sessionBoard } from '../../../shared/session-board';
import { needsYouAcrossBoards } from '../../../shared/needs-you-boards';
import { SETTINGS_GROUPS } from './settings-ia';
import { controlsIn, drawnSections, searchable } from './settings-search';
import { itemKindTitle } from '../board/items/kind-labels';
import { roleText } from '../board/AgentSetup';
import type { ReviewedPullRequest } from '../review/reviews';
import type { DocSurface, DocumentSurface } from '@agent-board/daemon/window-layout';
import { docSection } from '../session/sidebar-records';
import { docName, docSurfaceOf, documentSurfaceOf } from '../session/tabs';

/** What a row of the switcher is about: a setting's row opens the Settings window at its section (`group.section`). */
export type SpotlightSubject =
  | { kind: 'agent'; agent: Agent }
  | { kind: 'shell'; shell: Shell }
  | { kind: 'zone'; zone: Zone }
  /** A note or document on a huddle's own board, and that huddle's chat's session id: whose board it is. */
  | { kind: 'item'; item: BoardItem; huddle: string }
  /** A document an agent showed, or a hand-off doc it recorded, to open as a tab of its window. */
  | { kind: 'document'; surface: DocumentSurface | DocSurface; agent: Agent }
  /** A pull request, anyone's, to open in a PR tab. */
  | { kind: 'pr'; pr: SpotlightPullRequest }
  /** A web page, to open in a web tab. */
  | { kind: 'web'; url: string }
  | { kind: 'setting'; pane: string }
  | { kind: 'action'; action: SpotlightAction }
  /** A crew from the prefab named, the library with none, or with `describe`, Describe a crew. */
  | { kind: 'crew'; prefab: string | null; describe?: true; draft?: string }
  /** A board, to switch to. */
  | { kind: 'board'; board: Board }
  | { kind: 'filter'; prefix: FilterPrefix };

/** A pull request a row opens: by its repo and number, and its page. */
export interface SpotlightPullRequest extends PullRequestRef {
  url: string;
}

/** What an action row does: start an agent, open the Settings window, park a thought, make a board, or pause or resume the board shown. */
export type SpotlightAction = 'newAgent' | 'openSettings' | 'parkThought' | 'newWhiteboard' | 'newBoard' | 'pauseBoard' | 'resumeBoard';

/** A row's subject that the window ⌘K opened in shows: a session or a zone. */
export type BoardSubject = Exclude<SpotlightSubject, { kind: 'setting' | 'action' | 'crew' | 'filter' | 'board' }>;

/** What a colon prefix narrows the list to: the sessions in a zone, with a pull request, or on an issue; or the boards. */
export type FilterPrefix = 'zone:' | 'pr:' | 'issue:' | 'b:';

/** What a row on another board than the one shown carries, for its chip: that board's name and colour. */
export type SpotlightBoard = Pick<Board, 'id' | 'name' | 'color'>;

/** The field a row's snippet came from, as its label reads. */
export type SnippetLabel = 'issue' | 'PR' | 'desc' | 'branch' | 'zone' | 'role' | 'status' | 'said' | 'chat';

/** The words of a field other than the name that a row matched by, labelled with the field. */
export interface SpotlightSnippet {
  label: SnippetLabel;
  text: string;
  /** Which letters of `text` the query matched. */
  marks: readonly number[];
  /** A conversation's message: who wrote it, unless the agent itself, and how long ago (`you · 2 h`), shown with its label. */
  who?: string;
  ago?: string;
  /** A conversation's message: when it was written, which names it in the chat. */
  messageAt?: string;
}

export interface SpotlightRow {
  key: string;
  subject: SpotlightSubject;
  name: string;
  /** Its zone and branch or folder; for an agent that needs you, what it asks instead of the branch. */
  sub: string;
  /** Which letters of the name the query matched, for the row to underline. */
  marks: readonly number[];
  /** Whether `sub` is what the agent says it is for (`Agent.purpose`), drawn as prose rather than a path. */
  purpose?: boolean;
  /** Set when it matched best by another field than its name: shown in place of `sub`, labelled. */
  snippet?: SpotlightSnippet;
  /**
   * Set on an agent found only by what was said in its conversation: its matching messages, the latest first, for ⇥
   * to step through. `snippet` is the first.
   */
  hits?: readonly SpotlightSnippet[];
  /** Set on a row of the Windows group: where its session window is (its sub line says so too). */
  window?: Placement;
  /** Set on a row of another board than the one shown: picking it switches to that board first. */
  board?: SpotlightBoard;
}

/** A run of rows, under a heading before anything is typed; one with no heading once something is. */
export interface SpotlightGroup {
  label?: string;
  rows: readonly SpotlightRow[];
}

/** The heading of the agents that need you, before anything is typed: the left column beside Recent. */
export const NEEDS_YOU_GROUP = 'Needs you';

/** The heading of the sessions most recently active, before anything is typed: the right column beside Needs you. */
export const RECENT_GROUP = 'Recent';

/** The heading of the open pull requests whose review is asked of you, under a `pr:` filter. */
const REVIEW_REQUESTED_GROUP = 'Review requested from you';

/** The heading of the agents with a pull request, under a `pr:` filter beside the open pull requests of their repos. */
const ON_THE_BOARD_GROUP = 'On the board';

/** The heading of the filters offered once a colon is typed. */
export const FILTERS_GROUP = 'Filters';

/** A move through the rows by arrow key. */
export type SpotlightStep = 'up' | 'down' | 'left' | 'right';

/** Whether the groups lay Needs you and Recent side by side, as before anything is typed: both are there. */
export function sideBySide(groups: readonly SpotlightGroup[]): boolean {
  return groups.some((group) => group.label === NEEDS_YOU_GROUP) && groups.some((group) => group.label === RECENT_GROUP);
}

/**
 * The row an arrow key moves to from the row `key`. The groups are bands top to bottom, Needs you and Recent one band
 * of two columns: ↑ ↓ move within a column and on to the band above or below, round from the last to the first; ← →
 * cross to the same place in the other column, and stay put outside it. The first row if `key` is not listed. When the
 * columns are `stacked` (a narrow window puts Recent under Needs you), they are two bands, one after the other.
 */
export function spotlightStep(groups: readonly SpotlightGroup[], key: string | undefined, step: SpotlightStep, stacked = false): string | undefined {
  const bands: string[][][] = [];
  groups.forEach((group, index) => {
    const column = group.rows.map((row) => row.key);
    if (!stacked && group.label === RECENT_GROUP && groups[index - 1]?.label === NEEDS_YOU_GROUP) bands.at(-1)!.push(column);
    else bands.push([column]);
  });
  const filled = bands.filter((band) => band.some((column) => column.length > 0));
  let at: { band: number; column: number; row: number } | undefined;
  filled.forEach((band, b) =>
    band.forEach((column, c) => {
      const r = key === undefined ? -1 : column.indexOf(key);
      if (r !== -1) at = { band: b, column: c, row: r };
    }),
  );
  if (at === undefined) return filled[0]?.[0]?.[0];
  const band = filled[at.band]!;
  const here = band[at.column]!;
  if (step === 'left' || step === 'right') {
    const other = band[step === 'left' ? at.column - 1 : at.column + 1];
    return other === undefined || other.length === 0 ? key : other[Math.min(at.row, other.length - 1)];
  }
  const down = step === 'down';
  const next = at.row + (down ? 1 : -1);
  if (next >= 0 && next < here.length) return here[next];
  const into = filled[(at.band + (down ? 1 : -1) + filled.length) % filled.length]!;
  const column = into[Math.min(at.column, into.length - 1)]!.length > 0 ? into[Math.min(at.column, into.length - 1)]! : into.find((rows) => rows.length > 0)!;
  return down ? column[0] : column.at(-1);
}

/** The colon prefixes, in the order a lone colon lists them, with what each keeps. */
const FILTERS: readonly { prefix: FilterPrefix; sub: string }[] = [
  { prefix: 'zone:', sub: 'Only the sessions in one zone' },
  { prefix: 'pr:', sub: "Pull requests: the agents' and the open ones in the board's repos, by number or title" },
  { prefix: 'issue:', sub: 'Only agents on an issue, by its id or title' },
  { prefix: 'b:', sub: 'Only the boards, to switch to one' },
];

export interface SpotlightSources {
  /** Every board's, when `board` is set; else the board's own. */
  agents: readonly Agent[];
  shells: readonly Shell[];
  /** Every board's, when `board` is set: a zone is on its own board, and a session in it on the zone's. */
  zones: readonly Zone[];
  /** Every board, for the Boards group, the `b:` filter, New board and the chips; none if unset. */
  boards?: readonly Board[];
  /**
   * The id of the board shown: its rows come first and the others' carry their board's chip. Unset, every row is taken
   * as the board's own.
   */
  board?: string;
  /** What the needs-you inbox lists: the agents in it lead, as there. */
  shows: NeedsYouShows;
  /** The board's session windows, listed first under the Simplified design (it has no dock); none if unset. */
  windows?: SessionWindows;
  /** The id of the session or shell the view in focus shows, if any: its window is listed last, as picking it only closes. */
  current?: string;
  /** Whether a new agent can start from here, so New agent is offered among the actions; not if unset. */
  canStartAgent?: boolean;
  /** The crew prefabs to find, yours first. */
  prefabs?: readonly Pick<LibraryPrefab, 'name' | 'purpose'>[];
  /** The crews agents drafted for the user, found by name wherever ⌘K is, to open on their board; none if unset. */
  drafts?: readonly { id: string; name: string; drafter: string }[];
  /** Whether the Simplified design is on, so the settings it alone draws are found; Classic's if unset. */
  simplified?: boolean;
  /** Whether the extended keyboard shortcuts work, so an action's key is shown only while it does; the setting's own by default. */
  extended?: boolean;
  /** The items on huddles' own boards, found once something is typed; none if unset. */
  huddleItems?: readonly BoardItem[];
  /** The open pull requests of the board's repos, which a `pr:` filter lists too; none if unset. */
  openPullRequests?: readonly OpenPullRequest[];
  /** The pull request a pasted link names, once its title and author are read. */
  pastedPullRequest?: PullRequestRef & { title: string; author: string };
  /** What each reviewer reviews, by its session, which its row says; none if unset. */
  reviewed?: ReadonlyMap<string, ReviewedPullRequest>;
  /** Whether the Windows group is listed: always under the Simplified design (the default), and under Classic with the windows the dock leaves out. */
  windowsListed?: boolean;
  /** The rows picked in ⌘K before, by their key: they rise above others matched as well (`LIFT`). None if unset. */
  picks?: ReadonlyMap<string, SpotlightPick>;
  /** The time now, in milliseconds since the epoch, which a pick's age is counted to; the clock's if unset. */
  now?: number;
  /**
   * The agents whose conversations match what is typed (`chats.search`), the latest match first: each not matched
   * otherwise is listed after every other match, with its messages. None if unset.
   */
  chats?: ChatSearchResult;
}

/** A row picked in ⌘K before: how many times, and when last, in milliseconds since the epoch. */
export interface SpotlightPick {
  count: number;
  last: number;
}

/**
 * How much more a row's match counts, as a share of it, so the row leads others matched as well: when it needs you
 * (`needs`), when it was picked in ⌘K lately (`recent`, halving each `halfLife`), and how often (`often` a pick, up to
 * `oftenMost`). All of them together stay under the gap between a match in the name and the same match in the best
 * field, and between one tier of `SCORES` and the next, so they only ever reorder matches as good as each other.
 */
const LIFT = { needs: 0.03, recent: 0.025, halfLife: 24 * 60 * 60 * 1000, often: 0.005, oftenMost: 0.015 } as const;

/** The share `LIFT` adds to a row's match: `pick` is the row's own, if it was picked. */
function liftOf(pick: SpotlightPick | undefined, now: number, needs: boolean): number {
  const picked = pick === undefined ? 0 : LIFT.recent * 0.5 ** (Math.max(0, now - pick.last) / LIFT.halfLife) + Math.min(LIFT.oftenMost, pick.count * LIFT.often);
  return 1 + picked + (needs ? LIFT.needs : 0);
}

/** A score lifted by a row's picks and whether it needs you (`LIFT`), by the row's key. */
type Rise = (key: string, needs?: boolean) => number;

/** How many sessions Recent lists before anything is typed: the rest are a few letters away. */
export const RECENT_LIMIT = 6;

/** How many settings a query lists, under the sessions and zones: the Settings window's own search lists them all. */
export const SETTINGS_LIMIT = 5;

/** The heading the settings found are listed under. */
export const SETTINGS_GROUP = 'Settings';

/** The heading the session windows that are open or minimised are listed under, above every other group. */
const WINDOWS_GROUP = 'Windows';

/** The heading the crew prefabs found are listed under, below the actions: picking one opens its prompt box. */
export const CREWS_GROUP = 'Crews';

/** The heading the actions found are listed under, above the settings. */
export const ACTIONS_GROUP = 'Actions';

/** The heading the boards found are listed under, to switch to, above the sessions and zones. */
export const BOARDS_GROUP = 'Boards';

/**
 * What ⌘K can do besides jump: the name it is found by, the other words that find it, and whether Classic offers it
 * too (the rest are the Simplified design's).
 */
const ACTIONS: readonly { action: SpotlightAction; name: string; sub: string; also: string; classic?: true; key?: KeyId }[] = [
  { action: 'newAgent', name: 'New agent', sub: 'Start an agent in a zone', also: 'start create run' },
  { action: 'openSettings', name: 'Open Settings', sub: 'Settings window', also: 'preferences options' },
  { action: 'parkThought', name: 'Park a thought', sub: 'A line at the back of your queue', also: 'note idea later remember jot', classic: true, key: 'move.parkThought' },
  { action: 'newWhiteboard', name: 'New whiteboard', sub: 'On the board shown, for you and your agents', also: 'draw sketch canvas diagram', classic: true, key: 'make.whiteboard' },
  { action: 'newBoard', name: 'New board…', sub: 'A board of its own for a repo or project', also: 'create add make space project workspace', classic: true },
  // The board shown's: its sub line names it.
  { action: 'pauseBoard', name: 'Pause board…', sub: 'its agents rest, its clocks hold', also: 'stop hold rest sleep clocks', classic: true },
  { action: 'resumeBoard', name: 'Resume board', sub: 'wake the agents its pause rested', also: 'unpause wake start continue', classic: true },
];

/**
 * The switcher's rows for `query`. Before anything is typed: the agents that need you, then the other sessions most
 * recently active, then the zones, leaving out an empty group. Once something is: the sessions and zones that match,
 * best first. Each field's score is weighted (`FIELD_WEIGHTS`): the name, then the issue or pull request number, what
 * the agent is for, the branch, the pull request's title, the zone, the status line and the last thing it said; a row
 * that matched outside its name carries a labelled snippet of the field. Among rows matched as well, one that needs
 * you, or was picked in ⌘K lately or often (`picks`), comes first. Then, under Settings, the few settings
 * sections and controls that match best. A `zone:`, `pr:` or `issue:` prefix gives one list, narrowed to it and
 * ranked on the rest of the query; a lone colon, or a colon and the start of a prefix, gives the Filters group.
 *
 * Under the Simplified design (`simplified`) there is more: a Windows group leads, with the session windows that are
 * open, then minimised, then out in their own window (the view's own last), before typing and for those whose name
 * matches once something is typed, and a session with a window is listed there only; and once something is typed an
 * Actions group, with New agent (where one can start) and Open Settings, comes above Settings. Classic has no Windows
 * group, and its Actions group holds Park a thought alone.
 *
 * With the boards (`boards`, and `board`, the one shown), the sessions, zones and items found come from every board:
 * the board shown's first, each part ranked as above, and another board's rows carry its chip (`SpotlightRow.board`).
 * Before typing, Needs you lists the agents of every board not muted, the board shown's first; Recent and Zones are the
 * board shown's. Once something is typed a Boards group, the other boards whose name matches, comes before the
 * sessions, and New board… is among the actions; `b:` lists only the boards, the one shown too.
 */
export function spotlightGroups(query: string, sources: SpotlightSources): SpotlightGroup[] {
  const { agents, shells, shows, windows = [], current, canStartAgent = false, prefabs = [], drafts = [], simplified = false, windowsListed = simplified, extended = extendedShortcuts(), huddleItems = [], openPullRequests = [], pastedPullRequest, reviewed, boards = [], board, picks, now = Date.now(), chats } = sources;
  const rise: Rise = (key, needs = false) => liftOf(picks?.get(key), now, needs);
  const zones = board === undefined ? sources.zones : sources.zones.filter((zone) => zone.boardId === board);
  const allZones = sources.zones;
  const zoneName = (zoneId: string | null) => (zoneId === null ? 'Loose' : (allZones.find((zone) => zone.id === zoneId)?.name ?? 'Loose'));
  const homeOf = (subject: SpotlightSubject) => boardOfSubject(subject, sources);
  const here = (row: SpotlightRow) => board === undefined || homeOf(row.subject) === board;
  /** The row with its board's chip, when that is another board than the one shown. */
  const chipped = (row: SpotlightRow): SpotlightRow => {
    const other = here(row) ? undefined : boards.find((each) => each.id === homeOf(row.subject));
    return other === undefined ? row : { ...row, board: { id: other.id, name: other.name, color: other.color } };
  };
  /** The rows chipped, the board shown's first, each part in the order it was. */
  const homeFirst = (rows: readonly SpotlightRow[]): SpotlightRow[] => rows.map(chipped).sort((a, b) => Number(a.board !== undefined) - Number(b.board !== undefined));
  const muted = new Set(boards.filter((each) => each.muted).map((each) => each.id));
  // A helper is on its huddle's board: its huddle is where it is, as a zone is another agent's.
  const placeOf = (agent: Agent) => (agent.huddle === null ? undefined : huddleName(agent.huddle, agents)) ?? zoneName(agent.zoneId);
  // A shell that is a tab is its owner's window's, not a tile of its own.
  const tiles = shells.filter((shell) => shell.owner === null);
  const wanted = query.trim();
  // Under the Simplified design a session with a window on the board is listed once, under Windows, whatever it asks.
  const listed = windowsListed ? windowSessions(windows) : new Set<string>();
  const windowRows = (match: (name: string) => readonly number[] | undefined): { id: string; row: SpotlightRow }[] => {
    if (!windowsListed) return [];
    const found: { score: number; id: string; row: SpotlightRow }[] = [];
    for (const entry of windows) {
      const agent = entry.kind === 'session' ? agents.find((each) => each.sessionId === entry.id) : undefined;
      const shell = entry.kind === 'shell' ? tiles.find((each) => each.id === entry.id) : undefined;
      const base = agent !== undefined ? agentRow(agent, placeOf, [], shows, reviewed) : shell !== undefined ? shellRow(shell, zoneName, []) : undefined;
      if (base === undefined) continue;
      const marks = match(base.name);
      if (marks === undefined) continue;
      // The session the view shows already goes last: ↵ on it only closes, so the others are the ones to reach.
      const score = PLACEMENT_ORDER.indexOf(entry.placement) + (entry.id === current ? PLACEMENT_ORDER.length : 0);
      found.push({ score, id: entry.id, row: chipped({ ...base, key: `window:${entry.id}`, sub: joined(PLACEMENT_LABELS[entry.placement], base.sub), marks, window: entry.placement }) });
    }
    // Open before minimised before out in an OS window; the order they were opened within each.
    return found.sort((a, b) => a.score - b.score);
  };
  if (wanted === '') {
    // Every board's that is not muted, as a muted board raises no alert (the dock leaves them out too); the board
    // shown's whatever it is. The board menu's Boards section still lists a muted board, greyed.
    const needing = agents.filter((agent) => {
      if (!needsYouNow(agent, shows) || listed.has(agent.sessionId)) return false;
      const home = homeOf({ kind: 'agent', agent });
      return home === board || home === undefined || !muted.has(home);
    });
    const rest = [
      ...agents.filter((agent) => !needsYouNow(agent, shows) && !listed.has(agent.sessionId)).map((agent) => ({ at: agent.finishedAt ?? agent.createdAt, row: agentRow(agent, placeOf, [], shows, reviewed) })),
      ...tiles.filter((shell) => !listed.has(shell.id)).map((shell) => ({ at: shell.createdAt, row: shellRow(shell, zoneName, []) })),
    ].filter(({ row }) => here(row));
    const recent = rest.sort((a, b) => b.at.localeCompare(a.at)).slice(0, RECENT_LIMIT);
    const groups: SpotlightGroup[] = [
      { label: WINDOWS_GROUP, rows: windowRows(() => []).map(({ row }) => row) },
      // A narrow column beside Recent: what it asks, without its zone.
      { label: NEEDS_YOU_GROUP, rows: homeFirst(needing.map((agent) => ({ ...agentRow(agent, placeOf, [], shows, reviewed), sub: askOf(agent) }))) },
      { label: RECENT_GROUP, rows: recent.map(({ row }) => row) },
      { label: 'Zones', rows: [...zones].sort((a, b) => a.name.localeCompare(b.name)).map((zone) => zoneRow(zone, agents, tiles, [])) },
    ];
    return groups.filter((group) => group.rows.length > 0);
  }

  // A colon alone, or a colon and the start of a filter's name, offers the filters.
  if (wanted.startsWith(':')) {
    const typed = wanted.slice(1).toLowerCase();
    const offered = FILTERS.filter(({ prefix }) => prefix.startsWith(typed) && (prefix !== 'b:' || boards.length > 0));
    if (offered.length > 0) return [{ label: FILTERS_GROUP, rows: offered.map(({ prefix, sub }) => ({ key: `filter:${prefix}`, subject: { kind: 'filter', prefix }, name: prefix, sub, marks: [] })) }];
  }
  // A pasted link is the page it names: a pull request's in its PR tab, or the page itself.
  const pasted = linkRows(wanted, openPullRequests, pastedPullRequest);
  if (pasted !== undefined) return [{ rows: pasted }];

  const { filters, rest } = parseFilters(wanted, boards.length > 0);
  const boardFilter = filters.find((filter) => filter.prefix === 'b:');
  if (boardFilter !== undefined) return [{ label: BOARDS_GROUP, rows: boardRows([boardFilter.value, rest].filter((part) => part !== '').join(' '), { boards, board, agents, zones: allZones, shows, withShown: true }) }].filter((group) => group.rows.length > 0);
  const onBoard = filters.length > 0 ? homeFirst(filteredRows(filters, rest, { agents, tiles, zoneName, placeOf, shows, reviewed })) : [];
  if (filters.length === 1 && filters[0]!.prefix === 'pr:' && openPullRequests.length > 0) return pullRequestGroups(filters[0]!.value, rest, onBoard, agents, openPullRequests);
  if (filters.length > 0) return [{ rows: onBoard }];

  // The windows that match lead, in their own group, whatever else matches better: they are what is on screen. A
  // session whose window matched is listed there only; one that matched by its branch or issue, or only by a typo,
  // stays in the list, ranked with the rest, as a near miss is no reason to lead.
  const matchedWindows = windowRows((name) => rowMatch(wanted, name, [], false)?.marks);
  const inWindows = new Set(matchedWindows.map(({ id }) => id));
  const ranked: { score: number; row: SpotlightRow }[] = [];
  const consider = (name: string, fields: readonly Field[], row: (marks: readonly number[]) => SpotlightRow, needs = false) => {
    const best = rowMatch(wanted, name, fields);
    if (best === undefined) return;
    const base = row(best.marks);
    ranked.push({ score: best.score * rise(base.key, needs), row: best.snippet === undefined ? base : { ...base, snippet: best.snippet } });
  };
  for (const agent of agents) {
    if (inWindows.has(agent.sessionId)) continue;
    consider(agent.name, agentFields(agent, zoneName), (marks) => agentRow(agent, placeOf, marks, shows, reviewed), needsYouNow(agent, shows));
  }
  for (const shell of tiles) {
    if (inWindows.has(shell.id)) continue;
    consider(shell.name, [{ text: zoneName(shell.zoneId), weight: FIELD_WEIGHTS.zone, label: 'zone' }], (marks) => shellRow(shell, zoneName, marks));
  }
  for (const zone of allZones) consider(zone.name, [], (marks) => zoneRow(zone, agents, tiles, marks));
  // The documents agents showed, by title, and the hand-off docs they recorded, by file: listed with their agents, not
  // on the board, so ⌘K finds them.
  for (const agent of agents) {
    for (const document of agent.docs) {
      consider(document.title, [], (marks) => ({ key: `document:${document.id}`, subject: { kind: 'document', surface: documentSurfaceOf(document), agent }, name: document.title, sub: joined('Document', agent.name, placeOf(agent)), marks }));
    }
    for (const { item } of docSection(agent).rows) {
      const name = docName(item.path);
      consider(name, [], (marks) => ({ key: `doc:${agent.sessionId}:${item.path}`, subject: { kind: 'document', surface: docSurfaceOf(agent.sessionId, item.path), agent }, name, sub: joined('Hand-off doc', agent.name, placeOf(agent)), marks }));
    }
  }
  for (const item of huddleItems) {
    const huddle = typeof item.huddle === 'string' ? item.huddle : null;
    const where = huddle === null ? undefined : huddleName(huddle, agents);
    const words = itemWords(item);
    if (huddle === null || where === undefined || words === '') continue;
    consider(words, [], (marks) => ({ key: `item:${item.id}`, subject: { kind: 'item', item, huddle }, name: words, sub: joined(itemKindTitle(item.kind), where), marks }));
  }
  ranked.sort((a, b) => b.score - a.score || a.row.name.localeCompare(b.row.name));
  // What was said ranks below every match of a name or a field: a word an agent once used is the weakest reason to list it.
  const listedAgents = new Set([...inWindows, ...ranked.flatMap(({ row }) => (row.subject.kind === 'agent' ? [row.subject.agent.sessionId] : []))]);
  const said = chatRows(chats, agents, listedAgents, now, (agent) => agentRow(agent, placeOf, [], shows, reviewed));
  const groups: SpotlightGroup[] = [
    { label: matchedWindows.length > 0 ? WINDOWS_GROUP : undefined, rows: matchedWindows.map(({ row }) => row) },
    { label: BOARDS_GROUP, rows: boardRows(wanted, { boards, board, agents, zones: allZones, shows, withShown: false }) },
    { rows: [...homeFirst(ranked.map(({ row }) => row)), ...homeFirst(said)] },
    { label: ACTIONS_GROUP, rows: actionRows(wanted, rise, { canStartAgent, simplified, extended, canMakeBoard: boards.length > 0, shown: boards.find((each) => each.id === board) }) },
    { label: CREWS_GROUP, rows: [...draftRows(wanted, drafts, rise), ...(canStartAgent ? crewRows(wanted, prefabs, rise) : [])] },
    { label: SETTINGS_GROUP, rows: settingRows(wanted, simplified, rise) },
  ];
  return groups.filter((group) => group.rows.length > 0);
}

/**
 * A row for each agent whose conversation matched and that isn't `listed` already, in the order the search found them
 * (the latest match first), its first message as its snippet: `chat · 2 h`.
 */
function chatRows(chats: ChatSearchResult | undefined, agents: readonly Agent[], listed: ReadonlySet<string>, now: number, row: (agent: Agent) => SpotlightRow): SpotlightRow[] {
  return (chats?.sessions ?? []).flatMap(({ sessionId, hits }) => {
    const agent = agents.find((each) => each.sessionId === sessionId);
    if (agent === undefined || listed.has(sessionId) || hits.length === 0) return [];
    const snippets = hits.map((hit) => chatSnippet(hit, now));
    return [{ ...row(agent), snippet: snippets[0], hits: snippets }];
  });
}

/**
 * What an earlier chat search found that holds every word of `words` too, its marks dropped as they were another
 * query's: shown while the search for `words` runs.
 */
export function stillFound(result: ChatSearchResult, words: string): ChatSearchResult {
  const wanted = words.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const holds = (text: string) => {
    const lower = text.toLowerCase();
    return wanted.every((word) => lower.includes(word));
  };
  return {
    sessions: result.sessions.flatMap((session) => {
      const hits = session.hits.filter((hit) => holds(hit.text)).map((hit) => ({ ...hit, marks: [] }));
      return hits.length === 0 ? [] : [{ ...session, hits }];
    }),
  };
}

/** A conversation's message as a row's snippet. */
function chatSnippet(hit: ChatSearchHit, now: number): SpotlightSnippet {
  return {
    label: 'chat',
    text: hit.text,
    marks: hit.marks,
    ...(hit.who === 'agent' ? {} : { who: hit.who }),
    ...(hit.at === null ? {} : { ago: ago(hit.at, now, 'short'), messageAt: hit.at }),
  };
}

/**
 * Whether "New agent named …" leads the list, so ↵ starts it: unless what was typed is in a crew's name, when ↵ opens
 * that crew and it is offered last. A match only on what a crew is for doesn't count: `build` may well name an agent.
 */
export const newAgentLeads = (groups: readonly SpotlightGroup[]): boolean => !groups.some((group) => group.label === CREWS_GROUP && group.rows.some((row) => row.marks.length > 0));

/** The prefabs whose name, or what it is for, holds `wanted`, and the library: `crew` alone finds them all. */
function crewRows(wanted: string, prefabs: NonNullable<SpotlightSources['prefabs']>, rise: Rise): SpotlightRow[] {
  const found: { score: number; row: SpotlightRow }[] = [];
  const consider = (key: string, prefab: string | null, name: string, sub: string, also: string, describe = false) => {
    const named = fuzzyMatch(wanted, name, true);
    const other = fuzzyMatch(wanted, also, true);
    const score = Math.max(named?.score ?? 0, (other?.score ?? 0) * FIELD_WEIGHTS.also);
    if (score > 0) found.push({ score: score * rise(key), row: { key, subject: describe ? { kind: 'crew', prefab, describe } : { kind: 'crew', prefab }, name, sub, marks: named?.positions ?? [] } });
  };
  for (const { name, purpose } of prefabs) consider(`crew:${name}`, name, name, purpose, `crew prefab ${purpose}`);
  consider('crew-library', null, 'Crew library', 'Every crew prefab, to start, edit or make one', 'prefab team');
  consider('crew-describe', null, 'Describe a crew…', 'An agent drafts a crew prefab from what you say', 'prefab draft team write', true);
  return found.sort((a, b) => b.score - a.score).map(({ row }) => row);
}

/** The drafts whose name holds `wanted`, or all of them for `draft`: picking one opens it on its board, to review. */
function draftRows(wanted: string, drafts: NonNullable<SpotlightSources['drafts']>, rise: Rise): SpotlightRow[] {
  const found: { score: number; row: SpotlightRow }[] = [];
  for (const { id, name, drafter } of drafts) {
    const named = fuzzyMatch(wanted, name, true);
    const other = fuzzyMatch(wanted, `crew prefab draft ${drafter}`, true);
    const score = Math.max(named?.score ?? 0, (other?.score ?? 0) * FIELD_WEIGHTS.also);
    if (score > 0) found.push({ score: score * rise(`crew-draft:${id}`), row: { key: `crew-draft:${id}`, subject: { kind: 'crew', prefab: null, draft: id }, name, sub: `Draft by ${drafter}, to review`, marks: named?.positions ?? [] } });
  }
  return found.sort((a, b) => b.score - a.score).map(({ row }) => row);
}

/**
 * The boards whose name holds `wanted` as a run of letters, in the user's order, or all of them for nothing; the one
 * shown only `withShown`, as the `b:` filter lists it. Each says how many of its agents need you, as the board menu counts
 * them (`needsYouAcrossBoards`: a paused board other than the one shown counts none), and switches to it.
 */
function boardRows(wanted: string, { boards, board, agents, zones, shows, withShown }: { boards: readonly Board[]; board: string | undefined; agents: readonly Agent[]; zones: readonly Zone[]; shows: NeedsYouShows; withShown: boolean }): SpotlightRow[] {
  const found: { score: number; position: number; row: SpotlightRow }[] = [];
  const needs = needsYouAcrossBoards(boards, agents, shows, board, zones).byBoard;
  for (const each of boards) {
    if (each.id === board && !withShown) continue;
    const named = wanted === '' ? { score: 1, positions: [] } : fuzzyMatch(wanted, each.name, true);
    if (named === undefined) continue;
    const needing = needs.get(each.id) ?? 0;
    const what = each.id === board ? 'This board' : each.pausedAt === null ? 'Switch board' : 'Paused · Switch board';
    const sub = joined(needing === 0 ? '' : `${needing} need${needing === 1 ? 's' : ''} you`, what);
    found.push({ score: named.score, position: each.position, row: { key: `board:${each.id}`, subject: { kind: 'board', board: each }, name: each.name, sub, marks: named.positions } });
  }
  return found.sort((a, b) => b.score - a.score || a.position - b.position).map(({ row }) => row);
}

/**
 * The board a row's subject is on, by the board rule (`sessionBoard`): a session in a zone is on its zone's board, a loose one
 * on its own, and one with neither on `board`, the one shown; a zone on its own; an item on a huddle's board, or a
 * document, on its agent's. Undefined for anything on no board (a setting, a pull request), or with no `board` given.
 */
export function boardOfSubject(subject: SpotlightSubject, { zones, board, agents = [] }: { zones: readonly Zone[]; board?: string; agents?: readonly Agent[] }): string | undefined {
  if (board === undefined) return undefined;
  const onBoard = (session: { zoneId: string | null; boardId?: string }): string => sessionBoard(session, zones, board);
  switch (subject.kind) {
    case 'agent':
      return onBoard(subject.agent);
    case 'shell':
      return onBoard(subject.shell);
    case 'zone':
      return subject.zone.boardId;
    case 'document':
      return onBoard(subject.agent);
    case 'item': {
      const chat = agents.find((agent) => agent.sessionId === subject.huddle);
      return chat === undefined ? board : onBoard(chat);
    }
    case 'board':
      return subject.board.id;
    default:
      return undefined;
  }
}

/**
 * Whether an action is offered here: New agent where one can start, New board with the boards, New whiteboard on the board shown, and Pause or Resume board
 * as that board is (neither on a flow board, which holds no whiteboards and has no agents to pause).
 */
function offered(action: SpotlightAction, { canStartAgent, canMakeBoard, shown }: ActionsHere): boolean {
  switch (action) {
    case 'newAgent':
      return canStartAgent;
    case 'newWhiteboard':
      return shown !== undefined && shown.kind !== 'flow';
    case 'newBoard':
      return canMakeBoard;
    case 'pauseBoard':
      return shown !== undefined && shown.kind !== 'flow' && shown.pausedAt === null;
    case 'resumeBoard':
      return shown !== undefined && shown.kind !== 'flow' && shown.pausedAt !== null;
    default:
      return true;
  }
}

interface ActionsHere {
  canStartAgent: boolean;
  simplified: boolean;
  extended: boolean;
  canMakeBoard: boolean;
  /** The board shown, which New whiteboard and Pause or Resume board act on; none in a window without the boards. */
  shown: Board | undefined;
}

/** The actions whose name or other words hold `wanted`, a match in the name first. */
function actionRows(wanted: string, rise: Rise, here: ActionsHere): SpotlightRow[] {
  const { simplified, extended, shown } = here;
  const found: { score: number; row: SpotlightRow }[] = [];
  for (const { action, name, sub: what, also, classic, key: id } of ACTIONS) {
    if (!offered(action, here) || (!simplified && classic !== true)) continue;
    // Its key, while it works: with the extended keys off it is only here. A board's action names the board.
    const said = (action === 'pauseBoard' || action === 'resumeBoard') && shown !== undefined ? `${shown.name}: ${what}` : what;
    const sub = id !== undefined && isActive(binding(id), extended, simplified) ? `${said} · ${keyText(id)}` : said;
    const named = fuzzyMatch(wanted, name, true);
    const other = fuzzyMatch(wanted, also, true);
    const score = Math.max(named?.score ?? 0, (other?.score ?? 0) * FIELD_WEIGHTS.also);
    if (score > 0) found.push({ score: score * rise(`action:${action}`), row: { key: `action:${action}`, subject: { kind: 'action', action }, name, sub, marks: named?.positions ?? [] } });
  }
  return found.sort((a, b) => b.score - a.score).map(({ row }) => row);
}

/**
 * The settings sections and controls that hold `wanted` where the Settings window's search looks (`searchSettings`): a
 * section's name or its group's, a control's label or its other words, as a whole run of letters, case and accents
 * aside. Unlike the window, which lists every section found, these are ranked, a match in the name first, and cut to
 * `SETTINGS_LIMIT`. Each opens its section.
 */
function settingRows(wanted: string, simplified: boolean, rise: Rise): SpotlightRow[] {
  const needle = searchable(wanted);
  const found: { score: number; row: SpotlightRow }[] = [];
  const consider = (key: string, pane: string, name: string, sub: string, also?: string) => {
    const named = fuzzyMatch(needle, searchable(name), true);
    const other = also === undefined ? undefined : fuzzyMatch(needle, searchable(also), true);
    const score = Math.max(named?.score ?? 0, (other?.score ?? 0) * FIELD_WEIGHTS.also);
    if (score > 0) found.push({ score: score * rise(`setting:${key}`), row: { key: `setting:${key}`, subject: { kind: 'setting', pane }, name, sub, marks: named?.positions ?? [] } });
  };
  for (const group of SETTINGS_GROUPS) {
    for (const section of drawnSections(group, simplified)) {
      const pane = `${group.id}.${section.id}`;
      consider(pane, pane, section.name, `Settings · ${group.name}`, group.name);
      for (const control of controlsIn(pane, simplified)) consider(control.id, pane, control.label, `Settings · ${group.name} › ${section.name}`, control.also);
    }
  }
  found.sort((a, b) => b.score - a.score || a.row.name.localeCompare(b.row.name));
  return found.slice(0, SETTINGS_LIMIT).map(({ row }) => row);
}

/** Where a window is, in the order the Windows group lists them: on the board, minimised, then out in its own window. */
const PLACEMENT_ORDER: readonly Placement[] = ['shown', 'docked', 'popped'];

/** What a window row's sub line starts with: where its window is. */
const PLACEMENT_LABELS: Record<Placement, string> = { shown: 'Open', docked: 'Minimised', popped: 'In its own window' };

/** The ids of the sessions and shells that have a window on the board or out. */
const windowSessions = (windows: SessionWindows): ReadonlySet<string> => new Set(windows.filter((entry) => entry.kind !== 'tabs').map((entry) => entry.id));

/**
 * A field other than the name to match: its text, how much a match in it counts, whether only a whole run of letters
 * does, and its label on the row's snippet. `match`, if given, is the part of `text` matched (a PR's number in
 * `#571 Its title`), from `offset` on.
 */
interface Field {
  text: string | null | undefined;
  weight: number;
  label: SnippetLabel;
  runOnly?: boolean;
  match?: { text: string; offset: number };
}

/** How much a match in each field counts against one in the name. */
const FIELD_WEIGHTS = { issue: 0.9, pr: 0.9, purpose: 0.85, branch: 0.8, prTitle: 0.75, zone: 0.7, role: 0.65, status: 0.6, said: 0.5, also: 0.7 } as const;

/** How far into a snippet its first matched letter may sit before the start is cut to an ellipsis. */
const SNIPPET_LEAD = 24;

/** The pull request a row and a `pr:` filter go by: the newest from its branch, else one its work went into. */
const pullRequestOf = (agent: Agent) => agent.pullRequests?.[0] ?? agent.pushedPullRequests?.[0];

/** Prose on one line, as a snippet shows it and its marks count. */
const flat = (text: string | null | undefined) => text?.replace(/\s+/g, ' ').trim();

/** An agent's role as the app shows it (`Follow-up reviewer`, a custom role's own name); undefined for none, or a custom one unnamed. */
const roleOf = (agent: Agent) => (agent.role && (agent.role !== 'custom' || agent.roleName) ? roleText(agent.role, agent.roleName ?? null) : undefined);

/** The fields an agent is found by besides its name, in the order they rank (`FIELD_WEIGHTS`). */
function agentFields(agent: Agent, zoneName: (zoneId: string | null) => string): Field[] {
  const pr = pullRequestOf(agent);
  const prText = pr === undefined ? undefined : `#${pr.number} ${flat(pr.title)}`;
  const issueText = agent.issue === null ? undefined : `${agent.issue.id} ${flat(agent.issue.title)}`;
  return [
    { text: issueText, weight: FIELD_WEIGHTS.issue, label: 'issue', match: agent.issue === null ? undefined : { text: agent.issue.id, offset: 0 } },
    // A number matches only as a run: 51 is not in #571.
    { text: prText, weight: FIELD_WEIGHTS.pr, label: 'PR', runOnly: true, match: pr === undefined ? undefined : { text: `#${pr.number}`, offset: 0 } },
    { text: flat(agent.purpose), weight: FIELD_WEIGHTS.purpose, label: 'desc', runOnly: true },
    { text: agent.branch, weight: FIELD_WEIGHTS.branch, label: 'branch' },
    { text: prText, weight: FIELD_WEIGHTS.prTitle, label: 'PR', runOnly: true, match: pr === undefined ? undefined : { text: flat(pr.title)!, offset: `#${pr.number} `.length } },
    { text: zoneName(agent.zoneId), weight: FIELD_WEIGHTS.zone, label: 'zone' },
    { text: roleOf(agent), weight: FIELD_WEIGHTS.role, label: 'role', runOnly: true },
    // Prose holds most letters somewhere: only a whole run of them counts.
    { text: flat(agent.status?.summary), weight: FIELD_WEIGHTS.status, label: 'status', runOnly: true },
    { text: flat(agent.ask?.question ?? agent.lastMessage), weight: FIELD_WEIGHTS.said, label: 'said', runOnly: true },
  ];
}

/** How a row matched: its score, the letters of its name matched, and the labelled snippet of a field when one did. */
interface RowMatch {
  score: number;
  marks: number[];
  snippet?: SpotlightSnippet;
}

/**
 * How much a match word by word counts against the same letters matched as one run, as a phrase typed whole fits
 * better; a little more when the words are in the name in the order typed.
 */
const WORDS_WEIGHT = { inOrder: 0.92, anyOrder: 0.9 } as const;

/**
 * How well `wanted` matches a row by its name (weight 1) and `fields`: the better of the whole of it matched in one
 * place, and each of its words matched on its own, in any order, in the name or a field. The name's letters are marked
 * even when a field scored better; a row whose best match was outside the name carries the labelled snippet of that
 * field, or, word by word, of the field its words scored most in, with each of them marked. A one-letter word beside a
 * longer one is left out, as nearly every row has that letter somewhere. Without `typos`, none is forgiven. Undefined
 * if nothing matches.
 */
function rowMatch(wanted: string, name: string, fields: readonly Field[], typos = true): RowMatch | undefined {
  const whole = placeMatch(wanted, name, fields, typos);
  const typed = wanted.split(/\s+/).filter((word) => word !== '');
  if (typed.length < 2) return whole;
  const words = typed.some((word) => word.length > 1) ? typed.filter((word) => word.length > 1) : typed;
  let score = 0;
  const marks: number[] = [];
  const snippets = new Map<string, { score: number; snippet: SpotlightSnippet }>();
  let inOrder = true;
  for (const word of words) {
    const found = placeMatch(word, name, fields, typos);
    if (found === undefined) return whole;
    score += found.score;
    inOrder &&= found.marks.length > 0 && (marks.length === 0 || found.marks[0]! > marks.at(-1)!);
    marks.push(...found.marks);
    if (found.snippet === undefined) continue;
    const key = `${found.snippet.label}\n${found.snippet.text}`;
    const before = snippets.get(key);
    snippets.set(key, before === undefined ? { score: found.score, snippet: found.snippet } : { score: before.score + found.score, snippet: { ...before.snippet, marks: [...before.snippet.marks, ...found.snippet.marks] } });
  }
  const snippet = [...snippets.values()].sort((a, b) => b.score - a.score)[0]?.snippet;
  const split: RowMatch = { score: (score / words.length) * WORDS_WEIGHT[inOrder ? 'inOrder' : 'anyOrder'], marks: [...new Set(marks)].sort((a, b) => a - b), ...(snippet === undefined ? {} : { snippet: { ...snippet, marks: [...new Set(snippet.marks)].sort((a, b) => a - b) } }) };
  return whole !== undefined && whole.score >= split.score ? whole : split;
}

/** `wanted` matched in one place: the name, or the field it scores best in, weighted, with that field's snippet. */
function placeMatch(wanted: string, name: string, fields: readonly Field[], typos: boolean): RowMatch | undefined {
  const named = fuzzyMatch(wanted, name, false, typos);
  const marks = named?.positions ?? [];
  let best: RowMatch = { score: named?.score ?? 0, marks };
  for (const field of fields) {
    if (!field.text) continue;
    const part = field.match ?? { text: field.text, offset: 0 };
    const found = fuzzyMatch(wanted, part.text, field.runOnly, typos);
    const score = (found?.score ?? 0) * field.weight;
    if (found === undefined || score <= best.score) continue;
    best = { score, marks, snippet: snippetOf(field.label, field.text, found.positions.map((at) => at + part.offset)) };
  }
  return best.score === 0 ? undefined : best;
}

/** A snippet of `text` with `marks`: cut at a word before the first mark to an ellipsis, should it sit far in. */
function snippetOf(label: SnippetLabel, text: string, marks: readonly number[]): SpotlightSnippet {
  const first = marks[0] ?? 0;
  if (first <= SNIPPET_LEAD) return { label, text, marks };
  const space = text.lastIndexOf(' ', first - SNIPPET_LEAD / 2);
  const from = space === -1 ? first - SNIPPET_LEAD / 2 : space + 1;
  return { label, text: `…${text.slice(from)}`, marks: marks.map((at) => at - from + 1) };
}

/** A colon prefix and what was typed after it, as `parseFilters` reads them. */
export interface SpotlightFilter {
  prefix: FilterPrefix;
  value: string;
}

/**
 * The filters in what was typed, and the words left to rank by: `zone:hiit review` is the zone filter `hiit` and
 * `review`. A filter's value runs to the next space; it may be empty (`pr:` alone keeps any agent with a pull request).
 */
export function parseFilters(query: string, withBoards = false): { filters: SpotlightFilter[]; rest: string } {
  const filters: SpotlightFilter[] = [];
  const words: string[] = [];
  for (const word of query.trim().split(/\s+/)) {
    const prefix = FILTERS.find((filter) => word.toLowerCase().startsWith(filter.prefix) && (withBoards || filter.prefix !== 'b:'))?.prefix;
    if (prefix === undefined) words.push(word);
    else filters.push({ prefix, value: word.slice(prefix.length) });
  }
  return { filters, rest: words.join(' ') };
}

/**
 * The sessions every filter keeps, ranked by `rest` as the list is (most recently active first with nothing left), each
 * with the field a `pr:` or `issue:` filter kept it by as its snippet. Only `zone:` keeps a shell.
 */
function filteredRows(
  filters: readonly SpotlightFilter[],
  rest: string,
  {
    agents,
    tiles,
    zoneName,
    placeOf,
    shows,
    reviewed,
  }: { agents: readonly Agent[]; tiles: readonly Shell[]; zoneName: (zoneId: string | null) => string; placeOf: (agent: Agent) => string; shows: NeedsYouShows; reviewed: SpotlightSources['reviewed'] },
): SpotlightRow[] {
  const inZone = (zoneId: string | null, value: string) => value === '' || zoneName(zoneId).toLowerCase().includes(value.toLowerCase());
  const holds = (value: string, ...texts: (string | undefined)[]) => value === '' || texts.some((text) => text !== undefined && fuzzyMatch(value, text, true) !== undefined);
  const found: { score: number; at: string; row: SpotlightRow }[] = [];
  for (const agent of agents) {
    let kept: SpotlightSnippet | undefined;
    const keeps = filters.every(({ prefix, value }) => {
      if (prefix === 'zone:') return inZone(agent.zoneId, value);
      if (prefix === 'pr:') {
        const pr = pullRequestOf(agent);
        if (pr === undefined || !holds(value.replace(/^#/, ''), String(pr.number), pr.title)) return false;
        kept ??= { label: 'PR', text: `#${pr.number} ${flat(pr.title)}`, marks: [] };
        return true;
      }
      if (agent.issue === null || !holds(value, agent.issue.id, agent.issue.title)) return false;
      kept ??= { label: 'issue', text: `${agent.issue.id} ${flat(agent.issue.title)}`, marks: [] };
      return true;
    });
    if (!keeps) continue;
    const best: RowMatch | undefined = rest === '' ? { score: 1, marks: [] } : rowMatch(rest, agent.name, agentFields(agent, zoneName));
    if (best === undefined) continue;
    const snippet = best.snippet ?? kept;
    const row = agentRow(agent, placeOf, best.marks, shows, reviewed);
    found.push({ score: best.score, at: agent.finishedAt ?? agent.createdAt, row: snippet === undefined ? row : { ...row, snippet } });
  }
  if (filters.every(({ prefix }) => prefix === 'zone:')) {
    for (const shell of tiles) {
      if (!filters.every(({ value }) => inZone(shell.zoneId, value))) continue;
      const score = rest === '' ? 1 : (fuzzyMatch(rest, shell.name)?.score ?? 0);
      if (score > 0) found.push({ score, at: shell.createdAt, row: shellRow(shell, zoneName, rest === '' ? [] : (fuzzyMatch(rest, shell.name)?.positions ?? [])) });
    }
  }
  return found.sort((a, b) => b.score - a.score || b.at.localeCompare(a.at)).map(({ row }) => row);
}

/** Whether `text` is a web link, and so a page to open. */
const WEB_LINK = /^https?:\/\/[^\s/]+\.[^\s]*$/i;

/**
 * The rows for a pasted link: a pull request's opens its PR tab, named by its title and author once they are known,
 * with its page in a web tab under it; any other web page, a web tab. Undefined for what isn't a web link.
 */
function linkRows(wanted: string, open: readonly OpenPullRequest[], read: SpotlightSources['pastedPullRequest']): SpotlightRow[] | undefined {
  if (!WEB_LINK.test(wanted)) return undefined;
  const ref = pullRequestOfUrl(wanted);
  if (ref === undefined) {
    return [{ key: `web:${wanted}`, subject: { kind: 'web', url: wanted }, name: wanted.replace(/^https?:\/\//i, '').replace(/\/$/, ''), sub: 'Open in a web tab', marks: [] }];
  }
  const same = (other: PullRequestRef) => pullRequestKey(other) === pullRequestKey(ref);
  const known = (read !== undefined && same(read) ? read : undefined) ?? open.find(same);
  const pr = { kind: 'pr' as const, pr: { ...ref, url: wanted } };
  return [
    known === undefined
      ? { key: `pr:${pullRequestKey(ref)}`, subject: pr, name: `${ref.repo}#${ref.number}`, sub: 'Pull request', marks: [] }
      : { key: `pr:${pullRequestKey(ref)}`, subject: pr, name: `#${ref.number} ${known.title}`, sub: joined(ref.repo, known.author === '' ? '' : `by ${known.author}`), marks: [] },
    // The page is GitHub's own, where a passkey sign-in may not work: say so rather than repeat the link.
    { key: `web:${wanted}`, subject: { kind: 'web', url: wanted }, name: 'Open the page instead', sub: 'In a web tab; GitHub may ask you to sign in', marks: [] },
  ];
}

/** What ⌘K says under a `pr:` filter when the open pull requests couldn't be read, `failed` saying why; else nothing. */
export function pullRequestsNote(query: string, failed: string | undefined): string | undefined {
  if (failed === undefined || !parseFilters(query).filters.some((filter) => filter.prefix === 'pr:')) return undefined;
  return `Couldn't read GitHub's open PRs: ${failed}`;
}

/**
 * A `pr:` filter's groups beside the open pull requests of the board's repos: those whose review is asked of you, then
 * the agents with one (`onBoard`), then the rest of each repo's, its repo in the heading; the one an agent's row stands
 * for is listed only as that row. Each is narrowed to those the filter's `value` holds by number or title, and ranked by `rest` over
 * the title, branch and author.
 */
function pullRequestGroups(value: string, rest: string, onBoard: readonly SpotlightRow[], agents: readonly Agent[], open: readonly OpenPullRequest[]): SpotlightGroup[] {
  // The one each agent's row stands for; its others are listed as rows of their own.
  const theirs = new Set(agents.flatMap((agent) => {
    const ref = pullRequestOfUrl(pullRequestOf(agent)?.url ?? '');
    return ref === undefined ? [] : [pullRequestKey(ref)];
  }));
  const wanted = value.replace(/^#/, '');
  const ranked = open.flatMap((pr) => {
    if (wanted !== '' && fuzzyMatch(wanted, String(pr.number), true) === undefined && fuzzyMatch(wanted, pr.title, true) === undefined) return [];
    const best: RowMatch | undefined = rest === '' ? { score: 1, marks: [] } : rowMatch(rest, pr.title, [{ text: pr.branch, weight: FIELD_WEIGHTS.branch, label: 'branch' }, { text: pr.author, weight: FIELD_WEIGHTS.also, label: 'desc' }]);
    if (best === undefined) return [];
    const row: SpotlightRow = {
      key: `pr:${pullRequestKey(pr)}`,
      subject: { kind: 'pr', pr: { repo: pr.repo, number: pr.number, url: pr.url } },
      name: pr.title,
      sub: joined(`${pr.repo}#${pr.number}`, pr.author, pr.draft ? 'draft' : ''),
      marks: best.marks,
    };
    return [{ pr, score: best.score, row }];
  }).sort((a, b) => b.score - a.score);
  // The one an agent's row stands for is listed once, as that row in "On the board".
  const notTheirs = ranked.filter(({ pr }) => !theirs.has(pullRequestKey(pr)));
  const repos = [...new Set(notTheirs.filter(({ pr }) => !pr.reviewRequested).map(({ pr }) => pr.repo))].sort((a, b) => a.localeCompare(b));
  const groups: SpotlightGroup[] = [
    { label: REVIEW_REQUESTED_GROUP, rows: notTheirs.filter(({ pr }) => pr.reviewRequested).map(({ row }) => row) },
    { label: ON_THE_BOARD_GROUP, rows: onBoard },
    ...repos.map((repo) => ({ label: `Open in ${repo}`, rows: notTheirs.filter(({ pr }) => pr.repo === repo && !pr.reviewRequested).map(({ row }) => row) })),
  ];
  return groups.filter((group) => group.rows.length > 0);
}

/**
 * An agent's row: its sub line is what it asks while it needs you, else what it says it is for, else its zone and
 * branch.
 */
function agentRow(agent: Agent, placeOf: (agent: Agent) => string, marks: readonly number[], shows: NeedsYouShows, reviewed: SpotlightSources['reviewed']): SpotlightRow {
  const row = { key: `agent:${agent.sessionId}`, subject: { kind: 'agent', agent }, name: agent.name, marks } as const;
  if (needsYouNow(agent, shows)) return { ...row, sub: joined(placeOf(agent), askOf(agent)) };
  const reviews = reviewed?.get(agent.sessionId);
  if (reviews !== undefined) return { ...row, sub: joined(placeOf(agent), reviewedText(reviews)) };
  if (agent.purpose) return { ...row, sub: agent.purpose, purpose: true };
  return { ...row, sub: joined(placeOf(agent), agent.branch) };
}

/** What a reviewer's row says it reviews: "reviewed #418 · 3 findings", "reviewing #418" while it writes, or "review failed #418". */
function reviewedText(reviewed: ReviewedPullRequest): string {
  const number = reviewed.surface.number;
  if (reviewed.status === 'reviewing') return `reviewing #${number}`;
  if (reviewed.status === 'failed') return `review failed #${number}`;
  return `reviewed #${number} · ${reviewed.findings} finding${reviewed.findings === 1 ? '' : 's'}`;
}

/** A huddle's name, by its chat's session id: its issue's id, else its chat's name; undefined if that chat is no huddle's on the board. */
function huddleName(chatId: string, agents: readonly Agent[]): string | undefined {
  const chat = agents.find((agent) => agent.sessionId === chatId && agent.huddleChat);
  return chat === undefined ? undefined : (chat.issue?.id ?? chat.name);
}

/** What an item is called on its row's second line. */

/** The words an item is found by, on one line and cut short: a link's title, an issue's id and title, else its text; '' for none. */
function itemWords(item: BoardItem): string {
  const data = item.data as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === 'string' ? value : '');
  const words = item.kind === 'link' ? text(data.title) || text(data.url) : item.kind === 'issue' ? `${text(data.id)} ${text(data.title)}` : text(data.text);
  const line = flat(words) ?? '';
  return line.length > ITEM_WORDS_MAX ? `${line.slice(0, ITEM_WORDS_MAX - 1)}…` : line;
}

/** How long an item's row name may run before it is cut. */
const ITEM_WORDS_MAX = 80;

function shellRow(shell: Shell, zoneName: (zoneId: string | null) => string, marks: readonly number[]): SpotlightRow {
  return { key: `shell:${shell.id}`, subject: { kind: 'shell', shell }, name: shell.name, sub: joined(zoneName(shell.zoneId), shell.cwd), marks };
}

function zoneRow(zone: Zone, agents: readonly Agent[], shells: readonly Shell[], marks: readonly number[]): SpotlightRow {
  const agentCount = agents.filter((agent) => agent.zoneId === zone.id).length;
  const shellCount = shells.filter((shell) => shell.zoneId === zone.id).length;
  return { key: `zone:${zone.id}`, subject: { kind: 'zone', zone }, name: zone.name, sub: `${plural(agentCount, 'agent')} · ${plural(shellCount, 'shell')}`, marks };
}

/** What an agent that needs you asks: a permission, its question, a plan to review, or what it last said, on one line. */
function askOf(agent: Agent): string {
  // A permission comes before questions: it is what Needs you lists the agent for.
  const prompt = permissionPrompt(agent) ?? questionPrompt(agent);
  if (prompt?.questions != null) return `${REQUEST_WORDS.asks.tag}: ${prompt.questions[0]?.question ?? 'questions'}`;
  if (prompt !== undefined) return `${REQUEST_WORDS.permission.tag}: ${prompt.toolName}`;
  if (agent.ask !== null) return `${REQUEST_WORDS.asks.tag}: ${agent.ask.question}`;
  if (planPending(agent)) return REQUEST_WORDS.plan.tag;
  if (agent.flag !== null) return `${REQUEST_WORDS.flagged.tag}: ${agent.flag.reason}`;
  return agent.lastMessage?.replace(/\s+/g, ' ').trim() || 'waiting for you';
}

const joined = (...parts: string[]) => parts.filter((part) => part !== '').join(' · ');

/** Whether the letter at `index` starts a word: the first, or one after a space, dash, slash or other non-letter. */
const startsWord = (text: string, index: number) => index === 0 || !/[\p{L}\p{N}]/u.test(text[index - 1]!);

/**
 * How a match scores, best first: the whole text, then a run of the letters at its start or a word's (`start`, less the
 * further in), the first letters of words (`initials`), a run inside a word (`run`), letters scattered in order (at
 * most `scattered`), and a word with one typo (at most `typo`). Each tier stays above the next, whatever its position,
 * and with `LIFT` too.
 */
const SCORES = { exact: 160, start: 140, initials: 120, run: 105, scattered: { most: 90, least: 50 }, typo: 40 } as const;

/** How far into the text a match starts before that stops counting against it, so a tier stays above the next. */
const LEAD_LIMIT = 30;

/** The shortest word a typo is forgiven in, and in prose (`runOnly`), where short words differ by a letter more often. */
const TYPO_MIN = { name: 4, prose: 5 } as const;

/**
 * Whether `query`'s letters appear in `text`, ignoring case and accents, and how well (`SCORES`): as a whole run of
 * letters, the first letters of words in order, scattered in order, or, with `typos` and for a word of `TYPO_MIN`
 * letters or more, a whole word of `text` one typo away (`oneTypo`). Undefined if none, or with `runOnly`
 * (for prose, where most letters are somewhere, and a few start some words in order), if only initials or scattered
 * letters match.
 */
export function fuzzyMatch(query: string, text: string, runOnly = false, typos = true): { score: number; positions: number[] } | undefined {
  const needle = folded(query);
  const hay = folded(text);
  if (needle === '') return undefined;
  // A run: the first that starts a word, else the first.
  let best = -1;
  for (let at = hay.indexOf(needle); at !== -1; at = hay.indexOf(needle, at + 1)) {
    if (best === -1) best = at;
    if (startsWord(hay, at)) {
      best = at;
      break;
    }
  }
  const lead = (at: number) => Math.min(at, LEAD_LIMIT) * 0.1;
  if (best !== -1) {
    const positions = Array.from({ length: needle.length }, (_, offset) => best + offset);
    if (hay === needle) return { score: SCORES.exact, positions };
    return { score: startsWord(hay, best) ? SCORES.start - lead(best) : SCORES.run - lead(best), positions };
  }
  if (!runOnly) {
    const initials = inOrder(needle, hay, (at) => startsWord(hay, at));
    if (initials !== undefined) return { score: SCORES.initials - lead(initials[0]!), positions: initials };
    const positions = inOrder(needle, hay, () => true);
    if (positions !== undefined) {
      const gaps = positions.at(-1)! - positions[0]! - (positions.length - 1);
      const starts = positions.filter((at) => startsWord(hay, at)).length;
      return { score: Math.min(SCORES.scattered.most, Math.max(SCORES.scattered.least, 75 - gaps * 2 + starts * 3 - lead(positions[0]!))), positions };
    }
  }
  return typos ? typoMatch(needle, hay, runOnly ? TYPO_MIN.prose : TYPO_MIN.name) : undefined;
}

/** What isn't plain ASCII, the only part of a text that can have an accent or lower to more than one letter. */
// eslint-disable-next-line no-control-regex -- plain ASCII is what is left alone
const NOT_ASCII = /[^\x00-\x7f]/g;

/** `unit` with its accent off: its first letter apart. */
const unaccented = (unit: string): string => unit.normalize('NFD')[0] ?? unit;

/** A text folded as `fuzzyMatch` reads it (`foldedKeeping`), with what it keeps a million letters at most. */
const folded = foldedKeeping(1_000_000);

// eslint-disable-next-line no-control-regex -- plain ASCII has no accents to take off
const PLAIN = /^[\x00-\x7f]*$/;

/**
 * Folds a text to lower case with its accents off, a letter for a letter so positions in it are positions in the text.
 * Only what isn't ASCII is looked at letter by letter, as agents' lines nearly all hold a curly quote or a dash, and
 * each such text is folded once and kept, not again at every key. What is kept is `limit` letters at most, as an
 * agent's last message can be any length: a longer text isn't kept, and the rest are dropped when it is reached.
 * `kept()` is how many letters are kept now.
 */
export function foldedKeeping(limit: number): ((text: string) => string) & { kept: () => number } {
  const folds = new Map<string, string>();
  let kept = 0;
  const fold = (text: string): string => {
    if (PLAIN.test(text)) return text.toLowerCase();
    const known = folds.get(text);
    if (known !== undefined) return known;
    const made = foldedNow(text);
    if (text.length > limit) return made;
    if (kept + text.length > limit) {
      folds.clear();
      kept = 0;
    }
    folds.set(text, made);
    kept += text.length;
    return made;
  };
  return Object.assign(fold, { kept: () => kept });
}

/** `folded`, worked out. */
function foldedNow(text: string): string {
  const lower = text.toLowerCase();
  // A capital such as İ lowers to two letters: lower each on its own, keeping one.
  if (lower.length !== text.length) return text.replace(NOT_ASCII, (unit) => unaccented(unit.toLowerCase())).toLowerCase();
  return lower.replace(NOT_ASCII, unaccented);
}

/** The earliest places of `needle`'s letters in `hay`, in order, each where `fits`; undefined if one has none. */
function inOrder(needle: string, hay: string, fits: (at: number) => boolean): number[] | undefined {
  const positions: number[] = [];
  let from = 0;
  for (const letter of needle) {
    let at = hay.indexOf(letter, from);
    while (at !== -1 && !fits(at)) at = hay.indexOf(letter, at + 1);
    if (at === -1) return undefined;
    positions.push(at);
    from = at + 1;
  }
  return positions;
}

/**
 * The first word of `hay` a typo away from `needle`, with the letters of it in place as the positions, so a near miss
 * reads as one. Never in a number, where one digit off is another issue or pull request.
 */
function typoMatch(needle: string, hay: string, shortest: number): { score: number; positions: number[] } | undefined {
  if (needle.length < shortest || /[^\p{L}]/u.test(needle)) return undefined;
  const isLetter = (at: number) => /[\p{L}\p{N}]/u.test(hay[at] ?? '');
  for (let at = 0; at < hay.length; at += 1) {
    if (!isLetter(at) || !startsWord(hay, at)) continue;
    let end = at;
    while (isLetter(end)) end += 1;
    // A whole word only: the start of one shares a letter or two with too much else.
    const word = hay.slice(at, end);
    const kept = /\p{N}/u.test(word) ? undefined : oneTypo(needle, word);
    if (kept !== undefined) return { score: SCORES.typo - Math.min(at, LEAD_LIMIT) * 0.1, positions: kept.map((offset) => at + offset) };
    at = end;
  }
  return undefined;
}

/**
 * The shortest word a letter changed or dropped is forgiven in: at four, "test" would find Best and Text, "tile" Tale
 * and Tie.
 */
const CHANGED_MIN = 5;

/**
 * The places in `b` of the letters it shares in place with `a`, if they differ by one typo after the same first
 * letter: a letter added, missing or changed (these two in a word of `CHANGED_MIN` letters or more), or two side by side
 * swapped.
 */
function oneTypo(a: string, b: string): number[] | undefined {
  if (Math.abs(a.length - b.length) > 1 || a === b) return undefined;
  let same = 0;
  while (same < a.length && a[same] === b[same]) same += 1;
  if (same === 0) return undefined;
  const except = (...out: number[]) => Array.from(b, (_, at) => at).filter((at) => !out.includes(at));
  if (a.length > b.length) return a.length >= CHANGED_MIN && a.slice(same + 1) === b.slice(same) ? except() : undefined;
  if (a.length < b.length) return a.slice(same) === b.slice(same + 1) ? except(same) : undefined;
  if (b.length >= CHANGED_MIN && a.slice(same + 1) === b.slice(same + 1)) return except(same);
  return a[same] === b[same + 1] && a[same + 1] === b[same] && a.slice(same + 2) === b.slice(same + 2) ? except(same, same + 1) : undefined;
}
