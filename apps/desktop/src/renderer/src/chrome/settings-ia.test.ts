import { describe, expect, it } from 'vitest';
import { SETTINGS_CONTROLS, SETTINGS_GROUPS, settingsPaneFrom, settingsPaneText, sectionOf } from './settings-ia';

describe('the Settings window’s groups', () => {
  it('are these, in order', () => {
    expect(SETTINGS_GROUPS.map((group) => group.name)).toEqual([
      'General',
      'Board',
      'Agents',
      'Crew library',
      'Intake',
      'Alerts',
      'Usage',
      'Accounts',
      'Advanced',
    ]);
  });

  it('hold every control the app has, each in exactly one section: nothing is lost in the move', () => {
    // Every control Settings had in the board menu, by id.
    const today = [
      'otherTerminals',
      'heldHandOffs',
      'claudePath',
      'codexPath',
      'compactWindow',
      'clickableLinks',
      // Added since: a new agent's reasoning effort, for all and per role.
      'defaultEffort',
      'roleEfforts',
      'mode',
      'theme',
      'boardBackground',
      'popupFrost',
      'popupFill',
      'keepWebLogins',
      'clearBrowsingData',
      'clickOpens',
      'connections',
      'arrangeSpacing',
      // Added since: how zones in clusters draw them.
      'clusterLayout',
      // Added since: the cards along the top of zones folded.
      'foldRowCards',
      'dock',
      // Added since: the other parts of the board that turn off.
      'showTools',
      'showZones',
      'showHelp',
      'showUsage',
      'showZoom',
      'showMinimap',
      'showZoneButtons',
      'showFooters',
      'showCaptain',
      'whiteboardMarks',
      'agentNoteLook',
      // Added since: whether docs agents show are put on the board.
      'newAgentsOn',
      'placeDocTiles',
      // Added since: whether simulators agents start are shown.
      'placeSimulatorTiles',
      'needsYouShows',
      'notifyInFront',
      // Added since, in place of the OS notifications switch: where each event goes.
      'tellMeWhen',
      'quietHours',
      'mutedAgents',
      // Added since: where notifications go, besides this Mac.
      'channels',
      'chatStyle',
      'usageReading',
      'usageOnBoard',
      'extendedShortcuts',
      'cliInstall',
      'daemonStatus',
      // Added since: the usage levels past which queues and flows start no new work.
      'usagePacing',
      // Added since: the agents' characters, and whether they move.
      'characters',
      'characterMotion',
      // Added since: what an agent's tile shows at rest.
      'tileShows',
      // Added since: whether terminals draw with the GPU.
      'gpuTerminals',
      'keepTerminals',
      // Added since: how an open to-do list looks.
      'todoLook',
      // Added since: when the chat's Expand all / Collapse all show.
      'chatRunsShow',
      // Added since: how wide a Markdown document's text reads, the document header's own control.
      'readingWidth',
      // Added since, in place of how a crew shows: whether the board draws its tethers.
      'tethers',
      // Added since: whether a huddle opens as its card or its terminal.
      'huddlesOpenAs',
      // Added since: which design draws an agent's tile.
      'tileDesign',
      // Added since: the crew prefabs, to open, duplicate, export or delete, and to make or import one.
      'prefabs',
      // Added since: roles whose Claude agents get the board's MCP tools alone.
      'boardToolsOnly',
      // Added since: whether an agent that rests is paused as its turn ends.
      'agentsRest',
      // Added since: the model a new intake flow drafter runs on.
      'flowDrafter',
      // Added since: the flow boards, each to open.
      'flowBoards',
      // Added since: the kinds of stall flagged of an agent that seems stuck, and after how long.
      'stuckWatch',
      // Added since: whether a push after a review that asked for changes starts the next review round.
      'nextReviewRounds',
      // Added since: whether ⌘K finds agents by what was said in their conversations.
      'searchChats',
      // Added since: how wide each chat look's words run, on the board and in full screen.
      'chatWidth',
      'chatWidthFullScreen',
      // Added since: whether merged agents' worktrees are removed, and the disk they all take.
      'cleanUpWorktrees',
      'worktreeUsage',
      // Added since: how large every window is drawn.
      'interfaceSize',
    ];
    const ids = SETTINGS_CONTROLS.map((control) => control.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual([...today].sort());
    for (const control of SETTINGS_CONTROLS) expect(sectionOf(control.home), control.id).toBeDefined();
  });

  it('puts the controls that moved where they now live', () => {
    const home = (id: string) => SETTINGS_CONTROLS.find((control) => control.id === id)?.home;
    expect(home('otherTerminals')).toBe('accounts.terminals');
    expect(home('arrangeSpacing')).toBe('board.tidying');
    expect(home('chatStyle')).toBe('agents.chat');
    expect(home('needsYouShows')).toBe('alerts.needsYou');
    expect(home('cliInstall')).toBe('advanced.cli');
    expect(home('keepWebLogins')).toBe('advanced.webTabs');
    expect(home('gpuTerminals')).toBe('advanced.terminals');
    expect(home('keepTerminals')).toBe('advanced.terminals');
    expect(home('daemonStatus')).toBe('advanced.service');
    expect(home('characters')).toBe('general.design');
    expect(home('characterMotion')).toBe('general.design');
    expect(home('todoLook')).toBe('general.design');
    expect(home('tileDesign')).toBe('general.design');
    expect(home('tethers')).toBe('board.shows');
    expect(home('dock')).toBe('board.shows');
  });

  it('have no empty group or section', () => {
    for (const group of SETTINGS_GROUPS) {
      expect(group.sections.length, group.id).toBeGreaterThan(0);
      for (const section of group.sections) expect(SETTINGS_CONTROLS.some((control) => control.home === `${group.id}.${section.id}`), `${group.id}.${section.id}`).toBe(true);
    }
  });
});

describe('settingsPaneFrom', () => {
  it('reads a saved pane back, a group alone or a group and its section', () => {
    expect(settingsPaneFrom('usage')).toEqual({ group: 'usage' });
    expect(settingsPaneFrom('board.tidying')).toEqual({ group: 'board', section: 'tidying' });
  });

  it('reads the channel a pane was asked to open, and leaves it out as the pane is kept', () => {
    const pane = settingsPaneFrom('alerts.channels.3f2a');
    expect(pane).toEqual({ group: 'alerts', section: 'channels', item: '3f2a' });
    expect(settingsPaneText(pane)).toBe('alerts.channels');
    expect(settingsPaneFrom('alerts.nowhere.3f2a')).toEqual({ group: 'alerts' });
  });

  it('opens Alerts for its section that was split', () => {
    expect(settingsPaneFrom('alerts.notifications')).toEqual({ group: 'alerts' });
  });

  it('falls back to General for anything it no longer knows', () => {
    expect(settingsPaneFrom(undefined)).toEqual({ group: 'general' });
    expect(settingsPaneFrom('webTabs')).toEqual({ group: 'general' });
    expect(settingsPaneFrom('board.nowhere')).toEqual({ group: 'board' });
  });
});
