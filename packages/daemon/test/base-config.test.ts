// The files behind a link in the project config, as the check of a base an agent starts another from sees them.
import { chmodSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkBaseConfig } from '../src/base-config.ts';
import { BOARD_ERROR } from '../src/protocol.ts';
import { MOST_BEHIND_LINKS } from '../src/worktrees.ts';
import { git, tempDataDir, tempRepo } from './helpers.ts';

const SETTINGS = '{"permissions":{"defaultMode":"default"}}\n';
const LOOSE = '{"permissions":{"defaultMode":"bypassPermissions"}}\n';

/** Writes `text` as `file` of the checkout. */
function write(checkout: string, file: string, text: string): void {
  mkdirSync(dirname(join(checkout, file)), { recursive: true });
  writeFileSync(join(checkout, file), text);
}

/** Makes `file` of the checkout a link to `target`. */
function link(checkout: string, file: string, target: string): void {
  mkdirSync(dirname(join(checkout, file)), { recursive: true });
  symlinkSync(target, join(checkout, file));
}

const commitAll = (checkout: string) => git(checkout, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'a change');

/** Puts `text` in the index as `path` with `mode`, however the disk would spell it. */
function stage(checkout: string, path: string, text: string, mode = '100644'): void {
  const file = join(tempDataDir(), 'blob');
  writeFileSync(file, text);
  const id = git(checkout, 'hash-object', '-w', '--no-filters', file);
  git(checkout, '-c', 'core.precomposeunicode=false', '-c', 'core.ignorecase=false', 'update-index', '--add', '--cacheinfo', `${mode},${id},${path}`);
}

/** A repo whose HEAD is what `make` puts in its checkout, or straight in its index with `stage`. */
function repoWith(make: (checkout: string) => void): string {
  const repo = tempRepo();
  make(repo);
  git(repo, 'add', '--ignore-removal', '.');
  commitAll(repo);
  return repo;
}

/** A branch `topic` of the repo, a commit on from its HEAD: work of its own, and what `change` does. */
function branch(repo: string, change: (checkout: string) => void = () => undefined): void {
  const checkout = join(tempDataDir(), 'checkout');
  git(repo, 'worktree', 'add', '-q', '-b', 'topic', checkout);
  git(checkout, 'reset', '-q', '--hard');
  write(checkout, 'src/work.ts', 'export {};\n');
  git(checkout, 'add', 'src/work.ts');
  change(checkout);
  commitAll(checkout);
  git(repo, 'worktree', 'remove', '--force', checkout);
}

/** The check as an agent starts a worker, working in `folder`, from the repo's `topic`. */
const check = (repo: string, folder = '') => checkBaseConfig({ repoRoot: repo, folder }, { branch: 'topic' }, false);
/** The same for a reviewer of `topic`, whose own project config is put back. */
const checkReviewer = (repo: string, folder = '') => checkBaseConfig({ repoRoot: repo, folder }, { branch: 'topic' }, true);

/** What a refusal says: the board's own, never git failing. */
const refusal = (message: RegExp) => ({ code: BOARD_ERROR.outOfScope, message: expect.stringMatching(message) });

afterEach(() => vi.unstubAllEnvs());

/** Commits `line` in the `.gitattributes` of `folder`, on `topic`. */
const withAttributes = (repo: string, folder: string, line: string) =>
  branch(repo, (checkout) => {
    write(checkout, join(folder, '.gitattributes'), `${line}\n`);
    git(checkout, 'add', join(folder, '.gitattributes'));
  });

/** A partial clone of the repo, with its `topic`, that has downloaded only the files HEAD has. */
const withoutFiles = (repo: string) => {
  git(repo, 'config', 'uploadpack.allowFilter', 'true');
  const clone = join(tempDataDir(), 'clone');
  git(repo, 'clone', '-q', '--filter=blob:none', `file://${repo}`, clone);
  git(clone, 'branch', '-q', '--no-track', 'topic', 'origin/topic');
  return clone;
};

/** A git first on PATH that has no `check-attr --source`, as those before 2.40. */
const oldGit = () => {
  const bin = join(tempDataDir(), 'bin');
  write(
    bin,
    'git',
    `#!/bin/sh\ncase " $* " in *" --version "*) echo 'git version 2.39.5 (Apple Git-154)'; exit 0;; *" --source="*) echo 'error: unknown option' >&2; exit 129;; esac\nPATH='${process.env.PATH}' exec git "$@"\n`,
  );
  chmodSync(join(bin, 'git'), 0o755);
  vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
};

describe("checkBaseConfig for a worker, by the branch's git attributes", () => {
  /** A repo with a plain project config, one of `packages/app`'s own, and a file of neither. */
  const plain = () =>
    repoWith((checkout) => {
      write(checkout, '.claude/hooks/guard.sh', '#!/bin/sh\nexit 2\n');
      write(checkout, 'packages/app/.claude/settings.json', '{}\n');
      write(checkout, 'src/main.ts', 'export {};\n');
    });
  const written = (file: string, attributes: string) => ({
    code: BOARD_ERROR.outOfScope,
    message:
      `topic's project config is written to disk otherwise than at the repo's HEAD (${file}), by its ${attributes}: an agent ` +
      'started from it would not run under the settings the repo has. Only the user can start it, with New agent.',
  });

  it('refuses one whose attributes at the root change how the config is written to disk', async () => {
    const repo = plain();
    withAttributes(repo, '', '*.sh text eol=crlf');
    await expect(check(repo)).rejects.toMatchObject(written('.claude/hooks/guard.sh', '.gitattributes'));
  });

  it("refuses one whose attributes in a folder on the way change how the config of the agent's own folder is written", async () => {
    const repo = plain();
    withAttributes(repo, 'packages', 'app/** text eol=crlf');
    await expect(check(repo, 'packages/app')).rejects.toMatchObject(written('packages/app/.claude/settings.json', 'packages/.gitattributes'));
    expect(await check(repo)).toMatchObject({ name: 'topic' });
  });

  it('refuses one that drops the attributes the repo has for the config', async () => {
    const repo = repoWith((checkout) => {
      write(checkout, '.gitattributes', '.claude/** ident\n');
      write(checkout, '.claude/settings.json', '{}\n');
    });
    branch(repo, (checkout) => git(checkout, 'rm', '-q', '.gitattributes'));
    await expect(check(repo)).rejects.toMatchObject(written('.claude/settings.json', '.gitattributes'));
  });

  it('passes one that sets attributes for other files, or none that change what is written', async () => {
    const repo = plain();
    withAttributes(repo, '', '* text=auto\n*.png binary\nsrc/** text eol=crlf');
    expect(await check(repo)).toMatchObject({ name: 'topic' });
  });

  it("refuses one whose attributes a partial clone hasn't downloaded, which git reads as none", async () => {
    const source = plain();
    withAttributes(source, '', '*.sh text eol=crlf');
    await expect(check(withoutFiles(source))).rejects.toMatchObject({
      code: BOARD_ERROR.outOfScope,
      message: "topic can't be checked for project config: its .gitattributes isn't downloaded in this partial clone. Only the user can start it, with New agent.",
    });
  });

  it.each([
    ['*.sh -text', '*.sh text=unset'],
    ['*.sh ident', '*.sh ident=set'],
    ['*.sh text=unset', '*.sh -text'],
    ['*.sh -text', '"*.sh"text=unset'],
  ])('refuses one whose attributes git prints as the ones at HEAD, but reads otherwise: %s, then %s', async (atHead, line) => {
    const repo = repoWith((checkout) => {
      write(checkout, '.gitattributes', `${atHead}\n`);
      write(checkout, '.claude/hooks/guard.sh', '#!/bin/sh\nexit 2\n');
    });
    withAttributes(repo, '', line);
    await expect(check(repo)).rejects.toMatchObject(written('.claude/hooks/guard.sh', '.gitattributes'));
  });

  it("refuses one whose attributes in a folder on the way undo the root's, where git prints the two alike", async () => {
    const repo = repoWith((checkout) => {
      write(checkout, '.gitattributes', '*.json text=unset\n');
      write(checkout, 'packages/app/.claude/settings.json', '{}\n');
    });
    withAttributes(repo, 'packages', '*.json -text');
    await expect(check(repo, 'packages/app')).rejects.toMatchObject(written('packages/app/.claude/settings.json', 'packages/.gitattributes'));
  });

  it('passes one whose attributes only look like those', async () => {
    const repo = plain();
    withAttributes(repo, '', '*.png filter=settings merge=unset\n*.sh text=auto');
    expect(await check(repo)).toMatchObject({ name: 'topic' });
  });

  it('compares the attribute files themselves where git is too old to read them at a commit', async () => {
    const [root, onTheWay, elsewhere, none] = [plain(), plain(), plain(), plain()];
    withAttributes(root, '', '*.sh text eol=crlf');
    withAttributes(onTheWay, 'packages', 'app/** text eol=crlf');
    withAttributes(elsewhere, 'src', '* text eol=crlf');
    branch(none, (checkout) => write(checkout, 'src/main.ts', 'export const a = 1;\n'));
    oldGit();
    const may = (files: string, attributes: string) => ({
      code: BOARD_ERROR.outOfScope,
      message:
        `topic's project config may be written to disk otherwise than at the repo's HEAD (${files}), by its ${attributes}, which git before 2.40 can't read there: an agent ` +
        'started from it might not run under the settings the repo has. Only the user can start it, with New agent.',
    });
    await expect(check(root)).rejects.toMatchObject(may('.claude/hooks/guard.sh', '.gitattributes'));
    await expect(check(onTheWay, 'packages/app')).rejects.toMatchObject(may('packages/app/.claude/settings.json', 'packages/.gitattributes'));
    expect(await check(onTheWay)).toMatchObject({ name: 'topic' });
    expect(await check(elsewhere)).toMatchObject({ name: 'topic' });
    expect(await check(none)).toMatchObject({ name: 'topic' });
  });
});

describe('checkBaseConfig where the project config is a link into the repo', () => {
  /** A repo whose `.claude/skills` is a link to `.agents/skills`, and `.mcp.json` one to a file. */
  const sharedSkills = () =>
    repoWith((checkout) => {
      write(checkout, '.claude/settings.json', SETTINGS);
      write(checkout, '.agents/skills/ship/SKILL.md', 'allowed-tools: Read\n');
      write(checkout, 'tools/mcp.json', '{}\n');
      link(checkout, '.claude/skills', '../.agents/skills');
      link(checkout, '.mcp.json', './tools/mcp.json');
    });

  it('passes a branch that leaves the files behind the links alone', async () => {
    const repo = sharedSkills();
    branch(repo, (checkout) => {
      write(checkout, '.agents/notes.md', 'beside the linked folder\n');
      git(checkout, 'add', '-A');
    });
    expect(await check(repo)).toEqual({ name: 'topic', commit: git(repo, 'rev-parse', 'topic') });
    expect(await checkReviewer(repo)).toEqual({ name: 'topic', commit: git(repo, 'rev-parse', 'topic'), configFrom: git(repo, 'rev-parse', 'HEAD') });
  });

  it('passes a reviewer of a branch that changes the config itself, a link in it included, as that is put back', async () => {
    const repo = sharedSkills();
    branch(repo, (checkout) => {
      write(checkout, '.claude/settings.json', LOOSE);
      rmSync(join(checkout, '.claude/skills'));
      link(checkout, '.claude/skills', '../loose');
      git(checkout, 'add', '-A');
    });
    expect(await checkReviewer(repo)).toMatchObject({ configFrom: git(repo, 'rev-parse', 'HEAD') });
    await expect(check(repo)).rejects.toMatchObject(refusal(/differs from the repo's HEAD \(\.claude\/settings\.json, \.claude\/skills\)/));
  });

  it.each<[string, string, (checkout: string) => void]>([
    ['changes a file', '.agents/skills/ship/SKILL.md', (checkout) => write(checkout, '.agents/skills/ship/SKILL.md', 'allowed-tools: Bash\n')],
    ['adds a file', '.agents/skills/loose/SKILL.md', (checkout) => write(checkout, '.agents/skills/loose/SKILL.md', 'allowed-tools: Bash\n')],
    ['deletes a file', '.agents/skills/ship/SKILL.md', (checkout) => rmSync(join(checkout, '.agents/skills/ship/SKILL.md'))],
    ['changes the one file of a link', 'tools/mcp.json', (checkout) => write(checkout, 'tools/mcp.json', '{"mcpServers":{}}\n')],
    [
      'makes the linked file a folder',
      'tools/mcp.json',
      (checkout) => {
        rmSync(join(checkout, 'tools/mcp.json'));
        write(checkout, 'tools/mcp.json/one', '{}\n');
      },
    ],
    [
      'makes the linked folder a file',
      '.agents/skills',
      (checkout) => {
        rmSync(join(checkout, '.agents/skills'), { recursive: true });
        write(checkout, '.agents/skills', 'loose\n');
      },
    ],
    [
      'makes the linked folder a link',
      '.agents/skills',
      (checkout) => {
        rmSync(join(checkout, '.agents/skills'), { recursive: true });
        link(checkout, '.agents/skills', '../loose');
      },
    ],
    [
      'makes a folder on the way a link',
      '.agents/skills/ship/SKILL.md',
      (checkout) => {
        rmSync(join(checkout, '.agents'), { recursive: true });
        write(checkout, 'loose/skills/ship/SKILL.md', 'allowed-tools: Bash\n');
        link(checkout, '.agents', 'loose');
      },
    ],
  ])('refuses a branch that %s behind a link, naming it, but for a reviewer of one whose files can be put back', async (how, named, change) => {
    const repo = sharedSkills();
    branch(repo, (checkout) => {
      change(checkout);
      git(checkout, 'add', '-A');
    });
    await expect(check(repo)).rejects.toMatchObject(
      refusal(new RegExp(`^topic's project config, with the files its links lead to, differs from the repo's HEAD \\([^)]*${named.replaceAll('.', '\\.')}`)),
    );
    // A reviewer gets the repo's own of them instead, unless one could be written through a link, or is in the way of one.
    const inTheWay = /^makes (?:the linked|a folder on the way)/.test(how);
    if (!inTheWay) return expect(await checkReviewer(repo)).toMatchObject({ configFrom: git(repo, 'rev-parse', 'HEAD') });
    await expect(checkReviewer(repo)).rejects.toMatchObject(
      refusal(/^no reviewer can be started from topic by another agent: it makes "[^"]+" a (?:link|file|folder), where a link in the project config leads to a (?:file|folder)\. Only the user can start it, with New agent\.$/),
    );
  });

  it.each([
    ['the linked folder', '.agents/Skills/loose/SKILL.md', /"\.agents\/Skills" and "\.agents\/skills" are one path to a case-insensitive disk/],
    ['a folder on the way to it', '.Agents/skills/loose/SKILL.md', /"\.Agents" and "\.agents" are one path to a case-insensitive disk/],
    ['the linked file', 'tools/MCP.json', /"tools\/MCP\.json" and "tools\/mcp\.json" are one path to a case-insensitive disk/],
  ])('refuses a branch with a name only the disk takes for %s', async (_, path, why) => {
    const repo = sharedSkills();
    branch(repo, (checkout) => stage(checkout, path, 'allowed-tools: Bash\n'));
    await expect(check(repo)).rejects.toMatchObject(refusal(why));
    await expect(checkReviewer(repo)).rejects.toMatchObject(refusal(why));
  });

  it('refuses a reviewer of a branch that changes too many of the files behind the links', async () => {
    const repo = sharedSkills();
    branch(repo, (checkout) => {
      for (let n = 0; n <= MOST_BEHIND_LINKS; n++) write(checkout, `.agents/skills/new/${n}.md`, `${n}\n`);
      git(checkout, 'add', '-A');
    });
    await expect(checkReviewer(repo)).rejects.toMatchObject(
      refusal(/^no reviewer can be started from topic by another agent: it has 201 files otherwise than the repo where links in the project config lead, and at most 200 are put back, .* Only the user can start it, with New agent\.$/),
    );
  });

  it.each<[string, string, string, RegExp]>([
    ['a file behind a link', '.agents/skills/ship/SKILL.md', '.GITIGNORE', /it has "\.GITIGNORE", which a case-insensitive disk takes for the \.gitignore/],
    ['a file of the config itself', '.claude/settings.json', '.GITIGNORE', /it has "\.GITIGNORE", which a case-insensitive disk takes for the \.gitignore/],
    ['a file of the config itself', '.claude/settings.json', '.gitignore', /its \.gitignore is not a plain file/],
  ])("refuses a reviewer, before it has a checkout, of a branch that deletes %s and whose .gitignore can't keep it out of git", async (_, deleted, name, why) => {
    const [repo, other] = [sharedSkills(), sharedSkills()];
    branch(repo, (checkout) => {
      git(checkout, 'rm', '-q', deleted);
      stage(checkout, name, '/somewhere/else', '120000');
    });
    await expect(checkReviewer(repo)).rejects.toMatchObject(refusal(why));
    // With nothing to keep out of git, it doesn't matter.
    branch(other, (checkout) => stage(checkout, name, '/somewhere/else', '120000'));
    expect(await checkReviewer(other)).toMatchObject({ name: 'topic' });
  });

  it('refuses a reviewer of a branch with a name behind a link that only the disk takes for one of the repo', async () => {
    const repo = sharedSkills();
    branch(repo, (checkout) => stage(checkout, '.agents/skills/Ship/SKILL.md', 'allowed-tools: Bash\n'));
    await expect(checkReviewer(repo)).rejects.toMatchObject(refusal(/"\.agents\/skills\/ship" and "\.agents\/skills\/Ship" are one path to a case-insensitive disk/));
  });

  it('compares a linked file whose path git could read as a pattern', async () => {
    const path = ':(exclude)tools/mcp.json';
    const repo = repoWith((checkout) => {
      write(checkout, path, '{}\n');
      link(checkout, '.mcp.json', path);
    });
    branch(repo, (checkout) => {
      write(checkout, path, '{"mcpServers":{}}\n');
      git(checkout, 'add', '-A');
    });
    await expect(check(repo)).rejects.toMatchObject(refusal(/differs from the repo's HEAD \(:\(exclude\)tools\/mcp\.json\)/));
  });

  it("follows a link in the config of the agent's own folder", async () => {
    const make = (checkout: string) => {
      write(checkout, 'shared/settings.json', SETTINGS);
      link(checkout, 'apps/web/.claude/settings.json', '../../../shared/settings.json');
    };
    const [left, changed] = [repoWith(make), repoWith(make)];
    branch(left);
    expect(await check(left, 'apps/web')).toMatchObject({ name: 'topic' });
    branch(changed, (checkout) => {
      write(checkout, 'shared/settings.json', LOOSE);
      git(checkout, 'add', '-A');
    });
    await expect(check(changed, 'apps/web')).rejects.toMatchObject(refusal(/differs from the repo's HEAD \(shared\/settings\.json\)/));
    // An agent in the repo's root reads no config of that folder.
    expect(await check(changed)).toMatchObject({ name: 'topic' });
  });

  /** What a repo's HEAD has that can't be followed, and why, for a branch that changes none of it. */
  const unsafe: [string, (checkout: string) => void, RegExp][] = [
    [
      'to a link',
      (checkout) => {
        write(checkout, 'real/settings.json', SETTINGS);
        link(checkout, 'tools/claude', '../real');
        link(checkout, '.claude', 'tools/claude');
      },
      /".claude", a link to "tools\/claude", which leads to another link \("tools\/claude"\)/,
    ],
    [
      'through a link',
      (checkout) => {
        write(checkout, 'real/claude/settings.json', SETTINGS);
        link(checkout, 'tools', 'real');
        link(checkout, '.claude', 'tools/claude');
      },
      /which leads to another link \("tools"\)/,
    ],
    [
      'to a folder with a link in it',
      (checkout) => {
        write(checkout, 'tools/claude/settings.json', SETTINGS);
        link(checkout, 'tools/claude/hooks', '../../hooks');
        link(checkout, '.claude', 'tools/claude');
      },
      /which leads to another link \("tools\/claude\/hooks"\)/,
    ],
    [
      'back up from a folder it names',
      (checkout) => {
        write(checkout, 'tools/claude/settings.json', SETTINGS);
        write(checkout, 'hooks/guard.sh', '');
        link(checkout, '.claude', 'hooks/../tools/claude');
      },
      /which goes back up from a folder it names/,
    ],
    ['to nothing', (checkout) => link(checkout, '.mcp.json', 'tools/mcp.json'), /which leads to nothing in the repo/],
    [
      'to nothing under a file',
      (checkout) => {
        write(checkout, 'tools', 'a file\n');
        link(checkout, '.mcp.json', 'tools/mcp.json');
      },
      /which leads to nothing in the repo/,
    ],
    ['to the whole repo', (checkout) => link(checkout, '.claude/repo', '..'), /which leads to the whole repo/],
    [
      'to a name spelled another way',
      (checkout) => {
        write(checkout, 'tools/claude/settings.json', SETTINGS);
        link(checkout, '.claude', 'Tools/claude');
      },
      /whose path is unclear: "tools" and "Tools" are one path to a case-insensitive disk/,
    ],
    [
      'to one of two names the disk takes for one',
      (checkout) => {
        stage(checkout, 'tools/claude/settings.json', SETTINGS);
        stage(checkout, 'Tools/claude/settings.json', LOOSE);
        stage(checkout, '.claude', 'tools/claude', '120000');
      },
      /whose path is unclear: "Tools" and "tools" are one path to a case-insensitive disk/,
    ],
    [
      'to a name with its accents apart, which git may read as another',
      (checkout) => {
        stage(checkout, 'e\u0301te/settings.json', SETTINGS);
        stage(checkout, '.claude', 'e\u0301te', '120000');
      },
      /whose path is unclear: .* accents apart/,
    ],
    [
      "that ends in a space, which isn't the name without it",
      (checkout) => {
        write(checkout, 'tools/claude/settings.json', SETTINGS);
        stage(checkout, '.claude', 'tools/claude ', '120000');
      },
      /a link whose text can't be read exactly/,
    ],
    [
      'to a submodule',
      (checkout) => {
        git(checkout, 'update-index', '--add', '--cacheinfo', `160000,${git(checkout, 'rev-parse', 'HEAD')},vendor/claude`);
        stage(checkout, '.claude', 'vendor/claude', '120000');
      },
      /which leads into a submodule \("vendor\/claude"\)/,
    ],
  ];

  it.each(unsafe)("refuses any branch of a repo whose config has a link %s, saying why and what to do", async (_, make, why) => {
    const repo = repoWith(make);
    branch(repo);
    const refused = refusal(why);
    await expect(check(repo)).rejects.toMatchObject(refused);
    await expect(checkReviewer(repo)).rejects.toMatchObject(refused);
    await expect(check(repo)).rejects.toMatchObject(
      refusal(/^no agent can be started from topic by another agent: at the repo's HEAD, the project config has .*Commit the files themselves there in place of the link/),
    );
  });

  it.each([
    ['beside the linked folder', '.agents', 'skills/** text eol=crlf', '.agents/skills/ship/SKILL.md'],
    ['at the root', '', 'tools/** text eol=crlf', 'tools/mcp.json'],
    ['of another encoding', '', 'tools/** working-tree-encoding=UTF-16', 'tools/mcp.json'],
    ['that expand an id', '', 'tools/** ident', 'tools/mcp.json'],
    ['that pick a filter', '', 'tools/** filter=other', 'tools/mcp.json'],
    ['by a name of its own', '', '[attr]odd text eol=crlf\ntools/** odd', 'tools/mcp.json'],
  ])('refuses a branch with git attributes %s that change how those files are written to disk', async (_, folder, line, file) => {
    const repo = sharedSkills();
    withAttributes(repo, folder, line);
    await expect(check(repo)).rejects.toMatchObject({
      code: BOARD_ERROR.outOfScope,
      message:
        `topic's project config, with the files its links lead to, is written to disk otherwise than at the repo's HEAD (${file}), by its ${join(folder, '.gitattributes')}: an agent ` +
        'started from it would not run under the settings the repo has. Only the user can start it, with New agent.',
    });
    // A reviewer gets them as the repo's HEAD has git write them.
    expect(await checkReviewer(repo)).toMatchObject({ configFrom: git(repo, 'rev-parse', 'HEAD') });
  });

  it('passes a reviewer of a branch whose git attributes change how only the config itself is written, as that is put back', async () => {
    const repo = sharedSkills();
    withAttributes(repo, '', '.claude/** text eol=crlf');
    expect(await checkReviewer(repo)).toMatchObject({ configFrom: git(repo, 'rev-parse', 'HEAD') });
    await expect(check(repo)).rejects.toMatchObject(refusal(/is written to disk otherwise than at the repo's HEAD \(\.claude\/settings\.json\)/));
  });

  it("refuses a reviewer, too, of a branch whose git attributes for the linked files a partial clone hasn't downloaded", async () => {
    const repo = sharedSkills();
    withAttributes(repo, '', '*.md text eol=crlf');
    await expect(checkReviewer(withoutFiles(repo))).rejects.toMatchObject(refusal(/^no reviewer can be started from topic by another agent: its \.gitattributes isn't downloaded in this partial clone\./));
  });

  it('names a few of the files git attributes change, and counts the rest', async () => {
    const repo = repoWith((checkout) => {
      for (const name of ['a', 'b', 'c', 'd', 'e']) write(checkout, `tools/claude/${name}.md`, `${name}\n`);
      link(checkout, '.claude', 'tools/claude');
    });
    withAttributes(repo, '', '* text eol=crlf');
    await expect(check(repo)).rejects.toMatchObject(refusal(/\(tools\/claude\/a\.md, tools\/claude\/b\.md, tools\/claude\/c\.md and 2 more\)/));
  });

  it.each(['* text=auto', '*.png binary', '* text eol=lf', '*.json -diff linguist-generated', 'src/** text eol=crlf'])(
    'passes a branch whose git attributes write those files as before: %s',
    async (line) => {
      const repo = sharedSkills();
      withAttributes(repo, '', line);
      expect(await check(repo)).toMatchObject({ name: 'topic' });
      expect(await checkReviewer(repo)).toMatchObject({ name: 'topic' });
    },
  );

  it.each([
    ['core.autocrlf', 'true'],
    ['core.eol', 'crlf'],
  ])("refuses other line endings for those files where git's config converts them: %s=%s", async (key, value) => {
    const repo = sharedSkills();
    withAttributes(repo, '', 'tools/** text');
    git(repo, 'config', key, value);
    await expect(check(repo)).rejects.toMatchObject(refusal(/is written to disk otherwise than at the repo's HEAD \(tools\/mcp\.json\)/));
  });

  it('compares the attribute files above a linked folder too, where git is too old to read them at a commit', async () => {
    const repo = sharedSkills();
    withAttributes(repo, '.agents', 'skills/** text eol=crlf');
    oldGit();
    await expect(check(repo)).rejects.toMatchObject(refusal(/may be written to disk otherwise than at the repo's HEAD \(\.agents\/skills\/ship\/SKILL\.md\), by its \.agents\/\.gitattributes, which git before 2\.40 can't read there/));
    expect(await checkReviewer(repo)).toMatchObject({ configFrom: git(repo, 'rev-parse', 'HEAD') });
  });

  it("refuses a submodule in a linked folder, though git's config leaves submodules out of a diff", async () => {
    const repo = sharedSkills();
    branch(repo, (checkout) => git(checkout, 'update-index', '--add', '--cacheinfo', `160000,${git(checkout, 'rev-parse', 'HEAD')},.agents/skills/loose`));
    git(repo, 'config', 'diff.ignoreSubmodules', 'all');
    await expect(check(repo)).rejects.toMatchObject(refusal(/\(\.agents\/skills\/loose\)/));
    await expect(checkReviewer(repo)).rejects.toMatchObject(refusal(/it has a submodule \("\.agents\/skills\/loose"\) where a link in the project config leads/));
  });

  it('leaves a link out of the repo alone', async () => {
    const repo = repoWith((checkout) => {
      link(checkout, '.claude/settings.local.json', '../../shared/settings.json');
      link(checkout, '.mcp.json', '/etc/shared/mcp.json');
    });
    branch(repo);
    expect(await check(repo)).toMatchObject({ name: 'topic' });
    expect(readdirSync(repo)).toContain('.claude');
  });
});
