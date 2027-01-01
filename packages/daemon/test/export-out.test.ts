// Where an agent's `whiteboard export --out` may write: in its own worktree, through no link, over nothing unasked, and whole.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { checkOut, checkOutFolder, outPlace, writeOut, writeOutFolder } from '../src/export-out.ts';
import { tempDataDir } from './helpers.ts';

let base: string;
let root: string;
let outside: string;
beforeEach(() => {
  base = realpathSync(tempDataDir());
  root = join(base, 'worktree');
  outside = join(base, 'outside');
  for (const folder of [root, outside, join(root, 'docs')]) mkdirSync(folder);
});
const text = (path: string) => readFileSync(path, 'utf8');

describe('where an export may go', () => {
  it('is a place in the worktree, in a folder that is there', () => {
    expect(outPlace(root, join(root, 'plan.pdf'))).toEqual({ folder: root, name: 'plan.pdf', path: join(root, 'plan.pdf') });
    expect(outPlace(root, join(root, 'docs', '..', 'docs', '..plan.svg')).path).toBe(join(root, 'docs', '..plan.svg'));
    expect(() => outPlace(root, join(root, 'nowhere', 'plan.pdf'))).toThrow(/there is no folder/);
  });

  it('is never outside it, itself, or beside it under a name that starts the same', () => {
    mkdirSync(`${root}-2`);
    for (const path of [join(outside, 'plan.pdf'), join(root, '..', 'plan.pdf'), root, join(`${root}-2`, 'plan.pdf'), '/plan.pdf']) {
      expect(() => outPlace(root, path), path).toThrow(/only inside your own worktree/);
    }
  });

  it('is never through a link, wherever that leads', () => {
    symlinkSync(outside, join(root, 'away'));
    symlinkSync(join(root, 'docs'), join(root, 'near'));
    for (const folder of ['away', 'near', 'docs/../away']) expect(() => outPlace(root, `${root}/${folder}/plan.pdf`), folder).toThrow(/goes through a link/);
  });

  it('is the same place when the worktree is named through a link above it', () => {
    symlinkSync(base, join(outside, 'base'));
    const named = join(outside, 'base', 'worktree');
    expect(outPlace(named, join(named, 'docs', 'plan.pdf')).path).toBe(join(root, 'docs', 'plan.pdf'));
    expect(outPlace(named, join(root, 'docs', 'plan.pdf')).path).toBe(join(root, 'docs', 'plan.pdf'));
  });

  it('is never in .git, however that is written', () => {
    mkdirSync(join(root, '.git'));
    for (const path of ['.git/plan.md', '.GIT/plan.md', '.git']) expect(() => outPlace(root, join(root, path)), path).toThrow(/\.git/);
  });
});

describe('what an agent is set up by', () => {
  /** What `outPlace` says of `path` in the worktree; undefined when it may go there. */
  const refusal = (path: string, works?: string) => {
    try {
      outPlace(root, `${root}/${path}`, works === undefined ? undefined : join(root, works));
      return undefined;
    } catch (error) {
      return (error as Error).message;
    }
  };
  const folders = (...paths: string[]) => paths.forEach((path) => mkdirSync(join(root, path), { recursive: true }));

  it('is never written, in any folder and however it is spelled, and the refusal says where an export may go', () => {
    folders('.claude/commands', '.codex', '.agents/skills', 'docs/.claude');
    expect(refusal('.claude/commands/plan.md')).toBe(`an export never goes in .claude, which an agent is set up by: it may go anywhere else in your worktree, ${root}`);
    expect(refusal('.git/plan.md')).toBe(`an export never goes in .git, which git is set up by: it may go anywhere else in your worktree, ${root}`);
    for (const path of [
      '.claude', '.CLAUDE/plan.md', '.claude./plan.md', '.clau\u200cde/plan.md', 'docs/.claude/plan.svg', '.codex/plan.md', '.agents/skills/plan.md', '.mcp.json/plan.md',
      'CLAUDE.md', 'claude.md', 'docs/CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', 'docs/Agents.MD', 'AGENTS.override.md',
    ]) expect(refusal(path), path).toMatch(/^an export never goes in \.?[A-Za-z.]+, which an agent is set up by/);
  });

  it('is not anything whose name is only like it', () => {
    folders('claude', '.claudette', 'agents');
    for (const path of ['claude/plan.md', '.claudette/plan.md', 'agents/plan.md', 'CLAUDE.pdf', 'my-CLAUDE.md', 'AGENTS 2.md', 'docs/mcp.json.md']) expect(refusal(path), path).toBeUndefined();
  });

  it('is also what a link in it leads to, a link in that too, and what such a link is to make', () => {
    folders('.claude', '.agents', 'docs/commands', 'docs/more', 'docs/skills', 'app/.claude', 'app/shared');
    writeFileSync(join(root, 'docs', 'guide.md'), 'kept');
    symlinkSync('../docs/commands', join(root, '.claude', 'commands'));
    symlinkSync('../more', join(root, 'docs', 'commands', 'more'));
    symlinkSync('../docs/skills', join(root, '.agents', 'skills'));
    symlinkSync('docs/guide.md', join(root, 'CLAUDE.md'));
    symlinkSync('docs/not-yet.md', join(root, 'AGENTS.md'));
    symlinkSync('../shared', join(root, 'app', '.claude', 'commands'));
    expect(refusal('docs/guide.md')).toBe(`an export never goes in docs/guide.md, which CLAUDE.md leads to and an agent is set up by: it may go anywhere else in your worktree, ${root}`);
    for (const path of ['docs/commands/plan.md', 'DOCS/Commands/plan.md', 'docs/more/plan.md', 'docs/skills/plan.md', 'docs/not-yet.md', 'app/shared/plan.md']) {
      // A disk that tells capitals apart has no such folder.
      if (existsSync(join(root, path, '..'))) expect(refusal(path), path).toContain('an agent is set up by');
    }
    for (const path of ['plan.md', 'docs/plan.md', 'app/plan.md']) expect(refusal(path), path).toBeUndefined();
  });

  it('is not made by a new folder of sources that would hold what a link leads to', () => {
    symlinkSync('docs/notes/Plan.md', join(root, 'CLAUDE.md'));
    expect(refusal('docs/notes')).toBe(`an export never goes in docs/notes/Plan.md, which CLAUDE.md leads to and an agent is set up by: it may go anywhere else in your worktree, ${root}`);
    expect(refusal('docs/other')).toBeUndefined();
  });

  it('is looked for in the folder the agent works in too, wherever it writes', () => {
    folders('apps/web/.claude', 'apps/web/src', 'docs/commands');
    symlinkSync('../../../docs/commands', join(root, 'apps', 'web', '.claude', 'commands'));
    expect(refusal('docs/commands/plan.md', 'apps/web')).toContain('apps/web/.claude/commands leads to');
    expect(refusal('docs/commands/plan.md', 'apps/web/src')).toContain('apps/web/.claude/commands leads to');
    expect(refusal('docs/plan.md', 'apps/web')).toBeUndefined();
  });

  it('is only what a link with nothing at its end leads to, by whatever links that is on the way', () => {
    folders('.claude');
    symlinkSync(base, join(outside, 'base'));
    symlinkSync('docs', join(root, 'shared'));
    symlinkSync('../shared/cmds', join(root, '.claude', 'commands'));
    symlinkSync(join(outside, 'base', 'worktree', 'docs', 'guide.md'), join(root, 'CLAUDE.md'));
    expect(refusal('docs/cmds')).toContain('.claude/commands leads to');
    expect(refusal('docs/guide.md')).toContain('CLAUDE.md leads to');
    expect(refusal('docs/plan.md')).toBeUndefined();
  });

  const files = (texts: Record<string, string>) => Object.entries(texts).forEach(([path, held]) => writeFileSync(join(root, path), held));

  it('is also a file that CLAUDE.md or AGENTS.md imports, one that imports in turn, and one not there yet', () => {
    folders('docs/sub dir', '.claude/rules', 'app');
    files({
      'CLAUDE.md': 'See @docs/guide.md, and **@docs/bold.md**.\n- @docs/sub\\ dir/spaced.md\n- @docs/not-yet.md\n- @docs/part.md#top\n- @app',
      'docs/guide.md': 'And @more.md',
      'docs/more.md': '@./guide.md @../docs/last.md',
      'AGENTS.md': '@docs/agents-guide.md',
      '.claude/rules/style.md': '@../../docs/style.md',
      'app/CLAUDE.md': '@notes.md',
    });
    expect(refusal('docs/guide.md')).toBe(`an export never goes in docs/guide.md, which CLAUDE.md leads to and an agent is set up by: it may go anywhere else in your worktree, ${root}`);
    expect(refusal('docs/more.md')).toContain('which docs/guide.md leads to');
    for (const path of ['docs/bold.md', 'docs/sub dir/spaced.md', 'docs/not-yet.md', 'docs/part.md', 'docs/last.md', 'docs/agents-guide.md', 'docs/style.md']) expect(refusal(path), path).toContain('an agent is set up by');
    expect(refusal('app/notes.md', 'app')).toContain('which app/CLAUDE.md leads to');
    // Nothing imports these: a folder is no import.
    for (const path of ['docs/other.md', 'notes.md', 'app/plan.md', 'more.md']) expect(refusal(path), path).toBeUndefined();
  });

  it('is an import through links, by the folder the link is in and by the one it leads to', () => {
    folders('docs/real', 'docs/deep/er');
    files({ 'docs/real/guide.md': '@beside.md @../../away/../up.md' });
    symlinkSync('docs/real/guide.md', join(root, 'CLAUDE.md'));
    symlinkSync('docs/deep/er', join(root, 'away'));
    for (const path of ['beside.md', 'docs/real/beside.md', 'up.md', 'docs/deep/up.md']) expect(refusal(path), path).toContain('an agent is set up by');
    expect(refusal('docs/beside.md')).toBeUndefined();
  });

  it('is no file that is only spoken of: in backticks, or after a letter', () => {
    files({ 'CLAUDE.md': 'Keep `@docs/a.md` and docs/b.md; write to me@docs/c.md' });
    for (const path of ['docs/a.md', 'docs/b.md', 'docs/c.md']) expect(refusal(path), path).toBeUndefined();
  });

  it('follows imports five files far, round in a circle too, and waits on no pipe', () => {
    files({ 'CLAUDE.md': '@docs/1.md @docs/pipe.md', ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((at) => [`docs/${at}.md`, `@${at + 1}.md @1.md`])) });
    execFileSync('mkfifo', [join(root, 'docs', 'pipe.md')]);
    for (const at of [1, 2, 3, 4, 5]) expect(refusal(`docs/${at}.md`), String(at)).toContain('an agent is set up by');
    expect(refusal('docs/6.md')).toBeUndefined();
  });

  it('looks up so many names and no more, those of the files nearest the top first', () => {
    folders('.claude/commands');
    files({ '.claude/commands/many.md': Array.from({ length: 6_000 }, (_, at) => `@none/${at}`).join('\n') + '\n@../../docs/late.md', 'CLAUDE.md': '@docs/guide.md' });
    expect(refusal('docs/guide.md')).toContain('which CLAUDE.md leads to');
    expect(refusal('docs/late.md')).toBeUndefined();
  });

  it('counts a name that many files of one folder have once', () => {
    folders('.claude/commands');
    const same = Array.from({ length: 30 }, (_, at) => `@none/${at}`).join(' ');
    files({ 'CLAUDE.md': '@docs/guide.md', 'docs/guide.md': '@more.md', ...Object.fromEntries(Array.from({ length: 200 }, (_, at) => [`.claude/commands/${at}.md`, same])) });
    expect(refusal('docs/more.md')).toContain('which docs/guide.md leads to');
  });

  it("is each of a Codex config's other names for AGENTS.md, whatever its comments and names hold", () => {
    folders('.codex');
    files({ '.codex/config.toml': 'project_doc_fallback_filenames = [\n  "A.md", # see [team], it\'s ours\n  "B[1].md", # "C.md"\n  \'D.md\',\n]\nnotes = ["E.md"]' });
    for (const path of ['A.md', 'B[1].md', 'D.md']) expect(refusal(path), path).toContain('which .codex/config.toml leads to');
    for (const path of ['C.md', 'E.md']) expect(refusal(path), path).toBeUndefined();
  });

  it("is also a file that a repo's Codex config names, from the config's own folder, and its other names for AGENTS.md in each folder", () => {
    folders('.codex/agents', 'app/src');
    files({
      '.codex/config.toml': [
        'model_instructions_file = "../docs/model.md"', "experimental_compact_prompt_file='../docs/compact.md'", 'approval_policy = "never"', 'notes = "../docs/plan.md"',
        'project_doc_fallback_filenames = [\n  "TEAM_GUIDE.md", # ours\n  \'GUIDE.md\',\n]', '[agents.reviewer]', 'config_file = "../docs/reviewer.toml"',
      ].join('\n'),
      '.codex/agents/one.toml': 'model_instructions_file = "../../docs/\\u006fne.md"',
      'docs/reviewer.toml': 'model_instructions_file = "reviewer.md"',
    });
    for (const path of ['docs/model.md', 'docs/compact.md', 'docs/reviewer.toml', 'docs/reviewer.md', 'docs/one.md', 'TEAM_GUIDE.md', 'team_guide.md', 'GUIDE.md', 'docs/GUIDE.md', 'app/src/GUIDE.md']) expect(refusal(path), path).toContain('an agent is set up by');
    for (const path of ['docs/plan.md', 'docs/GUIDE 2.md', 'model.md']) expect(refusal(path), path).toBeUndefined();
  });

  it('is SKILL.md in the worktree itself, when a link makes all of it a skill', () => {
    folders('.claude/skills');
    symlinkSync('../..', join(root, '.claude', 'skills', 'this'));
    for (const path of ['SKILL.md', 'skill.md']) expect(refusal(path), path).toContain('.claude/skills/this leads to');
    for (const path of ['plan.md', 'docs/SKILL.md']) expect(refusal(path), path).toBeUndefined();
  });

  it('is where a .git that is a link leads', () => {
    folders('gitdata/hooks');
    symlinkSync('gitdata', join(root, '.git'));
    expect(refusal('gitdata/hooks/plan.md')).toBe(`an export never goes in gitdata, which .git leads to and git is set up by: it may go anywhere else in your worktree, ${root}`);
    expect(refusal('docs/plan.md')).toBeUndefined();
  });

  it('refuses while a folder of it can be entered but not listed, as its links can not be told', () => {
    folders('.claude');
    symlinkSync('../docs', join(root, '.claude', 'commands'));
    chmodSync(join(root, '.claude'), 0o311);
    try {
      expect(refusal('docs/plan.md')).toBe(".claude can't be read (EACCES), so where its links lead can't be checked, and an export never goes in what an agent is set up by: make it readable");
      // Closed to the harness too.
      chmodSync(join(root, '.claude'), 0o000);
      expect(refusal('docs/plan.md')).toBeUndefined();
    } finally {
      chmodSync(join(root, '.claude'), 0o755);
    }
  });

  it('leaves the rest free when a link in it leads out of the worktree, to all of it, or round in a ring', () => {
    folders('.claude/skills');
    symlinkSync(outside, join(root, '.claude', 'out'));
    symlinkSync('../..', join(root, '.claude', 'skills', 'this'));
    symlinkSync('ring', join(root, '.claude', 'ring'));
    expect(refusal('docs/plan.md')).toBeUndefined();
    expect(refusal('.claude/skills/plan.md')).toContain('.claude');
  });

  it('is no name of a file in a folder of sources', () => {
    const place = outPlace(root, join(root, 'sources'));
    expect(() => writeOutFolder(place, [{ name: 'a.md', text: 'one' }, { name: 'claude.md', text: 'two' }])).toThrow('an agent is set up by');
    expect(existsSync(place.path)).toBe(false);
  });
});

describe('writing an export', () => {
  it('writes a new file whole, with nothing left beside it, and leaves one already there', () => {
    const place = outPlace(root, join(root, 'docs', 'plan.svg'));
    writeOut(place, Buffer.from('one'), false);
    expect(() => writeOut(place, Buffer.from('two'), false)).toThrow(/already .*--replace/);
    expect(text(place.path)).toBe('one');
    expect(readdirSync(join(root, 'docs'))).toEqual(['plan.svg']);
    expect(statSync(place.path).mode & 0o111).toBe(0);
  });

  it('replaces a file when told to, and not one it shares its contents with', () => {
    writeFileSync(join(outside, 'kept.svg'), 'kept');
    linkSync(join(outside, 'kept.svg'), join(root, 'plan.svg'));
    writeOut(outPlace(root, join(root, 'plan.svg')), Buffer.from('new'), true);
    expect([text(join(root, 'plan.svg')), text(join(outside, 'kept.svg'))]).toEqual(['new', 'kept']);
  });

  it('never writes through a link at the file itself, or over a folder', () => {
    writeFileSync(join(outside, 'secret'), 'kept');
    symlinkSync(join(outside, 'secret'), join(root, 'plan.svg'));
    symlinkSync(join(outside, 'not-yet'), join(root, 'dangling.svg'));
    for (const replace of [false, true]) {
      for (const name of ['plan.svg', 'dangling.svg', 'docs']) expect(() => writeOut(outPlace(root, join(root, name)), Buffer.from('x'), replace), `${name} ${replace}`).toThrow();
    }
    expect(text(join(outside, 'secret'))).toBe('kept');
    expect(existsSync(join(outside, 'not-yet'))).toBe(false);
    expect(lstatSync(join(root, 'plan.svg')).isSymbolicLink()).toBe(true);
    expect(readdirSync(root).sort()).toEqual(['dangling.svg', 'docs', 'plan.svg']);
  });

  it('writes nothing outside when the folder is swapped for a link after the check', () => {
    const place = outPlace(root, join(root, 'docs', 'plan.svg'));
    renameSync(join(root, 'docs'), join(root, 'was-docs'));
    symlinkSync(outside, join(root, 'docs'));
    for (const replace of [false, true]) expect(() => writeOut(place, Buffer.from('x'), replace)).toThrow(/link/);
    expect(() => writeOutFolder(place, [{ name: 'a.md', text: 'a' }])).toThrow(/link/);
    expect(readdirSync(outside)).toEqual([]);
  });
});

describe('a folder that can not be written in', () => {
  it('is named as it is, with the reason, before anything is made and as it is written', () => {
    const docs = join(root, 'docs');
    const place = outPlace(root, join(docs, 'plan.md'));
    chmodSync(docs, 0o500);
    try {
      const tries = [
        () => checkOut(place, false), () => writeOut(place, Buffer.from('x'), false), () => writeOut(place, Buffer.from('x'), true),
        () => checkOutFolder(place), () => writeOutFolder(place, [{ name: 'a.md', text: 'a' }]),
      ];
      for (const attempt of tries) {
        let said = '';
        try {
          attempt();
        } catch (error) {
          said = (error as Error).message;
        }
        expect(said, String(attempt)).toBe(`writing ${place.path} failed: permission denied`);
      }
    } finally {
      chmodSync(docs, 0o700);
    }
    expect(readdirSync(docs)).toEqual([]);
  });
});

describe('writing several sources', () => {
  it('makes a new folder of them, and none over anything there', () => {
    const place = outPlace(root, join(root, 'docs', 'sources'));
    writeOutFolder(place, [{ name: 'a.md', text: 'one' }, { name: 'b.md', text: 'two' }]);
    expect(readdirSync(place.path).sort().map((name) => text(join(place.path, name)))).toEqual(['one', 'two']);
    expect(() => writeOutFolder(place, [{ name: 'c.md', text: 'three' }])).toThrow(/already/);
    expect(readdirSync(place.path)).toHaveLength(2);
  });

  it('leaves no folder behind when one of them cannot be written', () => {
    const place = outPlace(root, join(root, 'sources'));
    expect(() => writeOutFolder(place, [{ name: 'a.md', text: 'one' }, { name: 'a.md', text: 'two' }])).toThrow();
    expect(existsSync(place.path)).toBe(false);
  });
});
