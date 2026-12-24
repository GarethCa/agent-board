import { execFileSync } from 'node:child_process';
import { appendFileSync, linkSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import { RPC_ERROR, type Harness, type ShellOutput } from '../src/protocol.ts';
import { readShellOutput } from '../src/shell-output.ts';
import { createTranscriptReader, MAX_KEPT_ENTRIES } from '../src/transcripts.ts';
import { connectTestClient, recordEvents, startTestDaemon, tempDataDir, tempRepo } from './helpers.ts';

const SESSION = '5f0c2a51-7d3e-4b8a-9c11-2e6f0a9b4c7d';
const OTHER_SESSION = '0c9d8e7f-1111-4222-8333-444455556666';
const TASK = 'b1a2b3c4d';

let root: string;
let tasks: string;
let path: string;
beforeEach(() => {
  // As Claude names it: its real path, with no link in it.
  root = realpathSync(tempDataDir());
  tasks = join(root, '-Users-me-code', SESSION, 'tasks');
  mkdirSync(tasks, { recursive: true });
  path = join(tasks, `${TASK}.output`);
});
afterEach(() => vi.restoreAllMocks());

const read = (over: Partial<{ taskId: string; path: string }> = {}) => readShellOutput({ taskId: TASK, path, ...over }, SESSION);
/** The lines shown of a file that holds `content`. */
const shown = async (content: string | Buffer) => {
  writeFileSync(path, content);
  const output = await read();
  if (output.status !== 'ok') throw new Error(`the output is ${output.status}`);
  return output.lines;
};
const UNREADABLE: ShellOutput = { status: 'unreadable' };

describe("a background shell's last lines", () => {
  it('are the last 20 of its output file', async () => {
    const lines = await shown(Array.from({ length: 30 }, (_, i) => `line ${i + 1}\n`).join(''));
    expect(lines).toHaveLength(20);
    expect([lines[0], lines[19]]).toEqual(['line 11', 'line 30']);
  });

  it('are none of an empty file, and leave out the blank ones at the end, not those between', async () => {
    expect(await shown('')).toEqual([]);
    expect(await shown('one\n\ntwo\n\n  \n\n')).toEqual(['one', '', 'two']);
  });

  it('are read from the end alone of a very large file', async () => {
    writeFileSync(path, '');
    // Nothing but a hole, too big to read whole.
    truncateSync(path, 5 * 1024 ** 3);
    appendFileSync(path, '\nnearly done\ndone\n');
    expect(await read()).toEqual({ status: 'ok', lines: ['nearly done', 'done'] });
  });

  it('start at a whole line, and a whole character, where the end of the file starts partway through one', async () => {
    // Its last 16 KB start on the second byte of a three-byte character, in a line that isn't shown.
    const end = `\n${'x'.repeat(100)}\nlast\n`;
    const cut = '✓'.repeat(10_000) + 'x'.repeat((16 * 1024 - end.length - 2) % 3) + end;
    expect(await shown(cut)).toEqual(['x'.repeat(100), 'last']);
  });

  it('leave out a character only half written yet', async () => {
    expect(await shown(Buffer.from('ready ✓').subarray(0, -1))).toEqual(['ready ']);
  });

  it('are plain text: no colours, titles, links, control or invisible characters', async () => {
    const coloured = '\x1b[1;32m✓\x1b[0m built\x1b[K \x1b]0;a title\x07in \x1b]8;;https://example.com\x1b\\2 s\x1b]8;;\x1b\\';
    expect(await shown(`${coloured}\n`)).toEqual(['✓ built in 2 s']);
    // A bell, a backspace, a lone escape, a C1 control, text drawn right to left, a zero-width space and a line separator.
    expect(await shown('a\x07b\x08c\x1b\nd\x85e\u202Ef\u200Bg\u2028h\n')).toEqual(['abc', 'defgh']);
    expect(await shown('a\tb\n')).toEqual(['a b']);
  });

  it('show a progress line as it was last drawn, and lines ending as Windows ends them whole', async () => {
    expect(await shown('10%\r50%\r100%\nstill 1%\rstill 2%\r')).toEqual(['100%', 'still 2%']);
    expect(await shown('one\r\ntwo\r\n')).toEqual(['one', 'two']);
    // Drawn over for longer than is read, with no line break.
    expect(await shown('downloading\r'.repeat(5_000) + 'downloaded')).toEqual(['downloaded']);
  });

  it('take no longer for a line drawn over thousands of times with nothing', async () => {
    writeFileSync(path, `${'\r'.repeat(16 * 1024 - 1)}x`);
    // The quickest of a few, as a busy machine can hold any one up. Ordinary text takes a millisecond or two.
    let quickest = Infinity;
    for (let run = 0; run < 5; run++) {
      const start = performance.now();
      expect(await read()).toEqual({ status: 'ok', lines: ['x'] });
      quickest = Math.min(quickest, performance.now() - start);
    }
    expect(quickest).toBeLessThan(25);
  });

  it('are cut to 500 characters, never inside one, and one endless line is none', async () => {
    expect(await shown(`${'😀'.repeat(600)}\n`)).toEqual(['😀'.repeat(500)]);
    expect(await shown('y'.repeat(100_000))).toEqual([]);
  });

  it('are gone once the file, or its folder, is', async () => {
    expect(await read()).toEqual({ status: 'gone' });
    rmSync(tasks, { recursive: true });
    expect(await read()).toEqual({ status: 'gone' });
  });
});

describe('a file that is not plainly the output of the shell is not read', () => {
  it('a link in its place', async () => {
    const conversation = join(tasks, 'agent-a1.jsonl');
    writeFileSync(conversation, 'secret\n');
    symlinkSync(conversation, path);
    expect(await read()).toEqual(UNREADABLE);
  });

  it('a second name of another file (a hard link)', async () => {
    const other = join(root, 'private.txt');
    writeFileSync(other, 'secret\n');
    linkSync(other, path);
    expect(await read()).toEqual(UNREADABLE);
  });

  it('a folder on the way to it that is a link', async () => {
    writeFileSync(path, 'secret\n');
    const elsewhere = join(root, 'elsewhere');
    renameSync(tasks, elsewhere);
    symlinkSync(elsewhere, tasks);
    expect(await read()).toEqual(UNREADABLE);
    unlinkSync(tasks);
    renameSync(elsewhere, tasks);
    expect(await read()).toEqual({ status: 'ok', lines: ['secret'] });
    // Further up, too.
    renameSync(join(root, '-Users-me-code'), elsewhere);
    symlinkSync(elsewhere, join(root, '-Users-me-code'));
    expect(await read()).toEqual(UNREADABLE);
  });

  it('a folder in its place, or a named pipe, which it does not wait on', async () => {
    mkdirSync(path);
    expect(await read()).toEqual(UNREADABLE);
    rmSync(path, { recursive: true });
    execFileSync('mkfifo', [path]);
    expect(await read()).toEqual(UNREADABLE);
  }, 5_000);

  it("another user's file", async () => {
    writeFileSync(path, 'secret\n');
    const uid = process.getuid!();
    vi.spyOn(process, 'getuid').mockReturnValue(uid + 1);
    expect(await read()).toEqual(UNREADABLE);
  });

  it('a path of another shape: relative, not normal, outside the folder of the session, or of another task', async () => {
    writeFileSync(path, 'secret\n');
    writeFileSync(join(tasks, 'b2.output'), 'secret\n');
    writeFileSync(join(tasks, `${TASK}.txt`), 'secret\n');
    mkdirSync(join(root, OTHER_SESSION, 'tasks'), { recursive: true });
    writeFileSync(join(root, OTHER_SESSION, 'tasks', `${TASK}.output`), 'secret\n');
    mkdirSync(join(tasks, SESSION, 'tasks', 'x'), { recursive: true });

    vi.spyOn(process, 'cwd').mockReturnValue(root);
    expect(await read({ path: path.slice(root.length + 1) })).toEqual(UNREADABLE);
    expect(await read({ path: join(tasks, 'b2.output') })).toEqual(UNREADABLE);
    expect(await read({ path: join(tasks, `${TASK}.txt`) })).toEqual(UNREADABLE);
    expect(await read({ path: join(root, OTHER_SESSION, 'tasks', `${TASK}.output`) })).toEqual(UNREADABLE);
    // Each names the file itself, the long way round.
    expect(await read({ path: `${tasks}/../tasks/${TASK}.output` })).toEqual(UNREADABLE);
    expect(await read({ path: `${root}//-Users-me-code/${SESSION}/tasks/${TASK}.output` })).toEqual(UNREADABLE);
    // Refused by its shape, before anything is looked up: it would be gone otherwise.
    expect(await read({ path: `${root}/none/../${SESSION}/tasks/${TASK}.output` })).toEqual(UNREADABLE);
  });

  it('a task or session id that is not one of Claude’s', async () => {
    mkdirSync(join(tasks, 'sub'));
    for (const taskId of ['sub/b1', 'b 1', '', 'b1.old']) {
      const file = join(tasks, `${taskId}.output`);
      writeFileSync(file, 'secret\n');
      expect(await read({ taskId, path: file })).toEqual(UNREADABLE);
    }
    const odd = join(root, 'a b', 'tasks');
    mkdirSync(odd, { recursive: true });
    writeFileSync(join(odd, `${TASK}.output`), 'secret\n');
    expect(await readShellOutput({ taskId: TASK, path: join(odd, `${TASK}.output`) }, 'a b')).toEqual(UNREADABLE);
  });

  it('any file on Windows, which cannot open one without following a link', async () => {
    writeFileSync(path, 'secret\n');
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    try {
      expect(await read()).toEqual(UNREADABLE);
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });
});

describe('where the file is, from the transcript of the agent', () => {
  const line = (entry: object) => `${JSON.stringify({ version: '2.1.334', ...entry })}\n`;
  /** The result of the call `id`: its text, and what the tool returned beside it. */
  const result = (id: string, content: string, toolUseResult: object) =>
    line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] }, toolUseResult });
  const says = (file: string) => `Command running in background with ID: ${TASK}. Output is being written to: ${file}. You will be notified when it completes.`;

  let transcript: string;
  beforeEach(() => {
    transcript = join(root, `${SESSION}.jsonl`);
    writeFileSync(path, 'compiling\ndone\n');
  });
  const outputOf = (toolUseId: string, harness: Harness = 'claude') => createTranscriptReader().shellOutput('a', harness, transcript, toolUseId);
  const DONE: ShellOutput = { status: 'ok', lines: ['compiling', 'done'] };

  it('in the field of the result, or only in its text, as before 2.1.334', async () => {
    writeFileSync(transcript, result('t1', 'Running.', { backgroundTaskId: TASK, backgroundOutputPath: path }) + result('t2', says(path), { backgroundTaskId: TASK }));
    expect(await outputOf('t1')).toEqual(DONE);
    expect(await outputOf('t2')).toEqual(DONE);
  });

  it('is not taken from the text of a call that left no shell running, nor from the text when the field says otherwise', async () => {
    writeFileSync(
      transcript,
      result('t1', says(path), { stdout: says(path) }) + result('t2', says(path), { backgroundTaskId: TASK, backgroundOutputPath: '/etc/passwd' }),
    );
    expect(await outputOf('t1')).toEqual(UNREADABLE);
    expect(await outputOf('t2')).toEqual(UNREADABLE);
  });

  it('is not the file of another session, though the transcript names it', async () => {
    const other = join(root, OTHER_SESSION, 'tasks');
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, `${TASK}.output`), 'secret\n');
    writeFileSync(transcript, result('t1', 'Running.', { backgroundTaskId: TASK, backgroundOutputPath: join(other, `${TASK}.output`), sessionId: OTHER_SESSION }));
    expect(await outputOf('t1')).toEqual(UNREADABLE);
  });

  it('is unknown for another call, with no transcript, and for Codex', async () => {
    expect(await outputOf('t1')).toEqual(UNREADABLE);
    writeFileSync(transcript, result('t1', says(path), { backgroundTaskId: TASK }));
    expect(await outputOf('t9')).toEqual(UNREADABLE);
    expect(await outputOf('constructor')).toEqual(UNREADABLE);
    expect(await outputOf('t1', 'codex')).toEqual(UNREADABLE);
  });

  it('is still known once the call is too old for the chat to keep, and of a call made since the last read', async () => {
    const reader = createTranscriptReader();
    const talk = line({ type: 'user', message: { role: 'user', content: 'and then?' } });
    writeFileSync(transcript, result('t1', says(path), { backgroundTaskId: TASK }) + talk.repeat(MAX_KEPT_ENTRIES + 10));
    expect(await reader.shellOutput('a', 'claude', transcript, 't1')).toEqual(DONE);
    expect(await reader.shellOutput('a', 'claude', transcript, 't2')).toEqual(UNREADABLE);
    appendFileSync(transcript, result('t2', says(path), { backgroundTaskId: TASK }));
    expect(await reader.shellOutput('a', 'claude', transcript, 't2')).toEqual(DONE);
  });
});

/** A fake harness run, under load, can take a while. */
const RUN_TIMEOUT = 30_000;

describe('agent.shellOutput', () => {
  it('gives the lines of a shell a Claude agent left running to the caller, and to nothing else', async () => {
    const dataDir = tempDataDir();
    const logged: string[] = [];
    const daemon = await startTestDaemon({
      dataDir,
      worktreesDir: tempDataDir(),
      agentEnv: fakeHarnessEnv({ scenario: 'background', home: tempDataDir(), idleNotifyMs: 60_000 }),
      log: (message: string) => void logged.push(message),
    });
    const client = await connectTestClient(daemon);
    const events = recordEvents(client);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    // Printed in two parts, so the output isn't in the command, which the board does show.
    const command = 'printf "%s%s\\n" hush hush; printf "%s%s\\n" oh no >&2; sleep 60';
    const { sessionId } = await client.call('agent.spawn', { zoneId: zone.id, harness: 'claude', prompt: command, cols: 100, rows: 30 });
    const shell = await vi.waitFor(
      async () => {
        const agent = (await client.call('agent.list')).find((each) => each.sessionId === sessionId);
        const toolUseId = agent?.shells[0]?.toolUseId;
        expect(toolUseId).toEqual(expect.any(String));
        return toolUseId!;
      },
      { timeout: RUN_TIMEOUT - 5000, interval: 100 },
    );
    await vi.waitFor(async () => expect(await client.call('agent.shellOutput', { sessionId, toolUseId: shell })).toEqual({ status: 'ok', lines: ['hushhush', 'ohno'] }), {
      timeout: 5000,
      interval: 100,
    });
    expect(await client.call('agent.shellOutput', { sessionId, toolUseId: 'toolu_unknown' })).toEqual(UNREADABLE);
    await expect(client.call('agent.shellOutput', { sessionId: 'nope', toolUseId: shell })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });

    expect(JSON.stringify(events)).toContain(shell);
    for (const kept of [JSON.stringify(events), logged.join('\n'), ...filesIn(dataDir)]) {
      expect(kept).not.toContain('hushhush');
      expect(kept).not.toContain('.output');
    }
  }, RUN_TIMEOUT);
});

/** What each file under the folder holds: the database, its log and the daemon's own. */
function filesIn(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'latin1'));
}
