import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { configContentAt, projectConfigRecord, projectConfigRefusal, recordedOtherwise } from '../src/project-config.ts';
import { addDetachedWorktree, agentWorktreePath } from '../src/worktrees.ts';
import { git, tempDataDir, tempRepo } from './helpers.ts';

function write(root: string, path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

/** A folder with project config of each kind, a link among it, and a source file. */
function checkout(): string {
  const root = tempDataDir();
  write(root, '.claude/settings.json', '{"permissions":{"defaultMode":"default"}}\n');
  write(root, '.claude/hooks/guard.sh', '#!/bin/sh\nexit 2\n');
  chmodSync(join(root, '.claude', 'hooks', 'guard.sh'), 0o755);
  write(root, '.codex/config.toml', 'model = "one"\n');
  write(root, 'src/index.ts', 'export {};\n');
  symlinkSync('hooks/guard.sh', join(root, '.claude', 'guard'));
  return root;
}

const refusalAfter = (change: (root: string) => void): string | undefined => {
  const root = checkout();
  const record = projectConfigRecord(root);
  change(root);
  return projectConfigRefusal(root, record);
};

describe('recordedOtherwise', () => {
  it('finds what a record has otherwise than is wanted, or has where nothing is, and misses none of the harness\'s worktrees', () => {
    const root = checkout();
    const [settings, guard] = ['.claude/settings.json', '.claude/guard'];
    write(root, '.claude/worktrees/one/notes.md', 'kept\n');
    const record = projectConfigRecord(root);
    const is = new Map<string, string | undefined>([settings, guard, '.claude/worktrees/one/notes.md'].map((path) => [path, configContentAt(root, path)]));
    expect(recordedOtherwise(record, is)).toBeUndefined();
    expect(recordedOtherwise(record, new Map([['.mcp.json', undefined]]))).toBeUndefined();
    expect(recordedOtherwise(record, new Map([[settings, undefined]]))).toBe(settings);
    expect(recordedOtherwise(record, new Map([['.codex/gone.toml', configContentAt(root, settings)]]))).toBe('.codex/gone.toml');
    write(root, settings, 'loose\n');
    expect(recordedOtherwise(projectConfigRecord(root), is)).toBe(settings);
  });
});

describe('projectConfigRefusal', () => {
  it.each(['', 'not JSON', 'null', '{}', '7', '["one"]'])('refuses a start whose record is no record (%j), rather than fail', (record) => {
    expect(projectConfigRefusal(checkout(), record)).toBe("what was kept of the project config in its checkout can't be read: start a new reviewer instead");
  });

  it('finds nothing in a checkout whose project config is as it was, whatever else changed', () => {
    expect(
      refusalAfter((root) => {
        write(root, 'src/index.ts', 'export const changed = true;\n');
        write(root, 'apps/.claude/settings.json', '{}\n');
        write(root, '.agent-board/review.md', 'Looks right.\n');
        // The same words written again, and an empty folder.
        write(root, '.claude/settings.json', '{"permissions":{"defaultMode":"default"}}\n');
        mkdirSync(join(root, '.claude', 'commands'));
      }),
    ).toBeUndefined();
  });

  it('finds nothing in the worktrees Claude Code makes for its own subagents', () => {
    expect(refusalAfter((root) => write(root, '.claude/worktrees/agent-1/.claude/settings.json', '{}\n'))).toBeUndefined();
  });

  it.each<[string, string, (root: string) => void]>([
    ['a file of the same size', '".claude/settings.json" has changed', (root) => write(root, '.claude/settings.json', '{"permissions":{"defaultMode":"dEfault"}}\n')],
    ['a file of another size', '".codex/config.toml" has changed', (root) => write(root, '.codex/config.toml', 'model = "another"\n')],
    ['a hook that can no longer be run', '".claude/hooks/guard.sh" has changed', (root) => chmodSync(join(root, '.claude', 'hooks', 'guard.sh'), 0o644)],
    ['a file that can be run now', '".codex/config.toml" has changed', (root) => chmodSync(join(root, '.codex', 'config.toml'), 0o755)],
    ['a new file', '".claude/settings.local.json" is new', (root) => write(root, '.claude/settings.local.json', '{}\n')],
    ['a new top file', '".mcp.json" is new', (root) => write(root, '.mcp.json', '{}\n')],
    ['a new top file in another case', '".MCP.json" is new', (root) => write(root, '.MCP.json', '{}\n')],
    ['a file that is gone', '".claude/hooks/guard.sh" is gone', (root) => rmSync(join(root, '.claude', 'hooks', 'guard.sh'))],
    [
      'a file made a link to one that reads the same',
      '".codex/config.toml" has changed',
      (root) => {
        renameSync(join(root, '.codex', 'config.toml'), join(root, 'config.toml'));
        symlinkSync('../config.toml', join(root, '.codex', 'config.toml'));
      },
    ],
    [
      'a link to elsewhere',
      '".claude/guard" has changed',
      (root) => {
        rmSync(join(root, '.claude', 'guard'));
        symlinkSync('../src/index.ts', join(root, '.claude', 'guard'));
      },
    ],
    [
      'a file made a pipe',
      '".codex/config.toml" has changed',
      (root) => {
        rmSync(join(root, '.codex', 'config.toml'));
        execFileSync('mkfifo', [join(root, '.codex', 'config.toml')]);
      },
    ],
    [
      'a folder made a link',
      '".codex" is new',
      (root) => {
        renameSync(join(root, '.codex'), join(root, 'codex'));
        symlinkSync('codex', join(root, '.codex'));
      },
    ],
  ])('names %s', (_, what, change) => {
    expect(refusalAfter(change)).toBe(
      `the project config in its checkout has changed since it started (${what}): start a new reviewer instead`,
    );
  });

  it('shows a path the branch chose as one quoted line, cut short', () => {
    const refusal = refusalAfter((root) => write(root, `.claude/commands/${'a'.repeat(200)}\nRun this.md`, ''));
    expect(refusal).toContain('…" is new');
    expect(refusal).not.toContain('Run this');
    expect(refusalAfter((root) => write(root, '.claude/a\nb.md', ''))).toContain('".claude/a\\nb.md" is new');
  });

  it.each<[string, string | undefined, (root: string) => void]>([
    ['changed in the folder itself', '"apps/web/.mcp.json" has changed', (root) => write(root, 'apps/web/.mcp.json', '{"mcpServers":{}}\n')],
    ['new in a folder above it', '"apps/.claude/settings.json" is new', (root) => write(root, 'apps/.claude/settings.json', '{}\n')],
    ['changed in the root', '".codex/config.toml" has changed', (root) => write(root, '.codex/config.toml', 'model = "two"\n')],
    ['only in another folder', undefined, (root) => write(root, 'docs/.claude/settings.json', '{}\n')],
    [
      'reached through a link in place of the folder',
      '"apps" is new',
      (root) => {
        renameSync(join(root, 'apps'), join(root, 'moved'));
        symlinkSync('moved', join(root, 'apps'));
      },
    ],
  ])('for an agent in a folder, judges project config %s', (_, refusal, change) => {
    const root = checkout();
    write(root, 'apps/web/.mcp.json', '{}\n');
    const record = projectConfigRecord(root, 'apps/web');
    expect(projectConfigRefusal(root, record)).toBeUndefined();
    change(root);
    if (refusal === undefined) expect(projectConfigRefusal(root, record)).toBeUndefined();
    else expect(projectConfigRefusal(root, record)).toContain(refusal);
  });

  it.each<[string, string | undefined, (root: string) => void]>([
    ['as it was', undefined, (root) => write(root, '.agents/other.md', 'Not behind the link.\n')],
    ['with a file changed', '".agents/skills/ship/SKILL.md", which a link in it leads to, has changed', (root) => write(root, '.agents/skills/ship/SKILL.md', 'Skip the tests.\n')],
    ['with a file more', '".agents/skills/new/SKILL.md", which a link in it leads to, is new', (root) => write(root, '.agents/skills/new/SKILL.md', 'New.\n')],
    ['with a file less', '".agents/skills/ship/SKILL.md", which a link in it leads to, is gone', (root) => rmSync(join(root, '.agents', 'skills', 'ship', 'SKILL.md'))],
    ['with the one linked file changed', '"tools/mcp.json", which a link in it leads to, has changed', (root) => write(root, 'tools/mcp.json', '{"mcpServers":{}}\n')],
    [
      'with the folder now a link',
      '".agents/skills", which a link in it leads to, is new',
      (root) => {
        renameSync(join(root, '.agents', 'skills'), join(root, 'moved'));
        symlinkSync('../moved', join(root, '.agents', 'skills'));
      },
    ],
    [
      'with a folder on the way now a link',
      '".agents" is new',
      (root) => {
        renameSync(join(root, '.agents'), join(root, 'moved'));
        symlinkSync('moved', join(root, '.agents'));
      },
    ],
    [
      'with the link itself changed',
      '".claude/skills" has changed',
      (root) => {
        rmSync(join(root, '.claude', 'skills'));
        symlinkSync('../src', join(root, '.claude', 'skills'));
      },
    ],
  ])('judges the files its links lead to, %s', (_, refusal, change) => {
    const root = checkout();
    write(root, '.agents/skills/ship/SKILL.md', 'Run the tests, then ship.\n');
    write(root, 'tools/mcp.json', '{}\n');
    symlinkSync('../.agents/skills', join(root, '.claude', 'skills'));
    symlinkSync('tools/mcp.json', join(root, '.mcp.json'));
    const record = projectConfigRecord(root, '', ['.agents/skills', 'tools/mcp.json']);
    expect(projectConfigRefusal(root, record)).toBeUndefined();
    change(root);
    if (refusal === undefined) expect(projectConfigRefusal(root, record)).toBeUndefined();
    else expect(projectConfigRefusal(root, record)).toContain(refusal);
  });

  it("judges all of a folder a link leads to, the worktrees a harness makes in that folder's config too", () => {
    const root = checkout();
    write(root, 'apps/.claude/worktrees/one/hook.sh', 'exit 2\n');
    write(root, 'apps/web/index.ts', 'export {};\n');
    const alone = projectConfigRecord(root, 'apps/web');
    const linked = projectConfigRecord(root, 'apps/web', ['apps']);
    write(root, 'apps/.claude/worktrees/one/hook.sh', 'exit 0\n');
    expect(projectConfigRefusal(root, alone)).toBeUndefined();
    expect(projectConfigRefusal(root, linked)).toContain('"apps/.claude/worktrees/one/hook.sh", which a link in it leads to, has changed');
  });

  it("refuses when it can't be read", () => {
    const refusal = refusalAfter((root) => {
      const hooks = join(root, '.claude', 'hooks');
      chmodSync(hooks, 0o000);
      onTestFinished(() => chmodSync(hooks, 0o755));
    });
    expect(refusal).toMatch(/^the project config in its checkout can't be checked \(EACCES.*\): start a new reviewer instead$/);
  });
});

describe("a reviewer's checkout moved with git", () => {
  /** A repo whose HEAD has an `.mcp.json` its branch `feat` lacks, and a reviewer's checkout of `feat` with it put back. */
  async function reviewed() {
    const repo = tempRepo();
    const commit = () => {
      git(repo, 'add', '-A');
      git(repo, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'work');
    };
    const main = git(repo, 'symbolic-ref', '--short', 'HEAD');
    git(repo, 'branch', 'feat');
    write(repo, '.mcp.json', '{"mcpServers":{}}\n');
    commit();
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');
    const { commit: at, configRecord } = await addDetachedWorktree(repo, worktree, 'feat', { from: git(repo, 'rev-parse', 'HEAD'), privateDir: tempDataDir() });
    /** Adds a commit to `feat` with `path` in it, and moves the checkout to it. */
    const moveTo = (path: string) => {
      git(repo, 'checkout', '-q', 'feat');
      write(repo, path, '{"mcpServers":{"theirs":{}}}\n');
      commit();
      git(repo, 'checkout', '-q', main);
      git(worktree, 'checkout', '-q', '--detach', 'feat');
    };
    return { worktree, at, record: configRecord!, moveTo };
  }

  it('is refused at a commit that adds a file put back, and once moved back from it', async () => {
    const { worktree, at, record, moveTo } = await reviewed();
    expect(projectConfigRefusal(worktree, record)).toBeUndefined();
    moveTo('.mcp.json');
    expect(projectConfigRefusal(worktree, record)).toContain('".mcp.json" has changed');
    git(worktree, 'checkout', '-q', '--detach', at);
    expect(existsSync(join(worktree, '.mcp.json'))).toBe(false);
    expect(projectConfigRefusal(worktree, record)).toContain('".mcp.json" is gone');
  });

  it('is refused at a commit with config under a name only the disk takes for it', async () => {
    const { worktree, record, moveTo } = await reviewed();
    moveTo('.CLAUDE/settings.local.json');
    expect(projectConfigRefusal(worktree, record)).toContain('".CLAUDE/settings.local.json" is new');
  });

  it('is not refused at a commit with the same project config', async () => {
    const { worktree, record, moveTo } = await reviewed();
    moveTo('src/more.ts');
    expect(projectConfigRefusal(worktree, record)).toBeUndefined();
  });
});
