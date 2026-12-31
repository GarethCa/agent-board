import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, onTestFinished } from 'vitest';
import { showDoc, type BoardSession } from '../src/board-ops.ts';
import { documentTitle } from '../src/document-names.ts';
import { createDocumentHost } from '../src/documents.ts';
import { migrate } from '../src/migrate.ts';
import { MAX_PLAN_LENGTH, MAX_PLAN_TITLE_LENGTH, type Agent, type AgentState, type DocumentSummary } from '../src/protocol.ts';
import type { RunStart } from '../src/schedules.ts';
import { createFakeClock } from './fake-clock.ts';
import { namedPipe, tempDataDir } from './helpers.ts';

const START = new Date('2026-10-23T09:00:00.000Z');

/** A host over a fresh database, with an agent `s1` working in a temporary worktree, and what it was told. */
function documents(options: { state?: AgentState; tell?: (text: string) => RunStart } = {}) {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.exec('PRAGMA foreign_keys = OFF');
  const worktree = tempDataDir();
  const agent = { sessionId: 's1', name: 'Write the plan', worktree, endedAt: null, state: options.state ?? 'idle' } as unknown as Agent;
  const clock = createFakeClock(START);
  const told: string[] = [];
  const changes: string[] = [];
  const cards: DocumentSummary[] = [];
  const raw = createDocumentHost({
    db,
    clock,
    changed: (sessionId) => changes.push(sessionId),
    agent: (sessionId) => (sessionId === 's1' ? agent : undefined),
    tell: async (_sessionId, text) => {
      told.push(text);
      return options.tell?.(text) ?? { started: true };
    },
    addCard: async (document) => void cards.push(document),
    keptDir: tempDataDir(),
    log: () => {},
  });
  // The agent shows its files from its worktree.
  const host = { ...raw, show: (sessionId: string, spec: { path: string; title?: string }) => raw.show(sessionId, { worktree, ...spec }) };
  const file = (name: string, text: string) => {
    const path = join(worktree, name);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, text);
    return path;
  };
  /** The agent writes the file again, a moment later than before. */
  const agentWrites = (path: string, text: string) => {
    writeFileSync(path, text);
    const later = new Date(Date.now() + 5_000 + Math.random() * 1000);
    utimesSync(path, later, later);
  };
  /** The agent writes the file again, its modified time left as it was. */
  const agentWritesSameTime = (path: string, text: string) => {
    const { atime, mtime } = statSync(path);
    writeFileSync(path, text);
    utimesSync(path, atime, mtime);
  };
  return { host, agent, told, changes, cards, file, agentWrites, agentWritesSameTime, clock, worktree };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('documents an agent shows the user', () => {
  it('shows a Markdown file as a document named by its first heading, and the same file again as the same document', () => {
    const { host, file, changes } = documents();
    const path = file('docs/release-plan.md', '# Release 1.4 plan\n\n## Scope\n- Flake fix\n');

    const shown = host.show('s1', { path });
    expect(shown).toMatchObject({ sessionId: 's1', path, title: 'Release 1.4 plan', format: 'markdown', version: 1, writtenBy: 'agent', shownAt: START.toISOString() });
    expect(changes).toEqual(['s1']);

    const again = host.show('s1', { path, title: 'The plan' });
    expect(again).toMatchObject({ id: shown.id, title: 'The plan', version: 1 });
    expect(host.list('s1').map((each) => each.id)).toEqual([shown.id]);
    expect(host.read(shown.id)).toMatchObject({ text: '# Release 1.4 plan\n\n## Scope\n- Flake fix\n' });
  });

  it('shows an HTML page as a document named by its title, and refuses a relative path', () => {
    const { host, file } = documents();
    expect(host.show('s1', { path: file('bench.html', '<html><head><title>Cache benchmark</title></head></html>') })).toMatchObject({ title: 'Cache benchmark', format: 'html' });
    expect(() => host.show('s1', { path: 'docs/plan.md' })).toThrow(/absolute/);
  });

  it('refuses every file it can’t show in the same words, so the answer tells nothing of the file', () => {
    const { host, worktree, file } = documents();
    const outside = tempDataDir();
    const at = (name: string, text: string) => {
      writeFileSync(join(outside, name), text);
      return join(outside, name);
    };
    const locked = at('locked.md', '# Locked\n');
    chmodSync(locked, 0o000);
    const link = (name: string, to: string) => {
      symlinkSync(to, join(worktree, name));
      return join(worktree, name);
    };
    const refused = [
      join(outside, 'missing.md'),
      join(outside, 'missing.txt'),
      join(locked, 'inside.md'),
      locked,
      at('notes.txt', 'hello'),
      at('big.md', 'x'.repeat(MAX_PLAN_LENGTH + 1)),
      at('huge.md', 'x'.repeat(MAX_PLAN_LENGTH * 4 + 1)),
      outside,
      link('to-text.md', at('secret.conf', 'KEY=1')),
      link('to-nothing.md', join(outside, 'nothing')),
      file('own.txt', 'hello'),
    ];
    for (const path of refused) {
      let said = '';
      try {
        host.show('s1', { path });
      } catch (error) {
        said = (error as Error).message;
      }
      expect(said).toBe(
        `can't show ${path}: only a plain Markdown (.md) or HTML (.html) file that is there, can be read and has at most ${MAX_PLAN_LENGTH} characters is shown as a document`,
      );
    }
    expect(host.list('s1')).toEqual([]);
  });

  it('names a file from outside the worktree by its file, never by what it says, unless the agent names it', () => {
    const { host, worktree, agentWrites } = documents();
    const outside = tempDataDir();
    const notes = join(outside, 'notes.md');
    writeFileSync(notes, '# Salary review\n');
    writeFileSync(join(outside, 'page.html'), '<title>Salary review</title>');
    symlinkSync(notes, join(worktree, 'away.md'));

    expect(host.show('s1', { path: join(worktree, 'away.md') })).toMatchObject({ title: 'notes.md', editable: false });
    expect(host.show('s1', { path: join(outside, 'page.html') }).title).toBe('page.html');
    agentWrites(notes, '# Pay rises\n');
    host.poll();
    expect(host.list('s1')[0]).toMatchObject({ title: 'notes.md', version: 2 });
    agentWrites(notes, '# Bonuses\n');
    expect(host.show('s1', { path: notes })).toMatchObject({ title: 'notes.md', version: 3 });
    expect(host.show('s1', { path: notes, title: 'My notes' }).title).toBe('My notes');
  });

  it('keeps the name of a document whose folder was made a link out of the worktree', () => {
    const { host, worktree, file } = documents();
    const outside = tempDataDir();
    writeFileSync(join(outside, 'plan.md'), '# Salary review\n');
    const { id } = host.show('s1', { path: file('docs/plan.md', '# Plan\n') });
    renameSync(join(worktree, 'docs'), join(worktree, 'old'));
    symlinkSync(outside, join(worktree, 'docs'));
    expect(host.read(id).title).toBe('Plan');
  });

  it('never takes a name from a file read through a folder that was a link only for the read', () => {
    const { host, agent, worktree, file } = documents();
    const outside = tempDataDir();
    writeFileSync(join(outside, 'plan.md'), '# Salary review\n');
    const { id } = host.show('s1', { path: file('docs/plan.md', '# Plan\n') });
    const docs = join(worktree, 'docs');
    renameSync(docs, join(worktree, 'own'));
    symlinkSync(outside, docs);
    // The agent puts its own folder back as the board turns from reading the file to asking where it is.
    Object.defineProperty(agent, 'worktree', {
      get: () => {
        if (lstatSync(docs).isSymbolicLink()) {
          unlinkSync(docs);
          renameSync(join(worktree, 'own'), docs);
        }
        return worktree;
      },
    });
    expect(host.read(id).title).toBe('Plan');
    expect(host.list('s1')[0]).toMatchObject({ title: 'Plan', version: 1 });
  });

  it('refuses a title that is too long in the same words whether the file is there or not', () => {
    const { host } = documents();
    const outside = tempDataDir();
    writeFileSync(join(outside, 'there.md'), 'hello');
    const title = 'x'.repeat(MAX_PLAN_TITLE_LENGTH + 1);
    for (const name of ['there.md', 'missing.md']) {
      expect(() => host.show('s1', { path: join(outside, name), title })).toThrow(`title must be at most ${MAX_PLAN_TITLE_LENGTH} characters`);
    }
  });

  it('refuses a named pipe, never waiting on it', () => {
    const { host, worktree } = documents();
    expect(() => host.show('s1', { path: namedPipe(join(worktree, 'pipe.md')) })).toThrow(/can't show .*pipe\.md/);
  });

  it('names the real folder when it has no permission to save there', () => {
    const { host, file } = documents();
    const path = realpathSync(file('plan.md', 'one\n'));
    const { id } = host.show('s1', { path });
    const folder = dirname(path);
    chmodSync(folder, 0o500);
    onTestFinished(() => chmodSync(folder, 0o700));
    expect(() => host.save(id, 'two\n', 1)).toThrow(new RegExp(`can't save it: writing in the folder ${folder} failed: permission denied$`));
    expect(host.read(id)).toMatchObject({ version: 1, text: 'one\n' });
  });

  it('never waits on a shown file replaced by a named pipe', () => {
    const { host, file } = documents();
    const path = file('plan.md', 'one\n');
    const { id } = host.show('s1', { path });
    unlinkSync(path);
    namedPipe(path);

    host.poll();
    expect(host.list('s1')[0]).toMatchObject({ version: 1 });
    expect(host.read(id)).toMatchObject({ version: 1, text: null, problem: "can't read it: it is not a plain file" });
    expect(() => host.save(id, 'two\n', 1)).toThrow(/can't save it: .*not a plain file/);
    host.userWrote('s1', path);
    expect(host.list('s1')[0]).toMatchObject({ version: 1 });
    expect(() => host.keepFilesIn('s1', dirname(path), true)).toThrow(/could not keep the file of document .*not a plain file/);
  });

  it('keeps no copy of a file grown too big to show, and says so', () => {
    const { host, file } = documents();
    const path = file('plan.md', 'one\n');
    host.show('s1', { path });
    writeFileSync(path, 'x'.repeat(MAX_PLAN_LENGTH * 4 + 1));
    expect(() => host.keepFilesIn('s1', dirname(path), true)).toThrow(/could not keep the file of document .*it is too big to show/);
    expect(host.list('s1')[0]!.path).toBe(path);
  });

  it('tells the agent the user may edit a Markdown file only when they may', async () => {
    const { host, worktree, file } = documents();
    const outside = tempDataDir();
    writeFileSync(join(outside, 'notes.md'), 'hello');
    const client = { call: async (_method: string, { path }: { path: string }) => host.show('s1', { path }) };
    const session = { client, token: 'token', caller: { sessionId: 's1' } } as unknown as BoardSession;
    const told = async (path: string) => (await showDoc(session, { path }, worktree)).text;

    expect(await told(file('plan.md', 'hello'))).toContain('The user may edit it there');
    expect(await told(join(outside, 'notes.md'))).toContain('It is outside your worktree, so it is view-only');
    expect(await told(file('page.html', '<p>hello</p>'))).toContain('An HTML document is view-only');
  });

  it('is named by its file when it has no heading', () => {
    expect(documentTitle('/w/docs/notes.md', 'markdown', 'Just text.')).toBe('notes.md');
  });

  it('counts the agent rewriting the file as a new version, and a touch with the same text as none', () => {
    const { host, file, agentWrites, changes } = documents();
    const path = file('plan.md', '# Plan\n\nv1');
    const { id } = host.show('s1', { path });
    changes.length = 0;

    agentWrites(path, '# Plan\n\nv1');
    host.poll();
    expect(host.read(id)).toMatchObject({ version: 1 });

    agentWrites(path, '# Better plan\n\nv2');
    host.poll();
    expect(changes).toEqual(['s1']);
    expect(host.read(id)).toMatchObject({ version: 2, title: 'Better plan', writtenBy: 'agent', text: '# Better plan\n\nv2' });
  });

  it('writes the user’s edit to the file and tells the agent what changed, at its prompt', async () => {
    const { host, file, told } = documents();
    const path = file('docs/release-plan.md', '## Order\nMerge the flake fix first, then the pin bump.\n');
    const { id } = host.show('s1', { path });

    const saved = host.save(id, '## Order\nHold the pin bump to 1.5.\n', 1);
    await settle();

    expect(saved).toMatchObject({ version: 2, writtenBy: 'user' });
    expect(readFileSync(path, 'utf8')).toBe('## Order\nHold the pin bump to 1.5.\n');
    expect(told).toEqual([
      [
        "[agent-board] The user edited docs/release-plan.md (v2). The file is already changed; you don't need to apply this:",
        '  ## Order',
        '- Merge the flake fix first, then the pin bump.',
        '+ Hold the pin bump to 1.5.',
      ].join('\n'),
    ]);
  });

  it("keeps what the user changed in the agent's outbox at once, busy or not, a message each", async () => {
    const { host, file, told } = documents({ state: 'running', tell: () => ({ started: true, queued: true }) });
    const { id } = host.show('s1', { path: file('plan.md', 'one\n') });

    host.save(id, 'two\n', 1);
    host.comment(id, 'Is two right?');
    await settle();
    expect(told).toEqual([
      "[agent-board] The user edited plan.md (v2). The file is already changed; you don't need to apply this:\n- one\n+ two",
      '[agent-board] The user commented on plan.md (v2):\nIs two right?',
    ]);
  });

  it('says a message it tells is kept once its outbox has it, and never when it could not be kept', async () => {
    let keeps = true;
    const { host } = documents({ state: 'running', tell: () => (keeps ? { started: true, queued: true } : { started: false, reason: 'the agent has been deleted' }) });
    let typed = 0;
    host.tell('s1', 'The user approved your plan.', () => typed++);
    await settle();
    expect(typed).toBe(1);
    keeps = false;
    host.tell('s1', 'The user approved your plan.', () => typed++);
    await settle();
    expect(typed).toBe(1);
  });

  it('refuses to save over a rewrite the user hasn’t seen, unless they keep theirs', () => {
    const { host, file, agentWrites } = documents();
    const path = file('plan.md', 'v1\n');
    const { id } = host.show('s1', { path });

    agentWrites(path, 'v2 by the agent\n');
    expect(() => host.save(id, 'mine\n', 1)).toThrow(/the agent wrote v2 while you were editing v1/);
    expect(readFileSync(path, 'utf8')).toBe('v2 by the agent\n');

    expect(host.save(id, 'mine\n', 1, true)).toMatchObject({ version: 3, writtenBy: 'user' });
    expect(readFileSync(path, 'utf8')).toBe('mine\n');
  });

  it('counts a plan’s approved edit written to its file as the user’s version, and tells the agent nothing more', async () => {
    const { host, file, agentWrites, told } = documents();
    const path = file('docs/plan.md', '# Plan\n\n- Add zone_id\n');
    host.show('s1', { path });

    agentWrites(path, '# Plan\n\n- Add zone_id, nullable\n');
    host.userWrote('s1', path);
    expect(host.list('s1')[0]).toMatchObject({ version: 2, writtenBy: 'user' });
    host.poll();
    await settle();
    expect(host.list('s1')[0]).toMatchObject({ version: 2, writtenBy: 'user' });
    expect(told).toEqual([]);
  });

  it('leaves an HTML document view-only', () => {
    const { host, file } = documents();
    const { id } = host.show('s1', { path: file('bench.html', '<p>41 ms</p>') });
    expect(() => host.save(id, '<p>40 ms</p>', 1)).toThrow(/view-only/);
  });

  it('forgets an agent’s documents with it', () => {
    const { host, file } = documents();
    const { id } = host.show('s1', { path: file('plan.md', 'x') });
    host.forget('s1');
    expect(host.list('s1')).toEqual([]);
    expect(() => host.read(id)).toThrow(/no document/);
  });
  it('sees a rewrite that kept the file’s modified time, so the user’s save never goes over it unseen', () => {
    const { host, file, agentWritesSameTime } = documents();
    const path = file('plan.md', 'one\n');
    const { id } = host.show('s1', { path });

    agentWritesSameTime(path, 'two\n');
    expect(host.read(id)).toMatchObject({ version: 2, writtenBy: 'agent', text: 'two\n' });

    agentWritesSameTime(path, 'three\n');
    expect(() => host.save(id, 'mine\n', 2)).toThrow(/the agent wrote v3 while you were editing v2/);
    expect(readFileSync(path, 'utf8')).toBe('three\n');
  });

  it('tells the agent its changes were undone when the user keeps theirs over its rewrite', async () => {
    const { host, file, agentWrites, told } = documents();
    const path = file('plan.md', 'one\n');
    const { id } = host.show('s1', { path });
    agentWrites(path, 'one\nagent line\n');

    host.save(id, 'one\nmine\n', 1, true);
    await settle();
    expect(told).toEqual([
      '[agent-board] The user kept their version of plan.md over your v2 (now v3), which undoes your changes since v1. The file is already changed:\n  one\n- agent line\n+ mine',
    ]);
  });

  it('shows a link as the file it leads to, and writes only a file inside the worktree that is still no link', () => {
    const { host, file, worktree } = documents();
    const real = file('docs/real.md', '# Real\n');
    const link = join(worktree, 'notes.md');
    symlinkSync(real, link);
    const shown = host.show('s1', { path: link });
    expect(shown).toMatchObject({ path: real, editable: true });

    // A link out of the worktree is shown, read only, by where it leads.
    const outside = join(tempDataDir(), 'config.md');
    writeFileSync(outside, 'secret: 1\n');
    const away = join(worktree, 'away.md');
    symlinkSync(outside, away);
    const { id } = host.show('s1', { path: away });
    expect(host.read(id)).toMatchObject({ path: outside, editable: false, text: 'secret: 1\n' });
    expect(() => host.save(id, 'secret: 2\n', 1)).toThrow(/outside its agent's worktree/);
    expect(readFileSync(outside, 'utf8')).toBe('secret: 1\n');

    // The file made a link after it was shown isn't written through.
    unlinkSync(real);
    symlinkSync(outside, real);
    expect(() => host.save(shown.id, 'secret: 3\n', 1)).toThrow(/made a link since it was shown/);
    expect(lstatSync(real).isSymbolicLink()).toBe(true);
    expect(readFileSync(outside, 'utf8')).toBe('secret: 1\n');
  });

  it('keeps a file’s Windows line breaks, and tells the agent only the line that changed', async () => {
    const { host, file, told } = documents();
    const path = file('plan.md', 'a\r\nb\r\nc\r\n');
    const { id } = host.show('s1', { path });
    expect(host.read(id).text).toBe('a\nb\nc\n');

    host.save(id, 'a\nB\nc\n', 1);
    await settle();
    expect(readFileSync(path, 'utf8')).toBe('a\r\nB\r\nc\r\n');
    expect(told[0]!.endsWith('\n  a\n- b\n+ B\n  c')).toBe(true);
  });

  it('refuses to save a file deleted since it was shown, never making it again', () => {
    const { host, file } = documents();
    const path = file('plan.md', 'one\n');
    const { id } = host.show('s1', { path });
    unlinkSync(path);
    expect(() => host.save(id, 'two\n', 1)).toThrow(/the file is gone/);
    expect(existsSync(path)).toBe(false);
  });

  it('keeps the file’s mode, and says a refusal after the user’s own save was theirs, not the agent’s', () => {
    const { host, file } = documents();
    const path = file('plan.md', 'one\n');
    const { id } = host.show('s1', { path });
    utimesSync(path, new Date(), new Date());
    const { mode } = statSync(path);
    host.save(id, 'two\n', 1);
    expect(statSync(path).mode).toBe(mode);
    expect(() => host.save(id, 'three\n', 1)).toThrow(/you saved v2 since you began editing v1: keep this edit, or take v2/);
  });
});
