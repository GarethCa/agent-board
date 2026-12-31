// Where every setting lives in the Settings window: the groups in its sidebar, each a page of sections, and every
// control in exactly one section. The window draws its sidebar and headings from here; searching settings reads the
// same table, so a control that moves is still found by its label.

export type SettingsGroupId =
  | 'general'
  | 'board'
  | 'agents'
  | 'prefabs'
  | 'intake'
  | 'alerts'
  | 'usage'
  | 'accounts'
  | 'advanced';

export interface SettingsSection {
  id: string;
  name: string;
}

export interface SettingsGroup {
  id: SettingsGroupId;
  name: string;
  sections: readonly SettingsSection[];
}

/** The sidebar, in order: how the app looks and talks to you, the board, agents, crew prefabs, intake flows, alerts, usage, other programs, and plumbing. */
export const SETTINGS_GROUPS: readonly SettingsGroup[] = [
  {
    id: 'general',
    name: 'General',
    sections: [
      { id: 'design', name: 'Design' },
      { id: 'appearance', name: 'Appearance' },
      { id: 'keyboard', name: 'Keyboard' },
      { id: 'search', name: 'Search' },
    ],
  },
  {
    id: 'board',
    name: 'Board',
    sections: [
      { id: 'opening', name: 'Opening tiles' },
      { id: 'shows', name: 'What shows' },
      { id: 'tiles', name: 'Agent tiles' },
      { id: 'connections', name: 'Connections' },
      { id: 'notes', name: 'Agent notes' },
      { id: 'tidying', name: 'Tidying' },
    ],
  },
  {
    id: 'agents',
    name: 'Agents',
    sections: [
      { id: 'chat', name: 'Chat' },
      { id: 'reasoning', name: 'Reasoning' },
      { id: 'context', name: 'Context' },
      { id: 'stuck', name: 'Stuck agents' },
      { id: 'rounds', name: 'Review rounds' },
      { id: 'links', name: 'Links' },
    ],
  },
  { id: 'prefabs', name: 'Crew library', sections: [{ id: 'library', name: 'Your prefabs' }] },
  { id: 'intake', name: 'Intake', sections: [{ id: 'flows', name: 'Flow boards' }, { id: 'drafts', name: 'Drafts' }] },
  {
    id: 'alerts',
    name: 'Alerts',
    sections: [
      { id: 'events', name: 'Tell me when' },
      { id: 'channels', name: 'Channels' },
      { id: 'quietHours', name: 'Quiet hours' },
      { id: 'needsYou', name: 'Needs you list' },
    ],
  },
  {
    id: 'usage',
    name: 'Usage',
    sections: [
      { id: 'plan', name: 'Plan usage' },
      { id: 'pacing', name: 'Pacing' },
    ],
  },
  { id: 'accounts', name: 'Accounts', sections: [{ id: 'terminals', name: 'Other terminals' }] },
  {
    id: 'advanced',
    name: 'Advanced',
    sections: [
      { id: 'programs', name: 'Programs' },
      { id: 'handoffs', name: 'Held hand-offs' },
      { id: 'cli', name: 'Command line' },
      { id: 'webTabs', name: 'Web tabs' },
      { id: 'terminals', name: 'Terminals' },
      { id: 'worktrees', name: 'Worktrees' },
      { id: 'service', name: 'Background service' },
    ],
  },
];

/** A section's place: `group.section`. */
export type SettingsHome = `${SettingsGroupId}.${string}`;

export interface SettingsControl {
  id: string;
  /** What the control is called where it is drawn. */
  label: string;
  home: SettingsHome;
  /** Other words searching finds it by: what it sets, what it was called, where it used to be. */
  also?: string;
}

/** Every control, in the order its section draws them. */
export const SETTINGS_CONTROLS: readonly SettingsControl[] = [
  { id: 'characters', label: 'Characters', home: 'general.design', also: 'robot classic bean block softer body little lamp pebble pixel figure mascot status icons glyph' },
  { id: 'characterMotion', label: 'Motion', home: 'general.design', also: 'characters animation dip move still' },
  { id: 'tileDesign', label: 'Tile design', home: 'general.design', also: 'agent tile look porthole shelf card robot window' },
  { id: 'todoLook', label: 'To-do lists', home: 'general.design', also: 'todo reminders checklist card clipboard look' },
  { id: 'mode', label: 'Mode', home: 'general.appearance', also: 'light dark system' },
  { id: 'theme', label: 'Theme', home: 'general.appearance', also: 'colour color palette pack' },
  { id: 'interfaceSize', label: 'Interface size', home: 'general.appearance', also: 'zoom scale bigger larger text font percent 100% 125% 150% 175% 200% accessibility' },
  { id: 'boardBackground', label: 'Board background', home: 'general.appearance', also: 'desk dots grid lines isometric paper noise vignette plain pattern texture' },
  { id: 'popupFrost', label: 'Frost behind a pop-up', home: 'general.appearance', also: 'blur dim frosted glass popup pop-up scrim backdrop transparency slider opacity background' },
  { id: 'popupFill', label: 'Pop-up fills a wide screen', home: 'general.appearance', also: 'ultrawide ultra-wide wide screen width cap 1600 popup pop-up fill full width' },
  { id: 'extendedShortcuts', label: 'Extended keyboard shortcuts', home: 'general.keyboard', also: 'keys hotkeys' },
  { id: 'searchChats', label: 'Search conversations', home: 'general.search', also: 'cmd-k ⌘K find chat transcript said messages index clear privacy' },
  { id: 'clickOpens', label: 'Double-clicking a tile opens', home: 'board.opening', also: 'double-click pop-up popup overlay expand session window maximise maximised maximize full' },
  { id: 'showTools', label: 'Drawing tools', home: 'board.shows', also: 'hide show parts toolbar sticky text shape zone select pan' },
  { id: 'showCaptain', label: 'Captain', home: 'board.shows', also: 'hide show parts turn off disable master orchestrator button panel' },
  { id: 'showZones', label: 'Zone shortcuts', home: 'board.shows', also: 'hide show parts jump bottom left' },
  { id: 'showHelp', label: 'Help button', home: 'board.shows', also: 'hide show parts question mark keyboard shortcuts' },
  { id: 'dock', label: 'Dock', home: 'board.shows', also: 'hide show parts minimised windows pin pinned off taskbar' },
  { id: 'showUsage', label: 'Usage', home: 'board.shows', also: 'hide show parts plan pill limit' },
  { id: 'showZoom', label: 'Zoom buttons', home: 'board.shows', also: 'hide show parts controls snap grid' },
  { id: 'showMinimap', label: 'Minimap', home: 'board.shows', also: 'hide show parts map' },
  { id: 'showZoneButtons', label: 'Zone buttons', home: 'board.shows', also: 'hide show parts tab chips' },
  { id: 'showFooters', label: 'Tile footers', home: 'board.shows', also: 'hide show parts clutter state chips' },
  { id: 'tethers', label: 'Tethers', home: 'board.shows', also: 'hide show parts lines rails captain schedule clock orchestrator crew clutter' },
  { id: 'whiteboardMarks', label: 'Whiteboard marks', home: 'board.shows', also: 'hide show parts who drew what authors' },
  { id: 'connections', label: 'Show connections', home: 'board.connections', also: 'edges rails lines' },
  { id: 'tileShows', label: 'Tile shows', home: 'board.tiles', also: 'quiet branch row corner buttons expand pop out hover model reasoning effort set by status line trusted muted bell' },
  { id: 'huddlesOpenAs', label: 'Huddles open as', home: 'board.tiles', also: 'huddle card terminal board view helpers default' },
  { id: 'newAgentsOn', label: 'Agents a huddle starts go', home: 'board.tiles', also: 'huddle new agents start inside helpers orchestrator main board on-board' },
  { id: 'placeDocTiles', label: 'Put docs agents show on the board', home: 'board.tiles', also: 'document plan card tile shown show_doc' },
  { id: 'placeSimulatorTiles', label: 'Show simulators agents start', home: 'board.tiles', also: 'simulator iphone ipad ios xcode simctl boot launch tile phone device' },
  { id: 'chatRunsShow', label: 'Expand all shows', home: 'board.tiles', also: 'chat calls runs expand collapse hover header tab row always' },
  { id: 'readingWidth', label: 'Document text width', home: 'board.tiles', also: 'markdown reading column full width doc line length' },
  { id: 'agentNoteLook', label: 'How a note an agent writes looks', home: 'board.notes', also: 'document terminal card' },
  { id: 'arrangeSpacing', label: 'Tidy spacing', home: 'board.tidying', also: 'arrange gap layout' },
  { id: 'clusterLayout', label: 'Cluster layout', home: 'board.tidying', also: 'clusters islands grid rows pins pinned re-sort blocks' },
  { id: 'foldRowCards', label: 'Fold cards along the top of zones', home: 'board.tidying', also: 'top row clocks queues to-do lists folded unfold collapse short' },
  { id: 'chatStyle', label: 'Look', home: 'agents.chat', also: 'chat style column compact log dense layout view conversation' },
  { id: 'chatWidth', label: 'Width on the board', home: 'agents.chat', also: 'chat width wide narrow full measure line length characters column words tile expanded' },
  { id: 'chatWidthFullScreen', label: 'Width in full screen', home: 'agents.chat', also: 'chat width wide narrow full measure line length characters column words pop-up popup window' },
  { id: 'defaultEffort', label: 'Reasoning for new agents', home: 'agents.reasoning', also: 'effort thinking think harder default level' },
  { id: 'roleEfforts', label: 'Reasoning per role', home: 'agents.reasoning', also: 'effort thinking role level' },
  { id: 'compactWindow', label: "Compact agents' context at", home: 'agents.context', also: 'context window tokens' },
  { id: 'boardToolsOnly', label: 'Board tools only', home: 'agents.context', also: 'mcp servers connectors tools tokens cost strict role reviewer implementer' },
  { id: 'agentsRest', label: 'Pause agents that rest', home: 'agents.context', also: 'rest resting idle hibernate memory free sleep wait' },
  { id: 'stuckWatch', label: 'Stuck agents', home: 'agents.stuck', also: 'stalled hung frozen not moving permission prompt waiting background run ended lead flag minutes' },
  { id: 'nextReviewRounds', label: 'Start the next review round on a push', home: 'agents.rounds', also: 'review reviewer changes requested pull request again wake follow-up verdict' },
  { id: 'clickableLinks', label: 'Clickable links from Claude', home: 'agents.links', also: 'urls open browser' },
  { id: 'prefabs', label: 'Crew library', home: 'prefabs.library', also: 'crew prefab team template make new import export duplicate delete built in' },
  { id: 'flowBoards', label: 'Flow boards', home: 'intake.flows', also: 'intake flow edit open webhook source decider outcome zone' },
  { id: 'flowDrafter', label: 'New flow drafters run on', home: 'intake.drafts', also: 'intake flow describe draft drafter model sonnet opus haiku webhook' },
  { id: 'tellMeWhen', label: 'Tell me when', home: 'alerts.events', also: 'notifications needs you finished work done alerts os notifications banners when an agent is done send it to' },
  { id: 'channels', label: 'Channels', home: 'alerts.channels', also: 'notifications ntfy phone push webhook slack discord json macos os banners add a channel test remove token topic server address' },
  { id: 'notifyInFront', label: 'Also while agent-board is in front', home: 'alerts.channels', also: 'notifications banners focused foreground' },
  { id: 'quietHours', label: 'Quiet hours', home: 'alerts.quietHours', also: 'notifications do not disturb night overnight silence hold wait focus weekdays weekends' },
  { id: 'needsYouShows', label: 'Needs you shows', home: 'alerts.needsYou', also: 'inbox turns' },
  { id: 'mutedAgents', label: 'Muted agents', home: 'alerts.needsYou', also: 'notifications mute silence quiet tiles' },
  { id: 'usageReading', label: 'Used so far', home: 'usage.plan', also: 'limits plan' },
  { id: 'usageOnBoard', label: 'Show usage on the board', home: 'usage.plan' },
  { id: 'usagePacing', label: 'Pause at, % of the 5-hour window', home: 'usage.pacing', also: 'pause new work queues flows hold level percent 5-hour week limit resume reset' },
  { id: 'otherTerminals', label: 'Show sessions from other terminals', home: 'accounts.terminals', also: 'hooks external' },
  { id: 'claudePath', label: 'Claude path', home: 'advanced.programs', also: 'binary executable' },
  { id: 'codexPath', label: 'Codex path', home: 'advanced.programs', also: 'binary executable' },
  { id: 'heldHandOffs', label: 'Held hand-offs', home: 'advanced.handoffs', also: 'payloads approvals' },
  { id: 'cliInstall', label: 'Install command-line tool', home: 'advanced.cli', also: 'terminal shell link' },
  { id: 'keepWebLogins', label: 'Keep logins between sessions', home: 'advanced.webTabs', also: 'cookies browser' },
  { id: 'clearBrowsingData', label: 'Clear browsing data', home: 'advanced.webTabs', also: 'cookies cache browser' },
  { id: 'gpuTerminals', label: 'GPU-accelerated terminals', home: 'advanced.terminals', also: 'webgl renderer graphics performance smooth' },
  { id: 'keepTerminals', label: 'Keep sessions while off screen', home: 'advanced.terminals', also: 'terminals chats chat views transcript memory cache stutter panes performance smooth' },
  { id: 'cleanUpWorktrees', label: 'Clean up merged worktrees', home: 'advanced.worktrees', also: 'delete remove branch pull request finished disk space folders' },
  { id: 'worktreeUsage', label: 'Disk used by worktrees', home: 'advanced.worktrees', also: 'space size storage left over kept folders' },
  { id: 'daemonStatus', label: 'Background service', home: 'advanced.service', also: 'restart build version daemon pid schema' },
];

/** The section at `home`, if there is one. */
export function sectionOf(home: string): SettingsSection | undefined {
  const [group, section] = home.split('.');
  return SETTINGS_GROUPS.find((each) => each.id === group)?.sections.find((each) => each.id === section);
}

/** Which page the window shows: a group, and the section it was opened at, if any. */
export interface SettingsPane {
  group: SettingsGroupId;
  section?: string;
  /** What to open in the section as it is shown: a channel's id. Never kept with the pane, so it opens once. */
  item?: string;
}

/**
 * A pane as saved (`group` or `group.section`), or as asked for, which can name an item in the section too
 * (`group.section.item`). One no longer in the table falls back to its group, or General.
 */
export function settingsPaneFrom(saved: string | undefined): SettingsPane {
  const [groupId, sectionId, item] = (saved ?? '').split('.');
  const group = SETTINGS_GROUPS.find((each) => each.id === groupId);
  if (group === undefined) return { group: 'general' };
  if (!group.sections.some((each) => each.id === sectionId)) return { group: group.id };
  return { group: group.id, section: sectionId, ...(item && { item }) };
}

/** A pane as it is saved, without the item it was asked to open. */
export function settingsPaneText(pane: SettingsPane): string {
  return pane.section === undefined ? pane.group : `${pane.group}.${pane.section}`;
}
