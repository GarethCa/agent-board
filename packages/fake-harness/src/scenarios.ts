import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { demoScripts } from './demo-scenarios.ts';
import { selectionOf } from './selection.ts';
import { COMPUTER_USE_SKILL, PLAN_TOOL, type FakeSession } from './session.ts';

/** The scripted runs every fake harness can replay. Pick one with FAKE_HARNESS_SCENARIO. */
export const SCENARIOS = ['output', 'waiting', 'permission', 'two-permissions', 'long-permission', 'edit-permission', 'patch-permission', 'patch-beside-subagent', 'subagent', 'subagent-permission', 'subagent-ask', 'subagents-asking', 'subagents-working', 'review', 'board', 'ask-plan', 'orchestrate', 'crash', 'rate-limit', 'markdown', 'emoji-link', 'ask-selection', 'ask-questions', 'plan-mode', 'computer-use', 'background', 'workflow', 'busy', 'demo-plan', 'demo-implement', 'demo-review', 'demo-codex', 'demo-migration', 'demo-ask', 'demo-work'] as const;
export type FakeScenario = (typeof SCENARIOS)[number];

export function isScenario(name: string): name is FakeScenario {
  return (SCENARIOS as readonly string[]).includes(name);
}

type Script = (session: FakeSession, prompt: string) => Promise<void>;

/** The sender mark that heads a message the board typed for an agent or a clock (`⟨clock from … · item:…⟩ `). */
const SENDER_MARK = /^⟨[^⟨⟩\n]+⟩ ?/;

/** Each session's hand-over file, as a prompt of it named it. */
const handoverFiles = new WeakMap<object, string>();
/** `text` single-quoted for the shell, a quote in it closed, escaped and opened again. */
const shellQuoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/** A shell command writing `text` to `path`, making its folder: printf's %b turns each \n back into a line break. */
const writeFileCommand = (path: string, text: string) =>
  `mkdir -p "$(dirname ${shellQuoted(path)})" && printf '%b' ${shellQuoted(text.replaceAll('\\', '\\\\').replaceAll('\n', '\\n'))} > ${shellQuoted(path)}`;

/** Where the `Plan:` and `Plan HTML:` scenarios write the plan they show. */
const PLAN_FILE = '.agent-board/plan.md';
const PLAN_HTML_FILE = '.agent-board/plan.html';

/** The `review` scenario's doc for round 1, in the format a reviewer's prompt asks for. */
const FIRST_REVIEW = [
  '# Review of the work so far',
  '',
  'Verdict: Changes requested',
  '',
  '## Blocker',
  '- **The worktree moves while the PTY still holds its cwd** `src/sessions/move.ts:88`: the next command fails.',
  '',
  '## Major',
  '- **The migration has no down step** `src/migrations/0009_zone_id.sql:1`',
  '',
  '## Minor',
  '- **The e2e waits with sleep(500)** `e2e/move-session.spec.ts:57`: use the fake clock.',
].join('\n');

/** The `review` scenario's doc for every later round: the blocker and major fixed, the minor left. */
const LATER_REVIEW = [
  '# Review of the fixes',
  '',
  'Verdict: Approve',
  '',
  '## Blocker',
  '- ~~**The worktree moves while the PTY still holds its cwd**~~ `src/sessions/move.ts:88`',
  '',
  '## Major',
  '- ~~**The migration has no down step**~~ `src/migrations/0009_zone_id.sql:1`',
  '',
  '## Minor',
  '- **The e2e waits with sleep(500)** `e2e/move-session.spec.ts:57`: use the fake clock.',
].join('\n');

/** Sends an `Explore` subagent to find where sessions are created, says what it found, and ends the turn. */
async function sendExplorer(session: FakeSession): Promise<void> {
  await session.say("I'll send an explorer to map the codebase.");
  await session.spawnSubagent('Explore', 'Find where sessions are created', 'Sessions are created in src/daemon/sessions.ts.');
  await session.say('The explorer found where sessions are created.');
  await session.stop();
}

/**
 * An HTML plan that tries everything a plan's page must not: reach `url` by fetch, an image, a form post and a
 * navigation, open a window and the print dialog, and find the app's API or Node. It writes what it could into its title, once past `print()`, and its heading
 * says it ran: `fetch:blocked image:blocked app:none node:none`. The navigation and `window.open` come last.
 */
function hostilePlan(url: string): string {
  const target = JSON.stringify(url);
  return `<!doctype html>
<html><head><title>untried</title></head>
<body>
<h1 id="plan">A plan in HTML</h1>
<form id="post" method="post" action=${target}><input name="x" value="1"></form>
<script>
const results = [];
const report = () => { document.title = results.join(' '); };
const tryFetch = fetch(${target}).then(() => 'fetch:reached', () => 'fetch:blocked');
const tryImage = new Promise((done) => { const img = new Image(); img.onload = () => done('image:reached'); img.onerror = () => done('image:blocked'); img.src = ${target} + 'pixel.png'; });
results.push('app:' + (typeof window.agentBoard === 'undefined' ? 'none' : 'reachable'));
results.push('node:' + (typeof require === 'undefined' && typeof process === 'undefined' ? 'none' : 'reachable'));
document.getElementById('plan').textContent = 'The script ran';
Promise.all([tryFetch, tryImage]).then((tried) => {
  results.unshift(...tried);
  // The OS print dialog would hold the script here, and could be opened again and again: the title says it got past.
  window.print();
  report();
  window.open(${target});
  document.getElementById('post').submit();
  setTimeout(() => { location.href = ${target}; }, 50);
});
</script>
</body></html>`;
}

const scripts: Record<FakeScenario, Script> = {
  /** Streams output, runs one tool, finishes the turn and exits. */
  async output(session, prompt) {
    await session.submit(prompt);
    await session.say("I'll run the test suite first.");
    await session.runTool(session.shellTool, { command: 'npm test', description: 'Run test suite' }, { stdout: '12 passed', stderr: '', interrupted: false });
    await session.say('All tests pass.');
    await session.stop();
  },

  /** Asks a question, sits waiting for input, then acts on the reply with one tool call. */
  async waiting(session, prompt) {
    await session.submit(prompt);
    await session.say('Which database should I use, Postgres or SQLite?');
    await session.stop();
    const reply = await session.waitForInput();
    if (reply === undefined) await session.end('prompt_input_exit');
    const choice = reply!.trim();
    await session.submit(reply!);
    await session.runTool(
      session.shellTool,
      { command: `echo ${JSON.stringify(choice)} > db.txt && echo saved`, description: 'Record the choice' },
      { stdout: 'saved', stderr: '', interrupted: false },
    );
    await session.say(`Going with ${choice}.`);
    await session.stop();
  },

  /** Needs permission for a shell command; allowed by a hook decision or a typed y/n. */
  async permission(session, prompt) {
    await session.submit(prompt);
    await session.say('I need to delete the build folder.');
    const ran = await session.runTool(
      session.shellTool,
      { command: 'rm -rf dist', description: 'Remove build output' },
      { stdout: '', stderr: '', interrupted: false },
      true,
    );
    await session.say(ran ? 'Removed dist.' : 'Okay, I left dist alone.');
    await session.stop();
  },

  /** A `Skill` call needs the user to let Claude use the computer, which Claude asks with no permission hook (`COMPUTER_USE_ASK`). */
  async 'computer-use'(session, prompt) {
    await session.submit(prompt);
    const ran = await session.runTool('Skill', { skill: COMPUTER_USE_SKILL }, { success: true, commandName: COMPUTER_USE_SKILL }, true);
    await session.say(ran ? 'Looked at the screen.' : 'Okay, I left the screen alone.');
    await session.stop();
  },

  /**
   * Asks the user which cache to use with Claude's question tool (Codex has none, so it only says so), and says what was
   * picked: `Going with <answer>.`, or `No answer came.` if the call ran with none.
   */
  async 'ask-questions'(session, prompt) {
    await session.submit(prompt);
    if (session.harness !== 'claude') {
      await session.say('I have no question tool here.');
      return session.stop();
    }
    await session.say('I have a question before I start.');
    const answers = await session.askQuestions([
      {
        question: 'Which cache should the build use?',
        header: 'Cache',
        options: [
          { label: 'Redis', description: 'Shared across machines' },
          { label: 'In memory', description: 'One per process' },
        ],
        multiSelect: false,
      },
    ]);
    if (answers === undefined) return session.end('prompt_input_exit');
    const picked = Object.values(answers)[0];
    await session.say(picked === undefined ? 'No answer came.' : `Going with ${picked}.`);
    await session.stop();
  },

  /**
   * Plans in plan mode and asks the user to approve its plan with Claude's `ExitPlanMode`, which needs permission and
   * suggests switching to auto mode. Its dialog, as Claude 2.1.325 draws it, offers `1. Yes, and use auto mode`,
   * `2. Yes, manually approve edits` and `3. Tell Claude what to change`, and takes a hook's allow only with the call's
   * input (`updatedInput`): a bare allow leaves the dialog open for a typed line. Approved out of plan mode (a hook's
   * allow with its input and a `setMode` update, or 1, 2 or y typed at its dialog): `Starting on the plan.` (after
   * `⎿ Accepting edits` when the allow switched to that). An allow with its input and no switch leaves it in plan mode,
   * where it can make no edits: `Still in plan mode, so I can make no edits.`. Denied, or anything else typed:
   * `Keeping on planning: <message>.` (Codex has no plan mode and only says so.)
   */
  async 'plan-mode'(session, prompt) {
    await session.submit(prompt);
    if (session.harness !== 'claude') {
      await session.say('I have no plan mode here.');
      return session.stop();
    }
    await session.say('I have a plan.');
    const plan = '# Add a cache\n\n1. Add a `cache.ts` client\n2. Wrap `getProduct()` with a 5 minute TTL\n3. Test a hit and a miss';
    session.enterPlanMode();
    const approved = await session.runTool(PLAN_TOOL, { plan }, { plan }, true);
    if (!approved) await session.say(`Keeping on planning: ${session.denyMessage ?? 'no reason given'}.`);
    // An approval that left it in plan mode can't start: plan mode makes no edits.
    else await session.say(session.permissionMode === 'plan' ? 'Still in plan mode, so I can make no edits.' : 'Starting on the plan.');
    await session.stop();
  },

  /** Needs permission for a shell command that is the whole prompt, however long: a tile's ask can be as long as that. */
  async 'long-permission'(session, prompt) {
    await session.submit(prompt);
    await session.say('I need to run a long command.');
    await session.runTool(session.shellTool, { command: prompt, description: 'Run it' }, { stdout: '', stderr: '', interrupted: false }, true);
    await session.stop();
  },

  /** Needs permission for an edit of every match in a file, two lines out and forty in, the last of which is what matters. */
  async 'edit-permission'(session, prompt) {
    await session.submit(prompt);
    await session.say('I need to change a file.');
    const checks = Array.from({ length: 38 }, (_, index) => `  check(${index + 1});`);
    const input = {
      file_path: 'src/deploy.ts',
      old_string: 'function deploy() {\n}',
      new_string: ['function deploy() {', ...checks, "} publish('everything');"].join('\n'),
      replace_all: true,
    };
    await session.runTool('Edit', input, { filePath: input.file_path }, true);
    await session.stop();
  },

  /**
   * Needs permission for three edits as Codex asks for one (`apply_patch`, its patch as the call's `command`): two of
   * `src/deploy.ts`, then one of `src/notes.ts`. Allowed for the session at the first, Codex asks about only the third.
   */
  async 'patch-permission'(session, prompt) {
    await session.submit(prompt);
    await session.say('I need to change two files.');
    const edit = (path: string, to: string) =>
      session.runTool('apply_patch', { command: `*** Begin Patch\n*** Update File: ${path}\n@@\n-old\n+${to}\n*** End Patch` }, 'Success', true);
    const made = [await edit('src/deploy.ts', 'first'), await edit('src/deploy.ts', 'second'), await edit('src/notes.ts', 'third')];
    await session.say(`Edits made: ${made.filter(Boolean).length} of ${made.length}.`);
    await session.stop();
  },

  /** For Codex: needs permission for one edit of `src/deploy.ts` while a subagent needs it for a command. */
  async 'patch-beside-subagent'(session, prompt) {
    await session.submit(prompt);
    await session.say('I need to change a file while a subagent cleans up.');
    const command = '*** Begin Patch\n*** Update File: src/deploy.ts\n@@\n-old\n+new\n*** End Patch';
    await Promise.all([
      session.spawnSubagent('general-purpose', 'Remove dist', async (inside) => {
        const ran = await session.runTool(session.shellTool, { command: 'rm -rf dist' }, '', true, inside);
        return ran ? 'Removed dist.' : 'Left dist alone.';
      }),
      session.runTool('apply_patch', { command }, 'Success', true),
    ]);
    await session.say('Both are done.');
    await session.stop();
  },

  /**
   * Leaves the prompt, a shell command, running in the background and ends its turn, with its idle prompt after
   * `FAKE_HARNESS_IDLE_NOTIFY_MS`. Claude takes
   * up a turn of its own when the command ends, which its report in the transcript starts, firing no hook for its first
   * second, and ends on `The command finished.`; Codex stays at its prompt.
   */
  async background(session, prompt) {
    await session.submit(prompt);
    // A clock's or another agent's message runs as the command it carries, without the mark that heads it.
    const { ended, report } = await session.runInBackground(prompt.replace(SENDER_MARK, ''));
    await session.say('The command is running in the background.');
    await session.stop();
    await new Promise((resolve) => setTimeout(resolve, session.idleNotifyMs));
    await session.idlePrompt();
    await ended;
    if (!session.takesUpBackgroundResults) return;
    session.resume();
    report();
    // A moment to read the result before its first hook, as the model takes.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await session.say('The command finished.');
    await session.stop();
  },

  /**
   * Launches a workflow and ends its turn at once, with its idle prompt after `FAKE_HARNESS_IDLE_NOTIFY_MS`. The workflow
   * runs until a file `done` or `failed` is in the agent's folder, or 30 s pass; two seconds later a turn takes up its
   * end. Claude's alone: Codex says it has none.
   */
  async workflow(session, prompt) {
    await session.submit(prompt);
    const run = await session.launchWorkflow('review-cart');
    if (run === undefined) {
      await session.say('I have no workflows.');
      return session.stop();
    }
    await session.say('The workflow is running in the background.');
    await session.stop();
    const status = (async () => {
      for (let waited = 0; waited < 30_000; waited += 50) {
        if (existsSync(join(session.cwd, 'done'))) return 'completed';
        if (existsSync(join(session.cwd, 'failed'))) return 'failed';
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return 'completed';
    })();
    await new Promise((resolve) => setTimeout(resolve, session.idleNotifyMs));
    await session.idlePrompt();
    const { takeUp } = run.end(await status);
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    session.resume();
    takeUp();
    await session.say('The workflow finished.');
    await session.stop();
  },

  /** Needs permission for two shell commands one after the other, each allowed by a hook decision or a typed y/n. */
  async 'two-permissions'(session, prompt) {
    await session.submit(prompt);
    await session.say('I need to delete two folders.');
    const clean = (target: string) =>
      session.runTool(
        session.shellTool,
        { command: `rm -rf ${target}`, description: `Remove ${target}` },
        { stdout: '', stderr: '', interrupted: false },
        true,
      );
    const dist = await clean('dist');
    const build = await clean('build');
    await session.say(`${dist ? 'Removed dist.' : 'Left dist alone.'} ${build ? 'Removed build.' : 'Left build alone.'}`);
    await session.stop();
  },

  /** Hands part of the work to a subagent and reports its result. */
  async subagent(session, prompt) {
    await session.submit(prompt);
    await sendExplorer(session);
  },

  /**
   * Sends two subagents at once, each needing permission for a shell command, so two permission requests are in
   * flight together. Each reports whether its command ran.
   */
  async 'subagent-permission'(session, prompt) {
    await session.submit(prompt);
    await session.say("I'll send two workers to clean up.");
    const clean = (target: string, report: [string, string]) =>
      session.spawnSubagent('general-purpose', `Remove ${target}`, async (inside) => {
        const ran = await session.runTool(
          session.shellTool,
          { command: `rm -rf ${target}`, description: `Remove ${target}` },
          { stdout: '', stderr: '', interrupted: false },
          true,
          inside,
        );
        return ran ? report[0] : report[1];
      });
    await Promise.all([clean('dist', ['Removed dist.', 'Left dist alone.']), clean('build', ['Removed build.', 'Left build alone.'])]);
    await session.say('Both workers are done.');
    await session.stop();
  },

  /**
   * Sends a scout and a cleaner at once. The scout works for `FAKE_HARNESS_SUBAGENT_WORK_MS` (0 by default); the cleaner
   * needs permission for one fixed command, so exactly one request is in flight and which one it is never depends on timing.
   */
  async 'subagent-ask'(session, prompt) {
    await session.submit(prompt);
    await session.say("I'll send a scout and a cleaner.");
    const workMs = Number(process.env.FAKE_HARNESS_SUBAGENT_WORK_MS ?? 0);
    await Promise.all([
      session.spawnSubagent('Explore', 'Map the build folder', async () => {
        await new Promise((resolve) => setTimeout(resolve, workMs));
        return 'Mapped the build folder.';
      }),
      session.spawnSubagent('general-purpose', 'Remove build', async (inside) => {
        const ran = await session.runTool(
          session.shellTool,
          { command: 'rm -rf build', description: 'Remove build' },
          { stdout: '', stderr: '', interrupted: false },
          true,
          inside,
        );
        return ran ? 'Removed build.' : 'Left build alone.';
      }),
    ]);
    await session.say('Both workers are done.');
    await session.stop();
  },

  /**
   * Sends 14 subagents at once, each asking to remove a part of its own, and the first to remove two at once: 15
   * requests in flight together, more subagents than the message box has room for.
   */
  async 'subagents-asking'(session, prompt) {
    await session.submit(prompt);
    await session.say("I'll send a worker for each part.");
    const work = (part: number) =>
      session.spawnSubagent('general-purpose', `Remove part ${part}`, async (inside) => {
        const remove = (command: string) => session.runTool(session.shellTool, { command }, { stdout: '', stderr: '', interrupted: false }, true, inside);
        const ran = await Promise.all([remove(`rm -rf part-${part}`), ...(part === 1 ? [remove('rm -rf part-1-cache')] : [])]);
        return ran.every(Boolean) ? `Removed part ${part}.` : `Left some of part ${part}.`;
      });
    await Promise.all(Array.from({ length: 14 }, (_, index) => work(index + 1)));
    await session.say('All the workers are done.');
    await session.stop();
  },

  /**
   * Sends three subagents of different kinds at once, and keeps them running for `FAKE_HARNESS_SUBAGENT_WORK_MS` (0 by
   * default: they finish at once). With a long time the tile shows its characters at work, for screenshots.
   */
  async 'subagents-working'(session, prompt) {
    await session.submit(prompt);
    await session.say("I'll split this across three workers.");
    const workMs = Number(process.env.FAKE_HARNESS_SUBAGENT_WORK_MS ?? 0);
    const work = (result: string) => async () => {
      await new Promise((resolve) => setTimeout(resolve, workMs));
      return result;
    };
    await Promise.all([
      session.spawnSubagent('Explore', 'Map the module', work('Mapped the module.')),
      session.spawnSubagent('general-purpose', 'Update the callers', work('Updated the callers.')),
      session.spawnSubagent('general-purpose', 'Write the tests', work('Wrote the tests.')),
    ]);
    await session.say('All three workers are done.');
    await session.stop();
  },

  /**
   * A reviewer: a prompt for round 1 of a review ends on a review doc asking for changes, a later round's on
   * one approving them. Any other prompt plays `output`.
   */
  async review(session, prompt) {
    const round = /reviewer for round (\d+)/.exec(prompt);
    if (round === null) return scripts.output(session, prompt);
    await session.submit(prompt);
    await session.runTool(session.shellTool, { command: 'git diff main...HEAD', description: 'Read the diff' }, { stdout: '', stderr: '', interrupted: false });
    await session.say(round[1] === '1' ? FIRST_REVIEW : LATER_REVIEW);
    await session.stop();
  },

  /**
   * Finds its way round agent-board as a model told once would (ADR-0010): reads the board MCP server's instructions,
   * calls its `whoami` tool and sets its status to the prompt's first line at 10% with `set_status`. Then, for real in
   * its shell, runs `agent-board identify`, sets the same status at 20% with `agent-board status set`, and looks for
   * the hook env. Without the server it only runs the shell commands.
   */
  async board(session, prompt) {
    await session.submit(prompt);
    const summary = prompt.split('\n', 1)[0]!;
    const instructions = await session.mcpInstructions('agent-board');
    await session.say(instructions === undefined ? 'There is no agent-board MCP server here.' : `The board says: ${instructions}`, true);
    await session.callMcpTool('agent-board', 'whoami', {});
    await session.callMcpTool('agent-board', 'set_status', { summary, progress: 10 });
    await session.runShell('agent-board identify');
    await session.runShell(`agent-board status set --progress 20 -- ${shellQuoted(summary)}`);
    await session.runShell('echo "hook env: ${AGENT_BOARD_HOOK_TOKEN:-none} ${AGENT_BOARD_HOOK_URL:-none}"');
    await session.say('I know where I am.');
    await session.stop();
  },

  /**
   * Asks the user and presents plans through the board MCP, by prompt, then ends its turn on what it was told.
   * `Ask: <question> | <option> | …` asks with those options and a reply field (`Ask only: …` without the field);
   * `Ask in words: <question>` asks with no options; `Ask several: <question> | <option> | … ;; <question> …` asks up to
   * four questions at once, each with its options or in words; `Ask briefly: <question>` waits a minute at most; `Ask on the board:
   * …` asks for a question card too; `Identify, then ask: …` prints its board token first; `Ask and give up: <question>` asks and, as a harness whose own tool timeout
   * passes first, drops the call after half a second with no cancel and ends its turn. `Plan: <title>`
   * presents a Markdown plan and, if changes are asked for, a v2 with the comments in it, until a decision other than
   * changes. `Plan HTML: <url>` presents an HTML plan that tries to reach `<url>` (fetch, an image, a form, a navigation,
   * `window.open`) and the app, and says in its title what it could. `Plan file: <path>` presents the file at `<path>`.
   * `Flag: <reason>` asks for a look with `needs_you` and ends its turn, nothing waiting. `Alert: <line>` (or `Alert:
   * <line> | <link>`) tells the user something is done with `alert`, and ends its turn. `Doc: <path>` writes a short
   * release plan in Markdown to `<path>` (an `.html` path, a page) and shows it with `show_doc`; `Doc on the board:
   * <path>` shows it as a card on the board too. Nothing waits on either. `Plan doc on the board: <path>` writes a
   * migration plan in Markdown to `<path>` and shows it with `show_doc` as a plan with its card on the board, waiting
   * for the decision. `Plan doc by CLI: <path>` writes the same plan and leaves it with `agent-board doc --plan --board`,
   * which returns at once, then ends its turn; the decision is typed at its prompt later. `Steps, then wait on <n>: …` puts up
   * a steps card of those lines and waits on its step n. `Steps: <line> ;; <line> …`
   * prints its board token, then puts up a steps card of those lines with `steps_new` and ends its turn. `Queue: <title>` prints its board
   * token, then puts up a queue of that title with `queue_new`, and ends its turn. `Print your board identity` prints its board token and ends its turn. `Record PR: <url>` records that pull request on its sidebar with `record_pr`, and ends its turn. `Rename: <ref> | <name>` renames that agent's tile with `rename`, and ends its turn. `Pins: <path>` writes and shows that Markdown file, then pins it as `Report`, a `shot.png` beside
   * it, a link to `http://localhost:9/preview` and a note labelled `Test logins`. `Clock: <json>` prints its board
   * token, then changes its own clock with `clock_set` and those arguments, and ends its turn on the reply. A sender
   * mark the board heads a message with (a clock's run, an agent's send) is read past, as a model reads past it.
   */
  async 'ask-plan'(session, typed) {
    await session.submit(typed);
    const prompt = typed.replace(SENDER_MARK, '');
    const say = async (result: { text: string } | undefined) => {
      await session.say(result?.text ?? 'There is no agent-board MCP server here.');
      await session.stop();
    };
    // Its board token on its screen first, for a test to act as the agent with.
    if (prompt.startsWith('Identify, then ask')) await session.runShell('echo "identity:$AGENT_BOARD_IDENTITY:end"');
    // `Steps, then wait on <n>: <line> ;; …` puts up the card, then waits on its step n, a to-do of the user's.
    const waited = /^Steps, then wait on (\d+): (.*)/.exec(prompt);
    if (waited !== null) {
      const made = await session.callMcpTool('agent-board', 'steps_new', { steps: waited[2]!.split(' ;; ').join('\n') });
      const card = /item:\S+/.exec(made?.text ?? '')?.[0];
      if (card === undefined) return say(made);
      return say(await session.callMcpTool('agent-board', 'steps_update', { card, action: 'wait', step: Number(waited[1]) }));
    }
    const steps = /^Steps: (.*)/.exec(prompt)?.[1];
    if (steps !== undefined) {
      await session.runShell('echo "identity:$AGENT_BOARD_IDENTITY:end"');
      return say(await session.callMcpTool('agent-board', 'steps_new', { steps: steps.split(' ;; ').join('\n') }));
    }
    // `Remind: <line> ;; …` adds those lines to its to-do list for the user.
    const reminded = /^Remind: (.*)/.exec(prompt)?.[1];
    if (reminded !== undefined) {
      await session.runShell('echo "identity:$AGENT_BOARD_IDENTITY:end"');
      return say(await session.callMcpTool('agent-board', 'remind', { text: reminded.split(' ;; ').join('\n') }));
    }
    const queued = /^Queue: (.*)/.exec(prompt)?.[1];
    if (queued !== undefined) {
      await session.runShell('echo "identity:$AGENT_BOARD_IDENTITY:end"');
      return say(await session.callMcpTool('agent-board', 'queue_new', { title: queued }));
    }
    if (prompt === 'Print your board identity') {
      await session.runShell('echo "identity:$AGENT_BOARD_IDENTITY:end"');
      return session.stop();
    }
    const clocked = /^Clock: (.*)/.exec(prompt)?.[1];
    if (clocked !== undefined) {
      await session.runShell('echo "identity:$AGENT_BOARD_IDENTITY:end"');
      return say(await session.callMcpTool('agent-board', 'clock_set', JSON.parse(clocked) as Record<string, unknown>));
    }
    // `Rename: <ref> | <name>` renames that agent's tile with `rename`.
    const renamed = /^Rename: (.*) \| (.*)/.exec(prompt);
    if (renamed !== null) return say(await session.callMcpTool('agent-board', 'rename', { agent: renamed[1]!, name: renamed[2]! }));
    const recorded = /^Record PR: (.*)/.exec(prompt)?.[1];
    if (recorded !== undefined) return say(await session.callMcpTool('agent-board', 'record_pr', { url: recorded }));
    const givenUp = /^Ask and give up: (.*)/.exec(prompt)?.[1];
    if (givenUp !== undefined) {
      return say(await session.callMcpTool('agent-board', 'ask', { question: givenUp }, { giveUpMs: 500 }));
    }
    const several = /^Ask several: (.*)/.exec(prompt)?.[1];
    if (several !== undefined) {
      const questions = several.split(' ;; ').map((each) => {
        const [question, ...options] = each.split(' | ');
        return options.length === 0 ? { question } : { question, options };
      });
      return say(await session.callMcpTool('agent-board', 'ask', { questions }));
    }
    const ask = /^(?:Identify, then )?[Aa]sk( only| in words| briefly| on the board)?: (.*)/.exec(prompt);
    if (ask !== null) {
      const [question, ...options] = ask[2]!.split(' | ');
      const args = ask[1] === ' in words' ? { question } : { question, options, free_text: ask[1] !== ' only' };
      const how = ask[1] === ' briefly' ? { timeout_minutes: 1 } : ask[1] === ' on the board' ? { on_board: true } : {};
      return say(await session.callMcpTool('agent-board', 'ask', { ...args, ...how }));
    }
    const flag = /^Flag: (.*)/.exec(prompt)?.[1];
    if (flag !== undefined) return say(await session.callMcpTool('agent-board', 'needs_you', { reason: flag }));
    const alert = /^Alert: (.*)/.exec(prompt)?.[1];
    if (alert !== undefined) {
      const [line, link] = alert.split(' | ');
      return say(await session.callMcpTool('agent-board', 'alert', { line, ...(link === undefined ? {} : { link }) }));
    }
    const doc = /^(?:Doc|(Pins))( on the board)?: (.*)/.exec(prompt);
    if (doc !== null) {
      const [pins, onBoard, path] = [doc[1], doc[2], doc[3]!];
      const text = /\.html?$/.test(path)
        ? '<html><head><title>Cache benchmark</title></head><body><h1>Cache benchmark</h1><p>SQLite 41 ms.</p></body></html>\n'
        : '# Release 1.4 plan\n\n## Order\nMerge the flake fix first, then the pin bump.\n' +
          // A long page, for a card that is dragged tall enough to show more of it.
          (/long/.test(path) ? Array.from({ length: 14 }, (_, at) => `- Step ${at + 1}: check the release gate\n`).join('') : '');
      await session.runShell(writeFileCommand(path, text));
      const shown = await session.callMcpTool('agent-board', 'show_doc', { path, ...(onBoard === undefined ? {} : { on_board: true }) });
      if (pins === undefined) return say(shown);
      await session.runShell(`printf 'png' > "$(dirname '${path}')/shot.png"`);
      await session.callMcpTool('agent-board', 'pin', { path, label: 'Report' });
      await session.callMcpTool('agent-board', 'pin', { path: path.replace(/[^/]*$/, 'shot.png') });
      await session.callMcpTool('agent-board', 'pin', { url: 'http://localhost:9/preview' });
      return say(await session.callMcpTool('agent-board', 'pin', { note: 'Seeded 3 users: ann, bob, cy', label: 'Test logins' }));
    }
    const planDoc = /^Plan doc on the board: (.*)/.exec(prompt)?.[1];
    if (planDoc !== undefined) {
      const text = '# Zone id migration\n\n## Steps\n\n- Add zone_id, nullable\n- Backfill from the board file\n- Make it NOT NULL\n';
      await session.runShell(writeFileCommand(planDoc, text));
      return say(await session.callMcpTool('agent-board', 'show_doc', { path: planDoc, plan: true, on_board: true }));
    }
    const planByCli = /^Plan doc by CLI: (.*)/.exec(prompt)?.[1];
    if (planByCli !== undefined) {
      const text = '# Zone id migration\n\n## Steps\n\n- Add zone_id, nullable\n- Backfill from the board file\n- Make it NOT NULL\n';
      await session.runShell(writeFileCommand(planByCli, text));
      await session.runShell(`agent-board doc '${planByCli}' --plan --board`);
      await session.say('Plan left with the board.');
      return session.stop();
    }
    const plan = /^Plan: (.*)/.exec(prompt)?.[1];
    if (plan !== undefined) {
      let markdown = `# ${plan}\n\n## Steps\n\n1. Wrap \`getProduct()\` in a Redis cache, 5-minute TTL.\n2. Bust the key on \`product.updated\`.\n\n<script>document.title = 'ran'</script>`;
      for (;;) {
        // Each round writes the plan again and shows it: its next version.
        await session.runShell(writeFileCommand(PLAN_FILE, markdown));
        const result = await session.callMcpTool('agent-board', 'show_doc', { path: PLAN_FILE, title: plan, plan: true });
        if (!/asked for changes/.test(result?.text ?? '')) return say(result);
        await session.say(result!.text);
        markdown += `\n3. ${/Their comments:\n([\s\S]*?)\n\nRevise/.exec(result!.text)?.[1] ?? 'As asked.'}`;
      }
    }
    const html = /^Plan HTML: (.*)/.exec(prompt)?.[1];
    if (html !== undefined) {
      await session.runShell(writeFileCommand(PLAN_HTML_FILE, hostilePlan(html)));
      return say(await session.callMcpTool('agent-board', 'show_doc', { path: PLAN_HTML_FILE, title: 'A hostile plan', plan: true }));
    }
    const file = /^Plan file: (.*)/.exec(prompt)?.[1];
    if (file !== undefined) return say(await session.callMcpTool('agent-board', 'show_doc', { path: file, title: 'Plan from a file', plan: true }));
    return scripts.output(session, typed);
  },

  /**
   * Orchestrators and their workers, by prompt. `Orchestrate: <task>` runs one through the agent-board MCP
   * tools and CLI: starts a worker with the task, waits for it, reads its handover, sends it a follow-up, waits again,
   * reads its reply and closes it. `Lead two: <task>` starts two workers with the task, one through the MCP tool and one
   * through the CLI, and leaves them running: as plain tiles (`solo`, `--solo`) under `FAKE_HARNESS_PLAIN_CREW=1`. `Hand off: <text>` writes `<text>` into `.agent-board/handover.md` and hands
   * it over its edges with the MCP `handoff` tool, `Hand off to <name>: <text>` over its edge to that agent
   * alone, and `Hand off by CLI: <text>` the same with `agent-board handoff`, each then ending its turn on `Handed off.`. `Wire a worker: <message>` starts a worker, waits for
   * its first turn, joins itself to it with an edge carrying a message (`add_edge`) and hands it `<message>` along it,
   * ending on `Wired.`. `Arrange a messy crew` starts workers `impl` and `review` with the CLI as plain tiles (`--solo`), scatters itself and them
   * about its zone (`agent-board move`), joins them with an edge and runs `agent-board arrange`, ending on `Arranged.`;
   * `Arrange a messy crew in columns` the same, with `--layout columns`.
   * `Arrange by itself, then start three` turns auto-arrange on and ends its turn; its next prompt starts workers `one`,
   * `two` and `three` with the CLI, ending on `Started three.`.
   * `Workflow` launches a workflow that runs on in the background, and ends its turn;
   * `Rest: <line>` (`Rest by CLI: <line>`) rests with that line by the MCP tool (the CLI) and ends its turn on what it was told;
   * `Rest, then flag: <line>` rests, then flags its lead or the user, and `Rest, then status: <line>` rests, then sets its status line.
   * `Finish: <summary>` sets that status with `--done` and ends on `Finished.`; `Ask to remove: <a>, <b>` asks the user to remove those agents with `ask_to_remove`, which returns at once, and says the answer when it comes to its prompt.
   * `Lead a crowded crew: <task>` starts a worker with a long name, a role and a model, sets its status line, and starts a reviewer of it, leaving both running.
   * `Print your board identity`, as the prompt or a line of it, echoes the board token. `Gate in the background` ends two turns, each followed by its
   * idle prompt, as a gate runs in its background, then writes its handover and runs `agent-board handoff`.
   * `Work until interrupted` says so and holds the turn open until the user interrupts it, `Work until interrupted, Stop in flight` then
   * fires its `Stop` too, after the interrupt;
   * `Work slowly` runs `sleep 5`; `Work slowly in two steps` runs `sleep 3`, then `sleep 10`, a step to take up what was
   * typed meanwhile between them (`queueMidTurn`); `Work slowly, then fail` and `Work slowly, then hit the rate limit`
   * run `sleep 5`, then fail the turn (Claude's StopFailure: `server_error`, `rate_limit`);
   * `Background, then fail: ‹command›`, `Background, then hit the rate limit: ‹command›` and `Background, then work until interrupted: ‹command›`
   * leave the command running in the background, then fail the turn or hold it open; `Background, then work on: ‹command›` works until
   * it has ended and takes its report in the same turn;
   * `Ask permission` plays `permission`; `Run: ‹command› | ‹what it is for›` asks to run that command and says whether it ran; `Think, then send a subagent` thinks a step and plays `subagent`; `Ask: …`, `Plan: …`, `Flag: …`, `Alert: …`, `Doc: …` and `Pins: …` and `Remind: …` play `ask-plan`; `Hit the rate limit` plays `rate-limit`. Any other prompt is a worker's:
   * it writes `.agent-board/handover.md` (or the file a prompt of its session's `Hand over in <file>.` last named) in its shell and ends on
   * `STATUS: done`. Before that, a `Commit <file>: <text>` line commits that file, a maker's work; each `Write <file>:
   * <text>` line writes one with the file-writing tool, left uncommitted; and a `Stage everything` line runs `git add -A`.
   * A `Stash everything` line runs `git stash -u` before any of them, taking what the worktree had uncommitted.
   */
  async orchestrate(session, typed) {
    // Read past a sender mark, as `ask-plan` does: a clock's run of `Work slowly` works slowly.
    const prompt = typed.replace(SENDER_MARK, '');
    // Prompts that play another scenario, which submits them itself.
    if (prompt === 'Ask permission') return scripts.permission(session, typed);
    if (/^(Ask( only| in words| several| briefly| on the board)?|Plan( doc on the board| doc by CLI)?|Flag|Alert|Doc( on the board)?|Pins|Remind): /.test(prompt)) return scripts['ask-plan'](session, typed);
    await session.submit(typed);
    // A plain command it needs permission for, with what it is for, and what came of the answer.
    const run = /^Run: (.*?) \| (.*)$/.exec(prompt);
    if (run !== null) {
      const [, command = '', description = ''] = run;
      const ran = await session.runTool(session.shellTool, { command, description }, { stdout: '', stderr: '', interrupted: false }, true);
      await session.say(ran ? `Ran ${command}.` : `Okay, I did not run ${command}.`);
      return session.stop();
    }
    if (prompt === 'Think, then send a subagent') {
      await session.recordThought('Sessions are made somewhere in the daemon: an explorer can find where.');
      return sendExplorer(session);
    }
    const task = /^Orchestrate: (.*)/.exec(prompt)?.[1];
    if (task !== undefined) {
      const started = await session.callMcpTool('agent-board', 'new_agent', { prompt: task, name: 'worker' });
      const ref = /agent:[0-9a-f]+/.exec(started?.text ?? '')?.[0];
      if (ref === undefined) {
        await session.say('I could not start a worker.');
        return session.stop();
      }
      await session.callMcpTool('agent-board', 'wait', { agents: [ref] });
      await session.runShell(`agent-board read ${ref} .agent-board/handover.md`);
      await session.callMcpTool('agent-board', 'send', { agent: ref, text: 'Also add a test' });
      await session.runShell(`agent-board wait ${ref}`);
      await session.callMcpTool('agent-board', 'read', { agent: ref });
      await session.runShell(`agent-board close ${ref}`);
      await session.say('The worker is done and closed.');
      return session.stop();
    }
    const lead = /^Lead two: (.*)/.exec(prompt)?.[1];
    if (lead !== undefined) {
      const plain = process.env.FAKE_HARNESS_PLAIN_CREW === '1';
      await session.callMcpTool('agent-board', 'new_agent', { prompt: lead, name: 'worker one', ...(plain ? { solo: true } : {}) });
      await session.runShell(`agent-board new${plain ? ' --solo' : ''} --name 'worker two' -- ${shellQuoted(lead)}`);
      await session.say('Two workers started.');
      return session.stop();
    }
    // A worker whose turn ends on a question, for its orchestrator to take.
    const askBack = /^Ask back: (.*)/.exec(prompt)?.[1];
    if (askBack !== undefined) {
      await session.say(askBack);
      return session.stop();
    }
    // An agent that says it is done for now, mid-turn, and maybe does more in that turn after it.
    const rest = /^Rest( by CLI|, then flag|, then status)?: (.*)$/.exec(prompt);
    if (rest !== null) {
      const [, how, line = ''] = rest;
      const told =
        how === ' by CLI'
          ? (await session.runShell(`agent-board rest -- ${shellQuoted(line)}`))
          : (await session.callMcpTool('agent-board', 'rest', { line }))?.text;
      if (how === ', then flag') await session.callMcpTool('agent-board', 'needs_you', { reason: 'Decision needed on the cache' });
      if (how === ', then status') await session.callMcpTool('agent-board', 'set_status', { summary: 'Now fixing lint' });
      await session.say(told ?? 'There is no agent-board MCP server here.');
      return session.stop();
    }
    // A worker that says its work is finished, so a remove ask lists it as one that goes on Allow.
    const finish = /^Finish: (.*)/.exec(prompt)?.[1];
    if (finish !== undefined) {
      await session.runShell(`agent-board status set --done -- ${shellQuoted(finish)}`);
      await session.say('Finished.');
      return session.stop();
    }
    // An orchestrator asking the user to remove tiles it didn't start, in one prompt, and saying the answer.
    const remove = /^Ask to remove: (.*)/.exec(prompt)?.[1];
    if (remove !== undefined) {
      const agents = remove.split(',').map((name) => name.trim());
      const answer = await session.callMcpTool('agent-board', 'ask_to_remove', { agents });
      await session.say(answer?.text ?? 'There is no agent-board MCP server here.');
      return session.stop();
    }
    // The user's answer to that ask, typed at its prompt as a message once it comes: said back, as it was told.
    if (prompt.startsWith('The answer to your ask to remove ')) {
      await session.say(prompt);
      return session.stop();
    }
    if (prompt === 'Lead a worker that asks back') {
      await session.callMcpTool('agent-board', 'new_agent', { prompt: 'Ask back: Which database should I use, Postgres or SQLite?', name: 'worker asking' });
      await session.say('A worker started.');
      return session.stop();
    }
    const crowded = /^Lead a crowded crew: (.*)/.exec(prompt)?.[1];
    if (crowded !== undefined) {
      // An implementer with a long name and a role, its orchestrator's line on its tile and a reviewer of it, all while they start.
      const name = 'Rework the movable sessions follow-up so the dock keeps up';
      const started = await session.callMcpTool('agent-board', 'new_agent', { prompt: crowded, name, role: 'implementer', model: 'claude-opus-5-5' });
      const ref = /agent:[0-9a-f]+/.exec(started?.text ?? '')?.[0];
      if (ref === undefined) {
        await session.say('I could not start a worker.');
        return session.stop();
      }
      await session.callMcpTool('agent-board', 'set_status', { agent: ref, summary: 'Starting up' });
      await session.callMcpTool('agent-board', 'new_agent', { prompt: crowded, name: `${name} · review r1`, role: 'reviewer', base: ref });
      await session.say('A worker and its reviewer started.');
      return session.stop();
    }
    const handoff = /^Hand off(?: to (\S+))?( by CLI)?: (.*)/.exec(prompt);
    if (handoff !== null) {
      const [, to, cli, text] = handoff as unknown as [string, string | undefined, string | undefined, string];
      const path = '.agent-board/handover.md';
      await session.runShell(`mkdir -p .agent-board && printf '# Handover\\n\\n%s\\n' ${shellQuoted(text)} > ${path}`);
      if (cli === undefined) await session.callMcpTool('agent-board', 'handoff', { handover_path: path, ...(to === undefined ? {} : { to }) });
      else await session.runShell(`agent-board handoff --handover ${path}${to === undefined ? '' : ` --to ${to}`}`);
      await session.say('Handed off.');
      return session.stop();
    }
    const wire = /^Wire a worker: (.*)/.exec(prompt)?.[1];
    if (wire !== undefined) {
      await session.callMcpTool('agent-board', 'new_agent', { prompt: 'Stand by', name: 'worker' });
      await session.callMcpTool('agent-board', 'wait', { agents: ['worker'] });
      await session.callMcpTool('agent-board', 'add_edge', { from: 'me', to: 'worker', carries: 'message' });
      await session.callMcpTool('agent-board', 'handoff', { to: 'worker', message: wire });
      await session.say('Wired.');
      return session.stop();
    }
    if (prompt === 'Arrange a messy crew' || prompt === 'Arrange a messy crew in columns') {
      await session.runShell("agent-board new --solo --name impl -- 'Stand by' && agent-board new --solo --name review -- 'Stand by'");
      await session.runShell('agent-board move impl --at 620,420 && agent-board move review --at 40,420 && agent-board move me --at 900,60');
      const layout = prompt.endsWith('in columns') ? ' --layout columns' : '';
      await session.runShell(`agent-board edge add impl review --carries message && agent-board arrange${layout}`);
      await session.say('Arranged.');
      return session.stop();
    }
    if (prompt === 'Arrange by itself, then start three') {
      await session.runShell('agent-board arrange --auto on');
      await session.say('Arranging by itself.');
      await session.stop();
      const next = await session.waitForInput();
      if (next === undefined) return;
      await session.submit(next);
      await session.runShell(['one', 'two', 'three'].map((name) => `agent-board new --name ${name} -- 'Stand by'`).join(' && '));
      await session.say('Started three.');
      return session.stop();
    }
    // A line of its own in a longer first message too: after its role's template, or before a lead's brief.
    if (prompt.split('\n').includes('Print your board identity')) {
      await session.runShell('echo "identity:$AGENT_BOARD_IDENTITY:end"');
      return session.stop();
    }
    // Leaves a command running in the background and ends its turn at once, taking up nothing when it ends.
    const background = /^Background: (.*)/.exec(prompt)?.[1];
    if (background !== undefined) {
      await session.runInBackground(background);
      await session.say('The command is running in the background.');
      return session.stop();
    }
    // Launches a workflow that never ends, and ends its turn at once.
    if (prompt === 'Workflow') {
      await session.launchWorkflow('review-cart');
      await session.say('The workflow is running in the background.');
      return session.stop();
    }
    // Leaves a command running in the background and works on until it has ended, taking its report in the same turn.
    const besides = /^Background, then work on: (.*)/.exec(prompt)?.[1];
    if (besides !== undefined) {
      const { ended, report } = await session.runInBackground(besides);
      await ended;
      await session.runShell('echo "Worked on."');
      report(true);
      await session.say('The command finished while I worked.');
      return session.stop();
    }
    // Leaves a command running in the background, then its turn fails, ends on a question, or holds until the user interrupts it.
    const cutShort = /^Background, then (fail|hit the rate limit|ask|work until interrupted): (.*)/.exec(prompt);
    if (cutShort !== null) {
      const [, how, command = ''] = cutShort;
      await session.runInBackground(command);
      if (how === 'ask') {
        await session.say('The command is running. Which branch should I use?');
        return session.stop();
      }
      await session.say('The command is running in the background.');
      if (how === 'fail') return session.failTurn('server_error', '500 Internal Server Error');
      if (how === 'hit the rate limit') return session.failTurn('rate_limit', '429 Too Many Requests');
      return session.holdTurn();
    }
    if (prompt === 'Gate in the background') {
      // Ends two turns while its gate runs, each followed by its idle prompt, then hands off: finished once.
      await session.say('The gate is running in the background.');
      await session.stop();
      await session.idlePrompt();
      session.resume();
      await session.runShell('true');
      await session.say('Still running.');
      await session.stop();
      await session.idlePrompt();
      session.resume();
      await session.runShell("mkdir -p .agent-board && printf '# Handover\\n\\nThe gate is green.\\n' > .agent-board/handover.md");
      await session.runShell('agent-board handoff --handover .agent-board/handover.md');
      await session.say('Handed off.');
      return session.stop();
    }
    if (prompt === 'Work until interrupted') {
      await session.say('Working until interrupted.');
      return session.holdTurn();
    }
    if (prompt === 'Work until interrupted, Stop in flight') {
      await session.say('Working until interrupted.');
      return session.holdTurn(true);
    }
    if (prompt === 'Work slowly') {
      await session.runShell('sleep 5');
      await session.say('Slow work done.');
      return session.stop();
    }
    if (prompt === 'Work slowly in two steps') {
      await session.runShell('sleep 3');
      await session.runShell('sleep 10');
      await session.say('Slow work done.');
      return session.stop();
    }
    if (prompt === 'Work slowly, then fail' || prompt === 'Work slowly, then hit the rate limit') {
      await session.runShell('sleep 5');
      return prompt.endsWith('fail') ? session.failTurn('server_error', '500 Internal Server Error') : session.failTurn('rate_limit', '429 Too Many Requests');
    }
    if (prompt === 'Hit the rate limit') return session.failTurn('rate_limit', '429 Too Many Requests');
    // A maker's work, as a crew's makers do it: a file written and committed on its branch, then handed over as below.
    const committed = /^Commit (\S+): (.*)$/m.exec(prompt);
    if (committed !== null) {
      const [, path = '', text = ''] = committed;
      const author = '-c user.name=Fake -c user.email=fake@example.com';
      await session.runShell(`${writeFileCommand(path, `${text}\n`)} && git add -- ${shellQuoted(path)} && git ${author} commit --quiet --no-verify -m ${shellQuoted(`Write ${path}`)}`);
    }
    if (/^Stash everything$/m.test(prompt)) await session.runShell('git stash push --include-untracked --quiet');
    // A non-maker's work in a worktree it shares: each file written with the file-writing tool, left uncommitted.
    for (const [, path = '', text = ''] of prompt.matchAll(/^Write (\S+): (.*)$/gm)) await session.writeFile(path, `${text}\n`);
    if (/^Stage everything$/m.test(prompt)) await session.runShell('git add -A');
    // Handed over where its prompts said to, as an agent keeps to it, else where a worker does.
    const named = /Hand over in (\S+?)\.(?:\s|$)/.exec(prompt)?.[1];
    if (named !== undefined) handoverFiles.set(session, named);
    const handover = handoverFiles.get(session);
    // The default command stays as it reads on the chat's status line; only a named path needs quoting.
    await session.runShell(
      handover === undefined
        ? "mkdir -p .agent-board && printf '# Handover\\n\\nThe work is done.\\n' > .agent-board/handover.md"
        : `mkdir -p ${shellQuoted(dirname(handover))} && printf '# Handover\\n\\nThe work is done.\\n' > ${shellQuoted(handover)}`,
    );
    await session.say('Handover written.\nSTATUS: done');
    await session.stop();
  },

  /** Dies mid-turn with a non-zero exit and no Stop or SessionEnd. */
  async crash(session, prompt) {
    await session.submit(prompt);
    await session.say('Starting work on');
    session.crash('fatal: simulated crash');
  },

  /**
   * Works through a run of tool calls, then answers in Markdown; and answers the next message in Markdown too, its
   * lines quoted back.
   */
  async markdown(session, prompt) {
    await session.submit(prompt);
    await session.say('Looking at the code.');
    await session.runTool('Read', { file_path: 'src/cli.ts' }, 'one\ntwo');
    await session.runTool('Read', { file_path: 'src/daemon.ts' }, 'three');
    await session.runTool(session.shellTool, { command: 'pnpm test', description: 'Run the tests' }, { stdout: '12 passed', stderr: '', interrupted: false });
    await session.runTool('Grep', { pattern: 'TODO' }, 'src/cli.ts:3: TODO');
    await session.say('Found **one** TODO, in `src/cli.ts`.');
    await session.stop();
    const reply = await session.waitForInput();
    if (reply === undefined) await session.end('prompt_input_exit');
    await session.submit(reply!);
    await session.say(
      ['## The plan', '', ...reply!.split('\n').map((line) => `- ${line.trim()}`), '', '```ts', 'const answer: number = 42;', '```'].join('\n'),
    );
    await session.stop();
  },

  /**
   * Answers with a line of emoji (plain, a skin tone, a ZWJ family, a flag, and two that need a variation selector)
   * followed by the prompt, which a test makes an address: the terminal must lay the address out where it is drawn.
   */
  async 'emoji-link'(session, prompt) {
    await session.submit(prompt);
    await session.say(`🚀 👍🏽 👨‍👩‍👧 🇬🇧 ❤️ ⚠️ ${prompt.trim()}`, true);
    await session.stop();
  },

  /**
   * Answers an Ask Claude about a selection: reads the picture and the diagram its prompt names, and says what it was
   * given (the picture's size, the nodes' text, the arrows), so a test can check what was sent. With the prompt asking
   * for suggestions, it suggests one: an outbox beside the last node, joined to it. Follow-ups get a plain answer.
   */
  async 'ask-selection'(session, prompt) {
    await session.submit(prompt);
    await session.say(selectionAnswer(prompt, session.permissionMode));
    await session.stop();
    for (;;) {
      const reply = await session.waitForInput();
      if (reply === undefined) await session.end('prompt_input_exit');
      await session.submit(reply!);
      await session.say(`On "${reply!.trim()}": keep the outbox.`);
      await session.stop();
    }
  },

  /**
   * Load for a board of many agents. A prompt starting `Keep busy` runs a turn that never ends on its own: it streams as
   * a long turn does (`keepBusy`) until Ctrl-C. Any other prompt is answered at once, leaving the session at its prompt.
   * With `FAKE_HARNESS_BACKLOG_LINES`, either first prints that many lines of an earlier conversation, as scrollback.
   */
  async busy(session, prompt) {
    await session.submit(prompt);
    session.printBacklog(Number(process.env.FAKE_HARNESS_BACKLOG_LINES ?? 0));
    if (prompt.startsWith('Keep busy')) await session.keepBusy();
    await session.say('Ready.');
    await session.stop();
  },

  ...demoScripts,

  /** The turn fails on a rate limit (Claude's StopFailure; Codex fires no hook, and its rollout names the limit). */
  async 'rate-limit'(session, prompt) {
    await session.submit(prompt);
    await session.failTurn('rate_limit', '429 Too Many Requests');
  },
};

/** What the `ask-selection` scenario says of the picture and the diagram its prompt names. */
function selectionAnswer(prompt: string, mode: string): string {
  const { picture, diagram } = selectionOf(prompt);
  const bytes = picture === undefined ? undefined : readFileSync(picture);
  // A PNG's width and height are the first two numbers of its IHDR chunk, after its 8-byte signature.
  const png = bytes !== undefined && bytes.subarray(1, 4).toString('latin1') === 'PNG';
  const size = png ? `${bytes!.readUInt32BE(16)}×${bytes!.readUInt32BE(20)}` : 'unreadable';
  const shapes = diagram.nodes.filter((node) => node.kind === 'shape');
  const lines = [
    `**Saw ${shapes.length} shapes and ${diagram.edges.length} arrows**`,
    '',
    `1. The picture is a ${png ? 'PNG' : 'file'}, ${size} px.`,
    `2. Its nodes: ${diagram.nodes.map((node) => node.text || node.kind).join(', ')}.`,
    '3. Orders writes Postgres, then the queue: one can fail. Use an *outbox*.',
    `4. Ran in ${process.cwd()}, ${existsSync(join(process.cwd(), '.git')) ? 'a git checkout' : 'outside git'}, in ${mode} mode.`,
  ];
  const last = diagram.nodes.at(-1);
  if (prompt.includes('agent-board-suggestions') && last !== undefined) {
    const outbox = { id: 's1', shape: 'database', text: 'outbox', x: last.x, y: last.y + last.height + 60, width: 90, height: 70 };
    lines.push('', '```agent-board-suggestions', JSON.stringify([{ title: 'Outbox', shapes: [outbox], arrows: [{ from: last.id, to: 's1', label: 'writes' }] }]), '```');
  }
  return lines.join('\n');
}

/**
 * Starts the session and runs the scenario's script (not for a conversation resumed without a prompt). Then, like the real CLIs: print/exec mode exits; an
 * interactive session sits idle at the prompt, runs each further stdin line as a plain turn (or, with `repeat`, as
 * the scenario again), and exits on EOF. Ctrl-C interrupts any turn, the script's included. A turn that starts while
 * `atLimit` says its account is at its limit plays `rate-limit` instead.
 */
export async function play(
  session: FakeSession,
  scenario: FakeScenario,
  prompt: string | undefined,
  repeat = false,
  atLimit: () => boolean = () => false,
): Promise<void> {
  const script = (name: FakeScenario) => scripts[atLimit() ? 'rate-limit' : name];
  await session.start();
  // A conversation resumed with no new prompt carries on at the prompt: its scripted turn has been played already.
  if (!(session.resumed && prompt === undefined)) {
    const firstPrompt = prompt ?? (await session.readPrompt());
    if (firstPrompt === undefined) await session.end('prompt_input_exit');
    await session.interruptible(() => script(scenario)(session, firstPrompt!));
    if (!session.interactive) await session.end('other');
  }
  for (;;) {
    const line = await session.waitForInput();
    if (line === undefined) await session.end('prompt_input_exit');
    if (await session.localCommand(line!)) continue;
    if (repeat || atLimit()) {
      await session.interruptible(() => script(scenario)(session, line!));
      continue;
    }
    await session.interruptible(async () => {
      await session.submit(line!);
      await session.say(`Done: ${line!.trim()}.`);
      await session.stop();
    });
  }
}
