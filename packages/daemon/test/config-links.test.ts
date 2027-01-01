import { chmodSync, existsSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { configLinkRefusal, foldersOf, setupLinkEnds } from '../src/config-links.ts';
import { tempDataDir } from './helpers.ts';

/** A worktrees folder with a checkout, `mine`, in it, beside which another agent's, `shared`, can be made. */
function checkouts() {
  const base = tempDataDir();
  const worktreesDir = join(base, 'worktrees');
  const repo = join(worktreesDir, 'repo-1234');
  const mine = join(repo, 'mine');
  mkdirSync(mine, { recursive: true });
  const write = (path: string, text = '{}\n') => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  const link = (path: string, target: string) => {
    mkdirSync(dirname(join(mine, path)), { recursive: true });
    symlinkSync(target, join(mine, path));
  };
  /** What a start is refused for: one of the user's, and any other. */
  const refusals = ({ folder = '', ...at }: { worktreesDir?: string; worktree?: string; cwd?: string; folder?: string } = {}) => {
    const worktree = at.worktree ?? mine;
    const where = { worktreesDir, worktree, cwd: join(worktree, folder), ...at };
    return { users: configLinkRefusal(where, false), others: configLinkRefusal(where, true) };
  };
  return { base, worktreesDir, mine, shared: join(repo, 'shared'), write, link, refusals };
}

type Checkouts = ReturnType<typeof checkouts>;

describe('foldersOf', () => {
  /** A checkout whose name has an accent, with `apps/web` and `apps/x` in it. */
  const checkout = () => {
    const base = tempDataDir();
    const root = join(base, 'Caf\u00e9');
    for (const folder of ['web', 'x']) mkdirSync(join(root, 'apps', folder), { recursive: true });
    return { base, root };
  };
  const linkTo = (target: string) => {
    const link = join(tempDataDir(), 'link');
    symlinkSync(target, link);
    return link;
  };

  it.for<[string, (at: ReturnType<typeof checkout>) => string]>([
    ['as the checkout is', ({ root }) => join(root, 'apps', 'web')],
    ['with a slash at its end', ({ root }) => `${root}/apps/web/`],
    ['through a link', ({ root }) => linkTo(join(root, 'apps', 'web'))],
    ['through a link to the checkout', ({ root }) => join(linkTo(root), 'apps', 'web')],
    ['with .. after a folder', ({ root }) => `${root}/apps/x/../web`],
    ['in other capitals', ({ base }) => join(base, 'CAF\u00c9', 'Apps', 'WEB')],
    ['through a link that spells it in other capitals', ({ base }) => linkTo(join(base, 'CAF\u00c9', 'Apps', 'WEB'))],
    ['with its accent written the other way', ({ base }) => join(base, 'Cafe\u0301', 'apps', 'web')],
    // Where macOS keeps the volume that holds it.
    ['by another mount', ({ root }) => join('/System/Volumes/Data', root, 'apps', 'web')],
  ])('knows a folder given %s, where the disk takes it for the same', ([, given], context) => {
    const at = checkout();
    const cwd = given(at);
    if (!existsSync(cwd)) return context.skip();
    expect(foldersOf(at.root, cwd)).toEqual(['apps/web']);
  });

  it('knows none for a path whose `..` leads out of the checkout, though its text stays in it', () => {
    const { base, root } = checkout();
    for (const folder of ['x', 'apps']) mkdirSync(join(base, 'out', folder), { recursive: true });
    symlinkSync(join(base, 'out', 'x'), join(root, 'l'));
    expect(foldersOf(root, `${root}/l/../apps`)).toEqual([]);
  });

  it('knows none for a path whose `..` after a link leads into the checkout for the system and out of it for a shell', () => {
    const { base, root } = checkout();
    symlinkSync(join(root, 'apps', 'x'), join(base, 'l'));
    const cwd = `${base}/l/../web`;
    expect(foldersOf(root, cwd)).toEqual([]);
    mkdirSync(join(base, 'web'));
    expect(foldersOf(root, cwd)).toEqual([]);
  });

  it('knows both folders of a path whose `..` after a link leads to one for the system and another for a shell', () => {
    const { base, root } = checkout();
    symlinkSync(join(root, 'apps', 'x'), join(base, 'l'));
    symlinkSync(join(root, 'apps'), join(base, 'web'));
    expect(foldersOf(root, `${base}/l/../web`)).toEqual(['apps/web', 'apps']);
  });

  it('knows a folder of the checkout that is a link to another by both, and one that is a link out of it by its own path', () => {
    const { base, root } = checkout();
    symlinkSync('apps/web', join(root, 'site'));
    symlinkSync(base, join(root, 'out'));
    expect(foldersOf(root, join(root, 'site'))).toEqual(['site', 'apps/web']);
    expect(foldersOf(root, join(root, 'out'))).toEqual(['out']);
    expect(foldersOf(root, base)).toEqual([]);
    expect(foldersOf(root, root)).toEqual(['']);
  });
});

describe('setupLinkEnds', () => {
  it('finds where links lead, and links in there, and stops at the most files it looks at', () => {
    const { link, write, mine } = checkouts();
    const root = realpathSync(mine);
    link('.claude/skills', '../skills');
    link('CLAUDE.md', 'docs/guide.md');
    // Two folders that lead to each other, and one already looked through as part of another.
    link('skills/more', '../more');
    link('more/back', '../skills');
    link('more/in', 'deep');
    write(join(mine, 'more', 'deep', 'a.md'));
    const ends = [[join(root, 'skills'), '.claude/skills'], [join(root, 'docs', 'guide.md'), 'CLAUDE.md'], [join(root, 'more'), 'skills/more'], [join(root, 'more', 'deep'), 'more/in']];
    expect(new Map(setupLinkEnds(root, ['']))).toEqual(new Map(ends as [string, string][]));
    expect([...setupLinkEnds(root, [''], 2).keys()].sort()).toEqual([join(root, 'docs', 'guide.md'), join(root, 'skills')]);
  });
});

describe('configLinkRefusal', () => {
  it("refuses a link that leads to another agent's worktree, saying which, where to, and what to do", () => {
    const { link, write, shared, refusals } = checkouts();
    link('.claude/settings.json', '../../shared/settings.json');
    write(join(shared, 'settings.json'));
    const { users, others } = refusals();
    expect(users).toMatch(
      /^its project config has or uses "\.claude\/settings\.json", a link to "\.\.\/\.\.\/shared\/settings\.json"\. From this checkout that leads to ".*\/repo-1234\/shared", in the folder where the board keeps other agents' worktrees\. Commit the files themselves in place of the link, or make it lead somewhere else$/,
    );
    expect(others).toBe(users);
  });

  it.each<[string, (at: Checkouts) => { folder?: string } | void]>([
    ['a relative one', ({ link }) => link('.claude/settings.json', '../../shared/settings.json')],
    ['an absolute one', ({ link, shared }) => link('.mcp.json', join(shared, 'settings.json'))],
    ['one for the whole config', ({ link }) => link('.codex', '../shared/settings.json')],
    ['one through another link', ({ link }) => (link('.claude/settings.json', '../config/one.json'), link('config/one.json', '../../shared/settings.json'))],
    ['one in a folder that a link leads to', ({ link }) => (link('.claude/skills', '../.agents/skills'), link('.agents/skills/ship', '../../../shared/settings.json'))],
    ['one in the config of the folder it works in', ({ link }) => (link('apps/web/.mcp.json', '../../../shared/settings.json'), { folder: 'apps/web' })],
    [
      'one that goes back up from a folder',
      ({ link, write, mine }) => {
        write(join(mine, 'docs', 'notes.md'));
        link('.claude/settings.json', '../docs/../../shared/settings.json');
      },
    ],
    [
      'one that goes back up through a link',
      ({ link, write, base }) => {
        write(join(base, 'worktrees', 'repo-1234', 'deep', 'down', 'notes.md'));
        link('to', '../deep/down');
        link('.claude/settings.json', '../to/../../shared/settings.json');
      },
    ],
  ])("refuses %s: the user's start once something is there, any other whether or not", (_, make) => {
    const at = checkouts();
    const where = make(at) ?? {};
    const before = at.refusals(where);
    expect(before.users).toBeUndefined();
    expect(before.others).toContain("other agents' worktrees");
    at.write(join(at.shared, 'settings.json'));
    const after = at.refusals(where);
    expect(after.users).toContain("other agents' worktrees");
    expect(after.others).toContain("other agents' worktrees");
  });

  it('refuses one to a folder that holds the worktrees of the repo, or all of them', () => {
    for (const target of ['../..', '../../..']) {
      const { link, refusals } = checkouts();
      link('.claude/skills', target);
      expect(refusals().users).toContain("other agents' worktrees");
    }
  });

  it('refuses one to a folder above the worktrees folder, which holds them all', () => {
    for (const make of [({ link }: Checkouts) => link('.claude/rules/all', '../../../../..'), ({ link, base }: Checkouts) => link('.claude/rules/all', base)]) {
      const at = checkouts();
      make(at);
      const { users, others } = at.refusals();
      expect(users).toMatch(
        /^its project config has or uses "\.claude\/rules\/all", a link to ".*"\. From this checkout that leads to ".*", which holds the folder where the board keeps other agents' worktrees, so their files could be read as this agent's config\. Make the link lead to the folder it really needs$/,
      );
      expect(others).toBe(users);
    }
  });

  it('knows the worktrees folder when it is behind a link itself, on either side', () => {
    const { base, worktreesDir, mine, link, write, shared, refusals } = checkouts();
    const alias = join(base, 'alias');
    symlinkSync(worktreesDir, alias);
    write(join(shared, 'settings.json'));
    link('.claude/settings.json', join(alias, 'repo-1234', 'shared', 'settings.json'));
    expect(refusals().users).toContain("other agents' worktrees");
    expect(refusals({ worktreesDir: alias, worktree: join(alias, 'repo-1234', 'mine') }).users).toContain("other agents' worktrees");
    expect(existsSync(mine)).toBe(true);
  });

  it('knows it in another case, where the disk does', (context) => {
    const { base, link, write, shared, refusals } = checkouts();
    if (!existsSync(join(base, 'WORKTREES'))) return context.skip();
    write(join(shared, 'settings.json'));
    link('.claude/settings.json', join(base, 'WORKTREES', 'Repo-1234', 'SHARED', 'settings.json'));
    expect(refusals().users).toContain("other agents' worktrees");
  });

  it('refuses one there when the worktrees are kept inside the checkout the agent works in', () => {
    const { base, write, shared, refusals } = checkouts();
    write(join(shared, 'settings.json'));
    symlinkSync('worktrees/repo-1234/shared/settings.json', join(base, '.mcp.json'));
    expect(refusals({ worktree: base }).users).toContain("other agents' worktrees");
  });

  it.each<[string, (at: Checkouts) => void]>([
    ['to a file of the checkout', ({ link, write, mine }) => (write(join(mine, 'config', 'one.json')), link('.claude/settings.json', '../config/one.json'))],
    ['to a folder of the checkout with links inside it', ({ link, write, mine }) => (write(join(mine, '.agents', 'skills', 'a', 'SKILL.md')), link('.claude/skills', '../.agents/skills'), link('.agents/skills/b', 'a'))],
    ['to nothing in the checkout', ({ link }) => link('.claude/settings.json', '../config/none.json')],
    ['by its full path into the checkout', ({ link, mine }) => link('.claude/settings.json', join(mine, 'config', 'one.json'))],
    ['up out of the worktrees folder', ({ link, write, base }) => (write(join(base, 'shared', 'settings.json')), link('.claude/settings.json', '../../../../shared/settings.json'))],
    ['to nothing out of the worktrees folder', ({ link }) => link('.claude/settings.json', '../../../../shared/settings.json')],
    ['by its full path to somewhere else', ({ link, base }) => link('.claude/settings.json', join(base, 'shared', 'settings.json'))],
    ['round in a circle', ({ link }) => (link('.claude/a', 'b'), link('.claude/b', 'a'), link('.claude/up', '..'))],
    ['that is not in the project config', ({ link }) => link('src/settings.json', '../../shared/settings.json')],
  ])('leaves alone a link %s', (_, make) => {
    const at = checkouts();
    make(at);
    at.write(join(at.shared, 'settings.json'));
    expect(at.refusals()).toEqual({ users: undefined, others: undefined });
  });

  it("refuses more files than it looks at, but for the user's start", () => {
    const { worktreesDir, mine, link, write } = checkouts();
    for (const name of ['a', 'b', 'c']) write(join(mine, '.agents', 'skills', name, 'SKILL.md'));
    link('.claude/skills', '../.agents/skills');
    const where = { worktreesDir, worktree: mine, cwd: mine };
    expect(configLinkRefusal(where, true, 4)).toBeUndefined();
    expect(configLinkRefusal(where, true, 3)).toBe('its project config and the folders its links lead to have more than 3 files, too many to check where each link leads');
    expect(configLinkRefusal(where, false, 3)).toBeUndefined();
  });

  it.each([
    ['of the checkout that a link leads to', 'tools/a/data'],
    ['of the config itself', '.claude/data'],
  ])("refuses what it can't read in a folder %s, but for the user's start, which goes on to the other links", (_, closed) => {
    if (process.getuid?.() === 0) return;
    const { mine, shared, link, write, refusals } = checkouts();
    write(join(mine, 'tools', 'a', 'SKILL.md'));
    link('.claude/skills', '../tools');
    mkdirSync(join(mine, closed));
    chmodSync(join(mine, closed), 0);
    try {
      expect(refusals()).toEqual({
        users: undefined,
        others: `"${closed}" can't be read (EACCES), so where the links in its project config lead can't be checked. Make it readable, or take it out of what that config uses`,
      });
      write(join(shared, 'settings.json'));
      link('tools/z', '../../shared/settings.json');
      expect(refusals().users).toContain('has or uses "tools/z"');
    } finally {
      chmodSync(join(mine, closed), 0o700);
    }
  });

  it.each([
    ['of the checkout that a link leads to', '.claude/skills', '../tools', 'tools/a'],
    ['of the config itself', '.claude/agents/one.md', '../../notes.md', '.claude/agents'],
  ])("refuses any start for a folder %s that it can enter but not list, as a file in it opens by name", (_, at, target, closed) => {
    if (process.getuid?.() === 0) return;
    const { mine, link, write, refusals } = checkouts();
    write(join(mine, 'tools', 'a', 'SKILL.md'));
    link(at, target);
    chmodSync(join(mine, closed), 0o311);
    try {
      const { users, others } = refusals();
      expect(users).toMatch(new RegExp(`^"${closed}" can't be read \\(EACCES\\), so where the links in its project config lead can't be checked\\. Make it readable`));
      expect(others).toBe(users);
    } finally {
      chmodSync(join(mine, closed), 0o700);
    }
  });

  it.each<[string, (at: Checkouts) => void]>([
    ['beside the checkouts in there', ({ link }) => link('.claude/worktrees/SKILL.md', '../../../shared/settings.json')],
    ['in a folder in there that is no checkout', ({ link }) => link('.claude/worktrees/notes/deep/SKILL.md', '../../../../../shared/settings.json')],
  ])("refuses a link in Claude Code's worktrees folder that a config link reaches from above: one %s", (_, make) => {
    for (const above of ['.', '..']) {
      const at = checkouts();
      at.write(join(at.shared, 'settings.json'));
      at.write(join(at.mine, '.claude', 'worktrees', 'one', '.git'), 'gitdir: elsewhere\n');
      make(at);
      expect(at.refusals()).toEqual({ users: undefined, others: undefined });
      at.link('.claude/skills', above);
      const { users, others } = at.refusals();
      expect(users).toContain("other agents' worktrees");
      expect(others).toBe(users);
    }
  });

  it("looks at what else is in Claude Code's worktrees folder last, so it takes no other folder's place within the limit", () => {
    // One listed before `.claude` and one after, whichever way the disk lists them.
    for (const name of ['.agents', 'zz']) {
      const { worktreesDir, mine, shared, link, write } = checkouts();
      write(join(shared, 'settings.json'));
      link('.claude/skills', '..');
      link(`${name}/x`, '../../shared/settings.json');
      for (let each = 0; each < 20; each++) write(join(mine, '.claude', 'worktrees', 'old', `${each}`));
      const where = { worktreesDir, worktree: mine, cwd: mine };
      expect(configLinkRefusal(where, false, 10)).toContain(`has or uses "${name}/x"`);
      expect(configLinkRefusal(where, true, 10)).toContain(`has or uses "${name}/x"`);
    }
  });

  it('refuses the user too for a folder it can enter but not list when there are more files than it looks at', () => {
    if (process.getuid?.() === 0) return;
    const { worktreesDir, mine, link, write } = checkouts();
    const closed = join(mine, '.claude', 'agents');
    mkdirSync(closed, { recursive: true });
    for (const name of ['a', 'b', 'c', 'd']) write(join(mine, 'tools', name));
    link('.claude/skills', '../tools');
    chmodSync(closed, 0o311);
    try {
      expect(configLinkRefusal({ worktreesDir, worktree: mine, cwd: mine }, false, 2)).toContain('".claude/agents" can\'t be read (EACCES)');
    } finally {
      chmodSync(closed, 0o700);
    }
  });

  it('names the checkout when that is what it can enter but not list', () => {
    if (process.getuid?.() === 0) return;
    const { mine, refusals } = checkouts();
    chmodSync(mine, 0o311);
    try {
      const { users, others } = refusals();
      expect(users).toMatch(/^".*\/repo-1234\/mine" can't be read \(EACCES\), so where the links in its project config lead can't be checked\. Make it readable$/);
      expect(others).toBe(users);
    } finally {
      chmodSync(mine, 0o700);
    }
  });

  it("looks through one of Claude Code's own worktrees that a config link leads right to, or to the folder they are in", () => {
    for (const target of ['worktrees/one', 'worktrees']) {
      const { mine, shared, link, write, refusals } = checkouts();
      write(join(shared, 'settings.json'));
      write(join(mine, '.claude', 'worktrees', 'one', '.git'), 'gitdir: elsewhere\n');
      link('.claude/worktrees/one/SKILL.md', '../../../../shared/settings.json');
      link('.claude/skills', target);
      expect(refusals().users).toContain("other agents' worktrees");
    }
  });

  it("doesn't look through Claude Code's own worktrees, in the config or in a folder a link leads to", () => {
    const { worktreesDir, mine, link, write } = checkouts();
    // One of them a folder further down, as a branch name with a slash can put it.
    for (const at of ['one', 'feat/two']) for (const name of ['.git', 'a', 'b', 'c', 'd']) write(join(mine, '.claude', 'worktrees', at, name));
    const where = { worktreesDir, worktree: mine, cwd: mine };
    expect(configLinkRefusal(where, true, 1)).toBeUndefined();
    link('.claude/all', '..');
    // The link, met twice: in the config, and in the folder it leads to.
    expect(configLinkRefusal(where, true, 2)).toBeUndefined();
    expect(configLinkRefusal(where, true, 1)).toContain('more than 1 files');
  });

  it('reads the config of the folder it works in through whatever link it was given, and refuses one out of the checkout', () => {
    const { base, mine, shared, link, write, refusals } = checkouts();
    write(join(shared, 'settings.json'));
    write(join(mine, 'apps', 'web', 'index.ts'));
    const cwd = join(base, 'web');
    symlinkSync(join(mine, 'apps', 'web'), cwd);
    expect(refusals({ cwd })).toEqual({ users: undefined, others: undefined });
    link('apps/.mcp.json', '../../shared/settings.json');
    expect(refusals({ cwd }).users).toContain('has or uses "apps/.mcp.json"');
    const out = `the folder it works in, ${JSON.stringify(base)}, is not in its checkout`;
    expect(refusals({ cwd: base })).toEqual({ users: out, others: out });
  });

  it('refuses a link in the config of the folder that `..` after a link leads to, and of the one its text names, where a shell goes', () => {
    const { mine, shared, link, write, refusals } = checkouts();
    write(join(shared, 'settings.json'));
    for (const folder of ['web', 'apps/web', 'apps/x']) mkdirSync(join(mine, folder), { recursive: true });
    link('l', 'apps/x');
    const cwd = `${mine}/l/../web`;
    link('apps/web/.mcp.json', '../../../shared/settings.json');
    expect(refusals({ cwd }).users).toContain('has or uses "apps/web/.mcp.json"');
    rmSync(join(mine, 'apps', 'web', '.mcp.json'));
    expect(refusals({ cwd }).users).toBeUndefined();
    link('web/.mcp.json', '../../shared/settings.json');
    expect(refusals({ cwd }).users).toContain('has or uses "web/.mcp.json"');
  });

  it("refuses a folder that is a link through another agent's worktree and back, even to a folder of nearly its name", () => {
    const { mine, shared, link, write, refusals } = checkouts();
    write(join(mine, 'web', 'index.ts'));
    mkdirSync(shared);
    symlinkSync(join(mine, 'web'), join(shared, 'hop'));
    link('web.', '../shared/hop');
    expect(refusals({ folder: 'web.' }).users).toContain('has or uses "web."');
  });

  it('counts each file of the config once when the folder it works in is a link to another in the checkout', () => {
    const { worktreesDir, mine, link, write } = checkouts();
    for (const name of ['a', 'b', 'c', 'd']) write(join(mine, '.claude', 'agents', `${name}.md`));
    write(join(mine, 'apps', 'web', 'index.ts'));
    link('site', 'apps/web');
    // Those four, the link on the way, and the file where it leads.
    const where = { worktreesDir, worktree: mine, cwd: join(mine, 'site') };
    expect(configLinkRefusal(where, true, 6)).toBeUndefined();
    expect(configLinkRefusal(where, true, 5)).toContain('more than 5 files');
  });

  it('lets an agent work in a folder of the checkout that is a link out of it', () => {
    const { base, link, refusals } = checkouts();
    mkdirSync(join(base, 'notes'));
    link('notes', join(base, 'notes'));
    expect(refusals({ folder: 'notes' })).toEqual({ users: undefined, others: undefined });
  });

  it("refuses a folder that ends in another agent's worktree, however many links lead there", () => {
    const { base, shared, link, write, refusals } = checkouts();
    write(join(shared, 'web', 'index.ts'));
    mkdirSync(join(base, 'out', 'notes', 'deep'), { recursive: true });
    link('ext', join(base, 'out'));
    symlinkSync(join(shared, 'web'), join(base, 'out', 'web'));
    const { users, others } = refusals({ folder: 'ext/web' });
    expect(users).toContain(`is really ${JSON.stringify(join(shared, 'web'))}, in the folder where the board keeps other agents' worktrees`);
    expect(others).toBe(users);
    expect(refusals({ folder: 'ext/notes' })).toEqual({ users: undefined, others: undefined });
  });

  it("refuses one where a shell's reading of a `..` ends in another agent's worktree", () => {
    const { base, mine, shared, link, write, refusals } = checkouts();
    write(join(shared, 'web', 'index.ts'));
    for (const folder of ['apps/web', 'apps/x']) mkdirSync(join(mine, folder), { recursive: true });
    mkdirSync(join(base, 'out'));
    link('ext', join(base, 'out'));
    symlinkSync(join(shared, 'web'), join(base, 'out', 'web'));
    symlinkSync(join(mine, 'apps', 'x'), join(base, 'out', 'x'));
    const { users, others } = refusals({ cwd: `${mine}/ext/x/../web` });
    expect(users).toContain("the system and a shell don't both take it for a folder of its checkout");
    expect(others).toBe(users);
  });

  it('says what is wrong with a `..` in a folder that is its own checkout, not that it is out of it', () => {
    const { base, worktreesDir } = checkouts();
    for (const folder of ['deep/x', 'deep/web']) mkdirSync(join(base, folder), { recursive: true });
    symlinkSync(join(base, 'deep', 'x'), join(base, 'l'));
    const cwd = `${base}/l/../web`;
    const refusal = configLinkRefusal({ worktreesDir, worktree: cwd, cwd }, false);
    expect(refusal).toContain('has a ".." in it');
    expect(refusal).not.toContain('is not in its checkout');
  });

  it('lets an agent of the checkout that keeps the worktrees work in the folder they are in', () => {
    const { base, worktreesDir, refusals } = checkouts();
    expect(refusals({ worktree: base, cwd: worktreesDir })).toEqual({ users: undefined, others: undefined });
  });

  it('refuses nothing before there is a worktrees folder', () => {
    const { base, mine, link, refusals } = checkouts();
    link('.claude/settings.json', '../../shared/settings.json');
    expect(refusals({ worktreesDir: join(base, 'none'), worktree: mine })).toEqual({ users: undefined, others: undefined });
  });
});
