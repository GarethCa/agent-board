import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, onTestFinished } from 'vitest';
import { migrate } from '../src/migrate.ts';
import { COMPACT_WINDOW_RANGE, FIXED_MODELS } from '../src/protocol.ts';
import { boardToolsOnly, createSettings, defaultEffort } from '../src/settings.ts';

function setup(env: NodeJS.ProcessEnv = {}) {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  onTestFinished(() => db.close());
  const settings = createSettings(db, () => {}, env);
  const set = (params: object) => (settings.handlers<null>()['settings.set'] as (params: object, context: null) => unknown)(params, null);
  return { settings, set };
}

describe('the spacing new zones take', () => {
  it('is roomy until it is changed, and keeps any of the three', () => {
    const { settings, set } = setup();
    expect(settings.get().arrangeSpacing).toBe('roomy');
    set({ arrangeSpacing: 'compact' });
    expect(settings.get().arrangeSpacing).toBe('compact');
    expect(() => set({ arrangeSpacing: 'huge' })).toThrow(/arrangeSpacing must be one of compact, normal, roomy/);
    expect(settings.get().arrangeSpacing).toBe('compact');
  });
});

describe('how zones in clusters draw them', () => {
  it('is islands until it is changed, keeps grid rows, and outlasts a restart', () => {
    const db = new DatabaseSync(':memory:');
    migrate(db);
    onTestFinished(() => db.close());
    const settings = createSettings(db, () => {}, {});
    const set = (params: object) => (settings.handlers<null>()['settings.set'] as (params: object, context: null) => unknown)(params, null);
    expect(settings.get().clusterLayout).toBe('islands');
    set({ clusterLayout: 'grid' });
    expect(settings.get().clusterLayout).toBe('grid');
    expect(() => set({ clusterLayout: 'stacks' })).toThrow(/clusterLayout must be one of islands, grid/);
    expect(createSettings(db, () => {}, {}).get().clusterLayout).toBe('grid');
  });
});

describe('a FORCE_HYPERLINK in the environment agents start from', () => {
  it('is reported as on or off when the user set it, and null when they did not', () => {
    expect(setup().settings.get().clickableLinksFromEnvironment).toBeNull();
    expect(setup({ FORCE_HYPERLINK: '1' }).settings.get().clickableLinksFromEnvironment).toBe(true);
    expect(setup({ FORCE_HYPERLINK: '' }).settings.get().clickableLinksFromEnvironment).toBe(true);
    expect(setup({ FORCE_HYPERLINK: '0' }).settings.get().clickableLinksFromEnvironment).toBe(false);
  });

  it("is not the user's when it carries agent-board's marker", () => {
    expect(setup({ FORCE_HYPERLINK: '1', AGENT_BOARD_FORCED_HYPERLINK: '1' }).settings.get().clickableLinksFromEnvironment).toBeNull();
  });

  it('cannot be changed with settings.set, and the switch underneath keeps its own value', () => {
    const { settings, set } = setup({ FORCE_HYPERLINK: '1' });
    set({ clickableLinksFromEnvironment: false, clickableLinks: false });
    expect(settings.get()).toMatchObject({ clickableLinksFromEnvironment: true, clickableLinks: false });
  });
});

describe('the compact window setting', () => {
  it('is off until it is changed', () => {
    expect(setup().settings.get().compactWindow).toBe(0);
  });

  it('keeps a window in tokens, and 0 turns it off again', () => {
    const { settings, set } = setup();
    set({ compactWindow: 400_000 });
    expect(settings.get().compactWindow).toBe(400_000);
    set({ compactWindow: 0 });
    expect(settings.get().compactWindow).toBe(0);
  });

  it('accepts the ends of the range Claude Code takes', () => {
    const { settings, set } = setup();
    set({ compactWindow: COMPACT_WINDOW_RANGE.min });
    expect(settings.get().compactWindow).toBe(100_000);
    set({ compactWindow: COMPACT_WINDOW_RANGE.max });
    expect(settings.get().compactWindow).toBe(1_000_000);
  });

  it.each([-1, 1.5, 99_999, 1_000_001, '400000', null])('refuses %j and keeps what it was', (value) => {
    const { settings, set } = setup();
    set({ compactWindow: 200_000 });
    expect(() => set({ compactWindow: value })).toThrow(/compactWindow must be/);
    expect(settings.get().compactWindow).toBe(200_000);
  });
});

describe('the weekly usage a crew holds at', () => {
  it('is 90% until it is changed', () => {
    expect(setup().settings.get().crewUsageHold).toBe(90);
  });

  it('keeps a whole percent from 50 to 100', () => {
    const { settings, set } = setup();
    set({ crewUsageHold: 50 });
    expect(settings.get().crewUsageHold).toBe(50);
    set({ crewUsageHold: 100 });
    expect(settings.get().crewUsageHold).toBe(100);
  });

  it.each([49, 101, 80.5, '80', null])('refuses %j and keeps what it was', (value) => {
    const { settings, set } = setup();
    set({ crewUsageHold: 75 });
    expect(() => set({ crewUsageHold: value })).toThrow(/crewUsageHold must be/);
    expect(settings.get().crewUsageHold).toBe(75);
  });
});

describe('the stuck watch', () => {
  it('watches every kind of stall until it is changed: not moving 20 minutes, a prompt 15, a run ended 5', () => {
    expect(setup().settings.get().stuckWatch).toEqual({
      notMoving: { on: true, minutes: 20 },
      promptWaiting: { on: true, minutes: 15 },
      runEnded: { on: true, minutes: 5 },
    });
  });

  it('changes only the kinds and fields given, and keeps them past a restart', () => {
    const db = new DatabaseSync(':memory:');
    migrate(db);
    onTestFinished(() => db.close());
    const settings = createSettings(db, () => {}, {});
    const set = (params: object) => (settings.handlers<null>()['settings.set'] as (params: object, context: null) => unknown)(params, null);
    set({ stuckWatch: { notMoving: { minutes: 45 }, promptWaiting: { on: false } } });
    set({ stuckWatch: { runEnded: { on: false } } });
    expect(createSettings(db, () => {}, {}).get().stuckWatch).toEqual({
      notMoving: { on: true, minutes: 45 },
      promptWaiting: { on: false, minutes: 15 },
      runEnded: { on: false, minutes: 5 },
    });
  });

  it.each([
    [{ notMoving: { minutes: 0 } }, /stuckWatch.notMoving.minutes must be a whole number of minutes from 1 to 240/],
    [{ promptWaiting: { minutes: 241 } }, /stuckWatch.promptWaiting.minutes must be/],
    [{ runEnded: { minutes: 2.5 } }, /stuckWatch.runEnded.minutes must be/],
    [{ notMoving: { on: 'yes' } }, /stuckWatch.notMoving.on must be true or false/],
    [{ runEnded: { after: 5 } }, /stuckWatch.runEnded takes only on and minutes/],
    [{ lost: { on: true } }, /stuckWatch has no kind lost/],
    ['on', /stuckWatch must be an object/],
  ])('refuses %j and keeps what it was', (value, refusal) => {
    const { settings, set } = setup();
    set({ stuckWatch: { notMoving: { minutes: 30 } } });
    expect(() => set({ stuckWatch: value })).toThrow(refusal);
    expect(settings.get().stuckWatch.notMoving).toEqual({ on: true, minutes: 30 });
  });
});

describe('the clickable links setting', () => {
  it('is on until it is turned off, and stays as it was set', () => {
    const { settings, set } = setup();
    expect(settings.get().clickableLinks).toBe(true);
    set({ clickableLinks: false });
    expect(settings.get().clickableLinks).toBe(false);
    set({ clickableLinks: true });
    expect(settings.get().clickableLinks).toBe(true);
  });

  it('refuses anything but a boolean', () => {
    const { settings, set } = setup();
    expect(() => set({ clickableLinks: 'no' })).toThrow();
    expect(settings.get().clickableLinks).toBe(true);
  });
});

describe('the keep web logins setting', () => {
  it('is on until it is turned off, and stays as it was set', () => {
    const { settings, set } = setup();
    expect(settings.get().keepWebLogins).toBe(true);
    set({ keepWebLogins: false });
    expect(settings.get().keepWebLogins).toBe(false);
    set({ keepWebLogins: true });
    expect(settings.get().keepWebLogins).toBe(true);
  });

  it('refuses anything but a boolean', () => {
    const { settings, set } = setup();
    expect(() => set({ keepWebLogins: 1 })).toThrow();
    expect(settings.get().keepWebLogins).toBe(true);
  });
});

describe('the setting that puts docs agents show on the board', () => {
  it('is off until it is turned on, and stays as it was set', () => {
    const { settings, set } = setup();
    expect(settings.get().placeDocTiles).toBe(false);
    set({ placeDocTiles: true });
    expect(settings.get().placeDocTiles).toBe(true);
    expect(() => set({ placeDocTiles: 'yes' })).toThrow();
    expect(settings.get().placeDocTiles).toBe(true);
  });
});

describe("the setting that removes merged agents' worktrees", () => {
  it('is off until it is turned on, and stays as it was set', () => {
    const { settings, set } = setup();
    expect(settings.get().cleanUpWorktrees).toBe(false);
    set({ cleanUpWorktrees: true });
    expect(settings.get().cleanUpWorktrees).toBe(true);
    expect(() => set({ cleanUpWorktrees: 'yes' })).toThrow();
    expect(settings.get().cleanUpWorktrees).toBe(true);
  });
});

describe('the setting that shows simulators agents start', () => {
  it('is on until it is turned off, and stays as it was set', () => {
    const { settings, set } = setup();
    expect(settings.get().placeSimulatorTiles).toBe(true);
    set({ placeSimulatorTiles: false });
    expect(settings.get().placeSimulatorTiles).toBe(false);
    expect(() => set({ placeSimulatorTiles: 'no' })).toThrow();
    expect(settings.get().placeSimulatorTiles).toBe(false);
  });
});

describe('the setting that lets ⌘K search what was said in conversations', () => {
  it('is on until it is turned off, and stays as it was set', () => {
    const { settings, set } = setup();
    expect(settings.get().searchChats).toBe(true);
    set({ searchChats: false });
    expect(settings.get().searchChats).toBe(false);
    expect(() => set({ searchChats: 'no' })).toThrow();
    expect(settings.get().searchChats).toBe(false);
  });
});

describe('the reasoning effort new agents start at', () => {
  it("is the harness's own until it is set, for every new agent and for a role of its own", () => {
    const { settings, set } = setup();
    expect(settings.get()).toMatchObject({ defaultEffort: null, roleEfforts: {} });
    expect(defaultEffort(settings.get(), FIXED_MODELS, 'claude', null, 'designer')).toBeNull();

    set({ defaultEffort: 'medium', roleEfforts: { designer: 'max', reviewer: 'high' } });

    expect(defaultEffort(settings.get(), FIXED_MODELS, 'claude', null, null)).toBe('medium');
    expect(defaultEffort(settings.get(), FIXED_MODELS, 'claude', null, 'implementer')).toBe('medium');
    expect(defaultEffort(settings.get(), FIXED_MODELS, 'claude', null, 'designer')).toBe('max');
    expect(defaultEffort(settings.get(), FIXED_MODELS, 'codex', null, 'reviewer')).toBe('high');
  });

  it('matches a role by its name in any case, as role templates do, and a follow-up reviewer as a reviewer', () => {
    const { settings, set } = setup();
    set({ defaultEffort: 'low', roleEfforts: { Designer: 'max', reviewer: 'high' } });
    expect(settings.get().roleEfforts).toEqual({ designer: 'max', reviewer: 'high' });
    expect(defaultEffort(settings.get(), FIXED_MODELS, 'claude', null, 'DESIGNER')).toBe('max');
    expect(defaultEffort(settings.get(), FIXED_MODELS, 'claude', null, 'follow-up-reviewer')).toBe('high');
  });

  it('gives a Codex agent its highest when the default is one Codex does not take', () => {
    const { settings, set } = setup();
    set({ roleEfforts: { designer: 'max' } });
    expect(defaultEffort(settings.get(), FIXED_MODELS, 'codex', null, 'designer')).toBe('xhigh');
  });

  it('goes back to the harness’s own with null, and a role’s with the role left out', () => {
    const { settings, set } = setup();
    set({ defaultEffort: 'high', roleEfforts: { designer: 'max' } });
    set({ defaultEffort: null, roleEfforts: {} });
    expect(settings.get()).toMatchObject({ defaultEffort: null, roleEfforts: {} });
  });

  it("gives the listed roles' agents the board's tools alone, by name in any case, a follow-up reviewer as a reviewer", () => {
    const { settings, set } = setup();
    expect(settings.get().boardToolsOnly).toEqual([]);
    expect(boardToolsOnly(settings.get(), 'reviewer')).toBe(false);

    set({ boardToolsOnly: ['Reviewer', 'designer', 'reviewer'] });

    expect(settings.get().boardToolsOnly).toEqual(['reviewer', 'designer']);
    expect(boardToolsOnly(settings.get(), 'follow-up-reviewer')).toBe(true);
    expect(boardToolsOnly(settings.get(), 'DESIGNER')).toBe(true);
    expect(boardToolsOnly(settings.get(), 'implementer')).toBe(false);
    expect(boardToolsOnly(settings.get(), null)).toBe(false);
    expect(() => set({ boardToolsOnly: 'reviewer' })).toThrow('boardToolsOnly must be a list of role names');
    expect(() => set({ boardToolsOnly: [' '] })).toThrow('boardToolsOnly takes each role by its name');
    expect(settings.get().boardToolsOnly).toEqual(['reviewer', 'designer']);
  });

  it('refuses a level no harness takes, or a role with no name, and keeps what it was', () => {
    const { settings, set } = setup();
    set({ defaultEffort: 'low', roleEfforts: { designer: 'high' } });
    expect(() => set({ defaultEffort: 'huge' })).toThrow('defaultEffort must be one of low, medium, high, xhigh, max, ultra, or null');
    expect(() => set({ roleEfforts: { designer: 'huge' } })).toThrow('roleEfforts.designer must be one of low, medium, high, xhigh, max');
    expect(() => set({ roleEfforts: { ' ': 'high' } })).toThrow('roleEfforts takes a role by its name');
    expect(() => set({ roleEfforts: ['high'] })).toThrow('roleEfforts must be an object of role names to efforts');
    expect(settings.get()).toMatchObject({ defaultEffort: 'low', roleEfforts: { designer: 'high' } });
  });
});

describe('usage pacing', () => {
  it('is off until it is set, changes only the fields given, and outlasts a restart', () => {
    const db = new DatabaseSync(':memory:');
    migrate(db);
    onTestFinished(() => db.close());
    const settings = createSettings(db, () => {}, {});
    const set = (params: object) => (settings.handlers<null>()['settings.set'] as (params: object, context: null) => unknown)(params, null);
    expect(settings.get().usagePacing).toEqual({ fiveHour: null, week: null, boards: {} });
    set({ usagePacing: { fiveHour: 90 } });
    set({ usagePacing: { week: 80, boards: { brd_a: { fiveHour: 50 }, brd_b: { fiveHour: null, week: null } } } });
    set({ usagePacing: { boards: { brd_a: { week: null } } } });
    expect(createSettings(db, () => {}, {}).get().usagePacing).toEqual({
      fiveHour: 90,
      week: 80,
      boards: { brd_a: { fiveHour: 50, week: null }, brd_b: { fiveHour: null, week: null } },
    });
    set({ usagePacing: { boards: { brd_a: null } } });
    expect(Object.keys(settings.get().usagePacing.boards)).toEqual(['brd_b']);
  });

  it.each([
    [{ fiveHour: 9 }, /usagePacing.fiveHour must be null, or a whole percent from 10 to 100/],
    [{ week: 101 }, /usagePacing.week must be/],
    [{ fiveHour: 80.5 }, /usagePacing.fiveHour must be/],
    [{ month: 80 }, /usagePacing has no window month/],
    [{ boards: { brd_a: { week: '80' } } }, /usagePacing.boards.brd_a.week must be/],
    [{ boards: { brd_a: 80 } }, /usagePacing.boards.brd_a must be an object/],
    [{ boards: [] }, /usagePacing.boards must be an object/],
    [90, /usagePacing must be an object/],
  ])('refuses %j and keeps what it was', (value, refusal) => {
    const { settings, set } = setup();
    set({ usagePacing: { fiveHour: 90 } });
    expect(() => set({ usagePacing: value })).toThrow(refusal);
    expect(settings.get().usagePacing).toEqual({ fiveHour: 90, week: null, boards: {} });
  });
});
