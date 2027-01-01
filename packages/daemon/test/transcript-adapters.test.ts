import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import type { ChatEntry } from '../src/protocol.ts';
import { markSender } from '../src/sender-marker.ts';
import { createTranscriptParser, promptsIn } from '../src/transcript-adapters.ts';

const fixtures = new URL('../../../fixtures/', import.meta.url);

function lines(path: string): string[] {
  return readFileSync(new URL(path, fixtures), 'utf8').split('\n').filter((line) => line !== '');
}

function parse(harness: 'claude' | 'codex', input: string[], options?: { subagent?: boolean }) {
  const parser = createTranscriptParser(harness, options);
  const entries = input.flatMap((line) => parser.push(line));
  return { entries: untimed(entries), unsupported: parser.unsupported, newerVersion: parser.newerVersion, notice: parser.notice };
}

/** The entries without the times their lines were written (and thinking began), which most tests here don't look at. */
function untimed(entries: ChatEntry[]): ChatEntry[] {
  return entries.map((entry) => Object.fromEntries(Object.entries(entry).filter(([key]) => key !== 'at' && key !== 'since')) as ChatEntry);
}

describe('the Claude adapter', () => {
  const claude = lines('claude/transcripts/5f0c2a51-7d3e-4b8a-9c11-2e6f0a9b4c7d.jsonl');

  describe('a message Claude wrapped as pasted text', () => {
    const user = (content: string) => JSON.stringify({ type: 'user', version: '2.1.318', message: { role: 'user', content } });
    const queued = (prompt: string) => JSON.stringify({ type: 'attachment', version: '2.1.318', attachment: { type: 'queued_command', prompt } });
    const wrapped = (text: string) => `<pasted_content id="7d1">\n${text}\n</pasted_content id="7d1">`;

    test('is the message itself when nothing else is in it, whether it was sent or queued', () => {
      const text = 'First line\n\n  second, indented\nthird\nfourth';
      expect(parse('claude', [user(wrapped(text))]).entries).toEqual([{ kind: 'user', text }]);
      expect(parse('claude', [queued(`\n${wrapped(text)}\n`)]).entries).toEqual([{ kind: 'user', text }]);
    });

    test('is the shape Claude writes, with its line breaks round it, and a hand-pasted block starting with a tag of its own stays a message', () => {
      expect(parse('claude', [user('\n\n<pasted_content id="bec9">\nAll of it\n</pasted_content id="bec9">\n')]).entries).toEqual([{ kind: 'user', text: 'All of it' }]);
      expect(parse('claude', [user(wrapped('<system-reminder>a log line'))]).entries).toEqual([{ kind: 'user', text: '<system-reminder>a log line' }]);
    });

    test("says who sent it, the sender's mark read from inside the wrapper", () => {
      const marked = markSender('send', 'Captain', 'agent:944e1234', 'Fix the login test\nand the next\nand the last\nand push');
      const [entry] = parse('claude', [user(wrapped(marked))]).entries;
      expect(entry).toMatchObject({ kind: 'user', text: 'Fix the login test\nand the next\nand the last\nand push', from: { ref: 'agent:944e1234', name: 'Captain', kind: 'send' } });
    });

    test('stays as it is with the words the user typed beside it, or with a second block', () => {
      const beside = `Look:\n${wrapped('a\nb')}`;
      expect(parse('claude', [user(beside)]).entries).toEqual([{ kind: 'user', text: beside }]);
      const two = `${wrapped('a')}<pasted_content id="2">\nb\n</pasted_content id="2">`;
      expect(parse('claude', [user(two)]).entries).toEqual([{ kind: 'user', text: two }]);
    });
  });

  describe('where the images of a message came from', () => {
    const line = (content: unknown, more: object = {}) => JSON.stringify({ type: 'user', version: '2.1.358', uuid: 'u1', message: { role: 'user', content }, ...more });
    const message = line([{ type: 'text', text: '[Image #1] look' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: '' } }], { imagePasteIds: [1] });
    const texts = (...all: string[]) => all.map((text) => ({ type: 'text', text }));
    const meta = (content: unknown, parentUuid = 'u1') => line(content, { uuid: 'u2', parentUuid, isMeta: true });
    const said = { kind: 'user', text: '[Image #1] look' };
    const one = '[Image: source: /data/a b/shot [2].png]';

    test('is an entry just after it, a path for each', () => {
      expect(parse('claude', [message, meta(texts(one, '[Image: source: /data/c.png]'))]).entries).toEqual([said, { kind: 'image-sources', paths: ['/data/a b/shot [2].png', '/data/c.png'] }]);
      expect(parse('claude', [message, meta(one)]).entries).toEqual([said, { kind: 'image-sources', paths: ['/data/a b/shot [2].png'] }]);
    });

    test('is the path alone where Claude says the sizes of an image it made smaller', () => {
      const smaller = '[Image: source: /data/c.png, original 3840x800, displayed at 2576x537. Multiply coordinates by 1.49 to map to original image.]';
      expect(parse('claude', [message, meta(texts(smaller))]).entries).toEqual([said, { kind: 'image-sources', paths: ['/data/c.png'] }]);
    });

    test('is not said by a line that is of another message, not just after it, or has anything else in it', () => {
      const reply = JSON.stringify({ type: 'assistant', version: '2.1.358', uuid: 'a1', message: { role: 'assistant', content: texts('Looking.') } });
      const sources = (...lines: string[]) => parse('claude', lines).entries.filter(({ kind }) => kind === 'image-sources');
      expect(sources(message, meta(texts(one), 'another'))).toEqual([]);
      expect(sources(message, reply, meta(texts(one)))).toEqual([]);
      expect(sources(meta(texts(one)))).toEqual([]);
      expect(sources(message, meta(texts(one, 'and more')))).toEqual([]);
      expect(sources(message, meta([]))).toEqual([]);
      expect(sources(message, meta('[Image: original 1280x3043, displayed at 1084x2576.]'))).toEqual([]);
      // The user's own words, not Claude's line.
      expect(parse('claude', [message, line(one, { uuid: 'u3', parentUuid: 'u1' })]).entries).toEqual([said, { kind: 'user', text: one }]);
    });
  });

  describe('a command the user sent', () => {
    const line = (content: unknown, more: object = {}) => JSON.stringify({ type: 'user', version: '2.1.347', message: { role: 'user', content }, ...more });
    const skill = (name: string, args?: string) =>
      `<command-message>${name}</command-message>\n<command-name>/${name}</command-name>${args === undefined ? '' : `\n<command-args>${args}</command-args>`}`;
    const session = (name: string, args = '') =>
      `<command-name>/${name}</command-name>\n            <command-message>${name}</command-message>\n            <command-args>${args}</command-args>`;

    test("shows a skill as it was typed, saying how much of it is its name, and none of the skill's own text", () => {
      const body = line([{ type: 'text', text: 'Base directory for this skill: /tmp/x' }], { isMeta: true });
      expect(parse('claude', [line(skill('tidy-branch', 'since main,\nand keep <b>tags</b>')), body]).entries).toEqual([
        { kind: 'user', text: '/tidy-branch since main,\nand keep <b>tags</b>', skill: 12 },
      ]);
      expect(parse('claude', [line([{ type: 'text', text: skill('kit:check', '') }])]).entries).toEqual([{ kind: 'user', text: '/kit:check', skill: 10 }]);
      expect(parse('claude', [line(skill('tidy-branch'))]).entries).toEqual([{ kind: 'user', text: '/tidy-branch', skill: 12 }]);
    });

    test("keeps the session's own commands hidden, with their output, and a block that only looks like a skill", () => {
      const output = line('<local-command-stdout>Compacted</local-command-stdout>');
      expect(parse('claude', [line(session('compact')), output, line(session('model', 'opus')), output]).entries).toEqual([]);
      expect(parse('claude', [line('<command-message>tidy-branch</command-message> and no name')]).entries).toEqual([]);
    });

    test('is a prompt taken as it was typed, so one typed before a restart is known again', () => {
      expect(promptsIn('claude', line(skill('tidy-branch', 'since main')))).toEqual(['/tidy-branch since main']);
      expect(promptsIn('claude', line([{ type: 'text', text: session('compact') }]))).toEqual(['/compact']);
    });

    test("is a prompt taken with its plugin's name and without, for a plugin's skill only", () => {
      expect(promptsIn('claude', line(skill('kit:check', 'the page: all of it')))).toEqual(['/kit:check the page: all of it', '/check the page: all of it']);
      expect(promptsIn('claude', line(skill('check', 'kit:page')))).toEqual(['/check kit:page']);
      expect(promptsIn('claude', line('/kit:check is a skill'))).toEqual(['/kit:check is a skill']);
    });
  });

  test('reads the conversation from a recorded transcript, leaving out what the TUI hides', () => {
    const { entries, unsupported } = parse('claude', claude);
    expect(unsupported).toBeUndefined();
    expect(entries.map((entry) => entry.kind)).toEqual([
      'user', 'thinking', 'assistant', 'tool-call', 'tool-result', 'tool-call', 'tool-result', 'tool-call', 'tool-result',
      'tool-call', 'tool-result', 'tool-call', 'tool-result', 'assistant', 'turn-ended', 'user', 'assistant', 'notice',
    ]);
    expect(entries[0]).toEqual({ kind: 'user', text: 'Add a --verbose flag to the CLI and test it.' });
    // Claude kept this thinking's text to itself.
    expect(entries[1]).toEqual({ kind: 'thinking', text: '' });
    expect(entries[2]).toEqual({ kind: 'assistant', text: "I'll read the CLI entry point first." });
    expect(entries[3]).toEqual({ kind: 'tool-call', id: 'toolu_01Read000000000000000001', name: 'Read', input: { file_path: '/Users/dev/project/src/cli.ts' } });
    expect(entries.at(-3)).toEqual({ kind: 'user', text: 'now fix the lint error' });
    expect(entries.at(-1)).toEqual({ kind: 'notice', text: 'Interrupted' });
  });

  test('each entry carries when its line was written, so the chat can time thinking, calls and turns', () => {
    const parser = createTranscriptParser('claude');
    const entries = claude.flatMap((line) => parser.push(line));
    expect(entries.slice(0, 4).map((entry) => entry.at)).toEqual(['2026-10-10T21:10:01.000Z', '2026-10-10T21:10:04.000Z', '2026-10-10T21:10:05.000Z', '2026-10-10T21:10:06.000Z']);
    const untimedLine = JSON.stringify({ type: 'user', version: '2.1.0', message: { role: 'user', content: 'hi' } });
    expect(createTranscriptParser('claude').push(untimedLine)).toEqual([{ kind: 'user', text: 'hi' }]);
  });

  test('thinking keeps its text when Claude wrote it, and redacted thinking is thinking with none', () => {
    const assistant = (content: unknown[]) => JSON.stringify({ type: 'assistant', version: '2.1.0', message: { role: 'assistant', content } });
    expect(parse('claude', [assistant([{ type: 'thinking', thinking: '  The totals live in cart.ts.\n', signature: 's' }, { type: 'redacted_thinking', data: 'x' }])]).entries).toEqual([
      { kind: 'thinking', text: 'The totals live in cart.ts.' },
      { kind: 'thinking', text: '' },
    ]);
  });

  test("a compaction is where Claude's compact boundary is, and a turn's end where Claude counts its length; its summary and other system entries are left out", () => {
    const system = (subtype: string, extra: object = {}) => JSON.stringify({ type: 'system', subtype, version: '2.1.301', ...extra });
    const summary = JSON.stringify({ type: 'user', version: '2.1.301', isCompactSummary: true, message: { role: 'user', content: 'This session is being continued…' } });
    expect(parse('claude', [system('compact_boundary', { compactMetadata: { trigger: 'auto' } }), summary, system('stop_hook_summary', { hookCount: 1 }), system('turn_duration', { durationMs: 5_120 })]).entries).toEqual([
      { kind: 'compacted' },
      { kind: 'turn-ended', ms: 5_120 },
    ]);
    expect(parse('claude', [system('compact_boundary', { isSidechain: true }), system('turn_duration', { isSidechain: true, durationMs: 5 })]).entries).toEqual([]);
  });

  test("Claude's summary of a compacted conversation is no prompt anyone sent", () => {
    const user = (content: string, extra: object = {}) => JSON.stringify({ type: 'user', message: { role: 'user', content }, ...extra });
    expect(promptsIn('claude', user('Please continue the conversation', { isCompactSummary: true }))).toEqual([]);
    expect(promptsIn('claude', user('continue'))).toEqual(['continue']);
  });

  test("a background task's notification is an entry of its own, starting a turn the chat doesn't show the prompt of", () => {
    const background = lines('claude/transcripts/background-turn.jsonl');
    const { entries, unsupported } = parse('claude', background);
    expect(unsupported).toBeUndefined();
    expect(entries.map((entry) => entry.kind)).toEqual([
      'user', 'thinking', 'tool-call', 'tool-result', 'assistant', 'turn-ended',
      'notified', 'thinking', 'assistant', 'turn-ended',
      'user', 'tool-call', 'tool-result', 'tool-call', 'tool-result', 'thinking', 'tool-call', 'tool-result', 'notice',
    ]);
  });

  describe('how a shell left running ended', () => {
    const line = (entry: object) => JSON.stringify({ version: '2.1.312', ...entry });
    /** A Bash call's result that left its shell running, as Claude's task `taskId`. */
    const leftRunning = (id: string, taskId: string) =>
      line({
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `Command running in background with ID: ${taskId}.` }] },
        toolUseResult: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: taskId },
      });
    const notice = (id: string | undefined, taskIds: string[], status: string | undefined, summary: string, rest = '') =>
      [
        '<task-notification>',
        ...taskIds.map((taskId) => `<task-id>${taskId}</task-id>`),
        ...(id === undefined ? [] : [`<tool-use-id>${id}</tool-use-id>`]),
        ...(status === undefined ? [] : [`<status>${status}</status>`]),
        `<summary>${summary}</summary>${rest}`,
        '</task-notification>',
      ].join('\n');
    const taken = (text: string) => line({ type: 'user', message: { role: 'user', content: text }, origin: { kind: 'task-notification' } });
    const queued = (text: string) => line({ type: 'attachment', attachment: { type: 'queued_command', prompt: text, commandMode: 'task-notification' } });
    /** What the notices say, after the results of two calls that left `b1` and `b2` running. */
    const after = (...notices: string[]) => parse('claude', [leftRunning('t1', 'b1'), leftRunning('t2', 'b2'), ...notices]).entries.slice(2);

    test("a call's result says it left its shell running, by its task", () => {
      expect(parse('claude', [leftRunning('t1', 'b1')]).entries).toEqual([
        { kind: 'tool-result', id: 't1', output: 'Command running in background with ID: b1.', isError: false, background: { taskId: 'b1' } },
      ]);
    });

    test.each([
      ['completed', 'Background command "pnpm check" completed (exit code 0)', { outcome: 'finished', exitCode: 0 }],
      ['completed', 'Background command "grep x" completed (exit code 1: No matches found)', { outcome: 'finished', exitCode: 1 }],
      ['failed', 'Background command "pnpm check" failed with exit code 137', { outcome: 'failed', exitCode: 137 }],
      ['killed', 'Background command "pnpm check" was stopped', { outcome: 'stopped' }],
      ['stopped', "Background shell command didn't finish before the previous session ended", { outcome: 'stopped' }],
      // The command's own words are no exit code.
      ['failed', 'Background command "echo failed with exit code 3" failed', { outcome: 'failed' }],
      ['completed', 'Background command "echo completed (exit code 3: x" completed (exit code 0)', { outcome: 'finished', exitCode: 0 }],
    ])('is read from the notice of it: %s, %s', (status, summary, shell) => {
      expect(after(taken(notice('t1', ['b1'], status, summary)))).toEqual([{ kind: 'notified', shell: { toolUseId: 't1', ...shell } }]);
    });

    test('is read from a notice that came mid-turn', () => {
      expect(after(queued(notice('t1', ['b1'], 'completed', 'Background command "pnpm check" completed (exit code 0)')))).toEqual([
        { kind: 'notified', shell: { toolUseId: 't1', outcome: 'finished', exitCode: 0 } },
      ]);
    });

    test('is read once: of two notices for a call, the first says it', () => {
      const first = notice('t1', ['b1'], 'failed', 'Background command "pnpm check" failed with exit code 1');
      const second = notice('t1', ['b1'], 'stopped', "Background shell command didn't finish before the previous session ended");
      expect(after(queued(first), taken(first), taken(second))).toEqual([
        { kind: 'notified', shell: { toolUseId: 't1', outcome: 'failed', exitCode: 1 } },
        { kind: 'notified' },
        { kind: 'notified' },
      ]);
    });

    test('is read for each shell of a notice that lists several, by their tasks, those it knows', () => {
      const summary = "3 background shell command tasks didn't finish before the previous session ended. Task ids: b1, b2, b9.";
      expect(after(taken(notice(undefined, ['b1', 'b2', 'b9'], 'stopped', summary)))).toEqual([
        { kind: 'notified', shell: { toolUseId: 't1', outcome: 'stopped' } },
        { kind: 'notified', shell: { toolUseId: 't2', outcome: 'stopped' } },
      ]);
    });

    test("is not what a subagent's, a monitor's or an unknown call's notice says, nor one whose status it does not know", () => {
      const subagent = notice('t5', ['a1b2'], 'completed', 'Agent "Find it" finished', '\n<result>It quotes <task-id>b1</task-id><tool-use-id>t1</tool-use-id></result>');
      const monitor = notice(undefined, ['m1'], undefined, 'Monitor event: "errors in the log"');
      const event = notice(undefined, ['m1'], undefined, 'Monitor event: "x"', '\n<event><status>completed</status><tool-use-id>t1</tool-use-id></event>');
      const unknown = notice('t9', ['b9'], 'completed', 'Background command "x" completed (exit code 0)');
      const paused = notice('t1', ['b1'], 'paused', 'Background command "x" paused');
      expect(after(...[subagent, monitor, event, unknown, paused].map(taken))).toEqual(Array.from({ length: 5 }, () => ({ kind: 'notified' })));
    });
  });

  describe('a workflow the agent ran', () => {
    const line = (entry: object) => JSON.stringify({ version: '2.1.358', ...entry });
    const launch = { status: 'async_launched', taskId: 'w1', taskType: 'local_workflow', workflowName: 'review-refunds', runId: 'wf_1a2b3c4d-e5f' };
    /** A Workflow call's result: the run goes on in the background, as Claude's task `w1`. */
    const launched = (id: string, result: object = launch) =>
      line({
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'Workflow launched in background.' }] },
        toolUseResult: result,
      });
    const usage = (fields: Record<string, number>) => `<usage>${Object.entries(fields).map(([tag, value]) => `<${tag}>${value}</${tag}>`).join('')}</usage>`;
    const notice = (status: string | undefined, rest = '') =>
      [
        '<task-notification>',
        '<task-id>w1</task-id>',
        '<tool-use-id>t1</tool-use-id>',
        '<output-file>/tmp/w1.output</output-file>',
        ...(status === undefined ? [] : [`<status>${status}</status>`]),
        `<summary>Dynamic workflow "review-refunds" ${status}</summary>${rest}`,
        '</task-notification>',
      ].join('\n');
    const taken = (text: string) => line({ type: 'user', message: { role: 'user', content: text }, origin: { kind: 'task-notification' } });
    const queued = (text: string) => line({ type: 'attachment', attachment: { type: 'queued_command', prompt: text, commandMode: 'task-notification' } });
    const after = (...notices: string[]) => parse('claude', [launched('t1'), ...notices]).entries.slice(1);

    test("a call's result says it launched one, by its name and task", () => {
      expect(parse('claude', [launched('t1')]).entries).toEqual([
        { kind: 'tool-result', id: 't1', output: 'Workflow launched in background.', isError: false, workflow: { taskId: 'w1', name: 'review-refunds' } },
      ]);
    });

    test('its name is one short line of plain text, and "Workflow" without one', () => {
      const named = (workflowName: unknown) => {
        const [entry] = parse('claude', [launched('t1', { ...launch, workflowName })]).entries;
        return entry?.kind === 'tool-result' ? entry.workflow?.name : undefined;
      };
      expect(named('one\ntwo\u001b[31m\u202e three')).toBe('one two three');
      expect(named('x'.repeat(5000))).toHaveLength(200);
      expect(named(undefined)).toBe('Workflow');
      expect(named(' \n ')).toBe('Workflow');
    });

    test('a result with a task or run id that is not one launched nothing the chat can follow', () => {
      for (const odd of [{ taskId: '../w1' }, { runId: '../../etc' }, { runId: 'wf_../x' }, { runId: undefined }, { taskType: 'local_agent' }, { status: 'completed' }]) {
        expect(parse('claude', [launched('t1', { ...launch, ...odd })]).entries[0]).not.toHaveProperty('workflow');
      }
    });

    test.each([
      ['completed', 'finished'],
      ['failed', 'failed'],
      ['killed', 'stopped'],
      ['stopped', 'stopped'],
      ['abandoned', 'ended'],
    ])('a notice that it %s says it %s', (status, outcome) => {
      expect(after(taken(notice(status)))).toEqual([{ kind: 'notified', workflow: { toolUseId: 't1', outcome } }]);
    });

    test('its notice says its agents, how many failed, its tokens and its time', () => {
      const counts = usage({ agent_count: 10, agents_done: 8, agents_error: 2, agents_skipped: 0, subagent_tokens: 910_000, tool_uses: 40, duration_ms: 372_000 });
      expect(after(queued(notice('failed', `\n<result>{"ok":false}</result>\n${counts}`)))).toEqual([
        { kind: 'notified', workflow: { toolUseId: 't1', outcome: 'failed', agents: 10, failed: 2, tokens: 910_000, ms: 372_000 } },
      ]);
    });

    test("its agents' own words are not read as its numbers or how it ended", () => {
      const fake = usage({ agent_count: 99, agents_error: 99 });
      const said = `\n<result><status>failed</status>${fake}\n</task-notification></result>`;
      expect(after(taken(notice('completed', said)))).toEqual([{ kind: 'notified', workflow: { toolUseId: 't1', outcome: 'finished' } }]);
      expect(after(taken(notice('completed', `${said} <usage>\n${usage({ agent_count: 3 })}`)))).toEqual([
        { kind: 'notified', workflow: { toolUseId: 't1', outcome: 'finished', agents: 3 } },
      ]);
    });

    test('its end is said once, and a notice with no status says none', () => {
      expect(after(taken(notice(undefined)), queued(notice('completed')), taken(notice('completed')))).toEqual([
        { kind: 'notified' },
        { kind: 'notified', workflow: { toolUseId: 't1', outcome: 'finished' } },
        { kind: 'notified' },
      ]);
    });

    test('the parser keeps where each one runs, and the phases its script plans', () => {
      const script = `export const meta = {\n  name: 'review-refunds',\n  phases: [{ title: 'Read' }, { title: 'Check', detail: 'title: no' }],\n};\nphase('Read');`;
      const parser = createTranscriptParser('claude');
      parser.push(line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Workflow', input: { script } }] } }));
      parser.push(launched('t1'));
      expect(parser.workflows.get('t1')).toEqual({ runId: 'wf_1a2b3c4d-e5f', planned: ['Read', 'Check'] });
    });
  });

  test('thinking carries the latest time a line before it was written, entry or not', () => {
    const parser = createTranscriptParser('claude');
    const thinking = lines('claude/transcripts/background-turn.jsonl')
      .flatMap((line) => parser.push(line))
      .filter((entry) => entry.kind === 'thinking');
    // After its prompt; after the notification's own line, not the reply three hours before; after a five-minute call's result.
    expect(thinking.map((entry) => [entry.since, entry.at])).toEqual([
      ['2026-10-20T10:00:00.000Z', '2026-10-20T10:00:03.000Z'],
      ['2026-10-20T13:15:00.020Z', '2026-10-20T13:15:06.520Z'],
      ['2026-10-20T13:25:00.000Z', '2026-10-20T13:25:04.000Z'],
    ]);
    // A message Claude queued is stamped with when it was queued, earlier than the lines it lands among: it doesn't move the start back.
    const at = (timestamp: string, entry: object) => JSON.stringify({ version: '2.1.312', timestamp, ...entry });
    const queued = createTranscriptParser('claude');
    const think = [
      at('2026-10-20T10:00:10.000Z', { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } }),
      at('2026-10-20T10:00:02.000Z', { type: 'attachment', attachment: { type: 'queued_command', prompt: 'also lint it' } }),
      at('2026-10-20T10:00:13.000Z', { type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking', thinking: '' }] } }),
    ].flatMap((line) => queued.push(line));
    expect(think.at(-1)).toMatchObject({ kind: 'thinking', since: '2026-10-20T10:00:10.000Z' });
    // Nor does Claude's record of its deferred tools, written a moment before or after the thinking.
    const recorded = createTranscriptParser('claude');
    const after = [
      at('2026-10-20T10:00:10.000Z', { type: 'user', message: { role: 'user', content: 'go' } }),
      at('2026-10-20T10:00:18.302Z', { type: 'attachment', attachment: { type: 'deferred_tools_record', entries: [] } }),
      at('2026-10-20T10:00:18.300Z', { type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking', thinking: '' }] } }),
    ].flatMap((line) => recorded.push(line));
    expect(after.at(-1)).toMatchObject({ kind: 'thinking', since: '2026-10-20T10:00:10.000Z' });
  });

  test('an interrupt says when it was for a tool call the user turned down or stopped', () => {
    const user = (text: string) => JSON.stringify({ type: 'user', version: '2.1.312', message: { role: 'user', content: [{ type: 'text', text }] } });
    expect(parse('claude', [user('[Request interrupted by user for tool use]'), user('[Request interrupted by user]')]).entries).toEqual([
      { kind: 'notice', text: 'Interrupted', forToolUse: true },
      { kind: 'notice', text: 'Interrupted' },
    ]);
  });

  test('a message another agent sent says who from, typed or queued mid-turn; one the user typed says nothing', () => {
    const user = (text: string) => JSON.stringify({ type: 'user', version: '2.1.312', message: { role: 'user', content: [{ type: 'text', text }] } });
    const queued = (prompt: string) => JSON.stringify({ type: 'attachment', version: '2.1.312', attachment: { type: 'queued_command', prompt } });
    const sent = markSender('send', 'Captain', 'agent:944e1234', 'Fix the login test');
    expect(parse('claude', [user(sent), queued(markSender('reply', 'lead', 'agent:ab12cd34', 'Yes')), user('Fix the login test')]).entries).toEqual([
      { kind: 'user', text: 'Fix the login test', from: { ref: 'agent:944e1234', name: 'Captain', kind: 'send' } },
      { kind: 'user', text: 'Yes', from: { ref: 'agent:ab12cd34', name: 'lead', kind: 'reply' } },
      { kind: 'user', text: 'Fix the login test' },
    ]);
  });

  test('a subagent call carries its agent; a failed call says so', () => {
    const { entries } = parse('claude', claude);
    const agent = entries.find((entry) => entry.kind === 'tool-call' && entry.name === 'Agent');
    expect(agent).toMatchObject({ input: { subagent_type: 'test-writer' } });
    expect(entries.find((entry) => entry.kind === 'tool-result' && entry.id === 'toolu_01Agent00000000000000003')).toEqual({
      kind: 'tool-result',
      id: 'toolu_01Agent00000000000000003',
      output: 'Added test/cli.test.ts with one passing test for --verbose.',
      isError: false,
      agentId: 'a88af6cf82bf325bc',
    });
    expect(entries.find((entry) => entry.kind === 'tool-result' && entry.id === 'toolu_01Bash000000000000000005')).toMatchObject({ isError: true });
  });

  test("reads a subagent's own transcript, whose entries are all on its sidechain", () => {
    const { entries } = parse('claude', lines('claude/transcripts/5f0c2a51-7d3e-4b8a-9c11-2e6f0a9b4c7d/subagents/agent-a88af6cf82bf325bc.jsonl'), { subagent: true });
    expect(entries.map((entry) => entry.kind)).toEqual(['user', 'tool-call', 'tool-result', 'assistant']);
  });

  test('a sidechain entry in the main transcript is left out', () => {
    const sidechain = JSON.stringify({ type: 'user', isSidechain: true, version: '2.1.0', message: { role: 'user', content: 'aside' } });
    expect(parse('claude', [sidechain]).entries).toEqual([]);
  });

  test('an older version, or a line that is not a transcript entry, makes it unsupported, and it stays so', () => {
    const past = JSON.stringify({ type: 'user', version: '1.0.9', message: { role: 'user', content: 'hi' } });
    expect(parse('claude', [past, claude[2]!])).toMatchObject({ entries: [], unsupported: 'Claude Code 1.0.9 transcripts are not supported yet' });
    const garbage = parse('claude', ['not json', claude[2]!]);
    expect(garbage.unsupported).toBe('the transcript has a line that is not JSON');
    expect(garbage.entries).toEqual([]);
    expect(parse('claude', ['[1,2]']).unsupported).toBe('the transcript has an entry it does not recognise');
  });

  describe('a newer major version', () => {
    const bumped = claude.map((line) => line.replaceAll('"version":"2.1.296"', '"version":"3.0.4"'));
    const reshaped = (index: number) => JSON.stringify({ type: 'assistant', version: '3.0.4', content: [{ type: 'text', text: `reply ${index}` }] });

    test('is read in full by the current adapter, with a notice that some messages may be missing', () => {
      expect(parse('claude', bumped)).toEqual({
        entries: parse('claude', claude).entries,
        unsupported: undefined,
        newerVersion: '3.0.4',
        notice: 'Claude Code 3.x: some messages may be missing',
      });
    });

    test('keeps what it can read and skips the rest, while at most half of its first 50 lines are unreadable', () => {
      const mixed = bumped.flatMap((line, index) => (index % 3 === 0 ? [line, reshaped(index)] : [line]));
      const read = parse('claude', mixed);
      expect(read.unsupported).toBeUndefined();
      expect(read.entries).toEqual(parse('claude', claude).entries);
      expect(parse('claude', [...bumped.slice(0, 5), 'not json', ...bumped.slice(5)]).unsupported).toBeUndefined();
    });

    test('falls back to not supported when more than half of its first 50 lines are unreadable, and stays so', () => {
      const unreadable = Array.from({ length: 26 }, (_, index) => reshaped(index));
      const read = parse('claude', [...unreadable, ...bumped]);
      expect(read).toMatchObject({ entries: [], unsupported: 'Claude Code 3.0.4 transcripts are not supported yet' });
    });

    test('falls back when every message is unreadable among the bookkeeping a real transcript is mostly made of', () => {
      const messagesReshaped = bumped.map((line) => {
        const entry = JSON.parse(line) as { type: string; message?: unknown };
        if (entry.type !== 'user' && entry.type !== 'assistant') return line;
        const { message, ...rest } = entry;
        return JSON.stringify({ ...rest, content: message });
      });
      // Near the start of a real transcript about one line in twelve is a message; the rest is bookkeeping, read as nothing.
      const snapshot = JSON.stringify({ type: 'file-history-snapshot', version: '3.0.4', snapshot: {} });
      const padded = messagesReshaped.flatMap((line) => [line, ...Array.from({ length: 11 }, () => snapshot)]);
      const parser = createTranscriptParser('claude');
      const entries = [...padded, ...padded].flatMap((line) => parser.push(line));
      expect(entries.filter((entry) => entry.kind === 'user' || entry.kind === 'assistant')).toEqual([]);
      expect(parser.unsupported).toBe('Claude Code 3.0.4 transcripts are not supported yet');
      expect(parser.done).toBe(true);
    });

    test('stays readable at exactly half of its first 50 counted lines unreadable, and falls back at one more', () => {
      const good = (index: number) => JSON.stringify({ type: 'user', version: '3.0.4', message: { role: 'user', content: `prompt ${index}` } });
      const half = createTranscriptParser('claude');
      for (const line of [...Array.from({ length: 25 }, (_, index) => good(index)), ...Array.from({ length: 35 }, (_, index) => reshaped(index))]) half.push(line);
      expect(half.unsupported).toBeUndefined();
      expect(half.done).toBe(false);
      const over = createTranscriptParser('claude');
      for (const line of [...Array.from({ length: 24 }, (_, index) => good(index)), ...Array.from({ length: 26 }, (_, index) => reshaped(index))]) over.push(line);
      expect(over.unsupported).toBe('Claude Code 3.0.4 transcripts are not supported yet');
      expect(over.done).toBe(true);
    });

    test('is not supported while its lines so far are mostly unreadable, once five are counted, and is again once most are read', () => {
      const parser = createTranscriptParser('claude');
      for (let index = 0; index < 4; index++) parser.push(reshaped(index));
      expect(parser.unsupported).toBeUndefined();
      parser.push(reshaped(4));
      expect(parser.unsupported).toBe('Claude Code 3.0.4 transcripts are not supported yet');
      const entries = bumped.flatMap((line) => parser.push(line));
      expect(parser.unsupported).toBeUndefined();
      expect(untimed(entries)).toEqual(parse('claude', claude).entries);
    });

    test('resumed under a newer release, one unreadable line does not take the chat away', () => {
      const parser = createTranscriptParser('claude');
      const before = claude.flatMap((line) => parser.push(line));
      expect(before.length).toBeGreaterThan(0);
      parser.push(reshaped(0));
      expect(parser).toMatchObject({ unsupported: undefined, done: false, newerVersion: '3.0.4' });
    });

    test('later in the file, as a session resumed under a newer release writes, keeps reading with the notice', () => {
      const resumed = JSON.stringify({ type: 'user', version: '3.0.1', message: { role: 'user', content: 'again' } });
      expect(parse('claude', [claude[2]!, resumed])).toEqual({
        entries: [
          { kind: 'user', text: 'Add a --verbose flag to the CLI and test it.' },
          { kind: 'user', text: 'again' },
        ],
        unsupported: undefined,
        newerVersion: '3.0.1',
        notice: 'Claude Code 3.x: some messages may be missing',
      });
    });
  });

  test('a message entry without its version or its message object is a format it does not know', () => {
    const versionless = JSON.stringify({ type: 'user', message: { role: 'user', content: 'hi' } });
    expect(parse('claude', [versionless]).unsupported).toBe('a message entry has no Claude Code version');
    const reshaped = JSON.stringify({ type: 'assistant', version: '2.1.0', content: [{ type: 'text', text: 'hi' }] });
    expect(parse('claude', [reshaped]).unsupported).toBe('a message entry has no message object');
  });

  test('a long input is kept as clipped text', () => {
    const input = Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`field${index}`, 'y'.repeat(3000)]));
    const call = JSON.stringify({ type: 'assistant', version: '2.1.0', message: { content: [{ type: 'tool_use', id: 't', name: 'Big', input }] } });
    const [entry] = parse('claude', [call]).entries;
    expect(typeof (entry as { input: unknown }).input).toBe('string');
    expect(((entry as { input: string }).input).length).toBeLessThan(5000);
  });

  test("a message the user sent mid-turn is read where Claude took it, as a queued command; a task's report is notified of, a subagent's is not", () => {
    const { entries, unsupported } = parse('claude', lines('claude/transcripts/queued-mid-turn.jsonl'));
    expect(unsupported).toBeUndefined();
    expect(entries).toEqual([
      { kind: 'user', text: 'Run the tests and fix what fails.' },
      { kind: 'tool-call', id: 'toolu_01Bash0000000000000000Q1', name: 'Bash', input: { command: 'pnpm test', description: 'Run the tests' } },
      { kind: 'tool-result', id: 'toolu_01Bash0000000000000000Q1', output: '12 passed', isError: false },
      { kind: 'user', text: 'Also update the changelog.' },
      { kind: 'user', text: '[Image #1]\n\nMake the header look like this.' },
      { kind: 'user', text: 'And keep the footer.' },
      { kind: 'notified' },
      { kind: 'assistant', text: 'The tests pass, and the changelog is updated.' },
    ]);
  });

  test('a queued command with no mode is a prompt; one in a mode it does not know, or with no text, is skipped', () => {
    const queued = (attachment: Record<string, unknown>) => JSON.stringify({ type: 'attachment', version: '2.1.296', isSidechain: false, attachment: { type: 'queued_command', ...attachment } });
    const { entries, unsupported } = parse('claude', [
      queued({ prompt: 'carry on' }),
      queued({ prompt: 'compact it', commandMode: 'bash' }),
      queued({ prompt: ['not', 'text'], commandMode: 'prompt' }),
      queued({ prompt: [{ type: 'image', source: {} }], commandMode: 'prompt' }),
      queued({ prompt: '<system-reminder>hidden</system-reminder>', commandMode: 'prompt' }),
    ]);
    expect(unsupported).toBeUndefined();
    expect(entries).toEqual([{ kind: 'user', text: 'carry on' }]);
  });

  test('an entry type it does not know is skipped', () => {
    const later = JSON.stringify({ type: 'hologram', version: '2.9.0', payload: {} });
    expect(parse('claude', [later, claude[2]!])).toEqual({ entries: [{ kind: 'user', text: 'Add a --verbose flag to the CLI and test it.' }], unsupported: undefined });
  });

  test('long output is cut short', () => {
    const result = JSON.stringify({
      type: 'user',
      version: '2.1.0',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'x'.repeat(20_000) }] },
    });
    const [entry] = parse('claude', [result]).entries;
    expect(entry).toMatchObject({ kind: 'tool-result', isError: false });
    expect((entry as { output: string }).output.length).toBeLessThan(5000);
    expect((entry as { output: string }).output.endsWith('…')).toBe(true);
  });
});

describe('the Codex adapter', () => {
  const codex = lines('codex/rollouts/rollout-2026-10-08T22-58-07-01a11d86-0ed1-79b0-b5f7-5bf941eadee1.jsonl');

  test('reads the conversation from a recorded rollout, leaving out instructions and context', () => {
    const { entries, unsupported, newerVersion, notice } = parse('codex', codex);
    expect({ unsupported, newerVersion, notice }).toEqual({ unsupported: undefined, newerVersion: undefined, notice: undefined });
    expect(entries.map((entry) => entry.kind)).toEqual([
      'user', 'thinking', 'assistant', 'tool-call', 'tool-result', 'tool-call', 'tool-result', 'subagent-message', 'tool-call',
      'tool-result', 'subagent-message', 'assistant', 'user', 'tool-call', 'tool-result', 'notice', 'compacted',
    ]);
    expect(entries[0]).toEqual({ kind: 'user', text: 'Create x.txt containing hi with a shell command, then ask a subagent to reply pong.' });
    // Its reasoning, encrypted, with no summary.
    expect(entries[1]).toEqual({ kind: 'thinking', text: '' });
    expect(entries[3]).toMatchObject({ kind: 'tool-call', id: 'call_45347b3d1b0b4cea93d967c578955260', name: 'exec' });
    expect(entries[4]).toEqual({
      kind: 'tool-result',
      id: 'call_45347b3d1b0b4cea93d967c578955260',
      output: 'Script completed\nWall time 0.1 seconds\nOutput:\n\nexit_code=0',
      isError: false,
    });
    expect(entries[5]).toEqual({
      kind: 'tool-call',
      id: 'call_da8944d9f5b942e1bd236db67f661526',
      name: 'spawn_agent',
      input: { task_name: 'ping', message: 'REDACTED' },
    });
    expect(entries.at(-2)).toEqual({ kind: 'notice', text: 'Interrupted' });
    expect(entries.at(-1)).toEqual({ kind: 'compacted' });
  });

  test("a call says it failed when its script failed, the user stopped it, or its exit code wasn't 0", () => {
    const results = parse('codex', codex).entries.filter((entry) => entry.kind === 'tool-result');
    expect(results.map((entry) => entry.isError)).toEqual([false, false, false, true]);
    const output = (call_id: string, text: string) =>
      JSON.stringify({ type: 'response_item', payload: { type: 'custom_tool_call_output', call_id, output: text } });
    const failed = parse('codex', [codex[0]!, output('a', 'Script failed\nOutput:\n'), output('b', 'Script completed\nexit_code=2'), output('c', '{"output":"","metadata":{"exit_code":1}}')]);
    expect(failed.entries.map((entry) => (entry as { isError: boolean }).isError)).toEqual([true, true, true]);
  });

  test('a message another agent sent says who from', () => {
    const user = (text: string) =>
      JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }], internal_chat_message_metadata_passthrough: { content_item_kinds: ['user.text'] } } });
    expect(parse('codex', [codex[0]!, user(markSender('hand-off', 'impl', 'agent:ab12cd34', 'Hand-off from “impl” (its final message): Done.'))]).entries).toEqual([
      { kind: 'user', text: 'Hand-off from “impl” (its final message): Done.', from: { ref: 'agent:ab12cd34', name: 'impl', kind: 'hand-off', payload: 'final message' } },
    ]);
  });

  test('messages between agents are kept with who sent them', () => {
    const messages = parse('codex', codex).entries.filter((entry) => entry.kind === 'subagent-message');
    expect(messages).toEqual([
      { kind: 'subagent-message', from: '/root', to: '/root/ping', text: '' },
      { kind: 'subagent-message', from: '/root/ping', to: '/root', text: 'pong' },
    ]);
  });

  test('a version it cannot read, or a rollout without its session line, makes it unsupported', () => {
    const meta = JSON.parse(codex[0]!) as { payload: Record<string, unknown> };
    const versionless = JSON.stringify({ ...meta, payload: { ...meta.payload, cli_version: undefined } });
    expect(parse('codex', [versionless, ...codex.slice(1)])).toMatchObject({ entries: [], unsupported: 'Codex unknown rollouts are not supported yet' });
    expect(parse('codex', codex.slice(1)).unsupported).toBe('the rollout does not start with its session line');
  });

  describe('a newer major version', () => {
    const meta = JSON.parse(codex[0]!) as { payload: Record<string, unknown> };
    const future = JSON.stringify({ ...meta, payload: { ...meta.payload, cli_version: '1.0.0' } });
    const unreadable = JSON.stringify({ timestamp: 't', type: 'response_item', payload: 'reshaped' });

    test('is read in full by the current adapter, with a notice that some messages may be missing', () => {
      expect(parse('codex', [future, ...codex.slice(1)])).toEqual({
        entries: parse('codex', codex).entries,
        unsupported: undefined,
        newerVersion: '1.0.0',
        notice: 'Codex 1.x: some messages may be missing',
      });
    });

    test('falls back to not supported when more than half of its first 50 lines are unreadable', () => {
      const lines = [future, ...Array.from({ length: 26 }, () => unreadable), ...codex.slice(1)];
      expect(parse('codex', lines)).toMatchObject({ entries: [], unsupported: 'Codex 1.0.0 rollouts are not supported yet' });
    });

    test('falls back when every response item is unreadable among the events a rollout is mostly made of', () => {
      const itemsReshaped = codex.slice(1).map((line) => {
        const entry = JSON.parse(line) as { type: string; payload: unknown };
        return entry.type === 'response_item' ? JSON.stringify({ ...entry, payload: JSON.stringify(entry.payload) }) : line;
      });
      const tokenCount = JSON.stringify({ timestamp: 't', type: 'event_msg', payload: { type: 'token_count' } });
      const padded = itemsReshaped.flatMap((line) => [line, ...Array.from({ length: 11 }, () => tokenCount)]);
      const parser = createTranscriptParser('codex');
      const entries = [future, ...padded, ...padded].flatMap((line) => parser.push(line));
      expect(entries.filter((entry) => entry.kind !== 'notice' && entry.kind !== 'compacted')).toEqual([]);
      expect(parser.unsupported).toBe('Codex 1.0.0 rollouts are not supported yet');
    });
  });
});

describe('the prompts a line of a transcript records its harness taking', () => {
  test("Claude's: a user entry's text, or a message it took at a step of a turn; never its tool results or replies", () => {
    expect(promptsIn('claude', JSON.stringify({ type: 'user', message: { role: 'user', content: 'Add a test' } }))).toEqual(['Add a test']);
    expect(promptsIn('claude', JSON.stringify({ type: 'user', message: { content: [{ type: 'text', text: 'one' }, { type: 'tool_result', tool_use_id: 't', content: 'out' }] } }))).toEqual(['one']);
    expect(promptsIn('claude', JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command', prompt: 'Then lint', commandMode: 'prompt' } }))).toEqual(['Then lint']);
    const parts = [{ type: 'text', text: '[Image #1] Then lint' }, { type: 'image', source: {} }];
    expect(promptsIn('claude', JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command', prompt: parts, commandMode: 'prompt' } }))).toEqual(['[Image #1] Then lint']);
    expect(promptsIn('claude', JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Done.' }] } }))).toEqual([]);
    expect(promptsIn('claude', JSON.stringify({ type: 'attachment', attachment: { type: 'todo' } }))).toEqual([]);
  });

  test("Codex's: a user message, read from the middle of a rollout; a line cut through is none", () => {
    const message = { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Add a test' }] } };
    expect(promptsIn('codex', JSON.stringify(message))).toEqual(['Add a test']);
    expect(promptsIn('codex', JSON.stringify({ ...message, payload: { ...message.payload, role: 'assistant' } }))).toEqual([]);
    expect(promptsIn('codex', '{"type":"response_it')).toEqual([]);
  });
});
