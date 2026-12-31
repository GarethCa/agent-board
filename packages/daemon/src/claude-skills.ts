// The skills and command files a Claude agent can be sent as `/name`, for the list the message box opens. They are read
// from files alone: no session is started to ask, and of a settings file only which plugins are on is kept. A project's
// files and a plugin's may be anyone's work, so each is untrusted text: only the top of a plain file is read, never through
// a link that leaves the project or the plugin, and what it says is cut to a length and to one line.
import { existsSync, opendirSync, readSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { isObject } from './json.ts';
import type { AgentSkill } from './protocol.ts';
import { isInside, withPlainFile } from './user-files.ts';
import { mainCheckoutOf } from './worktree-entries.ts';

/** How much of a skill or command file is read: its top block is a few lines. */
export const MAX_TOP_BYTES = 16 * 1024;
/** The largest settings, plugin list or manifest read. */
const MAX_JSON_BYTES = 4 * 1024 * 1024;
/** The most looked at for one list, over all its folders: each folder opened, each entry in one and each path a manifest gives. */
export const MAX_LOOKS = 10_000;
/** The most entries looked at in one folder, how deep command folders go, and the most files read for one list. */
const MAX_ENTRIES = 1000;
const MAX_COMMAND_DEPTH = 3;
export const MAX_FILES = 1000;
/** The most skills listed, however they are found. */
export const MAX_SKILLS = 1000;
const MAX_NAME = 128;
export const MAX_DESCRIPTION = 1024;
const MAX_EXPECTS = 200;

/** A name is typed at the agent's prompt, so it is only what a command can be: no space, line break or control character. */
const NAME = /^[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u;
/** Control and invisible formatting characters: some reorder the words round them. */
const UNSEEN = /[\p{Cc}\p{Cf}]+/gu;

/** Whether `name` can be typed at an agent's prompt, its plugin's name before a colon. */
export const isSkillName = (name: unknown): name is string =>
  typeof name === 'string' && name.length <= MAX_NAME && name.split(':').every((part) => NAME.test(part));

type Found = Omit<AgentSkill, 'hidesProject'> & { kind: 'skill' | 'command' };
/** Whose the skills in a folder are. */
interface Source {
  from: AgentSkill['from'];
  /** The folder, a real path, no link may lead out of; none for the user's own, which they may keep anywhere. */
  root?: string;
  /** The plugin's name, which goes before each of its own. */
  plugin?: string;
}
/** What is left to look at and read for this list. */
interface Budget {
  files: number;
  looks: number;
}

/** Takes one look from what is left; false with none left. */
function look(budget: Budget): boolean {
  if (budget.looks === 0) return false;
  budget.looks -= 1;
  return true;
}

/** The skills and command files an agent in `cwd` has, by name, with the Claude config folder `env` gives. */
export function claudeSkills(cwd: string, env: NodeJS.ProcessEnv): AgentSkill[] {
  const config = env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), '.claude');
  const budget = { files: MAX_FILES, looks: MAX_LOOKS };
  const project = real(cwd);
  const above = project === undefined ? undefined : projectLevels(project, real(env.HOME || homedir()));
  const all = (kind: 'skills' | 'commands', within: typeof skillsIn | typeof commandsIn): Found[] => {
    const own = real(join(config, kind));
    return [...within(own, { from: 'yours' }, budget), ...(above === undefined ? [] : projectFound(above, kind, own, within, budget))];
  };
  return merge([...all('skills', skillsIn), ...all('commands', commandsIn), ...pluginSkills(config, cwd, project, budget)]);
}

/** The folders a project's skills are read in, nearest first, and the one no link in them may lead out of. */
interface Levels {
  root: string;
  folders: string[];
  /** The repo's main checkout, when `root` is a linked worktree of it. */
  main?: string;
}

const holds = (folder: string, path: string | undefined) => path !== undefined && (folder === path || isInside(folder, path));

/**
 * From `project`, a real path, up to the top of its repo or worktree, as Claude looks; `project` alone outside a repo.
 * A folder the user's home is in is no project, though it may be a repo: it would let a link in to all they have.
 */
function projectLevels(project: string, home: string | undefined): Levels {
  const folders: string[] = [];
  for (let at = project; !holds(at, home) && at !== dirname(at); at = dirname(at)) {
    folders.push(at);
    if (!existsSync(join(at, '.git'))) continue;
    const main = mainCheckoutOf(at);
    return { root: at, folders, ...(main !== undefined && !holds(main, home) && { main }) };
  }
  return { root: project, folders: folders.slice(0, 1) };
}

/** What the project has of one kind. Claude reads a worktree with no such folder at its top from the main checkout. */
function projectFound({ root, folders, main }: Levels, kind: 'skills' | 'commands', own: string | undefined, within: typeof skillsIn | typeof commandsIn, budget: Budget): Found[] {
  const folderIn = (top: string, at: string) => realInside(top, join(at, '.claude', kind));
  const found = (top: string, at: string) => {
    const folder = folderIn(top, at);
    // The user's own folder, reached from the repo they keep it in, is still theirs.
    return folder === own ? [] : within(folder, { from: 'project', root: top }, budget);
  };
  const [first, ...rest] = folders;
  return [
    ...(first === undefined ? [] : found(root, first)),
    ...rest.flatMap((at) => orNone(() => found(root, at))),
    ...(main === undefined ? [] : orNone(() => (folderIn(root, root) === undefined ? found(main, main) : []))),
  ];
}

/** What `find` finds; nothing when it can't look: one folder that can't be read doesn't cost the user the rest. */
function orNone(find: () => Found[]): Found[] {
  try {
    return find();
  } catch {
    return [];
  }
}

/** One of each name: a skill before a command file, then the user's before the project's, which it says it hides. */
function merge(found: Found[]): AgentSkill[] {
  const byName = new Map<string, AgentSkill>();
  for (const { name, description, expects, from } of [...found.filter((each) => each.kind === 'skill'), ...found.filter((each) => each.kind === 'command')]) {
    const kept = byName.get(name);
    if (kept === undefined) byName.set(name, { name, description, expects, from });
    else if (kept.from === 'yours' && from === 'project') kept.hidesProject = true;
  }
  return [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** The real path of `path`; undefined when nothing is there. */
function real(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

/** The real path of `path` if it is inside `folder`, a real path; undefined for one that is gone or leads out of it. */
function realInside(folder: string, path: string): string | undefined {
  const at = real(path);
  return at !== undefined && isInside(folder, at) ? at : undefined;
}

/** The real path of `path`, if it is one the source's links may lead to. */
const reach = ({ root }: Source, path: string) => (root === undefined ? real(path) : realInside(root, path));

const isMissing = (error: unknown) => ['ENOENT', 'ENOTDIR', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '');

/** The names in `folder`, but hidden ones, in order; none for one that isn't a folder. */
function namesIn(folder: string, budget: Budget): string[] {
  const names: string[] = [];
  if (!look(budget)) return names;
  let dir;
  try {
    dir = opendirSync(folder);
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
  try {
    for (let looked = 0; looked < MAX_ENTRIES && look(budget); looked += 1) {
      const entry = dir.readSync();
      if (entry === null) break;
      if (!entry.name.startsWith('.')) names.push(entry.name);
    }
  } finally {
    dir.closeSync();
  }
  return names.sort();
}

/** The skills in `folder`, a real path: each a folder, or a link to one, with a `SKILL.md`, named after the folder. */
function skillsIn(folder: string | undefined, source: Source, budget: Budget): Found[] {
  if (folder === undefined) return [];
  return namesIn(folder, budget).flatMap((name) => skillAt(join(folder, name), name, source, budget));
}

const skillAt = (path: string, name: string, source: Source, budget: Budget): Found[] => read(join(path, 'SKILL.md'), name, 'skill', source, budget);

/**
 * The command files in `folder`, a real path, and in the folders in it, whose names go before the file's: `docs/fix.md` is
 * `docs:fix`. Each folder is opened once (`opened`), however many links in it lead there.
 */
function commandsIn(folder: string | undefined, source: Source, budget: Budget, within: readonly string[] = [], opened = new Set<string>()): Found[] {
  if (folder === undefined || within.length > MAX_COMMAND_DEPTH || opened.has(folder)) return [];
  opened.add(folder);
  return namesIn(folder, budget).flatMap((entry) => {
    const path = join(folder, entry);
    if (entry.endsWith('.md')) return read(path, [...within, entry.slice(0, -'.md'.length)].join(':'), 'command', source, budget);
    return orNone(() => commandsIn(reach(source, path), source, budget, [...within, entry], opened));
  });
}

/** What the file at `path` says of itself; nothing for one that can't be read, or that isn't for the user to call. */
function read(path: string, own: string, kind: Found['kind'], source: Source, budget: Budget): Found[] {
  const { from, plugin } = source;
  const name = plugin === undefined ? own : `${plugin}:${own}`;
  if (budget.files === 0 || !isSkillName(name)) return [];
  let top: Record<string, string>;
  try {
    const at = reach(source, path);
    if (at === undefined) return [];
    budget.files -= 1;
    top = topBlock(topOf(at));
  } catch {
    // One file that can't be read doesn't cost the user the rest.
    return [];
  }
  if (top['user-invocable']?.toLowerCase() === 'false') return [];
  return [{ name, description: oneLine(top.description, MAX_DESCRIPTION), expects: oneLine(top['argument-hint'], MAX_EXPECTS), from, kind }];
}

/** The first `MAX_TOP_BYTES` of the plain file at `path`, a real path. */
function topOf(path: string): string {
  return withPlainFile(path, (file, stat) => {
    const bytes = Buffer.alloc(Math.min(stat.size, MAX_TOP_BYTES));
    return bytes.toString('utf8', 0, readSync(file, bytes, 0, bytes.length, 0));
  });
}

/** `text` as one line of plain words, at most `most` characters; null when there are none, or it isn't text. */
export function oneLine(text: unknown, most: number): string | null {
  const words = (typeof text === 'string' ? text : '').replace(/\s+/g, ' ').replace(UNSEEN, '').trim();
  const characters = [...words];
  if (characters.length === 0) return null;
  return characters.length > most ? `${characters.slice(0, most - 1).join('')}…` : words;
}

/**
 * The keys of the block between the `---` lines a file opens with, each as text. Only what these files use of YAML is
 * read: a value on its key's line, quoted or not, or on the indented lines under it. A key inside another is left out.
 */
export function topBlock(text: string): Record<string, string> {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const values = Object.create(null) as Record<string, string>;
  if (lines[0]?.trimEnd() !== '---') return values;
  // Each value's lines are joined at the end, and no pattern here runs past its key: a crafted file can't make this slow.
  const parts = new Map<string, string[]>();
  let under: string[] | undefined;
  for (const each of lines.slice(1)) {
    if (each.trimEnd() === '---') break;
    const key = /^([A-Za-z][\w-]*):(?=\s|$)/.exec(each)?.[1];
    if (key !== undefined) {
      const value = each.slice(key.length + 1).trim();
      // `|` and `>` only say that the value is on the lines below.
      under = [/^[|>][-+\d]*$/.test(value) ? '' : value];
      parts.set(key, under);
    } else if (under !== undefined && /^\s/.test(each)) {
      under.push(each.trim());
    } else if (each.trim() !== '' && !each.startsWith('#')) {
      under = undefined;
    }
  }
  for (const [name, value] of parts) values[name] = unquoted(value.filter((part) => part !== '').join(' '));
  return values;
}

function unquoted(value: string): string {
  const quoted = /^(["'])(.*)\1$/s.exec(value);
  if (quoted === null) return value;
  return quoted[1] === '"' ? quoted[2]!.replace(/\\(["\\])/g, '$1') : quoted[2]!.replaceAll("''", "'");
}

/** The JSON object in the plain file at `path`; undefined for one that is missing, too large or anything else. */
function jsonAt(path: string | undefined): Record<string, unknown> | undefined {
  if (path === undefined) return undefined;
  try {
    return withPlainFile(path, (file, stat) => {
      if (stat.size > MAX_JSON_BYTES) return undefined;
      const bytes = Buffer.alloc(stat.size);
      const value: unknown = JSON.parse(bytes.toString('utf8', 0, readSync(file, bytes, 0, bytes.length, 0)));
      return isObject(value) ? value : undefined;
    });
  } catch {
    return undefined;
  }
}

/** The skills and commands of the plugins that are on for `project`, each with its plugin's name before its own. */
function pluginSkills(config: string, cwd: string, project: string | undefined, budget: Budget): Found[] {
  const plugins = real(join(config, 'plugins'));
  if (plugins === undefined) return [];
  const installed = jsonAt(realInside(plugins, join(plugins, 'installed_plugins.json')))?.plugins;
  if (!isObject(installed)) return [];
  const on = pluginsOn(config, project);
  return Object.entries(installed).flatMap(([id, installs]) => {
    if (on[id] !== true || !Array.isArray(installs)) return [];
    const path = installPath(installs.filter(isObject), [cwd, project]);
    // Claude keeps every plugin it installs in this folder: a list that names one elsewhere isn't followed there.
    return orNone(() => {
      const folder = path === undefined ? undefined : realInside(plugins, path);
      return folder === undefined ? [] : inPlugin(folder, id.split('@')[0]!, budget);
    });
  });
}

/** Which plugins are on, by id: the project's settings go over the user's. Nothing else of a settings file is kept. */
function pluginsOn(config: string, project: string | undefined): Record<string, unknown> {
  const files = [real(join(config, 'settings.json'))];
  if (project !== undefined) for (const name of ['settings.json', 'settings.local.json']) files.push(realInside(project, join(project, '.claude', name)));
  const on: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const file of files) {
    const own = jsonAt(file)?.enabledPlugins;
    if (isObject(own)) Object.assign(on, own);
  }
  return on;
}

/** Where a plugin is installed for the project, however its path is spelled: its own install of it, else the user's. */
function installPath(installs: Record<string, unknown>[], project: readonly unknown[]): string | undefined {
  const mine = installs.find((each) => typeof each.projectPath === 'string' && project.includes(each.projectPath));
  const path = (mine ?? installs.find((each) => each.scope === 'user'))?.installPath;
  return typeof path === 'string' && isAbsolute(path) ? path : undefined;
}

/** What the plugin in `folder`, a real path, has: its `skills` folder and any its manifest adds, and its commands. */
function inPlugin(folder: string, id: string, budget: Budget): Found[] {
  const manifest = jsonAt(realInside(folder, join(folder, '.claude-plugin', 'plugin.json')));
  const plugin = typeof manifest?.name === 'string' ? manifest.name : id;
  const source: Source = { from: 'plugin', root: folder, plugin };
  /** What `find` finds at each path the manifest gives, while there are looks left. */
  const at = (paths: string[], find: (path: string) => Found[]) =>
    paths.flatMap((path) =>
      orNone(() => {
        const there = look(budget) ? realInside(folder, join(folder, path)) : undefined;
        return there === undefined ? [] : find(there);
      }),
    );
  const skills = [
    ...at(['skills'], (path) => skillsIn(path, source, budget)),
    ...at(pathsOf(manifest?.skills), (path) => {
      const itself = skillAt(path, basename(path), source, budget);
      return itself.length > 0 ? itself : skillsIn(path, source, budget);
    }),
  ];
  const named = pathsOf(manifest?.commands);
  const commands = at(named.length > 0 ? named : ['commands'], (path) =>
    path.endsWith('.md') ? read(path, basename(path, '.md'), 'command', source, budget) : commandsIn(path, source, budget),
  );
  return [...skills, ...commands];
}

/** The paths a manifest gives, one or a list. */
function pathsOf(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value]).filter((each): each is string => typeof each === 'string').slice(0, MAX_ENTRIES);
}
