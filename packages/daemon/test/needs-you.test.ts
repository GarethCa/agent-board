import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { fakeHarnessEnv, McpClient } from '@agent-board/fake-harness';
import { BOARD_ERROR, CREW_PLAN_PATH, CREW_QUESTION_PATH, MAX_FLAG_LENGTH, RPC_ERROR, type Agent, type AgentUpdatedEvent, type DaemonEvent, type SettingsUpdatedEvent } from '../src/protocol.ts';
import { runBoardCommand } from '../src/board-cli.ts';
import { BOARD_SOCKET_ENV, BOARD_TOKEN_ENV } from '../src/board-env.ts';
import { CREW_FLAG_GATHER_MS, LEAD_UNTOLD_MS, refOf } from '../src/crew-flags.ts';
import { markSender, readSender } from '../src/sender-marker.ts';
import { connectTestClient, recordEvents, sendLogLines, startTestDaemon, TEST_CLI_LAUNCHER, tempDataDir, tempRepo } from './helpers.ts';
import { createFakeClock } from './fake-clock.ts';
import type { Clock } from '../src/clock.ts';
import { daemonPaths } from '../src/paths.ts';

const SIZE = { cols: 120, rows: 40 };

/**
 * A daemon whose agents play the fake harnesses' `orchestrate` scenario, with one zone whose agents may orchestrate.
 * With `noSessionStart`, its fakes fire no `SessionStart`; with `trustScreen`, they show Claude's trust screen first;
 * with `loseEnters` (after `loseEntersAfter` lines), they lose Enters, each pressed again `submitConfirmMs` later.
 */
async function flagDaemon(
  options: {
    clock?: Clock;
    dataDir?: string;
    noSessionStart?: boolean;
    trustScreen?: boolean;
    loseEnters?: number;
    loseEntersAfter?: number;
    submitConfirmMs?: number;
    log?: (message: string) => void;
  } = {},
) {
  const daemon = await startTestDaemon({
    ...(options.dataDir === undefined ? {} : { dataDir: options.dataDir }),
    worktreesDir: tempDataDir(),
    agentEnv: fakeHarnessEnv({
      scenario: 'orchestrate',
      home: tempDataDir(),
      idleNotifyMs: 200,
      noSessionStart: options.noSessionStart,
      trustScreen: options.trustScreen,
      loseEnters: options.loseEnters,
      loseEntersAfter: options.loseEntersAfter,
    }),
    submitConfirmMs: options.submitConfirmMs,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.log === undefined ? {} : { log: options.log }),
  });
  const client = await connectTestClient(daemon);
  const recorder = recordEvents(client);
  const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });
  return { daemon, client, recorder, zone };
}

type Setup = Awaited<ReturnType<typeof flagDaemon>>;

/** What an earlier daemon handed back to `sessionId` as never delivered, left in its database for the next to show. */
function handedBack(dataDir: string, sessionId: string, what: string, text: string): void {
  const db = new DatabaseSync(daemonPaths(dataDir).database);
  try {
    db.prepare('INSERT INTO undelivered_messages (session_id, what, text, reason, at) VALUES (?, ?, ?, ?, ?)').run(
      sessionId,
      what,
      text,
      'the daemon shut down before it was up',
      new Date().toISOString(),
    );
  } finally {
    db.close();
  }
}

async function untilAgent(recorder: Setup['recorder'], sessionId: string, match: (agent: Agent) => boolean): Promise<Agent> {
  const event = await recorder.waitFor(
    (e: DaemonEvent): e is AgentUpdatedEvent => e.type === 'agent.updated' && e.agent.sessionId === sessionId && match(e.agent),
  );
  return event.agent;
}

/** Waits until the agent is at its prompt now, its turn over: `untilAgent` would take an update from before that turn. */
async function untilAtPrompt(client: Setup['client'], sessionId: string): Promise<void> {
  await vi.waitFor(
    async () => {
      const agent = (await client.call('agent.list')).find((each) => each.sessionId === sessionId);
      expect(['idle', 'waiting']).toContain(agent?.state);
    },
    { timeout: 10_000, interval: 20 },
  );
}

/** Connects as the agent `sessionId`, started with the prompt `Print your board identity`: its board token presented. */
async function agentSideOf(setup: Setup, sessionId: string) {
  const { daemon, client, recorder } = setup;
  await client.call('session.attach', { sessionId });
  await recorder.waitForText(sessionId, ':end\r\n');
  const token = /identity:(.*):end\r\n/.exec(recorder.screenText(sessionId))![1]!;
  const connection = await connectTestClient(daemon);
  await connection.call('board.identify', { token });
  return { token, connection };
}

/** Starts an agent the user owns that prints its board token, and connects as it. */
async function topLevel(setup: Setup, harness: 'claude' | 'codex' = 'claude') {
  const agent = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, harness, prompt: 'Print your board identity', ...SIZE });
  return { agent, ...(await agentSideOf(setup, agent.sessionId)) };
}

describe('an agent flagging the user', () => {
  it('reaches the user with its reason, replaces an earlier flag, and clears itself', async () => {
    const setup = await flagDaemon();
    const { agent, token, connection } = await topLevel(setup);
    expect(agent.flag).toBeNull();

    const flagged = await connection.call('board.needsYou', { token, reason: '  PR #241 is ready for review.\n' });
    expect(flagged.flag).toEqual({ id: expect.any(Number), reason: 'PR #241 is ready for review.', at: expect.any(String), to: 'user', via: null });
    expect((await untilAgent(setup.recorder, agent.sessionId, (a) => a.flag !== null)).flag?.to).toBe('user');

    const again = await connection.call('board.needsYou', { token, reason: 'Decision needed on the cache' });
    expect(again.flag?.reason).toBe('Decision needed on the cache');

    expect((await connection.call('board.needsYou', { token, clear: true })).flag).toBeNull();
  });

  it('flags and clears over the CLI', async () => {
    const setup = await flagDaemon();
    const { agent, token } = await topLevel(setup);
    const env = { [BOARD_SOCKET_ENV]: setup.daemon.socketPath, [BOARD_TOKEN_ENV]: token };
    const run = async (args: string[]) => {
      let out = '';
      const code = await runBoardCommand('needs-you', args, { out: (text) => (out += text), err: (text) => (out += text), env });
      return { code, out };
    };

    expect(await run(['--', 'Ready', 'for', 'review'])).toEqual({ code: 0, out: expect.stringContaining('Flagged for the user in Needs you: "Ready for review"') });
    expect((await setup.client.call('agent.list')).find((each) => each.sessionId === agent.sessionId)?.flag?.reason).toBe('Ready for review');
    expect(await run(['--clear'])).toEqual({ code: 0, out: expect.stringContaining('Your flag is cleared.') });
    expect(await run([])).toMatchObject({ code: 2, out: expect.stringContaining('give a reason, or --clear') });
  });

  it('works the same for a Codex agent, over `agent-board mcp` on stdio', async () => {
    const setup = await flagDaemon();
    const { agent, token } = await topLevel(setup, 'codex');
    const mcp = new McpClient(
      {
        command: TEST_CLI_LAUNCHER.command,
        args: [...TEST_CLI_LAUNCHER.args, 'mcp'],
        env: { ...process.env, AGENT_BOARD_SOCKET: setup.daemon.socketPath, AGENT_BOARD_IDENTITY: token },
      },
      tempDataDir(),
    );
    expect(await mcp.callTool('needs_you', { reason: 'Decision needed: Postgres or SQLite?' })).toMatchObject({
      text: expect.stringMatching(/^Flagged for the user in Needs you: .*Opening your session, or `needs_you` with `clear: true`, clears it\.$/),
    });
    const flagged = await untilAgent(setup.recorder, agent.sessionId, (a) => a.flag !== null);
    expect(flagged).toMatchObject({ harness: 'codex', flag: { to: 'user', reason: 'Decision needed: Postgres or SQLite?' } });
    expect(await mcp.callTool('needs_you', { clear: true })).toMatchObject({ text: 'Your flag is cleared.' });
  });

  it('is cleared when the user opens its session', async () => {
    const setup = await flagDaemon();
    const { agent, token, connection } = await topLevel(setup);
    await connection.call('board.needsYou', { token, reason: 'Blocked on a flaky test' });
    expect((await setup.client.call('agent.markSeen', { sessionId: agent.sessionId })).flag).toBeNull();
  });

  it("keeps its own flag when its first prompt stalls after it, and when that prompt is sent", async () => {
    const clock = createFakeClock(new Date());
    const setup = await flagDaemon({ clock, noSessionStart: true });
    const agent = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, prompt: 'Tidy the docs', ...SIZE });
    // The user types at it by hand before its first prompt is given up on, and it flags them in that turn.
    await setup.client.call('session.write', { sessionId: agent.sessionId, data: 'Print your board identity\r' });
    const { token, connection } = await agentSideOf(setup, agent.sessionId);
    const own = (await connection.call('board.needsYou', { token, reason: 'Which docs?' })).flag;

    clock.advance(60_000);
    const stalled = await untilAgent(setup.recorder, agent.sessionId, (a) => a.untypedPrompt !== null);
    expect(stalled.flag).toEqual(own);
    expect((await setup.client.call('agent.typeFirstPrompt', { sessionId: agent.sessionId })).flag).toEqual(own);
  });

  /**
   * An agent that flagged the user, holding a scheduled run an earlier daemon handed back as never delivered, with a
   * message of the user's then left unsent: its flags stand one in place of another. A run or a message sent it now
   * would be kept in its outbox instead, never flagged; what an earlier daemon handed back stays until the user sees to it.
   */
  const unsentAndUndelivered = async (log?: (message: string) => void) => {
    const dataDir = tempDataDir();
    const before = await flagDaemon({ dataDir, noSessionStart: true });
    const { sessionId } = await before.client.call('agent.spawn', { zoneId: before.zone.id, ...SIZE });
    await before.daemon.stop();
    handedBack(dataDir, sessionId, 'A scheduled run', 'Also lint');

    // Its own line goes up; every Enter after it is lost, so the user's message after it stays unsent.
    const setup = await flagDaemon({ dataDir, loseEnters: 10, loseEntersAfter: 1, submitConfirmMs: 100, log });
    await setup.client.call('agent.resume', { sessionId });
    await untilAgent(setup.recorder, sessionId, (a) => a.endedAt === null && a.state !== 'starting');
    await setup.client.call('agent.answer', { sessionId, text: 'Print your board identity' });
    const { token, connection } = await agentSideOf(setup, sessionId);
    const own = (await connection.call('board.needsYou', { token, reason: 'Which docs?' })).flag!;
    await setup.client.call('agent.answer', { sessionId, text: 'Tidy the docs' });
    const lost = await untilAgent(setup.recorder, sessionId, (a) => a.unsent !== null);
    return { setup, agent: lost, own };
  };

  it('keeps its own flag beside a message never delivered and one left unsent, and stands alone again once both are cleared', async () => {
    const { setup, agent, own } = await unsentAndUndelivered();

    // Its message still sits unsent: that flag stands again, carrying its own, until it is cleared too.
    const cleared = await setup.client.call('agent.clearUndelivered', { sessionId: agent.sessionId });
    expect(cleared.flag).toMatchObject({ to: 'user', reason: expect.stringMatching(/^A message was typed at its prompt but not sent .*Also: Which docs\?$/) });
    expect((await setup.client.call('agent.clearUnsent', { sessionId: agent.sessionId })).flag).toEqual(own);
  });

  it('is not dismissed while it stands in place of a message never delivered or left unsent, and nothing is logged', async () => {
    const logged: string[] = [];
    const { setup, agent } = await unsentAndUndelivered((message) => void logged.push(message));
    const shown = (await setup.client.call('agent.list')).find((each) => each.sessionId === agent.sessionId)!.flag!;

    for (let click = 0; click < 2; click++) {
      await expect(setup.client.call('agent.dismissFlag', { sessionId: agent.sessionId, flagId: shown.id })).rejects.toMatchObject({
        code: RPC_ERROR.invalidParams,
        message: expect.stringContaining('goes once answered'),
      });
    }
    // Its own flag, folded in, is still there: the user reads it once the message is resent or cleared.
    expect((await setup.client.call('agent.list')).find((each) => each.sessionId === agent.sessionId)!.flag).toEqual(shown);
    expect(logged.filter((line) => line.includes('dismissed by you'))).toEqual([]);
  });

  it('never puts back a flag for a message no longer unsent, whichever is cleared first', async () => {
    const { setup, agent, own } = await unsentAndUndelivered();

    // Nothing sits unsent now, and its own flag, newer than what was never delivered, stands alone in its place.
    const cleared = await setup.client.call('agent.clearUnsent', { sessionId: agent.sessionId });
    expect(cleared).toMatchObject({ unsent: null, undelivered: [{ what: 'A scheduled run' }], flag: own });
    expect((await setup.client.call('agent.clearUndelivered', { sessionId: agent.sessionId })).flag).toEqual(own);
  });

  /** An agent whose first prompt was left unsent, flagged so, connected as itself. */
  const unsentFirstPrompt = async () => {
    const clock = createFakeClock(new Date());
    const setup = await flagDaemon({ clock, noSessionStart: true, loseEnters: 10, loseEntersAfter: 1, submitConfirmMs: 100 });
    const agent = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, prompt: 'Tidy the docs', ...SIZE });
    await setup.client.call('session.write', { sessionId: agent.sessionId, data: 'Print your board identity\r' });
    const side = await agentSideOf(setup, agent.sessionId);
    clock.advance(60_000);
    await untilAgent(setup.recorder, agent.sessionId, (a) => a.untypedPrompt !== null);
    await setup.client.call('agent.typeFirstPrompt', { sessionId: agent.sessionId });
    const unsent = await untilAgent(setup.recorder, agent.sessionId, (a) => a.unsent !== null);
    expect(unsent.flag).toMatchObject({ to: 'user', reason: expect.stringMatching(/^Its first prompt was typed at its prompt but not sent .*on its tile$/) });
    return { setup, agent, ...side, unsentFlag: unsent.flag! };
  };

  it('raises again the flag for a message left unsent once its own flag, raised after it, is cleared', async () => {
    const { agent, token, connection, unsentFlag } = await unsentFirstPrompt();
    expect((await connection.call('board.needsYou', { token, reason: 'Which docs?' })).flag?.reason).toBe('Which docs?');

    const cleared = await connection.call('board.needsYou', { token, clear: true });
    expect(cleared).toMatchObject({ sessionId: agent.sessionId, unsent: 'Its first prompt', flag: { to: 'user', reason: unsentFlag.reason } });
  });

  it('raises again the flag for a message left unsent once the user reads its own flag away', async () => {
    const { setup, agent, token, connection, unsentFlag } = await unsentFirstPrompt();
    await connection.call('board.needsYou', { token, reason: 'Which docs?' });

    const seen = await setup.client.call('agent.markSeen', { sessionId: agent.sessionId });
    expect(seen.flag).toMatchObject({ to: 'user', reason: unsentFlag.reason });
    // Reading the flag for what sits unsent answers nothing: it stays until the message is sent or cleared.
    expect((await setup.client.call('agent.markSeen', { sessionId: agent.sessionId })).flag).toMatchObject({ reason: unsentFlag.reason });
    expect((await setup.client.call('agent.clearUnsent', { sessionId: agent.sessionId })).flag).toBeNull();
  });

  it('raises again the flags for a message never delivered and one left unsent once a newer flag of its own is cleared', async () => {
    const { setup, agent } = await unsentAndUndelivered();
    const { token, connection } = await agentSideOf(setup, agent.sessionId);
    expect((await connection.call('board.needsYou', { token, reason: 'Second look' })).flag?.reason).toBe('Second look');

    // Its newer flag stood in place of its first, so neither comes back: only what still waits on the user does.
    const cleared = await connection.call('board.needsYou', { token, clear: true });
    expect(cleared.flag).toMatchObject({ to: 'user', reason: expect.stringMatching(/^A message was typed at its prompt but not sent .*Also: A scheduled run was not delivered .*Resend on its tile$/) });
    expect((await setup.client.call('agent.clearUndelivered', { sessionId: agent.sessionId })).flag).toMatchObject({ reason: expect.stringMatching(/^A message .*on its tile$/) });
    expect((await setup.client.call('agent.clearUnsent', { sessionId: agent.sessionId })).flag).toBeNull();
  });

  it('clears only its own reason from a flag for messages still waiting on the user, and says what stands', async () => {
    const { setup, agent } = await unsentAndUndelivered();
    const { token } = await agentSideOf(setup, agent.sessionId);
    let out = '';
    const env = { [BOARD_SOCKET_ENV]: setup.daemon.socketPath, [BOARD_TOKEN_ENV]: token };
    expect(await runBoardCommand('needs-you', ['--clear'], { out: (text) => (out += text), err: (text) => (out += text), env })).toBe(0);
    expect(out).toMatch(/^Nothing of yours is flagged now\. Still in Needs you, for the user to see to: "A message was typed at its prompt but not sent .*Also: A scheduled run was not delivered/);

    const [left] = await setup.client.call('agent.list');
    expect(left!.flag).toMatchObject({ to: 'user', reason: expect.stringMatching(/^A message was typed at its prompt but not sent .*Also: A scheduled run was not delivered .*Resend on its tile$/) });
    expect((await setup.client.call('agent.clearUndelivered', { sessionId: agent.sessionId })).flag?.reason).toMatch(/^A message .*on its tile$/);
  });

  it('takes its own reason, which it can no longer answer, off the flag for a message never delivered once its session ends', async () => {
    const { setup, agent } = await unsentAndUndelivered();

    await setup.client.call('agent.stop', { sessionId: agent.sessionId });
    // As it stops, it may still show its reason: once it has ended, that is gone.
    await untilAgent(setup.recorder, agent.sessionId, (a) => a.endedAt !== null && a.state !== 'waiting');
    const [ended] = await setup.client.call('agent.list');
    expect(ended!.flag).toMatchObject({ to: 'user', reason: expect.stringMatching(/^A scheduled run was not delivered .*Resend on its tile$/) });
  });

  it('raises again the flag for a message never delivered once its session ends under a newer flag of its own', async () => {
    const { setup, agent } = await unsentAndUndelivered();
    const { token, connection } = await agentSideOf(setup, agent.sessionId);
    await connection.call('board.needsYou', { token, reason: 'Second look' });

    await setup.client.call('agent.stop', { sessionId: agent.sessionId });
    const ended = await untilAgent(setup.recorder, agent.sessionId, (a) => a.endedAt !== null && a.flag !== null);
    expect(ended.flag).toMatchObject({ to: 'user', reason: expect.stringMatching(/^A scheduled run was not delivered .*Resend on its tile$/) });
  });

  it('refuses a blank or overlong reason', async () => {
    const setup = await flagDaemon();
    const { token, connection } = await topLevel(setup);
    await expect(connection.call('board.needsYou', { token, reason: '   ' })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    await expect(connection.call('board.needsYou', { token, reason: 'x'.repeat(MAX_FLAG_LENGTH + 1) })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
    });
  });

  it('is gone once its session ends', async () => {
    const setup = await flagDaemon();
    const { agent, token, connection } = await topLevel(setup);
    await connection.call('board.needsYou', { token, reason: 'Look at this' });
    await setup.client.call('agent.stop', { sessionId: agent.sessionId });
    expect((await untilAgent(setup.recorder, agent.sessionId, (a) => a.endedAt !== null)).flag).toBeNull();
  });
});

describe('a command the user must run', () => {
  it('goes with the flag, one shell line at most as long as a reason, and goes when the flag is replaced', async () => {
    const setup = await flagDaemon();
    const { token, connection } = await topLevel(setup);
    const flagged = await connection.call('board.needsYou', { token, reason: 'gh auth expired: log in, then I carry on', run: '  gh auth login\n' });
    expect(flagged.flag).toMatchObject({ reason: 'gh auth expired: log in, then I carry on', run: 'gh auth login', to: 'user' });
    expect((await connection.call('board.needsYou', { token, reason: 'Ready for review' })).flag).not.toHaveProperty('run');

    const hidden = ['gh auth login\x1b[2J', 'gh\tauth login', 'gh auth login\u009b2J', 'gh auth login\u2028rm -rf /', 'gh auth \u202enigol', 'gh\u200b auth login'];
    for (const run of ['   ', 'git pull\nrm -rf /', 'x'.repeat(MAX_FLAG_LENGTH + 1), ...hidden]) {
      await expect(connection.call('board.needsYou', { token, reason: 'Run this', run })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    }
    await expect(connection.call('board.needsYou', { token, clear: true, run: 'gh auth login' })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
  });

  it('is given over the CLI with --run, and said back', async () => {
    const setup = await flagDaemon();
    const { agent, token } = await topLevel(setup);
    const env = { [BOARD_SOCKET_ENV]: setup.daemon.socketPath, [BOARD_TOKEN_ENV]: token };
    let out = '';
    const code = await runBoardCommand('needs-you', ['--run', 'gh auth login', '--', 'gh auth expired'], { out: (text) => (out += text), err: (text) => (out += text), env });
    expect({ code, out }).toEqual({ code: 0, out: expect.stringContaining('Flagged for the user in Needs you: "gh auth expired", asking them to run `gh auth login`.') });
    expect((await setup.client.call('agent.list')).find((each) => each.sessionId === agent.sessionId)?.flag?.run).toBe('gh auth login');
    out = '';
    expect(await runBoardCommand('needs-you', ['--clear', '--run', 'gh auth login'], { out: (text) => (out += text), err: (text) => (out += text), env })).toBe(2);
  });

  it('is given over MCP with run', async () => {
    const setup = await flagDaemon();
    const { agent, token } = await topLevel(setup, 'codex');
    const mcp = new McpClient(
      { command: TEST_CLI_LAUNCHER.command, args: [...TEST_CLI_LAUNCHER.args, 'mcp'], env: { ...process.env, AGENT_BOARD_SOCKET: setup.daemon.socketPath, AGENT_BOARD_IDENTITY: token } },
      tempDataDir(),
    );
    expect(await mcp.callTool('needs_you', { reason: 'gh auth expired', run: 'gh auth login' })).toMatchObject({ text: expect.stringContaining('asking them to run `gh auth login`') });
    expect((await untilAgent(setup.recorder, agent.sessionId, (a) => a.flag !== null)).flag?.run).toBe('gh auth login');
  });
});

describe('the user dismissing a flag', () => {
  it('clears that flag and tells every client, logs it, and sends the agent nothing', async () => {
    const logged: string[] = [];
    const setup = await flagDaemon({ log: (message) => void logged.push(message) });
    const { agent, token, connection } = await topLevel(setup);
    await untilAgent(setup.recorder, agent.sessionId, (a) => a.state === 'idle' || a.state === 'waiting');
    const flagged = await connection.call('board.needsYou', { token, reason: 'Is this still needed?', run: 'gh auth login' });
    const screen = setup.recorder.screenText(agent.sessionId);
    const since = setup.recorder.events.length;

    const dismissed = await setup.client.call('agent.dismissFlag', { sessionId: agent.sessionId, flagId: flagged.flag!.id });
    expect(dismissed.flag).toBeNull();
    await setup.recorder.waitFor((e: DaemonEvent): e is AgentUpdatedEvent => e.type === 'agent.updated' && e.agent.sessionId === agent.sessionId && e.agent.flag === null, since);
    expect(logged).toContainEqual(expect.stringMatching(new RegExp(`^${agent.name} \\(${agent.sessionId}\\): its flag "Is this still needed\\?" was dismissed by you`)));

    // Nothing reaches the session: no send, nothing typed, no turn.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(sendLogLines(logged, agent.sessionId)).toEqual([]);
    expect(setup.recorder.screenText(agent.sessionId)).toBe(screen);
    const after = setup.recorder.events.slice(since).filter((e): e is AgentUpdatedEvent => e.type === 'agent.updated' && e.agent.sessionId === agent.sessionId);
    expect(after.map((e) => e.agent.state).filter((state) => state === 'running')).toEqual([]);
  });

  it("is not dismissed while Claude waits on its trust screen", async () => {
    const setup = await flagDaemon({ trustScreen: true });
    const agent = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, prompt: 'Print your board identity', ...SIZE });
    const asking = await untilAgent(setup.recorder, agent.sessionId, (a) => a.trustFolder !== null && a.flag !== null);
    await expect(setup.client.call('agent.dismissFlag', { sessionId: agent.sessionId, flagId: asking.flag!.id })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    expect((await setup.client.call('agent.list')).find((each) => each.sessionId === agent.sessionId)!.flag).toEqual(asking.flag);
  });

  it('does nothing for a flag that is no longer the one shown', async () => {
    const setup = await flagDaemon();
    const { agent, token, connection } = await topLevel(setup);
    const first = await connection.call('board.needsYou', { token, reason: 'First look' });
    await connection.call('board.needsYou', { token, reason: 'Second look' });
    const since = setup.recorder.events.length;
    expect((await setup.client.call('agent.dismissFlag', { sessionId: agent.sessionId, flagId: first.flag!.id })).flag?.reason).toBe('Second look');
    await setup.client.call('daemon.health');
    // Its own turn may still be ending, which updates it too: the flag shown stays the second through every update.
    const updates = setup.recorder.events.slice(since).filter((e): e is AgentUpdatedEvent => e.type === 'agent.updated' && e.agent.sessionId === agent.sessionId);
    expect(updates.filter((e) => e.agent.flag?.reason !== 'Second look')).toEqual([]);

    await connection.call('board.needsYou', { token, clear: true });
    expect((await setup.client.call('agent.dismissFlag', { sessionId: agent.sessionId, flagId: first.flag!.id })).flag).toBeNull();
  });

  it('is the user\'s alone, and refuses an unknown agent', async () => {
    const setup = await flagDaemon();
    const { agent, token, connection } = await topLevel(setup);
    const flagged = await connection.call('board.needsYou', { token, reason: 'Look' });
    await expect(connection.call('agent.dismissFlag', { sessionId: agent.sessionId, flagId: flagged.flag!.id })).rejects.toMatchObject({ code: BOARD_ERROR.notAllowed });
    await expect(setup.client.call('agent.dismissFlag', { sessionId: 'nope', flagId: 1 })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    await expect(setup.client.call('agent.dismissFlag', { sessionId: agent.sessionId, flagId: 'x' as unknown as number })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
  });
});

describe("a crew member's flag", () => {
  /** An orchestrator the user started, and a crew member it started that prints its token, both connected as themselves. */
  async function crew() {
    const setup = await flagDaemon();
    const lead = await topLevel(setup);
    const member = await lead.connection.call('orchestrator.spawn', { token: lead.token, prompt: 'Print your board identity', name: 'flaky fixer' });
    return { setup, lead, member: { agent: member, ...(await agentSideOf(setup, member.sessionId)) } };
  }

  it('goes to its orchestrator: typed at its prompt, and heard as a crew event', async () => {
    const { setup, lead, member } = await crew();
    const since = (await lead.connection.call('orchestrator.wait', { token: lead.token, since: 'now', crew: true, timeoutMs: 10 })).cursor;

    const flagged = await member.connection.call('board.needsYou', { token: member.token, reason: "can't reproduce it on CI, only locally" });
    expect(flagged.flag).toMatchObject({ to: 'orchestrator' });

    await setup.recorder.waitForText(lead.agent.sessionId, 'needs you:');
    const screen = setup.recorder.screenText(lead.agent.sessionId);
    expect(screen).toContain(`[agent-board] flaky fixer (agent:${member.agent.sessionId.slice(0, 8)}) needs you: can't reproduce it on CI`);

    const heard = await lead.connection.call('orchestrator.wait', { token: lead.token, since, crew: true, timeoutMs: 2000 });
    expect(heard.events).toContainEqual(expect.objectContaining({ kind: 'flagged', sessionId: member.agent.sessionId, detail: "can't reproduce it on CI, only locally" }));
  });

  it('is joined by its finish: typed at its orchestrator\'s prompt once it rests, naming its line', async () => {
    const { setup, lead, member } = await crew();
    await untilAgent(setup.recorder, member.agent.sessionId, (a) => a.state === 'idle');
    await member.connection.call('board.setStatus', { token: member.token, summary: 'PR #12 is open', done: true });

    await setup.recorder.waitForText(lead.agent.sessionId, 'finished:');
    expect(setup.recorder.screenText(lead.agent.sessionId)).toContain(`[agent-board] flaky fixer (agent:${member.agent.sessionId.slice(0, 8)}) finished: PR #12 is open`);
  });

  it.each([
    ['done', 'finished: PR #9 is open'],
    ['needs-input', 'needs you: PR #9 is open'],
  ])("is caught from a turn that ends on a STATUS %s line and makes no board call", async (state, says) => {
    const setup = await flagDaemon();
    const lead = await topLevel(setup);
    const member = await lead.connection.call('orchestrator.spawn', { token: lead.token, prompt: `Ask back: STATUS: ${state} | PR #9 is open`, name: 'quiet builder' });

    await setup.recorder.waitForText(lead.agent.sessionId, says);
    expect(setup.recorder.screenText(lead.agent.sessionId)).toContain(`[agent-board] quiet builder (agent:${member.sessionId.slice(0, 8)}) ${says}`);
  });

  it('is raised to the user, once, when its orchestrator sits at a prompt it cannot be typed at', async () => {
    const clock = createFakeClock(new Date());
    const setup = await flagDaemon({ clock });
    const lead = await topLevel(setup);
    // The user is typing at its orchestrator's prompt: nothing is typed into their line, so the news waits.
    await setup.client.call('session.write', { sessionId: lead.agent.sessionId, data: 'half a tho' });
    const member = await lead.connection.call('orchestrator.spawn', { token: lead.token, prompt: 'Ask back: STATUS: blocked | waiting on review', name: 'quiet builder' });
    await untilAgent(setup.recorder, member.sessionId, (a) => a.lastMessage?.includes('STATUS:') === true && a.finishedAt !== null);
    clock.advance(CREW_FLAG_GATHER_MS);
    clock.advance(LEAD_UNTOLD_MS);
    const raised = await untilAgent(setup.recorder, lead.agent.sessionId, (a) => a.flag !== null);
    expect(raised.flag).toMatchObject({ to: 'user', reason: expect.stringContaining('quiet builder') });
    expect(setup.recorder.screenText(lead.agent.sessionId)).not.toContain('needs you: waiting on review');

    clock.advance(2 * LEAD_UNTOLD_MS);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await setup.client.call('agent.list')).find((a) => a.sessionId === lead.agent.sessionId)?.flag?.id).toBe(raised.flag!.id);
  });

  it('is caught from a STATUS line ended while its orchestrator is paused, and typed once it is back', async () => {
    const clock = createFakeClock(new Date());
    const setup = await flagDaemon({ clock });
    const lead = await topLevel(setup);
    const member = await lead.connection.call('orchestrator.spawn', { token: lead.token, prompt: 'Print your board identity', name: 'quiet builder' });
    await untilAgent(setup.recorder, member.sessionId, (a) => a.state === 'idle' && a.finishedAt !== null);
    await setup.client.call('agent.pause', { sessionId: lead.agent.sessionId });
    await untilAgent(setup.recorder, lead.agent.sessionId, (a) => a.state === 'hibernated');

    // Its next turn says only a STATUS line at the end.
    await setup.client.call('session.write', { sessionId: member.sessionId, data: '\u001b[200~Checked the build\nSTATUS: blocked | waiting on review\u001b[201~\r' });
    await untilAgent(setup.recorder, member.sessionId, (a) => a.lastMessage?.includes('STATUS:') === true && a.state === 'idle');
    clock.advance(CREW_FLAG_GATHER_MS + LEAD_UNTOLD_MS);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await setup.client.call('agent.list')).find((a) => a.sessionId === lead.agent.sessionId)?.flag).toBeNull();

    await setup.client.call('agent.resume', { sessionId: lead.agent.sessionId });
    await untilAgent(setup.recorder, lead.agent.sessionId, (a) => a.state === 'idle' && a.endedAt === null);
    clock.advance(CREW_FLAG_GATHER_MS);
    // Its resumed session answers what was typed at it: the line, and nothing of the member's quiet.
    const told = await untilAgent(setup.recorder, lead.agent.sessionId, (a) => a.lastMessage?.includes('[agent-board] quiet builder') === true);
    expect(told.lastMessage).toContain(`[agent-board] quiet builder (agent:${member.sessionId.slice(0, 8)}) needs you: waiting on review`);
    expect(told.lastMessage).not.toContain('idle');
  });

  it("is not typed as well once its orchestrator's wait answered with it", async () => {
    const { setup, lead, member } = await crew();
    await untilAgent(setup.recorder, member.agent.sessionId, (a) => a.state === 'idle');
    const waiting = lead.connection.call('orchestrator.wait', { token: lead.token, sessionIds: [member.agent.sessionId], states: ['finished'], timeoutMs: 5000 });
    await member.connection.call('board.setStatus', { token: member.token, summary: 'PR #12 is open', done: true });
    const answered = await waiting;
    expect(answered.timedOut).toBe(false);
    expect(answered.agents[0]?.workFinishedAt).not.toBeNull();

    // A flag raised after it comes alone: the wait told the finish.
    await member.connection.call('board.needsYou', { token: member.token, reason: 'one more thing' });
    await setup.recorder.waitForText(lead.agent.sessionId, 'needs you: one more thing');
    expect(setup.recorder.screenText(lead.agent.sessionId)).not.toMatch(/\) finished[.:]/);
  });

  it("is not typed for a running crew's builder, whose hand-off the crew moves on itself", async () => {
    const { setup, lead, member } = await crew();
    const started = await lead.connection.call('orchestrator.startPrefab', { token: lead.token, name: 'Implementer + reviewer', prompt: 'Print your board identity' });
    const builderSide = await agentSideOf(setup, started.started[0]!.sessionId);
    await untilAgent(setup.recorder, started.started[0]!.sessionId, (a) => a.state === 'idle');
    // Its hand-off finishes it, and its crew starts the reviewer.
    await builderSide.connection.call('board.handoff', { token: builderSide.token, message: 'Footer added' });
    for (let tries = 0; tries < 200; tries++) {
      const [running] = await setup.client.call('orchestrator.crews', { crewId: started.crew! });
      if (running?.phase === 'reviewing') break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const builder = (await setup.client.call('agent.list')).find((each) => each.sessionId === started.started[0]!.sessionId)!;
    expect(builder.workFinishedAt).not.toBeNull();

    // Another member's finish, after it, comes alone.
    await untilAgent(setup.recorder, member.agent.sessionId, (a) => a.state === 'idle');
    await member.connection.call('board.setStatus', { token: member.token, summary: 'PR #12 is open', done: true });
    await setup.recorder.waitForText(lead.agent.sessionId, 'finished: PR #12 is open');
    expect(setup.recorder.screenText(lead.agent.sessionId).match(/\) finished[.:]/g)).toHaveLength(1);
  });

  it('is not typed as well when it came with a hand-off to its orchestrator', async () => {
    const { setup, lead, member } = await crew();
    await untilAgent(setup.recorder, member.agent.sessionId, (a) => a.state === 'idle');
    await member.connection.call('board.handoff', { token: member.token, to: lead.agent.sessionId, message: 'PR #12 is open for you' });
    await setup.recorder.waitForText(lead.agent.sessionId, 'PR #12 is open for you');
    await untilAgent(setup.recorder, member.agent.sessionId, (a) => a.workFinishedAt !== null);

    // A flag raised after it comes alone: the hand-off told the finish.
    await untilAgent(setup.recorder, lead.agent.sessionId, (a) => a.state === 'idle');
    await member.connection.call('board.needsYou', { token: member.token, reason: 'one more thing' });
    await setup.recorder.waitForText(lead.agent.sessionId, 'needs you: one more thing');
    expect(setup.recorder.screenText(lead.agent.sessionId)).not.toMatch(/\) finished[.:]/);
  });

  it('is typed when its hand-off to its orchestrator did not reach it (a manual edge skips it)', async () => {
    const { setup, lead, member } = await crew();
    await untilAgent(setup.recorder, member.agent.sessionId, (a) => a.state === 'idle');
    await setup.client.call('flowEdge.create', { from: member.agent.sessionId, to: lead.agent.sessionId, trigger: 'manual' });
    const out = await member.connection.call('board.handoff', { token: member.token, message: 'PR #12 is open for you' });
    expect(out.map((o) => o.outcome)).toEqual(['skipped']);
    await untilAgent(setup.recorder, member.agent.sessionId, (a) => a.workFinishedAt !== null);
    await setup.recorder.waitForText(lead.agent.sessionId, 'finished');
    expect(setup.recorder.screenText(lead.agent.sessionId)).toMatch(/\) finished[.:]/);
    expect(setup.recorder.screenText(lead.agent.sessionId)).not.toContain('PR #12 is open for you');
  });

  it('goes to an agent the user started by hand that another agent handed the crew to, and no longer to the one that started it', async () => {
    const { setup, lead, member } = await crew();
    const taker = await topLevel(setup);
    await lead.connection.call('orchestrator.handover', { token: lead.token, from: lead.agent.sessionId, to: taker.agent.sessionId });

    const flagged = await member.connection.call('board.needsYou', { token: member.token, reason: 'the fixture is missing' });
    expect(flagged.flag).toMatchObject({ to: 'orchestrator' });
    await setup.recorder.waitForText(taker.agent.sessionId, 'needs you: the fixture is missing');
    expect(setup.recorder.screenText(lead.agent.sessionId)).not.toContain('needs you: the fixture is missing');
  });

  it('wakes an orchestrator waiting for its next check-in at once, without the check-in, and a burst of flags as one turn', async () => {
    const { setup, lead, member } = await crew();
    const leadId = lead.agent.sessionId;
    const second = await lead.connection.call('orchestrator.spawn', { token: lead.token, prompt: 'Print your board identity', name: 'cache keeper' });
    const other = { agent: second, ...(await agentSideOf(setup, second.sessionId)) };
    // Its check-ins are a year apart: only a flag can wake it in this test.
    await setup.client.call('agent.setSchedule', { sessionId: leadId, schedule: { cron: '0 0 1 1 *', prompt: 'Check in on your crew' } });
    await untilAgent(setup.recorder, leadId, (a) => a.state === 'scheduled');

    // Raised together, so both land well inside one gather window however loaded the machine is.
    await Promise.all([
      member.connection.call('board.needsYou', { token: member.token, reason: 'PR #12 is ready for review' }),
      other.connection.call('board.needsYou', { token: other.token, reason: 'Blocked on the fixture' }),
    ]);

    // Both arrive in one message, which starts its turn: its one reply holds both flags.
    const replied = await untilAgent(setup.recorder, leadId, (a) => a.lastMessage?.startsWith('Done: [agent-board]') === true);
    expect(replied.lastMessage).toContain('needs you: PR #12 is ready for review');
    expect(replied.lastMessage).toContain('needs you: Blocked on the fixture');
    expect(replied.lastMessage!.match(/Reply with `agent-board send/g)).toHaveLength(1);
    expect((await setup.client.call('agent.list')).find((a) => a.sessionId === leadId)?.schedule?.lastRun ?? null).toBeNull();
  });

  it('goes to its orchestrator when its first prompt stalls, whose send waits, leaving the flag, until the user sends it', async () => {
    const clock = createFakeClock(new Date());
    const setup = await flagDaemon({ clock, noSessionStart: true });
    // No session says it is up: the lead's first prompt is given up on too, and the user sends it.
    const leadAgent = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, prompt: 'Print your board identity', ...SIZE });
    clock.advance(60_000);
    await untilAgent(setup.recorder, leadAgent.sessionId, (a) => a.untypedPrompt !== null);
    await setup.client.call('agent.typeFirstPrompt', { sessionId: leadAgent.sessionId });
    const lead = { agent: leadAgent, ...(await agentSideOf(setup, leadAgent.sessionId)) };
    const member = await lead.connection.call('orchestrator.spawn', { token: lead.token, prompt: 'Fix the flaky test', name: 'flaky fixer' });

    clock.advance(60_000);
    const stalled = await untilAgent(setup.recorder, member.sessionId, (a) => a.untypedPrompt !== null);
    expect(stalled.flag).toMatchObject({ to: 'orchestrator', reason: expect.stringContaining('first prompt') });
    clock.advance(CREW_FLAG_GATHER_MS);
    await setup.recorder.waitForText(lead.agent.sessionId, 'flaky fixer');
    expect(setup.recorder.screenText(lead.agent.sessionId)).toContain("needs you: its session never said it was up, so its first prompt isn't typed");

    // Its orchestrator can't type it: its message waits until it is up, and the flag stays for it to pass on.
    await setup.client.call('session.attach', { sessionId: member.sessionId });
    const sent = await lead.connection.call('orchestrator.send', { token: lead.token, sessionId: member.sessionId, text: 'Go on' });
    expect(sent.queuedUntilUp).toBe(1);
    expect((await setup.client.call('agent.list')).find((a) => a.sessionId === member.sessionId)?.flag).toEqual(stalled.flag);

    expect((await setup.client.call('agent.typeFirstPrompt', { sessionId: member.sessionId })).flag).toBeNull();
    await setup.recorder.waitForText(member.sessionId, '> Fix the flaky test');
  });

  it('goes to its orchestrator when its first prompt is typed but left unsent, and shows in its list line', async () => {
    const clock = createFakeClock(new Date());
    const setup = await flagDaemon({ clock, noSessionStart: true, loseEnters: 10, loseEntersAfter: 1, submitConfirmMs: 100 });
    const leadAgent = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, prompt: 'Print your board identity', ...SIZE });
    clock.advance(60_000);
    await untilAgent(setup.recorder, leadAgent.sessionId, (a) => a.untypedPrompt !== null);
    await setup.client.call('agent.typeFirstPrompt', { sessionId: leadAgent.sessionId });
    const lead = { agent: leadAgent, ...(await agentSideOf(setup, leadAgent.sessionId)) };
    const member = await lead.connection.call('orchestrator.spawn', { token: lead.token, prompt: 'Tidy the docs', name: 'docs tidier' });
    // Its first line goes up; every Enter after it is lost, so its first prompt is typed and never sent.
    await setup.client.call('session.write', { sessionId: member.sessionId, data: 'Print your board identity\r' });
    await agentSideOf(setup, member.sessionId);
    clock.advance(60_000);
    await untilAgent(setup.recorder, member.sessionId, (a) => a.untypedPrompt !== null);
    await setup.client.call('agent.typeFirstPrompt', { sessionId: member.sessionId });

    const unsent = await untilAgent(setup.recorder, member.sessionId, (a) => a.unsent !== null);
    expect(unsent.flag).toMatchObject({
      to: 'orchestrator',
      reason: `Its first prompt was typed at its prompt but not sent (no turn started on it after 6 presses of Enter): Send or Clear it on its tile, or \`agent-board send ${refOf(member)} --submit\``,
    });
    // Its line in the orchestrator's list says so, not just that it is idle.
    let out = '';
    const env = { [BOARD_SOCKET_ENV]: setup.daemon.socketPath, [BOARD_TOKEN_ENV]: lead.token };
    expect(await runBoardCommand('ls', [], { out: (text) => (out += text), err: (text) => (out += text), env })).toBe(0);
    expect(out).toMatch(/ {2}docs tidier {2}\[waiting, first prompt not sent\]/);
  });

  it('stays with the user when they type at a first prompt before it is sent, as only they can send or clear it there', async () => {
    const clock = createFakeClock(new Date());
    const setup = await flagDaemon({ clock, noSessionStart: true, loseEnters: 10, loseEntersAfter: 1, submitConfirmMs: 100 });
    const leadAgent = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, prompt: 'Print your board identity', ...SIZE });
    clock.advance(60_000);
    await untilAgent(setup.recorder, leadAgent.sessionId, (a) => a.untypedPrompt !== null);
    await setup.client.call('agent.typeFirstPrompt', { sessionId: leadAgent.sessionId });
    const lead = { agent: leadAgent, ...(await agentSideOf(setup, leadAgent.sessionId)) };
    const member = await lead.connection.call('orchestrator.spawn', { token: lead.token, prompt: 'Tidy the docs', name: 'docs tidier' });
    await setup.client.call('session.write', { sessionId: member.sessionId, data: 'Print your board identity\r' });
    await agentSideOf(setup, member.sessionId);
    clock.advance(60_000);
    await untilAgent(setup.recorder, member.sessionId, (a) => a.untypedPrompt !== null);
    await setup.client.call('agent.typeFirstPrompt', { sessionId: member.sessionId });
    // The user adds to it in its terminal before its Enter.
    await setup.client.call('session.write', { sessionId: member.sessionId, data: ' now' });

    const unsent = await untilAgent(setup.recorder, member.sessionId, (a) => a.unsent !== null);
    expect(unsent.flag).toMatchObject({ to: 'user' });
    expect(unsent.flag?.reason).toMatch(/^Its first prompt was typed at its prompt but not sent \(.*\): send or clear it in its terminal$/);
  });

  it("goes to the user, never its orchestrator, when a crew member waits on Claude's trust screen", async () => {
    const setup = await flagDaemon({ trustScreen: true });
    const leadAgent = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, prompt: 'Print your board identity', ...SIZE });
    await untilAgent(setup.recorder, leadAgent.sessionId, (a) => a.trustFolder !== null);
    await setup.client.call('agent.trustFolder', { sessionId: leadAgent.sessionId });
    const lead = { agent: leadAgent, ...(await agentSideOf(setup, leadAgent.sessionId)) };
    const member = await lead.connection.call('orchestrator.spawn', { token: lead.token, prompt: 'Fix the flaky test', name: 'flaky fixer' });

    const asking = await untilAgent(setup.recorder, member.sessionId, (a) => a.trustFolder !== null);
    expect(asking.flag).toMatchObject({ to: 'user', reason: `Claude is asking whether to trust this folder: ${member.cwd}` });
    expect(setup.recorder.screenText(lead.agent.sessionId)).not.toContain('flaky fixer');

    await setup.client.call('session.attach', { sessionId: member.sessionId });
    await setup.client.call('agent.trustFolder', { sessionId: member.sessionId });
    await setup.recorder.waitForText(member.sessionId, '> Fix the flaky test');
    expect((await setup.client.call('agent.list')).find((a) => a.sessionId === member.sessionId)).toMatchObject({ trustFolder: null, flag: null });
  });

  it("waits for its orchestrator to be ready, as a hand-off does: never typed over the user's half-typed line", async () => {
    const { setup, lead, member } = await crew();
    const leadId = lead.agent.sessionId;
    await untilAgent(setup.recorder, leadId, (a) => a.state === 'idle' || a.state === 'waiting');
    await setup.client.call('session.write', { sessionId: leadId, data: 'half a tho' });

    await member.connection.call('board.needsYou', { token: member.token, reason: 'Which fixture?' });
    // The flag's own update, and the lead's, come and go with the draft still there, and so does its gather window.
    await untilAgent(setup.recorder, member.agent.sessionId, (a) => a.flag !== null);
    await new Promise((resolve) => setTimeout(resolve, CREW_FLAG_GATHER_MS + 500));
    expect(setup.recorder.screenText(leadId)).not.toContain('needs you:');

    // The user sends the draft: once that turn is over, the flag is told.
    await setup.client.call('session.write', { sessionId: leadId, data: 'ught\r' });
    await setup.recorder.waitForText(leadId, 'needs you: Which fixture?');
    expect(setup.recorder.screenText(leadId)).not.toMatch(/half a tho\S*\s*\[agent-board\]/);
  });

  it('carries its questions and plans to its orchestrator, not to the user: nothing waits', async () => {
    const { setup, lead, member } = await crew();
    const asked = await member.connection.call('board.ask', { token: member.token, question: 'Postgres or SQLite?', options: ['Postgres', 'SQLite'] });
    expect(asked).toEqual({ sentTo: 'orchestrator', name: lead.agent.name });
    const flagged = await untilAgent(setup.recorder, member.agent.sessionId, (a) => a.flag !== null);
    expect(flagged).toMatchObject({ ask: null, flag: { to: 'orchestrator', reason: 'asks: Postgres or SQLite? (Postgres · SQLite)' } });
    await setup.recorder.waitForText(lead.agent.sessionId, 'needs you: asks: Postgres or SQLite?');

    const planned = await member.connection.call('board.presentPlan', { token: member.token, title: 'Cache in Redis', body: '# Cache\n\n1. Wrap it.', format: 'markdown' });
    expect(planned).toEqual({ sentTo: 'orchestrator', name: lead.agent.name });
    expect(readFileSync(join(member.agent.worktree, CREW_PLAN_PATH.markdown), 'utf8')).toBe('# Cache\n\n1. Wrap it.');
    const replanned = await untilAgent(setup.recorder, member.agent.sessionId, (a) => a.flag?.reason.startsWith('plan') === true);
    expect(replanned).toMatchObject({ plan: null, flag: { reason: `plan to review, in ${CREW_PLAN_PATH.markdown}: Cache in Redis` } });
    // Its orchestrator reads the plan where the flag says.
    expect((await lead.connection.call('orchestrator.read', { token: lead.token, sessionId: member.agent.sessionId, path: CREW_PLAN_PATH.markdown })).text).toBe('# Cache\n\n1. Wrap it.');
  });

  it('carries a question too long for a flag in full, every option with it, in a file its flag points to', async () => {
    const { setup, lead, member } = await crew();
    const question = `Which cache should the product pages use? ${'They are read far more than written, and stale prices cost money. '.repeat(8)}Pick one.`;
    const options = ['Redis, with a five-minute TTL busted on product.updated', 'An in-memory LRU per instance', 'CDN only, with surrogate keys'];
    expect(await member.connection.call('board.ask', { token: member.token, question, options })).toEqual({ sentTo: 'orchestrator', name: lead.agent.name });

    const { flag } = await untilAgent(setup.recorder, member.agent.sessionId, (a) => a.flag !== null);
    expect(flag!.reason.length).toBeLessThanOrEqual(MAX_FLAG_LENGTH);
    expect(flag!.reason).toMatch(new RegExp(`^asks \\(in full, with its 3 options, in ${CREW_QUESTION_PATH.replaceAll('.', '\\.')}\\): Which cache should the product pages use\\?`));
    await setup.recorder.waitForText(lead.agent.sessionId, CREW_QUESTION_PATH);

    // Nothing is lost: the orchestrator reads the whole question and every option where the flag says.
    const { text } = await lead.connection.call('orchestrator.read', { token: lead.token, sessionId: member.agent.sessionId, path: CREW_QUESTION_PATH });
    expect(text).toBe(`${question}\n\nOptions:\n\n1. ${options[0]}\n2. ${options[1]}\n3. ${options[2]}\n`);
  });

  it("asks the user once its orchestrator has ended, as any agent's question does", async () => {
    const { setup, lead, member } = await crew();
    await setup.client.call('agent.stop', { sessionId: lead.agent.sessionId });
    await untilAgent(setup.recorder, lead.agent.sessionId, (a) => a.endedAt !== null);
    // Its token is on its screen before its turn ends, and a turn's end drops the question it waits on.
    await untilAtPrompt(setup.client, member.agent.sessionId);
    const answer = member.connection.call('board.ask', { token: member.token, question: 'Still there?', timeoutMs: 300 });
    expect((await untilAgent(setup.recorder, member.agent.sessionId, (a) => a.ask !== null)).ask?.question).toBe('Still there?');
    expect(await answer).toEqual({ outcome: 'timed-out', answer: null });
  });

  it('is cleared when its orchestrator sends it a message, marked as a reply', async () => {
    const { setup, lead, member } = await crew();
    await member.connection.call('board.needsYou', { token: member.token, reason: 'Which fixture?' });
    await setup.recorder.waitForText(lead.agent.sessionId, 'needs you:');
    await untilAgent(setup.recorder, member.agent.sessionId, (a) => a.state === 'idle' || a.state === 'waiting');
    const sent = await lead.connection.call('orchestrator.send', { token: lead.token, sessionId: member.agent.sessionId, text: 'Use the fake clock' });
    expect(sent.flag).toBeNull();
    const { key } = readSender(sent.typed!);
    expect(key).toBeDefined();
    expect(sent.typed).toBe(markSender('reply', lead.agent.name, refOf(lead.agent), 'Use the fake clock', key));
  });

  it("is led by its orchestrator's name while that one is live, and by none once it has ended", async () => {
    const { setup, lead, member } = await crew();
    expect(member.agent.ledBy).toBe(lead.agent.name);
    expect(lead.agent.ledBy).toBeNull();
    await setup.client.call('agent.stop', { sessionId: lead.agent.sessionId });
    expect((await untilAgent(setup.recorder, member.agent.sessionId, (a) => a.ledBy === null)).spawnedBy).toBe(lead.agent.sessionId);
  });

  it("is led again when its orchestrator is resumed, and by its new name once that is renamed", async () => {
    const { setup, lead, member } = await crew();
    await setup.client.call('agent.stop', { sessionId: lead.agent.sessionId });
    await untilAgent(setup.recorder, member.agent.sessionId, (a) => a.ledBy === null);
    await setup.client.call('agent.resume', { sessionId: lead.agent.sessionId });
    expect((await untilAgent(setup.recorder, member.agent.sessionId, (a) => a.ledBy !== null)).ledBy).toBe(lead.agent.name);
    await setup.client.call('agent.setName', { sessionId: lead.agent.sessionId, name: 'Renamed lead' });
    expect((await untilAgent(setup.recorder, member.agent.sessionId, (a) => a.ledBy === 'Renamed lead')).ledBy).toBe('Renamed lead');
  });

  it('reaches the user once its orchestrator has ended', async () => {
    const { setup, lead, member } = await crew();
    await member.connection.call('board.needsYou', { token: member.token, reason: 'Still blocked' });
    await setup.client.call('agent.stop', { sessionId: lead.agent.sessionId });
    expect((await untilAgent(setup.recorder, member.agent.sessionId, (a) => a.flag?.to === 'user')).flag?.reason).toBe('Still blocked');
  });

  it('lets the orchestrator pass it on to the user, naming the crew member', async () => {
    const { lead, member } = await crew();
    const passed = await lead.connection.call('board.needsYou', { token: lead.token, reason: 'Skip the flake for 1.4?', via: member.agent.sessionId });
    expect(passed.flag).toMatchObject({ to: 'user', via: 'flaky fixer' });
    await expect(lead.connection.call('board.needsYou', { token: lead.token, reason: 'x', via: lead.agent.sessionId })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
      message: expect.stringMatching(/not an agent you started/),
    });
  });
});

describe('the needs-you settings', () => {
  it('default to explicit requests only, with notifications on but not while the app is in front, and tell every client', async () => {
    const setup = await flagDaemon();
    expect(await setup.client.call('settings.get')).toMatchObject({ needsYouShows: 'explicit', notifications: true, notifyInFront: false });

    const now = await setup.client.call('settings.set', { needsYouShows: 'turns', notifyInFront: true });
    expect(now).toMatchObject({ needsYouShows: 'turns', notifications: true, notifyInFront: true });
    const event = await setup.recorder.waitFor((e: DaemonEvent): e is SettingsUpdatedEvent => e.type === 'settings.updated');
    expect(event.settings).toEqual(now);

    await expect(setup.client.call('settings.set', { needsYouShows: 'all' as 'turns' })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    await expect(setup.client.call('settings.set', { notifications: 'yes' as unknown as boolean })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
  });
});
