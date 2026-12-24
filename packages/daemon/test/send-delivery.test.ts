import { describe, expect, it, vi } from 'vitest';
import { fakeHarnessEnv, McpClient } from '@agent-board/fake-harness';
import { RPC_ERROR, type Agent, type AgentUpdatedEvent, type DaemonEvent } from '../src/protocol.ts';
import { runBoardCommand } from '../src/board-cli.ts';
import { BOARD_SOCKET_ENV, BOARD_TOKEN_ENV } from '../src/board-env.ts';
import { refOf } from '../src/crew-flags.ts';
import { markSender } from '../src/sender-marker.ts';
import { connectTestClient, recordEvents, sendLogLines, startTestDaemon, TEST_CLI_LAUNCHER, tempDataDir, tempRepo, unkeyed } from './helpers.ts';

const SIZE = { cols: 120, rows: 40 };

/** How long after the user's last key at an agent's terminal a send waits, shortened for the tests. */
const USER_IDLE_MS = 400;

/**
 * A daemon whose agents play the fake harnesses' `orchestrate` scenario in one zone. Each
 * fake takes its first typed line as typed, then loses the `loseEnters` Enters after the next one, as a TUI still
 * redrawing does: a message sent then is left typed at its prompt (three are a send's), and the next Enter submits it.
 */
async function sendDaemon(loseEnters = 3, log: (message: string) => void = () => {}, joinQueuedMs = 0) {
  const daemon = await startTestDaemon({
    log,
    worktreesDir: tempDataDir(),
    agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir(), idleNotifyMs: 200, loseEnters, loseEntersAfter: 1, joinQueuedMs }),
    submitConfirmMs: 100,
    userIdleMs: USER_IDLE_MS,
  });
  const client = await connectTestClient(daemon);
  const recorder = recordEvents(client);
  const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });
  return { daemon, client, recorder, zone };
}

type Setup = Awaited<ReturnType<typeof sendDaemon>>;

async function untilAgent(recorder: Setup['recorder'], sessionId: string, match: (agent: Agent) => boolean): Promise<Agent> {
  const event = await recorder.waitFor(
    (e: DaemonEvent): e is AgentUpdatedEvent => e.type === 'agent.updated' && e.agent.sessionId === sessionId && match(e.agent),
  );
  return event.agent;
}

/** `text` as the lead sent it: headed with its sender mark. */
const sentBy = (lead: Agent, text: string) => markSender('send', lead.name, refOf(lead), text);

/**
 * An agent connected as itself, its board token presented, and a worker it started in its zone (`orchestrator.spawn`),
 * so the lead may act on it, that has finished its first turn: the next message typed at the worker loses its Enters.
 */
async function leadAndWorker(setup: Setup, workerPrompt = 'Write the handover') {
  const { daemon, client, recorder, zone } = setup;
  const lead = await client.call('agent.spawn', { zoneId: zone.id, name: 'lead', prompt: 'Print your board identity', ...SIZE });
  await client.call('session.attach', { sessionId: lead.sessionId });
  await recorder.waitForText(lead.sessionId, ':end\r\n');
  const token = /identity:(.*):end\r\n/.exec(recorder.screenText(lead.sessionId))![1]!;
  const connection = await connectTestClient(daemon);
  await connection.call('board.identify', { token });
  const worker = await connection.call('orchestrator.spawn', { token, zoneId: zone.id, name: 'worker', prompt: workerPrompt });
  await client.call('session.resize', { sessionId: worker.sessionId, ...SIZE });
  await client.call('session.attach', { sessionId: worker.sessionId });
  return { lead, token, connection, worker, ref: `agent:${worker.sessionId.slice(0, 8)}` };
}

/** Runs `agent-board <command> <args>` as the agent holding `token`, and says what it printed and how it exited. */
async function board(setup: Setup, token: string, command: string, args: string[]) {
  let out = '';
  const io = { out: (text: string) => (out += text), err: (text: string) => (out += text), env: { [BOARD_SOCKET_ENV]: setup.daemon.socketPath, [BOARD_TOKEN_ENV]: token } };
  const code = await runBoardCommand(command, args, io);
  return { code, out };
}

describe('a send whose Enter never starts a turn', () => {
  it('says it was typed at the prompt but not sent, never that it was sent', async () => {
    const setup = await sendDaemon();
    const { token, connection, worker, ref } = await leadAndWorker(setup);
    await connection.call('orchestrator.wait', { token, sessionIds: [worker.sessionId] });

    await expect(connection.call('orchestrator.send', { token, sessionId: worker.sessionId, text: 'Also add a test' })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
      message: expect.stringMatching(new RegExp(`^worker: your message was typed at its prompt but not sent \\(no turn started on it after 3 presses of Enter\\)\\. Send it with \`send\` and \`submit: true\` \\(\`agent-board send ${ref} --submit\`\\), or clear it with \`clear: true\` \\(\`--clear\`\\)$`)),
    });
    expect((await setup.client.call('agent.list')).find((a) => a.sessionId === worker.sessionId)).toMatchObject({ unsent: 'A message', state: expect.stringMatching(/idle|waiting/) });
    const [line] = await setup.client.call('orchestrator.activity', { limit: 1 });
    expect(line).toMatchObject({ action: 'send', outcome: 'refused', reason: expect.stringContaining('typed at its prompt but not sent') });
  });

  it('answers a send tried again under its key, while the first is typed and after, with the first: not sent, never queued', async () => {
    const setup = await sendDaemon();
    const { token, connection, worker } = await leadAndWorker(setup);
    await connection.call('orchestrator.wait', { token, sessionIds: [worker.sessionId] });
    const send = () => connection.call('orchestrator.send', { token, sessionId: worker.sessionId, text: 'Also add a test', key: 'send-1' });

    // The second comes while the first is still being typed: told how the first went once it has, not that it waits.
    const tries = await Promise.allSettled([send(), send()]);
    for (const each of tries) expect(each).toMatchObject({ status: 'rejected', reason: { code: RPC_ERROR.invalidParams, message: expect.stringContaining('typed at its prompt but not sent') } });
    await expect(send()).rejects.toThrow(/typed at its prompt but not sent/);
    // Typed once: the one message left at its prompt.
    expect(setup.recorder.screenText(worker.sessionId).split('Also add a test')).toHaveLength(2);
  });

  it('answers a delivered send tried again under its key with the first, typing nothing again', async () => {
    const setup = await sendDaemon(0);
    const { lead, token, connection, worker } = await leadAndWorker(setup);
    await connection.call('orchestrator.wait', { token, sessionIds: [worker.sessionId] });
    const send = () => connection.call('orchestrator.send', { token, sessionId: worker.sessionId, text: 'Also add a test', key: 'send-2' });

    const [first, again] = await Promise.all([send(), send()]);
    expect(first).toMatchObject({ delivery: 'started' });
    expect(first.duplicate).toBeUndefined();
    expect(again).toMatchObject({ delivery: 'started', duplicate: 'delivered' });
    expect(await connection.call('orchestrator.wait', { token, sessionIds: [worker.sessionId] })).toMatchObject({ timedOut: false });
    expect(await send()).toMatchObject({ duplicate: 'delivered' });
    expect(unkeyed((await connection.call('orchestrator.read', { token, sessionId: worker.sessionId })).text)).toBe(`Done: ${sentBy(lead, 'Also add a test')}.`);
  });

  it('sends one refused with nothing typed afresh when tried again under its key, and once accepted never again', async () => {
    const setup = await sendDaemon(0);
    const { token, connection, worker } = await leadAndWorker(setup);
    await connection.call('orchestrator.wait', { token, sessionIds: [worker.sessionId] });
    const send = () => connection.call('orchestrator.send', { token, sessionId: worker.sessionId, text: 'Also add a test', key: 'send-3' });
    await setup.client.call('agent.stop', { sessionId: worker.sessionId });
    await expect(send()).rejects.toThrow('worker has ended');
    await setup.client.call('agent.resume', { sessionId: worker.sessionId });
    await untilAgent(setup.recorder, worker.sessionId, (seen) => seen.endedAt === null && /^(idle|waiting)$/.test(seen.state));

    const sent = await send();
    expect(sent.duplicate).toBeUndefined();
    expect(await send()).toMatchObject({ duplicate: expect.any(String) });
    await connection.call('orchestrator.wait', { token, sessionIds: [worker.sessionId] });
    expect(await send()).toMatchObject({ duplicate: 'delivered' });
    const prompts = setup.recorder.events.filter((each) => each.type === 'hook' && each.sessionId === worker.sessionId && each.event === 'UserPromptSubmit');
    expect(prompts.filter((each) => JSON.stringify(each).includes('Also add a test'))).toHaveLength(1);
  });

  it('says so in the CLI, exiting 1, after an interrupt as before it', async () => {
    const setup = await sendDaemon();
    const { token, connection, worker, ref } = await leadAndWorker(setup, 'Work slowly');
    await untilAgent(setup.recorder, worker.sessionId, (seen) => seen.state === 'running');
    expect(await connection.call('orchestrator.interrupt', { token, sessionId: worker.sessionId })).toMatchObject({ state: 'idle' });

    const sent = await board(setup, token, 'send', [ref, '--', 'Do it faster']);
    expect(sent).toMatchObject({ code: 1, out: expect.stringContaining('typed at its prompt but not sent') });
    expect(sent.out).not.toMatch(/Sent to/);
  });

  it('is sent with --submit, which says its turn started', async () => {
    const setup = await sendDaemon();
    const { lead, token, connection, worker, ref } = await leadAndWorker(setup);
    await connection.call('orchestrator.wait', { token, sessionIds: [worker.sessionId] });
    await expect(connection.call('orchestrator.send', { token, sessionId: worker.sessionId, text: 'Also add a test' })).rejects.toThrow(/not sent/);

    const submitted = await board(setup, token, 'send', [ref, '--submit']);
    expect(submitted).toMatchObject({ code: 0, out: expect.stringMatching(/^Sent what was typed at its prompt: agent:/) });
    expect(await connection.call('orchestrator.wait', { token, sessionIds: [worker.sessionId] })).toMatchObject({ timedOut: false });
    expect(unkeyed((await connection.call('orchestrator.read', { token, sessionId: worker.sessionId })).text)).toBe(`Done: ${sentBy(lead, 'Also add a test')}.`);
    expect((await setup.client.call('agent.list')).find((a) => a.sessionId === worker.sessionId)?.unsent).toBeNull();
  });

  it('stays unsent when the Enters of --submit are lost too, so the next message is never typed onto it', async () => {
    const setup = await sendDaemon(6);
    const { lead, token, connection, worker, ref } = await leadAndWorker(setup);
    await connection.call('orchestrator.wait', { token, sessionIds: [worker.sessionId] });
    await expect(connection.call('orchestrator.send', { token, sessionId: worker.sessionId, text: 'Also add a test' })).rejects.toThrow(/not sent/);

    expect(await board(setup, token, 'send', [ref, '--submit'])).toMatchObject({
      code: 1,
      out: expect.stringContaining("worker's unsent message was not sent (no turn started on it after 3 presses of Enter): it is still at its prompt. Try `submit: true` (--submit) again, or `clear: true` (--clear)"),
    });
    expect((await setup.client.call('agent.list')).find((a) => a.sessionId === worker.sessionId)?.unsent).toBe('A message');
    await expect(connection.call('orchestrator.send', { token, sessionId: worker.sessionId, text: 'Rename the file' })).rejects.toThrow(/never sent: send or clear it first/);

    // The next Enter lands.
    expect(await board(setup, token, 'send', [ref, '--submit'])).toMatchObject({ code: 0, out: expect.stringMatching(/^Sent what was typed at its prompt/) });
    expect(await connection.call('orchestrator.wait', { token, sessionIds: [worker.sessionId] })).toMatchObject({ timedOut: false });
    expect(unkeyed((await connection.call('orchestrator.read', { token, sessionId: worker.sessionId })).text)).toBe(`Done: ${sentBy(lead, 'Also add a test')}.`);
  });

  it('says a send that wakes a paused agent is waking it, not sent: it is typed once the agent is up', async () => {
    const setup = await sendDaemon(0);
    const { lead, token, connection, worker, ref } = await leadAndWorker(setup);
    await connection.call('orchestrator.wait', { token, sessionIds: [worker.sessionId] });
    await connection.call('orchestrator.pause', { token, sessionId: worker.sessionId });
    await untilAgent(setup.recorder, worker.sessionId, (seen) => seen.state === 'hibernated');

    expect(await board(setup, token, 'send', [ref, '--', 'Rename the file'])).toMatchObject({ code: 0, out: expect.stringMatching(/^Waking it with the message, typed once it's up: /) });
    expect(await connection.call('orchestrator.wait', { token, sessionIds: [worker.sessionId] })).toMatchObject({ timedOut: false });
    expect(unkeyed((await connection.call('orchestrator.read', { token, sessionId: worker.sessionId })).text)).toBe(`Done: ${sentBy(lead, 'Rename the file')}.`);
  });

  it('is cleared with --clear: its flag goes, and the next message goes up alone', async () => {
    const setup = await sendDaemon();
    const { lead, token, connection, worker, ref } = await leadAndWorker(setup);
    await connection.call('orchestrator.wait', { token, sessionIds: [worker.sessionId] });
    await expect(connection.call('orchestrator.send', { token, sessionId: worker.sessionId, text: 'Also add a test' })).rejects.toThrow(/not sent/);
    expect((await setup.client.call('agent.list')).find((a) => a.sessionId === worker.sessionId)?.flag).toMatchObject({ reason: expect.stringContaining('not sent') });

    const cleared = await board(setup, token, 'send', [ref, '--clear']);
    expect(cleared).toMatchObject({ code: 0, out: expect.stringMatching(/^Pressed Ctrl-U on what was typed at its prompt: agent:/) });
    expect((await setup.client.call('agent.list')).find((a) => a.sessionId === worker.sessionId)).toMatchObject({ unsent: null, flag: null });

    // It says what the worker reads: the message headed with the lead's sender mark.
    const sent = await board(setup, token, 'send', [ref, '--', 'Rename the file']);
    expect(sent).toMatchObject({ code: 0, out: expect.stringMatching(/^Sent to /) });
    expect(unkeyed(sent.out)).toContain(`\nIt reads: ${sentBy(lead, 'Rename the file')}`);
    expect(await connection.call('orchestrator.wait', { token, sessionIds: [worker.sessionId] })).toMatchObject({ timedOut: false });
    expect(unkeyed((await connection.call('orchestrator.read', { token, sessionId: worker.sessionId })).text)).toBe(`Done: ${sentBy(lead, 'Rename the file')}.`);
  });

  it('is sent or cleared over the MCP send tool too, saying how it went', async () => {
    const setup = await sendDaemon();
    const { token, connection, worker, ref } = await leadAndWorker(setup);
    await connection.call('orchestrator.wait', { token, sessionIds: [worker.sessionId] });
    const mcp = new McpClient(
      { command: TEST_CLI_LAUNCHER.command, args: [...TEST_CLI_LAUNCHER.args, 'mcp'], env: { ...process.env, AGENT_BOARD_SOCKET: setup.daemon.socketPath, AGENT_BOARD_IDENTITY: token } },
      tempDataDir(),
    );

    expect(await mcp.callTool('send', { agent: ref, text: 'Also add a test' })).toMatchObject({ isError: true, text: expect.stringContaining('not sent') });
    expect(await mcp.callTool('send', { agent: ref, submit: true, clear: true })).toMatchObject({ isError: true, text: expect.stringContaining('one of') });
    expect(await mcp.callTool('send', { agent: ref, submit: true })).toMatchObject({ isError: false, text: expect.stringMatching(/^Sent what was typed at its prompt/) });
    await connection.call('orchestrator.wait', { token, sessionIds: [worker.sessionId] });
    expect(await mcp.callTool('send', { agent: ref, clear: true })).toMatchObject({ isError: true, text: expect.stringContaining('has no unsent message at its prompt') });
  });

  it('refuses --submit and --clear with nothing unsent, with a message too, or for an agent out of reach', async () => {
    const setup = await sendDaemon();
    const { token, connection, worker, ref } = await leadAndWorker(setup);
    await connection.call('orchestrator.wait', { token, sessionIds: [worker.sessionId] });

    await expect(connection.call('orchestrator.send', { token, sessionId: worker.sessionId, submit: true })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
      message: 'worker has no unsent message at its prompt',
    });
    expect(await board(setup, token, 'send', [ref, '--submit', '--', 'Also'])).toMatchObject({ code: 2, out: expect.stringContaining('--submit and --clear take no message') });
    await expect(connection.call('orchestrator.send', { token, sessionId: worker.sessionId, text: 'Also', clear: true })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
    });

  });
});

describe('a send while the user is typing at the prompt', () => {
  /** The worker as the board lists it now. */
  const listed = async (setup: Setup, sessionId: string) => (await setup.client.call('agent.list')).find((a) => a.sessionId === sessionId)!;

  it('is queued, never typed into their draft, and goes as a message of its own after the one they send', async () => {
    const setup = await sendDaemon(0);
    const { lead, token, connection, worker, ref } = await leadAndWorker(setup);
    await connection.call('orchestrator.wait', { token, sessionIds: [worker.sessionId] });
    await setup.client.call('session.write', { sessionId: worker.sessionId, data: 'weird issue' });

    const sent = await board(setup, token, 'send', [ref, '--', 'Rename the file']);
    expect(sent).toMatchObject({ code: 0, out: expect.stringMatching(/^Queued, not sent: the user is typing at its prompt\. Sent as a message of its own once they stop: /) });
    expect(await listed(setup, worker.sessionId)).toMatchObject({ messagesWaiting: 1, unsent: null });
    // Long after their last key, their draft is still theirs: nothing is typed onto it.
    await new Promise((resolve) => setTimeout(resolve, USER_IDLE_MS * 2));
    expect(setup.recorder.screenText(worker.sessionId)).not.toContain('Rename the file');

    await setup.client.call('session.write', { sessionId: worker.sessionId, data: ' here\r' });
    await untilAgent(setup.recorder, worker.sessionId, (seen) => seen.lastMessage === 'Done: weird issue here.');
    await untilAgent(setup.recorder, worker.sessionId, (seen) => unkeyed(seen.lastMessage ?? '') === `Done: ${sentBy(lead, 'Rename the file')}.`);
    expect(await listed(setup, worker.sessionId)).toMatchObject({ messagesWaiting: 0, unsent: null });
  });

  it('waits for the user to stop typing, though they cleared their line, then goes', async () => {
    const setup = await sendDaemon(0);
    const { lead, token, connection, worker } = await leadAndWorker(setup);
    await connection.call('orchestrator.wait', { token, sessionIds: [worker.sessionId] });
    await setup.client.call('session.write', { sessionId: worker.sessionId, data: 'never mind\x15' });

    expect(await connection.call('orchestrator.send', { token, sessionId: worker.sessionId, text: 'Rename the file' })).toMatchObject({ delivery: 'queued-while-typing' });
    await untilAgent(setup.recorder, worker.sessionId, (seen) => unkeyed(seen.lastMessage ?? '') === `Done: ${sentBy(lead, 'Rename the file')}.`);
  });

  it('goes at once to an empty prompt the user has not typed at lately', async () => {
    const setup = await sendDaemon(0);
    const { token, connection, worker } = await leadAndWorker(setup);
    await connection.call('orchestrator.wait', { token, sessionIds: [worker.sessionId] });

    expect(await connection.call('orchestrator.send', { token, sessionId: worker.sessionId, text: 'Rename the file' })).toMatchObject({ delivery: 'started' });
  });
});

/** How long the fake Claude stays busy after a turn's Stop before it takes the lines queued in it, as one prompt. */
const JOIN_QUEUED_MS = 600;

describe('a send queued until a turn ends that the user typed in', () => {
  /** An agent at work on its first turn, sent `Rename the file` by its lead mid-turn: kept until that turn ends. */
  async function sendMidTurn() {
    const setup = await sendDaemon(0, () => {}, JOIN_QUEUED_MS);
    const { lead, token, connection, worker } = await leadAndWorker(setup, 'Work slowly');
    await vi.waitFor(async () => expect((await setup.client.call('agent.list')).find((a) => a.sessionId === worker.sessionId)!.state).toMatch(/^(running|thinking)$/), {
      timeout: 5_000,
    });
    const queue = async () =>
      expect(await connection.call('orchestrator.send', { token, sessionId: worker.sessionId, text: 'Rename the file' })).toMatchObject({ delivery: 'queued-after-turn' });
    return { setup, lead, worker, queue };
  }

  it('waits for the line they sent mid-turn to start a turn of its own, then goes alone after it', async () => {
    const { setup, lead, worker, queue } = await sendMidTurn();
    await setup.client.call('session.write', { sessionId: worker.sessionId, data: 'my line\r' });
    await queue();

    await untilAgent(setup.recorder, worker.sessionId, (seen) => seen.lastMessage === 'Slow work done.');
    const mine = await untilAgent(setup.recorder, worker.sessionId, (seen) => seen.lastMessage?.startsWith('Done: ') === true);
    expect(mine.lastMessage).toBe('Done: my line.');
    await untilAgent(setup.recorder, worker.sessionId, (seen) => unkeyed(seen.lastMessage ?? '') === `Done: ${sentBy(lead, 'Rename the file')}.`);
  });

  it('waits on a line they typed mid-turn and have not sent, past its end, then goes after the one they send', async () => {
    const { setup, lead, worker, queue } = await sendMidTurn();
    await setup.client.call('session.write', { sessionId: worker.sessionId, data: 'my line' });
    await queue();

    await untilAgent(setup.recorder, worker.sessionId, (seen) => seen.lastMessage === 'Slow work done.');
    await new Promise((resolve) => setTimeout(resolve, JOIN_QUEUED_MS + USER_IDLE_MS * 2));
    expect(setup.recorder.screenText(worker.sessionId)).not.toContain('Rename the file');

    await setup.client.call('session.write', { sessionId: worker.sessionId, data: ' here\r' });
    const mine = await untilAgent(setup.recorder, worker.sessionId, (seen) => seen.lastMessage?.startsWith('Done: ') === true);
    expect(mine.lastMessage).toBe('Done: my line here.');
    await untilAgent(setup.recorder, worker.sessionId, (seen) => unkeyed(seen.lastMessage ?? '') === `Done: ${sentBy(lead, 'Rename the file')}.`);
  });

  it('waits on a draft of several lines at its prompt after the turn, through a ⌘⌫ that clears only its last line', async () => {
    const { setup, lead, worker, queue } = await sendMidTurn();
    await setup.client.call('session.write', { sessionId: worker.sessionId, data: 'my line' });
    await queue();

    await untilAgent(setup.recorder, worker.sessionId, (seen) => seen.lastMessage === 'Slow work done.');
    // Shift+Enter twice, a word begun on the third line, and ⌘⌫ (Ctrl-U) to take it back: the first line stays.
    await setup.client.call('session.write', { sessionId: worker.sessionId, data: '\x1b\r\x1b\rand' });
    await setup.client.call('session.write', { sessionId: worker.sessionId, data: '\x15' });
    await new Promise((resolve) => setTimeout(resolve, JOIN_QUEUED_MS + USER_IDLE_MS * 2));
    expect(setup.recorder.screenText(worker.sessionId)).not.toContain('Rename the file');

    await setup.client.call('session.write', { sessionId: worker.sessionId, data: 'here\r' });
    const mine = await untilAgent(setup.recorder, worker.sessionId, (seen) => seen.lastMessage?.startsWith('Done: ') === true);
    expect(mine.lastMessage).toBe('Done: my line\n\nhere.');
    await untilAgent(setup.recorder, worker.sessionId, (seen) => unkeyed(seen.lastMessage ?? '') === `Done: ${sentBy(lead, 'Rename the file')}.`);
  });
});

describe("a send, in the daemon's log", () => {
  /** A daemon whose log is kept, with sends as above and none of their Enters lost unless `loseEnters` says. */
  async function loggedSends(loseEnters = 0) {
    const logs: string[] = [];
    const setup = await sendDaemon(loseEnters, (message) => void logs.push(message));
    const sendsTo = (sessionId: string) => sendLogLines(logs, sessionId);
    /** What became of the draft at the agent's prompt, sent on or cleared. */
    const draftAt = (sessionId: string) => logs.filter((message) => message.startsWith(`send draft at ${sessionId}: `));
    return { setup, sendsTo, draftAt };
  }

  it('to an agent at its prompt says Sent only once the turn started on it is logged', async () => {
    const { setup, sendsTo } = await loggedSends();
    const { lead, token, connection, worker, ref } = await leadAndWorker(setup);
    await connection.call('orchestrator.wait', { token, sessionIds: [worker.sessionId] });

    expect(await board(setup, token, 'send', [ref, '--', 'Rename the file'])).toMatchObject({ code: 0, out: expect.stringMatching(/^Sent to /) });

    expect(sendsTo(worker.sessionId)).toEqual([['15: typing at its prompt', '15: turn started on it']]);
    expect(await connection.call('orchestrator.wait', { token, sessionIds: [worker.sessionId] })).toMatchObject({ timedOut: false });
    expect(unkeyed((await connection.call('orchestrator.read', { token, sessionId: worker.sessionId })).text)).toBe(`Done: ${sentBy(lead, 'Rename the file')}.`);
  });

  it('left typed at the prompt with no turn started on it is logged as a draft, and why', async () => {
    const { setup, sendsTo } = await loggedSends(3);
    const { token, connection, worker } = await leadAndWorker(setup);
    await connection.call('orchestrator.wait', { token, sessionIds: [worker.sessionId] });

    await expect(connection.call('orchestrator.send', { token, sessionId: worker.sessionId, text: 'Also add a test' })).rejects.toThrow(/not sent/);

    expect(sendsTo(worker.sessionId)).toEqual([['15: typing at its prompt', '15: left as a draft at its prompt: no turn started on it after 3 presses of Enter']]);
  });

  it("logs a message from the app's composer by its own id, as it logs a send", async () => {
    const { setup, sendsTo } = await loggedSends();
    const { token, connection, worker } = await leadAndWorker(setup);
    await connection.call('orchestrator.wait', { token, sessionIds: [worker.sessionId] });

    expect(await setup.client.call('agent.answer', { sessionId: worker.sessionId, text: 'Rename the file' })).toEqual({ queued: false });
    expect(sendsTo(worker.sessionId)).toEqual([['15: typing at its prompt', '15: turn started on it']]);
  });

  it("logs what became of a draft: sent on by --submit", async () => {
    const { setup, draftAt } = await loggedSends(3);
    const { token, connection, worker } = await leadAndWorker(setup);
    await connection.call('orchestrator.wait', { token, sessionIds: [worker.sessionId] });
    await expect(connection.call('orchestrator.send', { token, sessionId: worker.sessionId, text: 'Also add a test' })).rejects.toThrow(/not sent/);

    await connection.call('orchestrator.send', { token, sessionId: worker.sessionId, submit: true });
    expect(draftAt(worker.sessionId)).toEqual([`send draft at ${worker.sessionId}: sent, turn started on it`]);
  });

  it('logs a draft cleared', async () => {
    const { setup, draftAt } = await loggedSends(3);
    const { token, connection, worker } = await leadAndWorker(setup);
    await connection.call('orchestrator.wait', { token, sessionIds: [worker.sessionId] });
    await expect(connection.call('orchestrator.send', { token, sessionId: worker.sessionId, text: 'Also add a test' })).rejects.toThrow(/not sent/);

    await connection.call('orchestrator.send', { token, sessionId: worker.sessionId, clear: true });
    expect(draftAt(worker.sessionId)).toEqual([`send draft at ${worker.sessionId}: cleared`]);
  });
});
