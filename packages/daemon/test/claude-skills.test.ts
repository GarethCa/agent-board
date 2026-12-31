import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { claudeSkills, MAX_FILES, MAX_LOOKS, MAX_TOP_BYTES, topBlock } from '../src/claude-skills.ts';
import { namedPipe, tempDataDir, tempRepo } from './helpers.ts';

function write(path: string, text: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

const top = (fields: Record<string, string>) => `---\n${Object.entries(fields).map(([key, value]) => `${key}: ${value}\n`).join('')}---\n\nThe body.\n`;

function folders() {
  const home = realpathSync(tempDataDir());
  const project = join(home, 'work', 'shop');
  const config = join(home, '.claude');
  mkdirSync(project, { recursive: true });
  mkdirSync(config);
  return {
    home,
    config,
    project,
    skill: (root: string, name: string, fields: Record<string, string> = {}) => write(join(root, 'skills', name, 'SKILL.md'), top(fields)),
    command: (root: string, path: string, fields: Record<string, string> = {}) => write(join(root, 'commands', `${path}.md`), top(fields)),
    /** Installs a plugin for the user, on unless `on` says not. */
    plugins(installs: Record<string, object[]>, on: Record<string, boolean>) {
      write(join(config, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: installs }));
      write(join(config, 'settings.json'), JSON.stringify({ enabledPlugins: on, env: { SECRET: 'x' } }));
    },
    read: (env: NodeJS.ProcessEnv = {}) => claudeSkills(project, { HOME: home, ...env }),
    names: () => claudeSkills(project, { HOME: home }).map((each) => each.name),
  };
}

describe('claudeSkills', () => {
  it('is empty with no skills anywhere', () => {
    expect(folders().read()).toEqual([]);
  });

  it("lists the user's and the project's skills and command files, by name", () => {
    const at = folders();
    at.skill(at.config, 'tidy-branch', { description: 'Tidies the branch.', 'argument-hint': '[since]' });
    at.skill(join(at.project, '.claude'), 'release-notes', { description: '"Writes: the notes"' });
    at.command(join(at.project, '.claude'), 'docs/check', {});
    expect(at.read()).toEqual([
      { name: 'docs:check', description: null, expects: null, from: 'project' },
      { name: 'release-notes', description: 'Writes: the notes', expects: null, from: 'project' },
      { name: 'tidy-branch', description: 'Tidies the branch.', expects: '[since]', from: 'yours' },
    ]);
  });

  it("reads an account's own folder instead of the first one's", () => {
    const at = folders();
    at.skill(at.config, 'first');
    at.skill(join(at.home, 'second'), 'second');
    expect(at.read({ CLAUDE_CONFIG_DIR: join(at.home, 'second') }).map((each) => each.name)).toEqual(['second']);
  });

  it("keeps the user's skill over the project's, and says so; and a skill over a command file", () => {
    const at = folders();
    at.skill(at.config, 'pr', { description: 'mine' });
    at.skill(join(at.project, '.claude'), 'pr', { description: 'theirs' });
    at.command(at.config, 'fix', { description: 'a command' });
    at.skill(join(at.project, '.claude'), 'fix', { description: 'a skill' });
    expect(at.read()).toEqual([
      { name: 'fix', description: 'a skill', expects: null, from: 'project' },
      { name: 'pr', description: 'mine', expects: null, from: 'yours', hidesProject: true },
    ]);
  });

  it('leaves out a skill that is not for the user to call', () => {
    const at = folders();
    at.skill(at.config, 'inner', { 'user-invocable': 'false' });
    expect(at.names()).toEqual([]);
  });

  it('lists the plugins that are on, from the folders their manifest adds too', () => {
    const at = folders();
    const cache = join(at.config, 'plugins', 'cache');
    at.skill(join(cache, 'docs'), 'write');
    at.command(join(cache, 'docs'), 'check');
    write(join(cache, 'docs', '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'docs', skills: ['./more/deep/plan', './group', '../off'] }));
    write(join(cache, 'docs', 'more', 'deep', 'plan', 'SKILL.md'), top({}));
    write(join(cache, 'docs', 'group', 'one', 'SKILL.md'), top({}));
    at.skill(join(cache, 'off'), 'hidden');
    at.plugins(
      { 'docs@market': [{ scope: 'user', installPath: join(cache, 'docs') }], 'off@market': [{ scope: 'user', installPath: join(cache, 'off') }] },
      { 'docs@market': true, 'off@market': false },
    );
    expect(at.names()).toEqual(['docs:check', 'docs:one', 'docs:plan', 'docs:write']);
  });

  it("takes a project's own install of a plugin, and its setting, over the user's", () => {
    const at = folders();
    const cache = join(at.config, 'plugins', 'cache');
    at.skill(join(cache, 'v1'), 'old');
    at.skill(join(cache, 'v2'), 'new');
    at.plugins({ 'docs@market': [{ scope: 'user', installPath: join(cache, 'v1') }, { scope: 'project', projectPath: at.project, installPath: join(cache, 'v2') }] }, { 'docs@market': true });
    expect(at.names()).toEqual(['docs:new']);
    write(join(at.project, '.claude', 'settings.local.json'), JSON.stringify({ enabledPlugins: { 'docs@market': false } }));
    expect(at.names()).toEqual([]);
  });

  it('does not look for a plugin outside the folder Claude installs them in', () => {
    const at = folders();
    at.skill(join(at.home, 'elsewhere'), 'secret');
    at.plugins({ 'docs@market': [{ scope: 'user', installPath: join(at.home, 'elsewhere') }] }, { 'docs@market': true });
    expect(at.names()).toEqual([]);
  });

  it('follows no link out of the folder it is in, and one that stays inside it', () => {
    const at = folders();
    const outside = write(join(at.home, 'private', 'SKILL.md'), top({ description: 'private' }));
    const own = join(at.project, '.claude');
    at.skill(own, 'real');
    symlinkSync(dirname(outside), join(own, 'skills', 'folder-out'));
    mkdirSync(join(own, 'skills', 'file-out'));
    symlinkSync(outside, join(own, 'skills', 'file-out', 'SKILL.md'));
    symlinkSync(join(own, 'skills', 'real'), join(own, 'skills', 'alias'));
    symlinkSync(dirname(outside), join(own, 'commands'));
    expect(at.names()).toEqual(['alias', 'real']);
  });

  it("reads nothing through a project's skills folder that is itself a link out", () => {
    const at = folders();
    at.skill(at.home, 'private');
    mkdirSync(join(at.project, '.claude'));
    symlinkSync(join(at.home, 'skills'), join(at.project, '.claude', 'skills'));
    expect(at.names()).toEqual([]);
  });

  it("reads the user's own skills folder where it is linked to", () => {
    const at = folders();
    at.skill(join(at.home, 'dotfiles'), 'mine');
    symlinkSync(join(at.home, 'dotfiles', 'skills'), join(at.config, 'skills'));
    expect(at.names()).toEqual(['mine']);
  });

  it("follows the links in the user's own skills folder, wherever they lead", () => {
    const at = folders();
    const kept = write(join(at.home, 'kept', 'tidy', 'SKILL.md'), top({ description: 'Tidies' }));
    mkdirSync(join(at.config, 'skills', 'file'), { recursive: true });
    symlinkSync(dirname(kept), join(at.config, 'skills', 'folder'));
    symlinkSync(kept, join(at.config, 'skills', 'file', 'SKILL.md'));
    expect(at.names()).toEqual(['file', 'folder']);
  });

  it("follows a project's link to elsewhere in its repo, and none out of it", () => {
    const at = folders();
    mkdirSync(join(at.project, '.git'));
    at.skill(at.home, 'private');
    const app = join(at.project, 'apps', 'web');
    const skills = join(app, '.claude', 'skills');
    mkdirSync(skills, { recursive: true });
    at.skill(join(at.project, 'shared'), 'deploy');
    symlinkSync(join(at.project, 'shared', 'skills', 'deploy'), join(skills, 'deploy'));
    symlinkSync(join(at.home, 'skills', 'private'), join(skills, 'private'));
    expect(claudeSkills(app, { HOME: at.home }).map((each) => each.name)).toEqual(['deploy']);
  });

  it('reads every folder from the one it is started in up to the top of the repo, the nearest first, and none above', () => {
    const at = folders();
    const app = join(at.project, 'apps', 'web');
    mkdirSync(join(at.project, '.git'));
    at.skill(join(at.home, 'work', '.claude'), 'above');
    at.skill(join(at.project, '.claude'), 'top');
    at.skill(join(at.project, '.claude'), 'both', { description: 'far' });
    at.command(join(at.project, 'apps', '.claude'), 'between');
    at.skill(join(app, '.claude'), 'both', { description: 'near' });
    const read = claudeSkills(app, { HOME: at.home });
    expect(read.map((each) => each.name)).toEqual(['between', 'both', 'top']);
    expect(read[1]!.description).toBe('near');
  });

  it('looks only in its own folder outside a repo, and takes no folder the home is in for a project', () => {
    const at = folders();
    at.skill(join(at.home, 'work', '.claude'), 'above');
    at.skill(at.config, 'mine');
    expect(at.names()).toEqual(['mine']);
    mkdirSync(join(at.home, '.git'));
    expect(at.names()).toEqual(['mine']);
    expect(claudeSkills(at.home, { HOME: at.home })).toEqual([{ name: 'mine', description: null, expects: null, from: 'yours' }]);
  });

  it("reads the main checkout's in a linked worktree with none of its own, and only for a worktree the repo knows", () => {
    const at = folders();
    const repo = realpathSync(tempRepo());
    const worktree = join(at.home, 'linked');
    execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', '--detach', worktree]);
    at.skill(join(repo, '.claude'), 'main-skill');
    at.command(join(repo, '.claude'), 'main-command');
    const names = (cwd: string) => claudeSkills(cwd, { HOME: at.home }).map((each) => each.name);
    expect(names(worktree)).toEqual(['main-command', 'main-skill']);
    at.skill(join(worktree, '.claude'), 'own');
    expect(names(worktree)).toEqual(['main-command', 'own']);
    write(join(at.home, 'other', '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'linked')}\n`);
    expect(names(join(at.home, 'other'))).toEqual([]);
  });

  it.skipIf(process.getuid?.() === 0)('gives the rest when a folder in a commands folder cannot be read', () => {
    const at = folders();
    at.command(at.config, 'fix');
    at.command(at.config, 'locked/no');
    const locked = join(at.config, 'commands', 'locked');
    chmodSync(locked, 0);
    try {
      expect(at.names()).toEqual(['fix']);
    } finally {
      chmodSync(locked, 0o700);
    }
  });

  it('leaves out names that could not be typed as a command', () => {
    const at = folders();
    for (const name of ['two words', 'line\nbreak', '-flag', '$(x)', '.hidden', 'fine_1.2']) at.skill(at.config, name);
    expect(at.names()).toEqual(['fine_1.2']);
  });

  it('makes one short line of a description, with nothing unseen in it', () => {
    const at = folders();
    at.skill(at.config, 'a', { description: `one\u202E\u0007 two ${'x'.repeat(3000)}` });
    const [skill] = at.read();
    expect(skill!.description).toMatch(/^one two x+…$/);
    expect(skill!.description).toHaveLength(1024);
  });

  it('reads only the top of a huge file, and does not wait on a pipe', () => {
    const at = folders();
    write(join(at.config, 'skills', 'big', 'SKILL.md'), `---\ndescription: big\nnote: ${'x'.repeat(MAX_TOP_BYTES)}\nargument-hint: past the end\n---\n`);
    mkdirSync(join(at.config, 'skills', 'pipe'));
    namedPipe(join(at.config, 'skills', 'pipe', 'SKILL.md'));
    expect(at.read()).toEqual([{ name: 'big', description: 'big', expects: null, from: 'yours' }]);
  });

  it('stops at a most of files', () => {
    const at = folders();
    for (let i = 0; i < 600; i += 1) {
      at.command(at.config, `a${i}`);
      at.command(join(at.project, '.claude'), `b${i}`);
    }
    expect(at.names()).toHaveLength(MAX_FILES);
  });

  it('opens a command folder once, however many links lead to it', () => {
    const at = folders();
    const commands = join(at.project, '.claude', 'commands');
    at.command(join(at.project, '.claude'), 'c/c/c/fix');
    for (const folder of [commands, join(commands, 'c'), join(commands, 'c', 'c')]) {
      for (let i = 0; i < 40; i += 1) symlinkSync(join(folder, 'c'), join(folder, `b${i}`));
    }
    expect(at.names()).toEqual(['b0:b0:b0:fix']);
  });

  it('stops at a most of folders and entries, those with nothing to list too', () => {
    const at = folders();
    const cache = join(at.config, 'plugins', 'cache');
    // A manifest that names one folder over and over: each time costs the folder and its 98 entries.
    for (let i = 0; i < 98; i += 1) mkdirSync(join(cache, 'a', 'group', `${i}`), { recursive: true });
    const plugin = (times: number) => write(join(cache, 'a', '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'a', skills: Array(times).fill('./group') }));
    at.skill(join(cache, 'b'), 'last');
    at.plugins(
      { 'a@market': [{ scope: 'user', installPath: join(cache, 'a') }], 'b@market': [{ scope: 'user', installPath: join(cache, 'b') }] },
      { 'a@market': true, 'b@market': true },
    );
    plugin(2);
    expect(at.names()).toEqual(['b:last']);
    plugin(MAX_LOOKS / 100);
    expect(at.names()).toEqual([]);
  });

  it('gives the rest when a settings file or the plugin list is broken', () => {
    const at = folders();
    at.skill(at.config, 'mine');
    write(join(at.config, 'settings.json'), '{');
    write(join(at.config, 'plugins', 'installed_plugins.json'), '[]');
    expect(at.names()).toEqual(['mine']);
  });
});

describe('topBlock', () => {
  it('reads values on their own line, quoted, folded and carried on', () => {
    expect(
      topBlock(["---", "name: a", "description: >-", "  first", "  second", "argument-hint: 'it''s'", 'title: "a \\"b\\""', 'long: starts', '  goes on', 'metadata:', '  description: inner', '---', 'after: no'].join('\r\n')),
    ).toEqual({ name: 'a', description: 'first second', 'argument-hint': "it's", title: 'a "b"', long: 'starts goes on', metadata: 'description: inner' });
  });

  it('takes no longer over a line made to be slow', () => {
    const line = `a:${' '.repeat(4 * MAX_TOP_BYTES)}\rx\ry`;
    const started = performance.now();
    topBlock(`---\n${line}\n---`);
    // It took seconds when the pattern ran over the spaces, and takes well under a millisecond.
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('is empty without a block at the very top', () => {
    expect(topBlock('# Title\n---\ndescription: no\n---\n')).toEqual({});
  });

  it('takes a key named like an object’s own as a plain key', () => {
    expect(topBlock('---\nconstructor: x\n---').constructor).toBe('x');
  });
});
