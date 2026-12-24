import { isAbsolute } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { userForcedHyperlink } from './hyperlink-env.ts';
import { invalidParams, oneOf, optionalBooleanParam, paramsObject, stringParam } from './params.ts';
import {
  ARRANGE_SPACINGS,
  CLUSTER_STYLES,
  COMPACT_WINDOW_RANGE,
  CREW_USAGE_HOLD_RANGE,
  DEFAULT_CREW_USAGE_HOLD,
  DEFAULT_ARRANGE_SPACING,
  DEFAULT_STUCK_WATCH,
  EFFORTS,
  FLOW_DRAFTER_MODELS,
  effortOn,
  HELD_PAYLOAD_STORAGE,
  NEEDS_YOU_SHOWS,
  NOTIFICATION_DEFAULTS,
  DEFAULT_NEW_AGENTS_ON,
  NEW_AGENTS_ON,
  STUCK_MINUTES_RANGE,
  USAGE_LEVEL_RANGE,
  type DaemonMethods,
  type DaemonSettings,
  type Effort,
  type Harness,
  type HarnessModels,
  type StuckKind,
  type StuckWatchSettings,
  type UsageLevels,
  type UsagePacingSettings,
} from './protocol.ts';
import type { RpcHandlers } from './rpc.ts';

type SettingsMethods = Pick<DaemonMethods, Extract<keyof DaemonMethods, `settings.${string}`>>;

/** Each setting until it is changed. */
const DEFAULT_SETTINGS: DaemonSettings = {
  heldPayloads: 'copy',
  claudePath: '',
  codexPath: '',
  compactWindow: 0,
  clickableLinks: true,
  clickableLinksFromEnvironment: null,
  ...NOTIFICATION_DEFAULTS,
  agentsRest: true,
  arrangeSpacing: DEFAULT_ARRANGE_SPACING,
  clusterLayout: 'islands',
  keepWebLogins: true,
  placeDocTiles: false,
  placeSimulatorTiles: true,
  searchChats: true,
  cleanUpWorktrees: false,
  nextReviewRounds: true,
  defaultEffort: null,
  roleEfforts: {},
  boardToolsOnly: [],
  crewUsageHold: DEFAULT_CREW_USAGE_HOLD,
  flowDrafterModel: 'sonnet',
  newAgentsOn: DEFAULT_NEW_AGENTS_ON,
  stuckWatch: DEFAULT_STUCK_WATCH,
  usagePacing: { fiveHour: null, week: null, boards: {} },
};

/** The settings that are switches. */
const SWITCHES = ['clickableLinks', 'agentsRest', 'notifications', 'notifyInFront', 'alertBanners', 'keepWebLogins', 'placeDocTiles', 'placeSimulatorTiles', 'searchChats', 'cleanUpWorktrees', 'nextReviewRounds'] as const;

export interface SettingsHost {
  get(): DaemonSettings;
  handlers<Context>(): RpcHandlers<SettingsMethods, Context>;
}

/**
 * The daemon's settings, one JSON value per key in `settings`, which it reads and acts on. `changed` hears of
 * each change, with the settings as they were. `env` is the environment agents start from, which a few read-only fields
 * report on.
 */
export function createSettings(db: DatabaseSync, changed: (now: DaemonSettings, was: DaemonSettings) => void, env: NodeJS.ProcessEnv = {}): SettingsHost {
  const select = db.prepare('SELECT key, value FROM settings');
  const upsert = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value');

  const get = (): DaemonSettings => {
    const settings = { ...DEFAULT_SETTINGS, clickableLinksFromEnvironment: userForcedHyperlink(env) };
    for (const { key, value } of select.all() as { key: string; value: string }[]) {
      if (key === 'heldPayloads' && HELD_PAYLOAD_STORAGE.includes(JSON.parse(value))) settings.heldPayloads = JSON.parse(value);
      if (key === 'compactWindow' && isCompactWindow(JSON.parse(value))) settings.compactWindow = JSON.parse(value);
      if (key === 'crewUsageHold' && isCrewUsageHold(JSON.parse(value))) settings.crewUsageHold = JSON.parse(value);
      if ((key === 'claudePath' || key === 'codexPath') && typeof JSON.parse(value) === 'string') settings[key] = JSON.parse(value);
      if (key === 'needsYouShows' && NEEDS_YOU_SHOWS.includes(JSON.parse(value))) settings.needsYouShows = JSON.parse(value);
      if (key === 'arrangeSpacing' && ARRANGE_SPACINGS.includes(JSON.parse(value))) settings.arrangeSpacing = JSON.parse(value);
      if (key === 'clusterLayout' && CLUSTER_STYLES.includes(JSON.parse(value))) settings.clusterLayout = JSON.parse(value);
      if (key === 'flowDrafterModel' && FLOW_DRAFTER_MODELS.includes(JSON.parse(value))) settings.flowDrafterModel = JSON.parse(value);
      if (key === 'newAgentsOn' && NEW_AGENTS_ON.includes(JSON.parse(value))) settings.newAgentsOn = JSON.parse(value);
      for (const name of SWITCHES) if (key === name && typeof JSON.parse(value) === 'boolean') settings[name] = JSON.parse(value);
      if (key === 'defaultEffort' && EFFORTS.includes(JSON.parse(value))) settings.defaultEffort = JSON.parse(value);
      if (key === 'roleEfforts') settings.roleEfforts = savedRoleEfforts(JSON.parse(value));
      if (key === 'boardToolsOnly') settings.boardToolsOnly = savedRoles(JSON.parse(value));
      if (key === 'stuckWatch') settings.stuckWatch = savedStuckWatch(JSON.parse(value));
      if (key === 'usagePacing') settings.usagePacing = savedUsagePacing(JSON.parse(value));
    }
    return settings;
  };

  return {
    get,
    handlers: () => ({
      'settings.get': () => get(),
      'settings.set': (params) => {
        const fields = paramsObject(params);
        const was = get();
        const efforts = fields.defaultEffort === undefined ? undefined : defaultEffortParam(fields);
        const roleEfforts = fields.roleEfforts === undefined ? undefined : roleEffortsParam(fields);
        if (efforts !== undefined) upsert.run('defaultEffort', JSON.stringify(efforts));
        if (roleEfforts !== undefined) upsert.run('roleEfforts', JSON.stringify(roleEfforts));
        if (fields.boardToolsOnly !== undefined) upsert.run('boardToolsOnly', JSON.stringify(boardToolsOnlyParam(fields)));
        if (fields.heldPayloads !== undefined) upsert.run('heldPayloads', JSON.stringify(oneOf(fields, 'heldPayloads', HELD_PAYLOAD_STORAGE)));
        for (const key of ['claudePath', 'codexPath'] as const) {
          if (fields[key] !== undefined) upsert.run(key, JSON.stringify(harnessPathParam(fields, key)));
        }
        if (fields.compactWindow !== undefined) upsert.run('compactWindow', JSON.stringify(compactWindowParam(fields)));
        if (fields.crewUsageHold !== undefined) upsert.run('crewUsageHold', JSON.stringify(crewUsageHoldParam(fields)));
        if (fields.needsYouShows !== undefined) upsert.run('needsYouShows', JSON.stringify(oneOf(fields, 'needsYouShows', NEEDS_YOU_SHOWS)));
        if (fields.arrangeSpacing !== undefined) upsert.run('arrangeSpacing', JSON.stringify(oneOf(fields, 'arrangeSpacing', ARRANGE_SPACINGS)));
        if (fields.clusterLayout !== undefined) upsert.run('clusterLayout', JSON.stringify(oneOf(fields, 'clusterLayout', CLUSTER_STYLES)));
        if (fields.flowDrafterModel !== undefined) upsert.run('flowDrafterModel', JSON.stringify(oneOf(fields, 'flowDrafterModel', FLOW_DRAFTER_MODELS)));
        if (fields.newAgentsOn !== undefined) upsert.run('newAgentsOn', JSON.stringify(oneOf(fields, 'newAgentsOn', NEW_AGENTS_ON)));
        if (fields.stuckWatch !== undefined) upsert.run('stuckWatch', JSON.stringify(stuckWatchParam(fields.stuckWatch, was.stuckWatch)));
        if (fields.usagePacing !== undefined) upsert.run('usagePacing', JSON.stringify(usagePacingParam(fields.usagePacing, was.usagePacing)));
        for (const name of SWITCHES) {
          const on = optionalBooleanParam(fields, name);
          if (on !== undefined) upsert.run(name, JSON.stringify(on));
        }
        const now = get();
        changed(now, was);
        return now;
      },
    }),
  };
}

/** A harness path from Settings: absolute, or empty to look for the harness instead. */
function harnessPathParam(fields: Record<string, unknown>, name: string): string {
  const path = stringParam(fields, name).trim();
  if (path !== '' && !isAbsolute(path)) throw invalidParams(`${name} must be an absolute path, or empty`);
  return path;
}

function isCompactWindow(value: unknown): value is number {
  return value === 0 || (Number.isInteger(value) && (value as number) >= COMPACT_WINDOW_RANGE.min && (value as number) <= COMPACT_WINDOW_RANGE.max);
}

/** A compact window from Settings: 0 for off, or a whole number of tokens within `COMPACT_WINDOW_RANGE`. */
function compactWindowParam(fields: Record<string, unknown>): number {
  const value = fields.compactWindow;
  if (!isCompactWindow(value)) {
    throw invalidParams(`compactWindow must be 0 (off), or a whole number from ${COMPACT_WINDOW_RANGE.min} to ${COMPACT_WINDOW_RANGE.max}`);
  }
  return value;
}

function isCrewUsageHold(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= CREW_USAGE_HOLD_RANGE.min && (value as number) <= CREW_USAGE_HOLD_RANGE.max;
}

/** The weekly usage a crew holds at, from Settings: a whole percent within `CREW_USAGE_HOLD_RANGE`. */
function crewUsageHoldParam(fields: Record<string, unknown>): number {
  const value = fields.crewUsageHold;
  if (!isCrewUsageHold(value)) throw invalidParams(`crewUsageHold must be a whole percent from ${CREW_USAGE_HOLD_RANGE.min} to ${CREW_USAGE_HOLD_RANGE.max}`);
  return value;
}

/**
 * The reasoning effort a new `harness` agent on `model` in role `role` (a built-in role, or a custom one's name) starts
 * at when it is not asked for one: its role's in Settings, else every new agent's; null for the harness's own. One the
 * model doesn't take is the highest it does below it.
 */
export function defaultEffort(
  settings: Pick<DaemonSettings, 'defaultEffort' | 'roleEfforts'>,
  models: HarnessModels,
  harness: Harness,
  model: string | null,
  role: string | null,
): Effort | null {
  const wanted = (role === null ? undefined : settings.roleEfforts[roleKey(role)]) ?? settings.defaultEffort;
  return effortOn(models, harness, model, wanted);
}

/**
 * Whether a new Claude agent in role `role` (a built-in role, or a custom one's name) gets the board's MCP tools alone,
 * by Settings. An agent with no role never does.
 */
export function boardToolsOnly(settings: Pick<DaemonSettings, 'boardToolsOnly'>, role: string | null): boolean {
  return role !== null && settings.boardToolsOnly.includes(roleKey(role));
}

/**
 * The name a role's effort is kept under: matched in ASCII case only, as role templates are, and a follow-up reviewer's
 * under the reviewers'.
 */
function roleKey(role: string): string {
  const key = role.trim().replace(/[A-Z]/g, (letter) => letter.toLowerCase());
  return key === 'follow-up-reviewer' ? 'reviewer' : key;
}

/** Every new agent's reasoning effort from Settings: a level, or null for the harness's own. */
function defaultEffortParam(fields: Record<string, unknown>): Effort | null {
  const value = fields.defaultEffort;
  if (value !== null && !EFFORTS.includes(value as Effort)) throw invalidParams(`defaultEffort must be one of ${EFFORTS.join(', ')}, or null`);
  return value as Effort | null;
}

/** Each role's reasoning effort from Settings, by the role's name: a role left out takes every new agent's. */
function roleEffortsParam(fields: Record<string, unknown>): Record<string, Effort> {
  const value = fields.roleEfforts;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalidParams('roleEfforts must be an object of role names to efforts');
  const efforts: Record<string, Effort> = {};
  for (const [role, effort] of Object.entries(value)) {
    if (role.trim() === '') throw invalidParams('roleEfforts takes a role by its name');
    if (!EFFORTS.includes(effort as Effort)) throw invalidParams(`roleEfforts.${role} must be one of ${EFFORTS.join(', ')}`);
    efforts[roleKey(role)] = effort as Effort;
  }
  return efforts;
}

/** The role efforts saved, leaving out any that are not a level. */
function savedRoleEfforts(value: unknown): Record<string, Effort> {
  if (typeof value !== 'object' || value === null) return {};
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, effort]) => EFFORTS.includes(effort as Effort))
      .map(([role, effort]) => [roleKey(role), effort]),
  ) as Record<string, Effort>;
}

/** The roles whose Claude agents get the board's tools alone, from Settings: each by its name, once. */
function boardToolsOnlyParam(fields: Record<string, unknown>): string[] {
  const value = fields.boardToolsOnly;
  if (!Array.isArray(value)) throw invalidParams('boardToolsOnly must be a list of role names');
  for (const role of value) {
    if (typeof role !== 'string' || role.trim() === '') throw invalidParams('boardToolsOnly takes each role by its name');
  }
  return [...new Set((value as string[]).map(roleKey))];
}

/** The roles saved for the board's tools alone, leaving out any that are not a name. */
function savedRoles(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((role): role is string => typeof role === 'string' && role.trim() !== '').map(roleKey))];
}

const STUCK_KINDS = Object.keys(DEFAULT_STUCK_WATCH) as StuckKind[];

const isStuckMinutes = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= STUCK_MINUTES_RANGE.min && (value as number) <= STUCK_MINUTES_RANGE.max;

/** The stuck watch from Settings: only the kinds given change, and of each only the fields given. */
function stuckWatchParam(value: unknown, was: StuckWatchSettings): StuckWatchSettings {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalidParams('stuckWatch must be an object of kinds of stall');
  const next = structuredClone(was);
  for (const [kind, change] of Object.entries(value)) {
    if (!STUCK_KINDS.includes(kind as StuckKind)) throw invalidParams(`stuckWatch has no kind ${kind}: it has ${STUCK_KINDS.join(', ')}`);
    if (typeof change !== 'object' || change === null || Array.isArray(change)) throw invalidParams(`stuckWatch.${kind} must be an object`);
    const { on, minutes, ...rest } = change as Record<string, unknown>;
    if (Object.keys(rest).length > 0) throw invalidParams(`stuckWatch.${kind} takes only on and minutes`);
    if (on !== undefined && typeof on !== 'boolean') throw invalidParams(`stuckWatch.${kind}.on must be true or false`);
    if (minutes !== undefined && !isStuckMinutes(minutes)) {
      throw invalidParams(`stuckWatch.${kind}.minutes must be a whole number of minutes from ${STUCK_MINUTES_RANGE.min} to ${STUCK_MINUTES_RANGE.max}`);
    }
    const kept = next[kind as StuckKind];
    if (on !== undefined) kept.on = on;
    if (minutes !== undefined) kept.minutes = minutes;
  }
  return next;
}

/** The stuck watch saved, each kind and field that is not right as it was by default. */
function savedStuckWatch(value: unknown): StuckWatchSettings {
  const watch = structuredClone(DEFAULT_STUCK_WATCH);
  if (typeof value !== 'object' || value === null) return watch;
  for (const kind of STUCK_KINDS) {
    const saved = (value as Record<string, unknown>)[kind] as Record<string, unknown> | undefined;
    const kept = watch[kind];
    if (typeof saved?.on === 'boolean') kept.on = saved.on;
    if (isStuckMinutes(saved?.minutes)) kept.minutes = saved.minutes;
  }
  return watch;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const isUsageLevel = (value: unknown): value is number | null =>
  value === null || (Number.isInteger(value) && (value as number) >= USAGE_LEVEL_RANGE.min && (value as number) <= USAGE_LEVEL_RANGE.max);

/** `was` with the levels `change` gives; `at` names it in a refusal. */
function usageLevelsParam(change: Record<string, unknown>, was: UsageLevels, at: string): UsageLevels {
  const next = { fiveHour: was.fiveHour, week: was.week };
  for (const [window, level] of Object.entries(change)) {
    if (window !== 'fiveHour' && window !== 'week') throw invalidParams(`${at} has no window ${window}: it has fiveHour, week`);
    if (!isUsageLevel(level)) throw invalidParams(`${at}.${window} must be null, or a whole percent from ${USAGE_LEVEL_RANGE.min} to ${USAGE_LEVEL_RANGE.max}`);
    next[window] = level;
  }
  return next;
}

/** Usage pacing from Settings: only the fields given change. A board's first levels start from everyone's; null takes them away. */
function usagePacingParam(value: unknown, was: UsagePacingSettings): UsagePacingSettings {
  if (!isPlainObject(value)) throw invalidParams('usagePacing must be an object of levels');
  const { boards: changes = {}, ...levels } = value;
  if (!isPlainObject(changes)) throw invalidParams('usagePacing.boards must be an object of levels by board id');
  const all = usageLevelsParam(levels, was, 'usagePacing');
  const boards = new Map(Object.entries(was.boards));
  for (const [id, change] of Object.entries(changes)) {
    if (change === null) boards.delete(id);
    else if (isPlainObject(change)) boards.set(id, usageLevelsParam(change, boards.get(id) ?? all, `usagePacing.boards.${id}`));
    else throw invalidParams(`usagePacing.boards.${id} must be an object of levels, or null`);
  }
  return { ...all, boards: Object.fromEntries(boards) };
}

/** The usage pacing saved, each level that is not right off. */
function savedUsagePacing(value: unknown): UsagePacingSettings {
  const levels = (saved: unknown): UsageLevels => {
    const from = isPlainObject(saved) ? saved : {};
    return { fiveHour: isUsageLevel(from.fiveHour) ? from.fiveHour : null, week: isUsageLevel(from.week) ? from.week : null };
  };
  const boards = isPlainObject(value) && isPlainObject(value.boards) ? value.boards : {};
  return { ...levels(value), boards: Object.fromEntries(Object.entries(boards).map(([id, saved]) => [id, levels(saved)])) };
}
