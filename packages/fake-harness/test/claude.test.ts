import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { RATE_LIMIT_MENU_TITLE, SPINNER_LINE, claudeHookSettings, scrubGitEnv, startHookRecorder, type HookEvent, type HookRecorder } from '../src/index.ts';
import { startEchoHttpServer } from './fixtures/mcp/echo-http-server.ts';
import { readJsonl, removeTempDirs, runFake, sleep, startFake, tempDir, untilEvents, untilStdout } from './run-fake.ts';

afterAll(removeTempDirs);

const COMMON_FIELDS = ['session_id', 'transcript_path', 'cwd', 'permission_mode', 'hook_event_name'];


/**
 * The hooks' names in order, but for a permission prompt's `Notification` and `PermissionRequest`, which go out side by
 * side as the prompt shows: those two come notification first, whichever arrived first.
 */
function asked(events: { hook_event_name?: unknown }[]): unknown[] {
  const names = events.map((event) => event.hook_event_name);
  const request = names.indexOf('PermissionRequest');
  const notification = names.indexOf('Notification');
  if (request !== -1 && notification === request + 1) [names[request], names[notification]] = [names[notification], names[request]];
  return names;
}

describe('fake claude', () => {
  let recorder: HookRecorder;

  beforeEach(async () => {
    recorder = await startHookRecorder();
  });

  afterEach(async () => {
    await recorder.close();
  });

  function settings(): string {
    return JSON.stringify(claudeHookSettings(recorder.url));
  }

  /** Starts the recorder again, its PermissionRequest hook answering with this decision. */
  async function answerPermission(decision: object | ((event: HookEvent) => object)): Promise<void> {
    await recorder.close();
    recorder = await startHookRecorder((event) =>
      event.hook_event_name === 'PermissionRequest'
        ? { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: typeof decision === 'function' ? decision(event) : decision } }
        : undefined,
    );
  }

  /** Starts the recorder again, its PermissionRequest hook held and never answered, as the board holds it for the Needs-you inbox. */
  async function holdPermission(): Promise<void> {
    await recorder.close();
    recorder = await startHookRecorder((event) => (event.hook_event_name === 'PermissionRequest' ? new Promise(() => {}) : undefined));
  }

  it('streams scripted output for a prompt and exits cleanly', async () => {
    const result = await runFake('claude', { scenario: 'output', args: ['fix the tests'] });

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('All tests pass.');
  });

  it('posts the hook events of a full turn to --settings http hooks, with documented fields', async () => {
    const result = await runFake('claude', {
      scenario: 'output',
      args: ['-p', '--settings', settings(), '--session-id', '11111111-2222-3333-4444-555555555555', 'fix the tests'],
    });

    expect(result.code).toBe(0);
    expect(recorder.events.map((event) => event.hook_event_name)).toEqual([
      'SessionStart',
      'UserPromptSubmit',
      'PreToolUse',
      'PostToolUse',
      'Stop',
      'SessionEnd',
    ]);
    for (const event of recorder.events) {
      for (const field of COMMON_FIELDS) expect(event).toHaveProperty(field);
      expect(event.session_id).toBe('11111111-2222-3333-4444-555555555555');
      expect(event.cwd).toBe(result.cwd);
    }
    const [start, prompt, pre, post, stop, end] = recorder.events;
    expect(start).toMatchObject({ source: 'startup' });
    expect(prompt).toMatchObject({ prompt: 'fix the tests' });
    expect(pre).toMatchObject({ tool_name: 'Bash', tool_input: { command: 'npm test' } });
    expect(pre!.tool_use_id).toEqual(post!.tool_use_id);
    expect(post).toHaveProperty('tool_response');
    expect(stop).toMatchObject({ stop_hook_active: false, last_assistant_message: 'All tests pass.' });
    expect(end).toHaveProperty('reason');
    // Absent until the first prompt, then the prompt each hook is of.
    expect(start).not.toHaveProperty('prompt_id');
    expect(prompt!.prompt_id).toEqual(expect.any(String));
    for (const event of [pre, post, stop, end]) expect(event!.prompt_id).toBe(prompt!.prompt_id);
  });

  it('writes the transcript JSONL under ~/.claude/projects at transcript_path', async () => {
    const result = await runFake('claude', { scenario: 'output', args: ['-p', '--settings', settings(), 'fix the tests'] });

    const transcriptPath = recorder.events[0]!.transcript_path as string;
    expect(transcriptPath.startsWith(`${result.home}/.claude/projects/`)).toBe(true);
    expect(existsSync(transcriptPath)).toBe(true);
    const entries = readJsonl(transcriptPath);
    expect(entries[0]).toMatchObject({ type: 'user', message: { role: 'user', content: 'fix the tests' } });
    expect(entries.at(-1)).toMatchObject({
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: 'All tests pass.' }] },
    });
    for (const entry of entries) expect(entry).toMatchObject({ sessionId: recorder.events[0]!.session_id, cwd: result.cwd });
  });

  it('prints its board token on its screen only with FAKE_HARNESS_PRINT_IDENTITY, never in its transcript', async () => {
    const env = { FAKE_HARNESS_PRINT_IDENTITY: '1', AGENT_BOARD_IDENTITY: 'tok-en_1' };
    const result = await runFake('claude', { scenario: 'output', args: ['-p', '--settings', settings(), 'fix the tests'], env });

    expect(result.stdout).toContain('identity:tok-en_1:end');
    expect(readFileSync(recorder.events[0]!.transcript_path as string, 'utf8')).not.toContain('tok-en_1');
  });

  it('waiting: stops, raises an idle_prompt notification and takes the next prompt from stdin', async () => {
    const result = await runFake('claude', { scenario: 'waiting', args: ['--settings', settings(), 'set up storage'], input: ['SQLite'] });

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Going with SQLite.');
    expect(recorder.events.map((event) => event.hook_event_name)).toEqual([
      'SessionStart', 'UserPromptSubmit', 'Stop', 'Notification', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop',
      'Notification', 'SessionEnd',
    ]);
    expect(recorder.events[2]).toMatchObject({ last_assistant_message: 'Which database should I use, Postgres or SQLite?' });
    expect(recorder.events[3]).toMatchObject({ notification_type: 'idle_prompt', message: expect.any(String) });
    expect(recorder.events[4]).toMatchObject({ prompt: 'SQLite' });
  });

  it('takes ESC CR (Shift+Enter in the app, Option+Enter in a terminal) as a new line in the prompt, not its end', async () => {
    const result = await runFake('claude', { scenario: 'waiting', args: ['--settings', settings(), 'set up storage'], input: ['line one\x1b\rline two'] });

    expect(result.code).toBe(0);
    expect(recorder.events.filter((event) => event.hook_event_name === 'UserPromptSubmit').at(-1)).toMatchObject({ prompt: 'line one\nline two' });
  });

  it('clears with Ctrl-U only the line the cursor is on, as Claude does: the lines before a new line stay', async () => {
    const result = await runFake('claude', {
      scenario: 'waiting',
      args: ['--settings', settings(), 'set up storage'],
      input: ['line one\x1b\r\x1b\rline three\x15typed after'],
    });

    expect(result.code).toBe(0);
    expect(recorder.events.filter((event) => event.hook_event_name === 'UserPromptSubmit').at(-1)).toMatchObject({ prompt: 'line one\n\ntyped after' });
  });

  it('fires no UserPromptSubmit for the first prompts typed at it with FAKE_HARNESS_LOSE_PROMPT_HOOKS, and runs their turns', async () => {
    const result = await runFake('claude', {
      scenario: 'waiting',
      args: ['--settings', settings(), 'set up storage'],
      input: ['SQLite'],
      env: { FAKE_HARNESS_LOSE_PROMPT_HOOKS: '1' },
    });

    expect(result.code).toBe(0);
    expect(recorder.events.filter((event) => event.hook_event_name === 'UserPromptSubmit').map((event) => event.prompt)).toEqual(['set up storage']);
    expect(result.stdout).toContain('Going with SQLite.');
  });

  it('ignores Enter at an empty prompt, as the real TUI does', async () => {
    const result = await runFake('claude', { scenario: 'waiting', args: ['--settings', settings(), 'set up storage'], input: ['', '  ', 'SQLite'] });

    expect(result.code).toBe(0);
    expect(recorder.events.filter((event) => event.hook_event_name === 'UserPromptSubmit').map((event) => event.prompt)).toEqual([
      'set up storage',
      'SQLite',
    ]);
  });

  it('loses the first Enters after text with FAKE_HARNESS_LOSE_ENTERS, as a slow TUI does: the next one submits it', async () => {
    const result = await runFake('claude', {
      scenario: 'waiting',
      args: ['--settings', settings(), 'set up storage'],
      input: ['SQLite', '', ''],
      env: { FAKE_HARNESS_LOSE_ENTERS: '2' },
    });

    expect(result.code).toBe(0);
    expect(recorder.events.filter((event) => event.hook_event_name === 'UserPromptSubmit').map((event) => event.prompt)).toEqual([
      'set up storage',
      'SQLite',
    ]);
  });

  it('clears with Ctrl-U the text a lost Enter left at its prompt, so the next line goes up alone', async () => {
    const result = await runFake('claude', {
      scenario: 'waiting',
      args: ['--settings', settings(), 'set up storage'],
      input: ['SQLite', '\x15Postgres'],
      env: { FAKE_HARNESS_LOSE_ENTERS: '1' },
    });

    expect(result.code).toBe(0);
    expect(recorder.events.filter((event) => event.hook_event_name === 'UserPromptSubmit').map((event) => event.prompt)).toEqual([
      'set up storage',
      'Postgres',
    ]);
  });

  it('keeps only the bytes after the last whole KiB of a long line typed with FAKE_HARNESS_RAW_INPUT, as Claude does, and a paste whole', async () => {
    const long = Array.from({ length: 450 }, (_, index) => `w${String(index).padStart(4, '0')}`).join(' ');
    // 2,001 bytes in 1,001 characters: the cut counts bytes.
    const accented = 'é'.repeat(1000);
    const result = await runFake('claude', {
      scenario: 'waiting',
      args: ['--settings', settings(), 'set up storage'],
      input: [long, `${accented}x`, `\x1b[200~${long}\x1b[201~`],
      env: { FAKE_HARNESS_RAW_INPUT: '1', FAKE_HARNESS_REPEAT: '1' },
    });

    expect(result.code).toBe(0);
    const prompts = recorder.events.filter((event) => event.hook_event_name === 'UserPromptSubmit').map((event) => event.prompt);
    expect(prompts.slice(0, 3)).toEqual(['set up storage', long.slice(2048), `${'é'.repeat(488)}x`]);
    expect(prompts[3]).toMatch(/^\n\n<pasted_content id="[0-9a-f]+">\n/);
    expect(String(prompts[3]).split('\n')[3]).toBe(long);
  });

  it('folds a paste over 800 characters, or of four lines, as Claude does: a placeholder on screen, a wrapper in the transcript', async () => {
    const long = 'x'.repeat(801);
    const result = await runFake('claude', {
      scenario: 'waiting',
      args: ['--settings', settings(), 'set up storage'],
      input: [
        `\x1b[200~${long}\x1b[201~`,
        '\x1b[200~one',
        'two',
        'three',
        'four\x1b[201~',
      ],
      env: { FAKE_HARNESS_REPEAT: '1' },
    });

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('> [Pasted text #1]');
    expect(result.stdout).toContain('> [Pasted text #2 +3 lines]');
    expect(result.stdout).not.toContain(`> ${long}`);
    const prompts = recorder.events.filter((event) => event.hook_event_name === 'UserPromptSubmit').map((event) => event.prompt);
    const block = (text: string) => new RegExp(`^\\n\\n<pasted_content id="([0-9a-f]+)">\\n${text}\\n</pasted_content id="\\1">\\n$`);
    expect(prompts[1]).toMatch(block(long));
    expect(prompts[2]).toMatch(block('one\\ntwo\\nthree\\nfour'));
  });

  it('keeps what fits as plain text: a paste of 800 characters, three lines, or several small ones in a row', async () => {
    const most = 'x'.repeat(800);
    const result = await runFake('claude', {
      scenario: 'waiting',
      args: ['--settings', settings(), 'set up storage'],
      input: [
        `\x1b[200~${most}\x1b[201~`,
        '\x1b[200~one',
        'two',
        'three\x1b[201~',
        '\x1b[200~one',
        'two\x1b[201~\x1b[200~',
        'three',
        'four\x1b[201~',
        '\x1b[200~a\tb\x1b[201~',
        '\x1b[200~typed\x1b[201~ between \x1b[200~pastes\x1b[201~ too',
      ],
      env: { FAKE_HARNESS_REPEAT: '1' },
    });

    expect(result.code).toBe(0);
    expect(result.stdout).not.toContain('[Pasted text');
    const prompts = recorder.events.filter((event) => event.hook_event_name === 'UserPromptSubmit').map((event) => event.prompt);
    expect(prompts.slice(1)).toEqual([most, 'one\ntwo\nthree', 'one\ntwo\nthree\nfour', 'a    b', 'typed between pastes too']);
  });

  it('waiting: exits when stdin closes at the prompt', async () => {
    const result = await runFake('claude', { scenario: 'waiting', args: ['--settings', settings(), 'set up storage'] });

    expect(result.code).toBe(0);
    expect(recorder.events.at(-1)).toMatchObject({ hook_event_name: 'SessionEnd', reason: 'prompt_input_exit' });
  });

  it('permission: a PermissionRequest hook that answers allow lets the tool run, with no answer typed at the prompt it shows meanwhile, and is not remembered', async () => {
    await answerPermission({ behavior: 'allow' });

    const result = await runFake('claude', { scenario: 'permission', args: ['-p', '--settings', settings(), 'clean up'] });

    expect(result.stdout).toContain('Removed dist.');
    expect(result.stdout).not.toContain('Allowed Bash for the session');
    expect(asked(recorder.events)).toEqual([
      'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'Notification', 'PermissionRequest', 'PostToolUse', 'Stop', 'SessionEnd',
    ]);
    expect(recorder.events.find((event) => event.hook_event_name === 'PermissionRequest')).toMatchObject({
      tool_name: 'Bash',
      tool_input: { command: 'rm -rf dist' },
      permission_suggestions: [],
    });
  });

  it("permission: asks at its own prompt while the PermissionRequest hook is held, as Claude does, and an answer typed there wins", async () => {
    await holdPermission();
    const { child, done } = startFake('claude', { scenario: 'permission', args: ['--settings', settings(), 'clean up'] });
    const shown = untilStdout(child, 'Do you want to allow Bash? (y/n)');
    await untilEvents(recorder, 'PermissionRequest');
    await shown;

    const ran = untilStdout(child, 'Removed dist.');
    child.stdin.write('y\n');
    await ran;
    await untilEvents(recorder, 'Stop');
    expect(recorder.events.map((event) => event.hook_event_name)).toContain('PostToolUse');
    child.stdin.end();
    await done;
  });

  it('ask-questions: asks with its question tool beside its PermissionRequest hook, and the typed answer comes back in PostToolUse', async () => {
    await holdPermission();
    const { child, done } = startFake('claude', { scenario: 'ask-questions', args: ['--settings', settings(), 'set up the build'] });
    const shown = untilStdout(child, '3. Other');
    await untilEvents(recorder, 'PermissionRequest');
    await shown;

    const said = untilStdout(child, 'Going with Redis.');
    child.stdin.write('1\n');
    await said;
    await untilEvents(recorder, 'Stop');
    const questions = [{ question: 'Which cache should the build use?', header: 'Cache', options: [{ label: 'Redis', description: 'Shared across machines' }, { label: 'In memory', description: 'One per process' }], multiSelect: false }];
    expect(recorder.events.find((event) => event.hook_event_name === 'PermissionRequest')).toMatchObject({ tool_name: 'AskUserQuestion', tool_input: { questions } });
    expect(recorder.events.find((event) => event.hook_event_name === 'PostToolUse')).toMatchObject({
      tool_name: 'AskUserQuestion',
      tool_input: { questions, answers: { 'Which cache should the build use?': 'Redis' } },
    });
    child.stdin.end();
    await done;
  });

  it('ask-questions: interrupted at its dialog, it declines the questions as Claude does: no hook, the turn interrupted for tool use, back at its prompt', async () => {
    await holdPermission();
    const { child, done } = startFake('claude', { scenario: 'ask-questions', args: ['--settings', settings(), 'set up the build'] });
    const shown = untilStdout(child, '3. Other');
    await untilEvents(recorder, 'PermissionRequest');
    await shown;

    // Both listen before the interrupt: the two lines can come in one chunk, which a later listener never sees.
    const declinedLine = untilStdout(child, 'User declined to answer questions');
    const interruptedLine = untilStdout(child, 'Interrupted');
    child.kill('SIGINT');
    await declinedLine;
    await interruptedLine;
    const asked = recorder.events.length;
    child.stdin.write('carry on\n');
    await untilEvents(recorder, 'Stop');
    child.stdin.end();
    await done;

    // Nothing of the declined call's, and no Stop: after its dialog only its idle prompt, then the next prompt's turn.
    const names = recorder.events.map((event) => event.hook_event_name);
    expect(names.slice(0, asked)).not.toContain('PostToolUse');
    expect(names.slice(0, asked)).not.toContain('PostToolUseFailure');
    expect(names.slice(0, asked)).not.toContain('Stop');
    expect(names.slice(names.indexOf('PermissionRequest') + 1).filter((name) => name !== 'Notification')[0]).toBe('UserPromptSubmit');
    const entries = readJsonl(recorder.events[0]!.transcript_path as string);
    const declined = entries.findIndex((entry) => JSON.stringify(entry).includes('User declined to answer questions'));
    expect(entries[declined]).toMatchObject({ type: 'user', message: { content: [{ type: 'tool_result', content: 'User declined to answer questions', is_error: true }] } });
    expect(entries[declined + 1]).toMatchObject({ type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } });
  });

  it("ask-questions: a hook's allow with answers in its updatedInput answers the dialog with them", async () => {
    await answerPermission({ behavior: 'allow', updatedInput: { answers: { 'Which cache should the build use?': 'In memory' } } });
    // Interactive: its dialog reads a line, and a closed stdin would answer first.
    const { child, done } = startFake('claude', { scenario: 'ask-questions', args: ['--settings', settings(), 'set up the build'] });
    await untilStdout(child, 'Going with In memory.');
    await untilEvents(recorder, 'Stop');
    child.stdin.end();
    await done;
    expect(recorder.events.find((event) => event.hook_event_name === 'PostToolUse')).toMatchObject({
      tool_input: { answers: { 'Which cache should the build use?': 'In memory' } },
    });
  });

  it("ask-questions: with questionsKeepDialog its dialog drops the hook's answers and waits for a typed line", async () => {
    await answerPermission({ behavior: 'allow', updatedInput: { answers: { 'Which cache should the build use?': 'In memory' } } });
    const { child, done } = startFake('claude', { scenario: 'ask-questions', env: { FAKE_HARNESS_QUESTIONS_KEEP_DIALOG: '1' }, args: ['--settings', settings(), 'set up the build'] });
    const shown = untilStdout(child, 'Answer: ');
    await untilEvents(recorder, 'PermissionRequest');
    await shown;
    const said = untilStdout(child, 'Going with Redis.');
    child.stdin.write('1\n');
    await said;
    child.stdin.end();
    await done;
  });

  it("ask-questions: with questionsDropAnswers the hook's allow closes its dialog but the call runs with no answers", async () => {
    await answerPermission({ behavior: 'allow', updatedInput: { answers: { 'Which cache should the build use?': 'In memory' } } });
    const { child, done } = startFake('claude', { scenario: 'ask-questions', env: { FAKE_HARNESS_QUESTIONS_DROP_ANSWERS: '1' }, args: ['--settings', settings(), 'set up the build'] });
    await untilStdout(child, 'No answer came.');
    await untilEvents(recorder, 'Stop');
    child.stdin.end();
    await done;
    expect(recorder.events.find((event) => event.hook_event_name === 'PostToolUse')).toMatchObject({ tool_input: { answers: {} } });
  });

  it('plan-mode: asks to approve its plan with ExitPlanMode, suggesting auto mode, and an allow with its input and that switch starts on it', async () => {
    await answerPermission((event) => ({ behavior: 'allow', updatedInput: event.tool_input, updatedPermissions: [{ type: 'setMode', mode: 'auto', destination: 'session' }] }));
    const result = await runFake('claude', { scenario: 'plan-mode', args: ['-p', '--settings', settings(), 'plan a cache'] });
    expect(result.stdout).toContain('1. Yes, and use auto mode');
    expect(result.stdout).toContain('Starting on the plan.');
    expect(recorder.events.find((event) => event.hook_event_name === 'PermissionRequest')).toMatchObject({
      tool_name: 'ExitPlanMode',
      tool_input: { plan: expect.stringContaining('# Add a cache') },
      permission_suggestions: [{ type: 'setMode', mode: 'auto', destination: 'session' }],
    });
    expect(recorder.events.filter((event) => event.hook_event_name === 'Stop').at(-1)).toMatchObject({ permission_mode: 'auto' });
  });

  it('plan-mode: an allow with its input that sets the default mode starts on it approving each edit; one with no switch leaves it in plan mode', async () => {
    const allowing = (updatedPermissions?: object[]) => async () => {
      await answerPermission((event) => ({ behavior: 'allow', updatedInput: event.tool_input, ...(updatedPermissions ? { updatedPermissions } : {}) }));
      return runFake('claude', { scenario: 'plan-mode', args: ['-p', '--settings', settings(), 'plan a cache'] });
    };
    const each = await allowing([{ type: 'setMode', mode: 'default', destination: 'session' }])();
    expect(each.stdout).toContain('Starting on the plan.');
    expect(each.stdout).not.toContain('Accepting edits');
    expect(recorder.events.filter((event) => event.hook_event_name === 'Stop').at(-1)).toMatchObject({ permission_mode: 'default' });

    const plain = await allowing()();
    expect(plain.stdout).toContain('Still in plan mode, so I can make no edits.');
  });

  it("plan-mode: a hook's allow without the call's input leaves its dialog open, as Claude 2.1.325 does, till a line is typed at it", async () => {
    await recorder.close();
    let replied!: () => void;
    const repliedTo = new Promise<void>((resolve) => (replied = resolve));
    recorder = await startHookRecorder((event) => {
      if (event.hook_event_name !== 'PermissionRequest') return undefined;
      // Once the recorder has written this reply out.
      setImmediate(replied);
      return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow', updatedPermissions: [{ type: 'setMode', mode: 'auto', destination: 'session' }] } } };
    });
    const { child, done } = startFake('claude', { scenario: 'plan-mode', args: ['--settings', settings(), 'plan a cache'] });
    await untilStdout(child, '3. Tell Claude what to change');
    await repliedTo;
    // The hook has answered, and the dialog is still up a while after: no PostToolUse, nothing said.
    await sleep(500);
    expect(recorder.events.some((event) => event.hook_event_name === 'PostToolUse')).toBe(false);
    const said = untilStdout(child, 'Starting on the plan.');
    child.stdin.write('2\n');
    await said;
    await untilEvents(recorder, 'Stop');
    expect(recorder.events.filter((event) => event.hook_event_name === 'Stop').at(-1)).toMatchObject({ permission_mode: 'default' });
    child.stdin.end();
    await done;
  });

  it('plan-mode: a deny keeps it planning, with what to change', async () => {
    await answerPermission({ behavior: 'deny', message: 'Use the LRU first' });
    const result = await runFake('claude', { scenario: 'plan-mode', args: ['-p', '--settings', settings(), 'plan a cache'] });
    expect(result.stdout).toContain('Keeping on planning: Use the LRU first.');
    expect(result.stdout).not.toContain('Accepting edits');
  });

  it('permission: an allow carrying a session-scoped rule is remembered', async () => {
    await answerPermission({
      behavior: 'allow',
      updatedPermissions: [{ type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'allow', destination: 'session' }],
    });

    const result = await runFake('claude', { scenario: 'permission', env: { FAKE_HARNESS_PERMISSION_SUGGESTIONS: '1' }, args: ['-p', '--settings', settings(), 'clean up'] });

    expect(result.stdout).toContain('Allowed Bash for the session');
    expect(recorder.events.find((event) => event.hook_event_name === 'PermissionRequest')).toMatchObject({
      permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'rm -rf dist' }], behavior: 'allow', destination: 'localSettings' }],
    });
  });

  it('permission: a deny decision skips the tool', async () => {
    await answerPermission({ behavior: 'deny', message: 'no' });

    const result = await runFake('claude', { scenario: 'permission', args: ['-p', '--settings', settings(), 'clean up'] });

    expect(result.stdout).toContain('Okay, I left dist alone.');
    expect(recorder.events.map((event) => event.hook_event_name)).not.toContain('PostToolUse');
  });

  it('permission: with no hook decision it shows a prompt, notifies permission_prompt and reads y/n from stdin', async () => {
    const result = await runFake('claude', { scenario: 'permission', args: ['-p', '--settings', settings(), 'clean up'], input: ['y'] });

    expect(result.stdout).toContain('Do you want to allow Bash? (y/n)');
    expect(result.stdout).toContain('Removed dist.');
    const names = recorder.events.map((event) => event.hook_event_name);
    expect(asked(names.map((hook_event_name) => ({ hook_event_name })))).toEqual([
      'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'Notification', 'PermissionRequest', 'PostToolUse', 'Stop', 'SessionEnd',
    ]);
    expect(recorder.events.find((event) => event.hook_event_name === 'Notification')).toMatchObject({ notification_type: 'permission_prompt' });
  });

  it('computer-use: asks to use the computer with agent_needs_input and no PermissionRequest, and reads y/n from stdin', async () => {
    const result = await runFake('claude', { scenario: 'computer-use', args: ['-p', '--settings', settings(), 'check the window'], input: ['y'] });

    expect(result.stdout).toContain('Looked at the screen.');
    expect(recorder.events.map((event) => event.hook_event_name)).toEqual([
      'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'Notification', 'PostToolUse', 'Stop', 'SessionEnd',
    ]);
    expect(recorder.events.find((event) => event.hook_event_name === 'Notification')).toMatchObject({
      notification_type: 'agent_needs_input',
      message: 'Claude wants to use your computer',
    });
  });

  it('subagent: spawns a subagent through the Agent tool with SubagentStart/SubagentStop and its own transcript', async () => {
    const result = await runFake('claude', { scenario: 'subagent', args: ['-p', '--settings', settings(), 'map the code'] });

    expect(result.code).toBe(0);
    const names = recorder.events.map((event) => event.hook_event_name);
    expect(names).toEqual([
      'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'SubagentStart', 'SubagentStop', 'PostToolUse', 'Stop', 'SessionEnd',
    ]);
    const [, , pre, start, stop] = recorder.events;
    expect(pre).toMatchObject({ tool_name: 'Agent', tool_input: { subagent_type: 'Explore' } });
    expect(start).toMatchObject({ agent_type: 'Explore', agent_id: expect.any(String) });
    expect(stop).toMatchObject({ agent_id: start!.agent_id, agent_type: 'Explore', stop_hook_active: false, last_assistant_message: expect.any(String) });
    const subagentTranscript = readJsonl(stop!.agent_transcript_path as string);
    expect(subagentTranscript.every((entry) => entry.isSidechain === true)).toBe(true);
  });

  it('subagents-working: three subagents start together and each stops with its own agent_id', async () => {
    const result = await runFake('claude', { scenario: 'subagents-working', args: ['-p', '--settings', settings(), 'split the work'] });
    expect(result.code).toBe(0);
    const starts = recorder.events.filter((event) => event.hook_event_name === 'SubagentStart');
    const stops = recorder.events.filter((event) => event.hook_event_name === 'SubagentStop');
    expect(starts.map((event) => event.agent_type).sort()).toEqual(['Explore', 'general-purpose', 'general-purpose']);
    expect(new Set(stops.map((event) => event.agent_id)).size).toBe(3);
  });

  it('subagents-asking: 14 subagents ask at once, the first for two things', async () => {
    const result = await runFake('claude', { scenario: 'subagents-asking', args: ['-p', '--settings', settings(), 'clean up'] });
    expect(result.code).toBe(0);
    const asked = recorder.events.filter((event) => event.hook_event_name === 'PermissionRequest');
    expect(asked).toHaveLength(15);
    expect(new Set(asked.map((event) => event.agent_id)).size).toBe(14);
  });

  it('subagent-permission: two subagents ask permission at once, each with its own agent_id, and each decision settles its own', async () => {
    await recorder.close();
    // Hold every PermissionRequest until both are in, so they are provably in flight together.
    const held: (() => void)[] = [];
    recorder = await startHookRecorder((event) => {
      if (event.hook_event_name !== 'PermissionRequest') return undefined;
      return new Promise((resolve) => {
        const behavior = (event.tool_input as { command: string }).command === 'rm -rf dist' ? 'allow' : 'deny';
        held.push(() => resolve({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior } } }));
        if (held.length === 2) for (const release of held) release();
      });
    });

    const result = await runFake('claude', { scenario: 'subagent-permission', args: ['-p', '--settings', settings(), 'clean up'] });

    expect(result.code).toBe(0);
    // The two subagents run at once, so their requests may arrive in either order.
    const commandOf = (event: Record<string, unknown>) => (event.tool_input as { command: string }).command;
    const requests = recorder.events.filter((event) => event.hook_event_name === 'PermissionRequest');
    expect(requests.map(commandOf).sort()).toEqual(['rm -rf build', 'rm -rf dist']);
    for (const request of requests) expect(request).toMatchObject({ agent_id: expect.any(String), agent_type: 'general-purpose' });
    expect(requests[0]!.agent_id).not.toBe(requests[1]!.agent_id);
    const dist = requests.find((event) => commandOf(event) === 'rm -rf dist')!;
    const ran = recorder.events.filter((event) => event.hook_event_name === 'PostToolUse' && event.tool_name === 'Bash');
    expect(ran).toEqual([expect.objectContaining({ agent_id: dist.agent_id, tool_input: expect.objectContaining({ command: 'rm -rf dist' }) })]);
    expect(result.stdout).toContain('Removed dist.');
    expect(result.stdout).toContain('Left build alone.');
    const names = recorder.events.map((event) => event.hook_event_name);
    expect(names.filter((name) => name === 'SubagentStop')).toHaveLength(2);
  });

  it('subagent-ask: a scout works while one cleaner asks permission for one fixed command', async () => {
    await answerPermission({ behavior: 'allow' });

    const result = await runFake('claude', { scenario: 'subagent-ask', args: ['-p', '--settings', settings(), 'clean up'] });

    expect(result.code).toBe(0);
    const requests = recorder.events.filter((event) => event.hook_event_name === 'PermissionRequest');
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ agent_type: 'general-purpose', tool_input: { command: 'rm -rf build' } });
    const starts = recorder.events.filter((event) => event.hook_event_name === 'SubagentStart');
    expect(starts.map((event) => event.agent_type).sort()).toEqual(['Explore', 'general-purpose']);
    expect(result.stdout).toContain('Removed build.');
  });

  it('review: a review prompt ends on a review doc, changes requested in round 1 and approved after', async () => {
    const first = await runFake('claude', { scenario: 'review', args: ['-p', '--settings', settings(), 'You are the reviewer for round 1 of the work'] });
    const later = await runFake('claude', { scenario: 'review', args: ['-p', '--settings', settings(), 'You are the reviewer for round 2 of the work'] });
    const other = await runFake('claude', { scenario: 'review', args: ['-p', '--settings', settings(), 'fix the tests'] });

    expect([first.code, later.code, other.code]).toEqual([0, 0, 0]);
    const finals = recorder.events.filter((event) => event.hook_event_name === 'Stop').map((event) => event.last_assistant_message);
    expect(finals[0]).toMatch(/^# .+\n\nVerdict: Changes requested\n/);
    expect(finals[0]).toContain('## Blocker\n- **');
    expect(finals[1]).toMatch(/Verdict: Approve/);
    expect(finals[1]).toContain('~~');
    expect(finals[2]).toBe('All tests pass.');
  });

  it('with fullscreen, draws in the alternate screen and, hung up on, leaves it for how to resume, exiting 129', async () => {
    const { child, done } = startFake('claude', { scenario: 'waiting', args: ['--session-id', 'aaaa-1111', 'pick one'], env: { FAKE_HARNESS_FULLSCREEN: '1' } });
    await untilStdout(child, 'Postgres or SQLite?');

    child.kill('SIGHUP');
    const result = await done;

    expect(result.code).toBe(129);
    expect(result.stdout.startsWith('\x1b[?1049h')).toBe(true);
    const after = result.stdout.slice(result.stdout.indexOf('Postgres or SQLite?'));
    const left = after.indexOf('\x1b[?1049l');
    expect(left).toBeGreaterThan(0);
    expect(after.slice(left)).toMatch(/Resume this session with:[\s\S]*claude --resume aaaa-1111/);
  });

  it('crash: exits non-zero mid-turn without Stop or SessionEnd', async () => {
    const result = await runFake('claude', { scenario: 'crash', args: ['-p', '--settings', settings(), 'do it'] });

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('simulated crash');
    expect(recorder.events.map((event) => event.hook_event_name)).toEqual(['SessionStart', 'UserPromptSubmit']);
  });

  it('rate-limit: fires StopFailure with error rate_limit', async () => {
    await runFake('claude', { scenario: 'rate-limit', args: ['-p', '--settings', settings(), 'do it'] });

    expect(recorder.events.find((event) => event.hook_event_name === 'StopFailure')).toMatchObject({
      error: 'rate_limit',
      error_details: '429 Too Many Requests',
      last_assistant_message: expect.stringContaining('API Error'),
    });
    expect(recorder.events.map((event) => event.hook_event_name)).not.toContain('Stop');
  });

  it('rate-limit: draws its rate-limit menu before StopFailure reaches its hooks, as the screen is up by the time a hook is read', async () => {
    // A StopFailure hook slower than the wait below: the menu must not wait for it.
    const hooks = { hooks: { StopFailure: [{ hooks: [{ type: 'command', command: 'sleep 10' }] }] } };
    const { child, done } = startFake('claude', { scenario: 'rate-limit', args: ['--settings', JSON.stringify(hooks), 'do it'], env: { FAKE_HARNESS_RATE_LIMIT_SCREEN: 'menu' } });

    await untilStdout(child, RATE_LIMIT_MENU_TITLE, 5_000);
    child.kill();
    await done;
  });

  it("replays a recorded start-up screen at the pace its .json gives, before anything of its own", async () => {
    const dir = tempDir('startup-screen-');
    writeFileSync(join(dir, 'screen.bin'), 'loading|ready');
    writeFileSync(join(dir, 'screen.json'), JSON.stringify({ chunks: [[0, 8], [600, 13]] }));
    const { child, done } = startFake('claude', { scenario: 'output', args: ['do it'], env: { FAKE_HARNESS_STARTUP_SCREEN: join(dir, 'screen.bin') } });
    const at = (text: string) => untilStdout(child, text).then(() => Date.now());
    const [loading, ready] = await Promise.all([at('loading|'), at('ready')]);
    child.kill();
    await done;
    expect(ready - loading).toBeGreaterThanOrEqual(500);
  });

  it('runs command hooks with the event JSON on stdin', async () => {
    const log = `${tempDir('hook-log-')}/events.jsonl`;
    const hooks = { hooks: { Stop: [{ hooks: [{ type: 'command', command: `{ cat; echo; } >> '${log}'` }] }] } };

    await runFake('claude', { scenario: 'output', args: ['-p', '--settings', JSON.stringify(hooks), 'fix the tests'] });

    expect(readJsonl(log)).toEqual([expect.objectContaining({ hook_event_name: 'Stop', last_assistant_message: 'All tests pass.' })]);
  });

  it('reads --settings from a file path and honours matchers', async () => {
    const dir = tempDir('settings-');
    const hooks = { hooks: { PreToolUse: [{ matcher: 'Edit|Write', hooks: [{ type: 'http', url: recorder.url }] }, { matcher: 'Bash', hooks: [{ type: 'http', url: recorder.url }] }] } };
    writeFileSync(`${dir}/settings.json`, JSON.stringify(hooks));

    await runFake('claude', { scenario: 'output', args: ['-p', '--settings', `${dir}/settings.json`, 'fix the tests'] });

    expect(recorder.events).toHaveLength(1);
    expect(recorder.events[0]).toMatchObject({ hook_event_name: 'PreToolUse', tool_name: 'Bash' });
  });

  it('interpolates only allowedEnvVars into http hook headers', async () => {
    const withHeaders = claudeHookSettings(recorder.url, {
      headers: { Authorization: 'Bearer $AGENT_BOARD_TOKEN', 'X-Leak': '${SECRET}' },
      allowedEnvVars: ['AGENT_BOARD_TOKEN'],
    });

    await runFake('claude', {
      scenario: 'output',
      args: ['-p', '--settings', JSON.stringify(withHeaders), 'fix the tests'],
      env: { AGENT_BOARD_TOKEN: 'tok-123', SECRET: 'nope' },
    });

    // The last hook is an http one (SessionStart, the first, is a command hook).
    expect(recorder.headers.at(-1)).toMatchObject({ authorization: 'Bearer tok-123', 'x-leak': '' });
  });

  it('runs no http hook for SessionStart, as Claude runs only command ones for it', async () => {
    const allHttp = { hooks: { SessionStart: [{ hooks: [{ type: 'http', url: recorder.url }] }], Stop: [{ hooks: [{ type: 'http', url: recorder.url }] }] } };

    await runFake('claude', { scenario: 'output', args: ['-p', '--settings', JSON.stringify(allHttp), 'fix the tests'] });

    expect(recorder.events.map((event) => event.hook_event_name)).toEqual(['Stop']);
  });

  it('also loads hooks from ~/.claude/settings.json (how external sessions are seen)', async () => {
    const home = tempDir('fake-home-');
    mkdirSync(`${home}/.claude`);
    writeFileSync(`${home}/.claude/settings.json`, JSON.stringify(claudeHookSettings(recorder.url)));

    await runFake('claude', { scenario: 'output', home, args: ['-p', 'fix the tests'] });

    expect(recorder.events.map((event) => event.hook_event_name)).toContain('Stop');
  });

  it('replays the conversation it resumes, then waits at the prompt rather than replaying the scenario', async () => {
    const home = tempDir('fake-home-');
    const cwd = tempDir('fake-cwd-');
    await runFake('claude', { scenario: 'waiting', home, cwd, args: ['-p', '--session-id', 'abc', 'pick a database'] });

    const resumed = await runFake('claude', { scenario: 'waiting', home, cwd, args: ['--settings', settings(), '--resume', 'abc'], input: ['and the docs'] });

    expect(resumed.stdout.indexOf('> pick a database')).toBeLessThan(resumed.stdout.indexOf('Which database should I use, Postgres or SQLite?'));
    expect(resumed.stdout).toContain('Done: and the docs.');
    expect(recorder.events.map((event) => event.hook_event_name)).toEqual(['SessionStart', 'Notification', 'UserPromptSubmit', 'Stop', 'Notification', 'SessionEnd']);
    expect(recorder.events[0]).toMatchObject({ source: 'resume', session_id: 'abc' });
  });

  it('takes the first prompt from stdin when none is given on the command line', async () => {
    await runFake('claude', { scenario: 'output', args: ['--settings', settings()], input: ['typed prompt'] });

    expect(recorder.events[1]).toMatchObject({ hook_event_name: 'UserPromptSubmit', prompt: 'typed prompt' });
  });

  it('rejects an unknown scenario', async () => {
    const result = await runFake('claude', { scenario: 'nope' as never, args: ['go'] });

    expect(result.code).toBe(2);
    expect(result.stderr).toContain('unknown FAKE_HARNESS_SCENARIO');
  });

  it('interactive: stays alive at the prompt after Stop, runs each new stdin line as a turn, and exits on EOF', async () => {
    const { child, done } = startFake('claude', { scenario: 'output', args: ['--settings', settings(), 'fix the tests'] });

    await untilEvents(recorder, 'Stop');
    await sleep(300);
    expect(child.exitCode).toBeNull();

    child.stdin.write('and the docs\n');
    await untilEvents(recorder, 'Stop', 2);
    expect(recorder.events.filter((event) => event.hook_event_name === 'UserPromptSubmit').at(-1)).toMatchObject({ prompt: 'and the docs' });
    expect(child.exitCode).toBeNull();

    child.stdin.end();
    const result = await done;
    expect(result.code).toBe(0);
    expect(recorder.events.at(-1)).toMatchObject({ hook_event_name: 'SessionEnd', reason: 'prompt_input_exit' });
  });

  it('sets its reasoning effort with /effort at its prompt, as the real TUI does, starting no turn and firing no hook', async () => {
    const { child, done } = startFake('claude', { scenario: 'output', args: ['--settings', settings(), '--effort', 'low', 'fix the tests'] });
    await untilEvents(recorder, 'Stop');

    child.stdin.write('/effort max\n');
    await untilStdout(child, 'Set effort level to max');
    await sleep(200);
    child.stdin.end();
    await done;

    expect(recorder.events.filter((event) => event.hook_event_name === 'UserPromptSubmit')).toHaveLength(1);
  });

  it('interactive with FAKE_HARNESS_REPEAT: replays the scenario for each new stdin line', async () => {
    await answerPermission({ behavior: 'allow' });
    const { child, done } = startFake('claude', {
      scenario: 'permission',
      args: ['--settings', settings(), 'clean up'],
      env: { FAKE_HARNESS_REPEAT: '1' },
    });

    await untilEvents(recorder, 'Stop');
    child.stdin.write('clean up again\n');
    await untilEvents(recorder, 'Stop', 2);

    const requests = recorder.events.filter((event) => event.hook_event_name === 'PermissionRequest');
    expect(requests).toHaveLength(2);
    expect(recorder.events.filter((event) => event.hook_event_name === 'UserPromptSubmit').at(-1)).toMatchObject({ prompt: 'clean up again' });
    child.stdin.end();
    expect((await done).code).toBe(0);
  });

  it('with FAKE_HARNESS_QUEUE_MID_TURN, a line typed mid-turn is taken at its next step as a queued command, not a turn', async () => {
    const { child, done } = startFake('claude', {
      scenario: 'output',
      args: ['--settings', settings(), 'fix the tests'],
      env: { FAKE_HARNESS_STEP_DELAY_MS: '100', FAKE_HARNESS_QUEUE_MID_TURN: '1' },
    });
    await untilEvents(recorder, 'UserPromptSubmit');
    child.stdin.write('also update the changelog\n');
    await untilEvents(recorder, 'Stop');
    child.stdin.end();
    expect((await done).code).toBe(0);

    expect(recorder.events.filter((event) => event.hook_event_name === 'UserPromptSubmit')).toHaveLength(1);
    const entries = readJsonl(recorder.events[0]!.transcript_path as string);
    const kinds = entries.map((entry) => (entry.type === 'attachment' ? (entry.attachment as { type: string }).type : entry.type));
    // After the tool's result, before what it said next.
    expect(kinds).toEqual(['user', 'assistant', 'assistant', 'user', 'queued_command', 'assistant']);
    expect(entries[4]).toMatchObject({ attachment: { prompt: 'also update the changelog', commandMode: 'prompt', origin: { kind: 'human' } }, version: expect.any(String) });
  });

  it('with FAKE_HARNESS_JOIN_QUEUED_MS, takes the lines typed in a turn, and as it ends, as one prompt after its Stop', async () => {
    const { child, done } = startFake('claude', {
      scenario: 'output',
      args: ['--settings', settings(), 'fix the tests'],
      env: { FAKE_HARNESS_STEP_DELAY_MS: '100', FAKE_HARNESS_JOIN_QUEUED_MS: '300' },
    });
    await untilEvents(recorder, 'UserPromptSubmit');
    child.stdin.write('also update the changelog\n');
    await untilEvents(recorder, 'Stop');
    // Typed just after its Stop, while it is still busy: it joins the line queued in the turn.
    child.stdin.write('and the readme\n');
    await untilEvents(recorder, 'UserPromptSubmit', 2);
    child.stdin.end();
    expect((await done).code).toBe(0);

    const prompts = recorder.events.filter((event) => event.hook_event_name === 'UserPromptSubmit').map((event) => event.prompt);
    expect(prompts).toEqual(['fix the tests', 'also update the changelog\nand the readme']);
  });

  it('SIGINT (Ctrl-C) interrupts the turn with no Stop, then takes the next prompt', async () => {
    const { child, done } = startFake('claude', {
      scenario: 'output',
      args: ['--settings', settings(), 'fix the tests'],
      env: { FAKE_HARNESS_STEP_DELAY_MS: '100' },
    });

    await untilEvents(recorder, 'UserPromptSubmit');
    child.kill('SIGINT');
    await untilStdout(child, 'Interrupted');
    expect(child.exitCode).toBeNull();

    child.stdin.write('try again\n');
    await untilEvents(recorder, 'Stop');
    child.stdin.end();
    const result = await done;

    expect(result.code).toBe(0);
    expect(result.stdout).not.toContain('All tests pass.');
    expect(recorder.events.map((event) => event.hook_event_name)).not.toContain('Interrupt');
    const stops = recorder.events.filter((event) => event.hook_event_name === 'Stop');
    expect(stops).toHaveLength(1);
    expect(stops[0]).toMatchObject({ last_assistant_message: 'Done: try again.' });
  });

  it('busy: a prompt to keep busy streams a turn that never ends, redrawing its spinner and running a tool call a second with its hooks, until Ctrl-C; any other prompt is answered and left at the prompt', async () => {
    const { child, done } = startFake('claude', {
      scenario: 'busy',
      args: ['--settings', settings(), 'Keep busy: refactor the store'],
      env: { FAKE_HARNESS_STEP_DELAY_MS: '20' },
    });

    await untilEvents(recorder, 'PostToolUse', 2);
    expect(recorder.events.map((event) => event.hook_event_name)).not.toContain('Stop');
    child.kill('SIGINT');
    await untilStdout(child, 'Interrupted');

    child.stdin.write('how is it going\n');
    await untilEvents(recorder, 'Stop');
    child.stdin.end();
    const result = await done;

    expect(result.code).toBe(0);
    expect(result.stdout.split('\r\x1b[2K✻ Working').length - 1).toBeGreaterThan(5);
    const stops = recorder.events.filter((event) => event.hook_event_name === 'Stop');
    expect(stops).toEqual([expect.objectContaining({ last_assistant_message: 'Done: how is it going.' })]);

    const other = await runFake('claude', { scenario: 'busy', args: ['look around'] });
    expect(other.code).toBe(0);
    expect(other.stdout).toContain('Ready.');
    expect(other.stdout).not.toContain('Working');
  });

  it('busy: with FAKE_HARNESS_BACKLOG_LINES, prints that many lines of an earlier conversation before its answer', async () => {
    const result = await runFake('claude', { scenario: 'busy', args: ['look around'], env: { FAKE_HARNESS_BACKLOG_LINES: '50' } });

    expect(result.code).toBe(0);
    const lines = result.stdout.split('\n');
    const backlog = lines.filter((line) => line.includes('Read src/session/store-'));
    expect(backlog).toHaveLength(50);
    expect(lines.indexOf(backlog.at(-1)!)).toBeLessThan(lines.findIndex((line) => line.includes('Ready.')));
  });

  it('SIGINT interrupts a turn waiting on a y/n permission answer', async () => {
    const { child, done } = startFake('claude', { scenario: 'permission', args: ['--settings', settings(), 'clean up'] });

    await untilEvents(recorder, 'Notification');
    child.kill('SIGINT');
    await untilStdout(child, 'Interrupted');
    child.stdin.end();
    const result = await done;

    expect(result.code).toBe(0);
    expect(result.stdout).not.toContain('Okay, I left dist alone.');
  });

  it('SIGINT at the prompt only warns; a second one soon after exits', async () => {
    const { child, done } = startFake('claude', { scenario: 'output', args: ['--settings', settings(), 'fix the tests'] });

    await untilEvents(recorder, 'Stop');
    child.kill('SIGINT');
    await untilStdout(child, 'Press Ctrl-C again to exit');
    expect(child.exitCode).toBeNull();
    child.kill('SIGINT');
    const result = await done;

    expect(result.code).toBe(0);
    expect(recorder.events.at(-1)).toMatchObject({ hook_event_name: 'SessionEnd', reason: 'prompt_input_exit' });
  });

  it('print mode (-p) exits after one turn even with stdin open', async () => {
    const { done } = startFake('claude', { scenario: 'output', args: ['-p', '--settings', settings(), 'fix the tests'] });

    const result = await done;

    expect(result.code).toBe(0);
    expect(recorder.events.at(-1)).toMatchObject({ hook_event_name: 'SessionEnd', reason: 'other' });
  });

  it('fires idle_prompt only once the session has sat idle for FAKE_HARNESS_IDLE_NOTIFY_MS', async () => {
    const { child, done } = startFake('claude', {
      scenario: 'output',
      args: ['--settings', settings(), 'fix the tests'],
      env: { FAKE_HARNESS_IDLE_NOTIFY_MS: '400' },
    });

    await untilEvents(recorder, 'Stop');
    await sleep(100);
    expect(recorder.events.map((event) => event.hook_event_name)).not.toContain('Notification');
    const [idle] = await untilEvents(recorder, 'Notification');
    expect(idle).toMatchObject({ notification_type: 'idle_prompt' });

    child.stdin.end();
    await done;
  });

  it('compacts once while idle at the prompt with FAKE_HARNESS_IDLE_COMPACT_MS: PreCompact, then a compact SessionStart, and no Stop', async () => {
    const hooks = claudeHookSettings(recorder.url).hooks;
    hooks.PreCompact = [{ hooks: [{ type: 'http', url: recorder.url, timeout: 10 }] }];
    const { child, done } = startFake('claude', {
      scenario: 'output',
      args: ['--settings', JSON.stringify({ hooks }), 'fix the tests'],
      env: { FAKE_HARNESS_IDLE_NOTIFY_MS: '0', FAKE_HARNESS_IDLE_COMPACT_MS: '200' },
    });

    await untilEvents(recorder, 'SessionStart', 2);
    await sleep(300);
    const afterStop = recorder.events.slice(recorder.events.findIndex((event) => event.hook_event_name === 'Stop') + 1);
    expect(afterStop.map((event) => [event.hook_event_name, event.trigger ?? event.source ?? event.notification_type])).toEqual([
      ['Notification', 'idle_prompt'],
      ['PreCompact', 'auto'],
      ['SessionStart', 'compact'],
    ]);

    child.stdin.end();
    await done;
  });

  it('says another session needs input while idle with FAKE_HARNESS_IDLE_NEEDS_INPUT_MS, its idle prompt after', async () => {
    const { child, done } = startFake('claude', {
      scenario: 'output',
      args: ['--settings', settings(), 'fix the tests'],
      env: { FAKE_HARNESS_IDLE_NOTIFY_MS: '300', FAKE_HARNESS_IDLE_NEEDS_INPUT_MS: '100' },
    });

    await untilEvents(recorder, 'Notification', 2);
    const afterStop = recorder.events.slice(recorder.events.findIndex((event) => event.hook_event_name === 'Stop') + 1);
    expect(afterStop.map((event) => [event.notification_type, event.message])).toEqual([
      ['agent_needs_input', 'Docs pass needs your input: which branch?'],
      ['idle_prompt', 'Claude is waiting for your input'],
    ]);

    child.stdin.end();
    await done;
  });

  it('fires no Stop for the first turns with FAKE_HARNESS_LOSE_STOP_HOOKS, as a hook lost on a loaded machine', async () => {
    const result = await runFake('claude', {
      scenario: 'waiting',
      args: ['--settings', settings(), 'set up storage'],
      input: ['SQLite'],
      env: { FAKE_HARNESS_LOSE_STOP_HOOKS: '1' },
    });

    expect(result.code).toBe(0);
    expect(recorder.events.filter((event) => event.hook_event_name === 'Stop').map((event) => event.last_assistant_message)).toEqual([
      expect.stringContaining('SQLite'),
    ]);
  });

  it('draws its prompt box each time it sits at its prompt with FAKE_HARNESS_PROMPT_BOX', async () => {
    const result = await runFake('claude', { scenario: 'output', args: ['fix the tests'], env: { FAKE_HARNESS_PROMPT_BOX: '1' } });

    expect(result.stdout).toMatch(/All tests pass\.[\s\S]*─+\n❯ \n─+/);
  });

  it("draws its prompt box under its turn's spinner line with FAKE_HARNESS_PROMPT_BOX=spinner", async () => {
    const result = await runFake('claude', { scenario: 'output', args: ['fix the tests'], env: { FAKE_HARNESS_PROMPT_BOX: 'spinner' } });

    expect(result.stdout).toContain(`All tests pass.\n${SPINNER_LINE}\n\n─`);
  });

  it('holds its first tool call for good with FAKE_HARNESS_HANG_TOOL, its call in the transcript with no result', async () => {
    const { child, done } = startFake('claude', {
      scenario: 'output',
      args: ['--settings', settings(), 'fix the tests'],
      env: { FAKE_HARNESS_HANG_TOOL: '1', FAKE_HARNESS_PROMPT_BOX: '1' },
    });

    const [pre] = await untilEvents(recorder, 'PreToolUse');
    await sleep(300);
    expect(recorder.events.map((event) => event.hook_event_name)).not.toContain('PostToolUse');
    const entries = readJsonl(pre!.transcript_path as string);
    expect(entries.at(-1)).toMatchObject({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash' }] } });

    child.kill('SIGKILL');
    expect((await done).stdout).toMatch(/● Bash\(.*\)\n─+\n❯ \n─+/);
  });

  it('kills a command hook that outlives its timeout, children included', async () => {
    const hooks = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'true; sleep 8', timeout: 1 }] }] } };
    const started = Date.now();

    const result = await runFake('claude', { scenario: 'output', args: ['-p', '--settings', JSON.stringify(hooks), 'go'] });

    expect(result.code).toBe(0);
    expect(Date.now() - started).toBeLessThan(4000);
  });

  it.each([
    ['malformed --settings JSON', ['--settings', '{bad']],
    ['a missing --settings file', ['--settings', '/nope/settings.json']],
    ['an unknown option', ['--no-such-flag']],
  ])('exits 2 with a clear message on %s', async (_, args) => {
    const result = await runFake('claude', { scenario: 'output', args: [...args, 'go'] });

    expect(result.code).toBe(2);
    expect(result.stderr).toMatch(/^claude: /);
    expect(result.stderr).not.toContain('    at ');
  });

  it('does not swallow the values of valued flags into the prompt', async () => {
    await runFake('claude', { scenario: 'output', args: ['-p', '--settings', settings(), '--fallback-model', 'sonnet', '--max-turns', '3', 'do it'] });

    expect(recorder.events[1]).toMatchObject({ prompt: 'do it' });
  });

  it('prints a version for --version', async () => {
    const result = await runFake('claude', { scenario: 'output', args: ['--version'] });

    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/^\d+\.\d+\.\d+ \(Claude Code\)/);
  });

  it('says it is signed in for auth status, and signed out with FAKE_HARNESS_LOGGED_OUT', async () => {
    const signedIn = await runFake('claude', { scenario: 'output', args: ['auth', 'status'] });
    expect(signedIn.code).toBe(0);
    expect(JSON.parse(signedIn.stdout)).toMatchObject({ loggedIn: true });

    const signedOut = await runFake('claude', { scenario: 'output', args: ['auth', 'status', '--json'], env: { FAKE_HARNESS_LOGGED_OUT: '1' } });
    expect(signedOut.code).toBe(1);
    expect(JSON.parse(signedOut.stdout)).toMatchObject({ loggedIn: false });
  });

  it('waits for a slow delayed idle_prompt hook before ending the session', async () => {
    const dir = tempDir('hook-log-');
    const log = `${dir}/order.log`;
    const started = `${dir}/notifying`;
    const hooks = {
      hooks: {
        Notification: [{ hooks: [{ type: 'command', command: `touch '${started}'; sleep 1; echo notified >> '${log}'` }] }],
        SessionEnd: [{ hooks: [{ type: 'command', command: `echo end >> '${log}'` }] }],
      },
    };
    const { child, done } = startFake('claude', {
      scenario: 'output',
      args: ['--settings', JSON.stringify(hooks), 'go'],
      env: { FAKE_HARNESS_IDLE_NOTIFY_MS: '300' },
    });

    // Close stdin once the notification hook is under way, however long the turn took to get there.
    for (let waited = 0; !existsSync(started); waited += 20) {
      if (waited > 5000) throw new Error('the idle_prompt hook never started');
      await sleep(20);
    }
    child.stdin.end();
    await done;

    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual(['notified', 'end']);
  });

  it('orchestrate: leaves the command a "Background: <command>" prompt names running in the background, and ends its turn at once', async () => {
    const result = await runFake('claude', { scenario: 'orchestrate', args: ['-p', '--settings', settings(), 'Background: sleep 30'] });

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('The command is running in the background.');
    const names = recorder.events.map((event) => event.hook_event_name);
    expect(names.slice(names.indexOf('UserPromptSubmit'), names.indexOf('Stop') + 1)).toEqual(['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop']);
    const pre = recorder.events.find((event) => event.hook_event_name === 'PreToolUse')!;
    expect(pre).toMatchObject({ tool_name: 'Bash', tool_input: { command: 'sleep 30', run_in_background: true } });
  });

  /** The conversation's entries, and the background command's call and task in it. */
  const backgroundCall = () => {
    const entries = readJsonl(recorder.events[0]!.transcript_path as string);
    const { tool_use_id: call, tool_response: response } = recorder.events.find((event) => event.hook_event_name === 'PostToolUse')!;
    return { entries, call: call as string, taskId: (response as { backgroundTaskId: string }).backgroundTaskId };
  };

  it.each([
    ['true', 'completed', 'completed (exit code 0)'],
    ['exit 3', 'failed', 'failed with exit code 3'],
  ])("background: `%s` reports back as Claude's own prompt, %s, which starts the turn after", async (command, status, how) => {
    const result = await runFake('claude', { scenario: 'background', args: ['-p', '--settings', settings(), command] });

    expect(result.code).toBe(0);
    const { entries, call, taskId } = backgroundCall();
    const notice = entries.at(-2)!;
    expect(notice).toMatchObject({ type: 'user', origin: { kind: 'task-notification' } });
    const text = (notice.message as { content: string }).content;
    expect(text.startsWith(`<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>${call}</tool-use-id>\n`)).toBe(true);
    expect(text).toContain(`<status>${status}</status>\n<summary>Background command "${command}" ${how}</summary>`);
    expect(entries.at(-1)).toMatchObject({ type: 'assistant', message: { content: [{ type: 'text', text: 'The command finished.' }] } });
  });

  it('background: the turn that takes up the report names a prompt of its own, with no UserPromptSubmit', async () => {
    await runFake('claude', { scenario: 'background', args: ['-p', '--settings', settings(), 'true'] });

    const promptsOf = (name: string) => recorder.events.filter((event) => event.hook_event_name === name).map((event) => event.prompt_id);
    const [first, ...others] = promptsOf('UserPromptSubmit');
    expect(others).toEqual([]);
    expect(promptsOf('Stop')).toEqual([first, expect.any(String)]);
    expect(promptsOf('Stop')[1]).not.toBe(first);
  });

  it("background: the command's output goes to a file the call's result and the report name, as Claude Code 2.1.334 does", async () => {
    await runFake('claude', { scenario: 'background', args: ['-p', '--settings', settings(), 'echo out; echo err >&2'] });

    const { entries, call, taskId } = backgroundCall();
    const result = entries.find((entry) => (entry.toolUseResult as { backgroundTaskId?: string } | undefined)?.backgroundTaskId === taskId)!;
    const { backgroundOutputPath: path } = result.toolUseResult as { backgroundOutputPath: string };
    expect(path.endsWith(`/${recorder.events[0]!.session_id as string}/tasks/${taskId}.output`)).toBe(true);
    expect(readFileSync(path, 'utf8')).toBe('out\nerr\n');
    expect(result).toMatchObject({
      message: { content: [{ tool_use_id: call, content: `Command running in background with ID: ${taskId}. Output is being written to: ${path}. You will be notified when it completes.` }] },
    });
    expect((entries.at(-2)!.message as { content: string }).content).toContain(`<output-file>${path}</output-file>`);
  });

  it('workflow: leaves the folder of its run beside the conversation, and queues the notice of its end before the turn that takes it up', async () => {
    const cwd = tempDir('workflow');
    writeFileSync(join(cwd, 'failed'), '');
    const result = await runFake('claude', { scenario: 'workflow', cwd, args: ['-p', '--settings', settings(), 'go'], env: { FAKE_HARNESS_IDLE_NOTIFY_MS: '100' } });

    expect(result.code).toBe(0);
    const { tool_use_id: call, tool_response: response } = recorder.events.find((event) => event.hook_event_name === 'PostToolUse')!;
    const { runId, taskId } = response as { runId: string; taskId: string };
    const path = recorder.events[0]!.transcript_path as string;
    const folder = join(path.replace(/\.jsonl$/, ''), 'subagents', 'workflows', runId);
    expect(readJsonl(join(folder, 'journal.jsonl')).map((line) => line.type)).toEqual(['launched', 'started', 'started', 'result']);
    const entries = readJsonl(path);
    const queued = entries.findIndex((entry) => entry.type === 'queue-operation');
    expect(entries[queued]).toMatchObject({ operation: 'enqueue', content: expect.stringContaining(`<task-id>${taskId}</task-id>\n<tool-use-id>${call as string}</tool-use-id>`) });
    expect(entries[queued]!.content).toContain('<status>failed</status>');
    expect(entries[queued + 1]).toMatchObject({ type: 'user', message: { content: entries[queued]!.content } });
  });

  it('orchestrate: takes the report of a "Background, then work on: <command>" prompt in the same turn, after a call', async () => {
    const result = await runFake('claude', { scenario: 'orchestrate', args: ['-p', '--settings', settings(), 'Background, then work on: exit 1'] });

    expect(result.code).toBe(0);
    expect(recorder.events.filter((event) => event.hook_event_name === 'Stop')).toHaveLength(1);
    const { entries, call } = backgroundCall();
    expect(entries.slice(-3).map((entry) => entry.type)).toEqual(['user', 'attachment', 'assistant']);
    expect(entries.at(-2)).toMatchObject({ attachment: { type: 'queued_command', commandMode: 'task-notification' } });
    const { prompt } = entries.at(-2)!.attachment as { prompt: string };
    expect(prompt).toContain(`<tool-use-id>${call}</tool-use-id>`);
    expect(prompt).toContain('<status>failed</status>');
  });
});

describe('claude MCP servers', () => {
  it('runs the board scenario’s `agent-board` commands on the test’s own stub, never the installed app’s, which waits for a daemon', async () => {
    const result = await runFake('claude', { scenario: 'board', args: ['Map the board'] });

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('agent-board stub: identify');
    expect(result.stdout).toContain('agent-board stub: status set --progress 20 -- Map the board');
  });

  it('starts a --mcp-config server with its own env plus the server’s, and calls its tools', async () => {
    const server = join(import.meta.dirname, 'fixtures', 'mcp', 'echo-server.mjs');
    const config = { mcpServers: { 'agent-board': { type: 'stdio', command: process.execPath, args: [server], env: { SECRET: 'set-by-config' } } } };
    const result = await runFake('claude', {
      scenario: 'board',
      args: ['--mcp-config', JSON.stringify(config), 'Map the board'],
      env: { BOARD_VISIBLE: 'yes' },
    });

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('The board says: You are on the echo board.');
    expect(result.stdout).toContain('whoami {} env:yes|set-by-config');
    expect(result.stdout).toContain('set_status {"summary":"Map the board","progress":10} env:yes|set-by-config');
  });

  it('posts to an http --mcp-config server, its headers filled in from its own env, and starts nothing', async () => {
    const server = await startEchoHttpServer();
    onTestFinished(server.close);
    const config = { mcpServers: { 'agent-board': { type: 'http', url: server.url, headers: { Authorization: 'Bearer ${BOARD_SECRET}' } } } };
    const result = await runFake('claude', {
      scenario: 'board',
      args: ['--mcp-config', JSON.stringify(config), 'Map the board'],
      env: { BOARD_SECRET: 'from-env' },
    });

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('The board says: You are on the echo board.');
    expect(result.stdout).toContain('whoami {} auth:Bearer from-env');
    expect(result.stdout).toContain('set_status {"summary":"Map the board","progress":10} auth:Bearer from-env');
  });
});

describe('orchestrate: the answer to an ask to remove', () => {
  it('says the answer typed at its prompt back, as it was told, and writes no handover', async () => {
    const repo = tempDir('fake-told-repo-');
    const told = 'The answer to your ask to remove old-a: The user allowed it. Removed old-a, with their worktrees and branches.';
    const result = await runFake('claude', { scenario: 'orchestrate', cwd: repo, args: [told] });

    expect(result.code).toBe(0);
    expect(result.stdout).toContain(told);
    expect(result.stdout).not.toContain('Handover written.');
    expect(existsSync(join(repo, '.agent-board'))).toBe(false);
  });
});

describe('orchestrate: a maker that commits', () => {
  it('writes and commits the file a "Commit <path>: <text>" line names, then hands over', async () => {
    const repo = tempDir('fake-commit-repo-');
    const run = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { env: scrubGitEnv({ ...process.env }), encoding: 'utf8' }).trim();
    run('init', '--quiet');
    const result = await runFake('claude', { scenario: 'orchestrate', cwd: repo, args: ["Build the api half\n\nCommit src/api.ts: export const api = 'it';"] });

    expect(result.code).toBe(0);
    expect(run('log', '--format=%s')).toBe('Write src/api.ts');
    expect(run('show', 'HEAD:src/api.ts')).toBe("export const api = 'it';");
    // The handover is written, not committed: only the named file is.
    expect(run('status', '--porcelain')).toBe('?? .agent-board/');
  });
});
