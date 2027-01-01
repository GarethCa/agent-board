import { describe, expect, it } from 'vitest';
import { fakeHarnessEnv, type FakeHarnessEnvOptions } from '@agent-board/fake-harness';
import { WOKE_FROM_SUMMARY_NOTICE } from '../src/agents.ts';
import type { Agent, DaemonEvent, HookEvent } from '../src/protocol.ts';
import { connectTestClient, hooksAs, recordEvents, startTestDaemon, tempDataDir, tempRepo } from './helpers.ts';

const SIZE = { cols: 120, rows: 40 };
const turnOver = (seen: Agent) => seen.finishedAt !== null && (seen.state === 'idle' || seen.state === 'waiting');
const flat = (prompt: unknown) => String(prompt).replace(/\s+/g, ' ');

/** An agent that had a turn and was paused, whose Claude opens `resumeMenu` as it wakes. */
async function pausedAgent(resumeMenu: FakeHarnessEnvOptions['resumeMenu'], options: { resumeCompactMs?: number } = {}, beforePause?: (post: ReturnType<typeof hooksAs>) => Promise<void>) {
  const agentEnv = fakeHarnessEnv({ scenario: 'output', home: tempDataDir(), idleNotifyMs: 200, repeat: true, rawInput: true, resumeMenu });
  const log: string[] = [];
  const dataDir = tempDataDir();
  const setup = { dataDir, worktreesDir: tempDataDir(), agentEnv, submitConfirmMs: 300, log: (line: string) => void log.push(line), ...options };
  const daemon = await startTestDaemon(setup);
  const client = await connectTestClient(daemon);
  const recorder = recordEvents(client);
  const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
  const { sessionId } = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Run the tests', ...SIZE });
  await recorder.waitForAgent(sessionId, turnOver);
  await beforePause?.(hooksAs(daemon, dataDir, sessionId));
  await client.call('agent.pause', { sessionId });
  const from = recorder.events.length;
  const submitted = (e: DaemonEvent): e is HookEvent => e.type === 'hook' && e.sessionId === sessionId && e.event === 'UserPromptSubmit';
  return {
    client,
    recorder,
    sessionId,
    from,
    log,
    agent: async () => (await client.call('agent.list')).find((each) => each.sessionId === sessionId)!,
    submitted: () => recorder.waitFor(submitted, from),
    prompts: () => recorder.events.slice(from).filter(submitted).map((e) => flat(e.payload.prompt)),
  };
}

/** Short, a line long enough to be pasted, and one of several lines, pasted in pieces. */
const MESSAGES = [
  ['short', 'Carry on'],
  ['long', `Carry on. ${'Check each step again. '.repeat(40)}`.trim()],
  ['of several lines', Array.from({ length: 12 }, (_, at) => `${at + 1}. Check step ${at + 1} of the plan again.`).join('\n')],
] as const;

describe('a message that wakes an agent whose Claude opens its resume menu', () => {
  it.each(MESSAGES)('reaches it once, the menu answered first: a message %s', async (_kind, text) => {
    const { client, recorder, sessionId, from, log, agent, submitted, prompts } = await pausedAgent(true);

    await client.call('agent.answer', { sessionId, text });

    await submitted();
    // Told on its tile through the turn, and gone after it.
    await recorder.waitForAgent(sessionId, (seen) => seen.notice === WOKE_FROM_SUMMARY_NOTICE, from);
    await recorder.waitForAgent(sessionId, (seen) => turnOver(seen) && seen.notice === null, from);
    expect(prompts()).toEqual([flat(text)]);
    expect((await agent()).unsent).toBeNull();
    expect(log.some((line) => line.includes('picked its summary row'))).toBe(true);
  });

  it.each(MESSAGES)('reaches it once where the menu opens only as it is typed: a message %s', async (_kind, text) => {
    const { client, recorder, sessionId, from, log, agent, submitted, prompts } = await pausedAgent('late');

    await client.call('agent.answer', { sessionId, text });

    await submitted();
    await recorder.waitForAgent(sessionId, turnOver, from);
    expect(prompts()).toEqual([flat(text)]);
    expect((await agent()).unsent).toBeNull();
    expect(log.some((line) => line.includes('typing it once more'))).toBe(true);
  });

  it('is typed at no other menu: that is flagged, and it goes in once the user has answered it', async () => {
    const { client, recorder, sessionId, from, submitted, prompts } = await pausedAgent('other');

    await client.call('agent.answer', { sessionId, text: 'Carry on' });

    const flagged = await recorder.waitForAgent(sessionId, (seen) => seen.flag !== null, from);
    // Nothing of its screen is quoted: that may be old conversation, and a flag can leave the Mac.
    expect(flagged.flag!.reason).toBe('Claude is showing a menu in its terminal. Answer it there, then its message is typed.');
    expect(prompts()).toEqual([]);

    await client.call('session.write', { sessionId, data: '\r' });
    await submitted();
    const done = await recorder.waitForAgent(sessionId, (seen) => turnOver(seen) && seen.flag === null, from);
    expect(done.unsent).toBeNull();
    expect(prompts()).toEqual(['Carry on']);
  });

  it('goes in once a menu of another kind is answered with a number, which is no draft at its prompt', async () => {
    const { client, recorder, sessionId, from, submitted, prompts } = await pausedAgent('other');
    await client.call('agent.answer', { sessionId, text: 'Carry on' });
    await recorder.waitForAgent(sessionId, (seen) => seen.flag !== null, from);

    await client.call('session.write', { sessionId, data: '2' });

    await submitted();
    await recorder.waitForAgent(sessionId, (seen) => turnOver(seen) && seen.flag === null, from);
    expect(prompts()).toEqual(['Carry on']);
  });

  it('is flagged while a compaction goes on past its time, and typed once that ends', async () => {
    const { client, recorder, sessionId, from, submitted, prompts } = await pausedAgent('slow', { resumeCompactMs: 500 });

    await client.call('agent.answer', { sessionId, text: 'Carry on' });

    const flagged = await recorder.waitForAgent(sessionId, (seen) => seen.flag !== null, from);
    expect(flagged.flag!.reason).toContain('still compacting');
    expect(prompts()).toEqual([]);
    await submitted();
    await recorder.waitForAgent(sessionId, (seen) => turnOver(seen) && seen.flag === null, from);
    expect(prompts()).toEqual(['Carry on']);
  });

  it('is typed after a compaction cut short, once its time is up and the prompt shows nothing under way', async () => {
    const { client, sessionId, submitted, prompts } = await pausedAgent('cut-short', { resumeCompactMs: 1_000 });
    await client.call('agent.answer', { sessionId, text: 'Carry on' });
    await submitted();
    expect(prompts()).toEqual(['Carry on']);
  });

  it('does not wait on a compaction its last session never finished', async () => {
    const { client, sessionId, submitted, prompts } = await pausedAgent(false, {}, (post) => post({ hook_event_name: 'PreCompact', trigger: 'manual' }));
    // Its compaction may take a minute: well inside that, or the wait for its prompt gives up.
    await client.call('agent.answer', { sessionId, text: 'Carry on' });
    await submitted();
    expect(prompts()).toEqual(['Carry on']);
  });

  it('asks the user, not its orchestrator, to answer a menu', async () => {
    const agentEnv = fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir(), idleNotifyMs: 200, rawInput: true, resumeMenu: 'other' });
    const daemon = await startTestDaemon({ worktreesDir: tempDataDir(), agentEnv, submitConfirmMs: 300 });
    const client = await connectTestClient(daemon);
    const recorder = recordEvents(client);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    const lead = await client.call('agent.spawn', { zoneId: zone.id, name: 'lead', prompt: 'Print your board identity', ...SIZE });
    await client.call('session.attach', { sessionId: lead.sessionId });
    await recorder.waitForText(lead.sessionId, ':end\r\n');
    const token = /identity:(.*):end\r\n/.exec(recorder.screenText(lead.sessionId))![1]!;
    const asLead = await connectTestClient(daemon);
    const { sessionId } = await asLead.call('orchestrator.spawn', { token, name: 'worker', prompt: 'Run the tests' });
    await recorder.waitForAgent(sessionId, turnOver);
    await client.call('agent.pause', { sessionId });
    const from = recorder.events.length;

    await asLead.call('orchestrator.send', { token, sessionId, text: 'Carry on' });

    const flagged = await recorder.waitForAgent(sessionId, (seen) => seen.flag !== null, from);
    expect(flagged.flag).toMatchObject({ to: 'user', reason: expect.stringContaining('Claude is showing a menu') });
  });
});

describe('an agent resumed with no message, whose Claude opens its resume menu', () => {
  it.each([
    ['once its session is up', true],
    ['before its session is up', false],
  ])('gets the next message, sent %s, the menu answered first', async (_when, up) => {
    const { client, recorder, sessionId, from, agent, submitted, prompts } = await pausedAgent(true);
    await client.call('agent.resume', { sessionId });
    if (up) await recorder.waitFor((e): e is HookEvent => e.type === 'hook' && e.sessionId === sessionId && e.event === 'SessionStart', from);

    await client.call('agent.answer', { sessionId, text: 'Carry on' });

    await submitted();
    await recorder.waitForAgent(sessionId, turnOver, from);
    expect(prompts()).toEqual(['Carry on']);
    expect((await agent()).unsent).toBeNull();
  });

  it('gets the next message where the menu opened only after it was up', async () => {
    const { client, recorder, sessionId, from, log, agent, submitted, prompts } = await pausedAgent('late');
    await client.call('agent.resume', { sessionId });
    await client.call('session.attach', { sessionId });
    await recorder.waitForText(sessionId, 'Resume from summary');
    await expect.poll(() => log.some((line) => line.includes('showed a menu after it was up'))).toBe(true);
    // Left to the user while nothing waits.
    expect(recorder.events.slice(from).some((e) => e.type === 'hook' && e.event === 'PreCompact')).toBe(false);

    await client.call('agent.answer', { sessionId, text: 'Carry on' });

    await submitted();
    await recorder.waitForAgent(sessionId, turnOver, from);
    expect(prompts()).toEqual(['Carry on']);
    expect((await agent()).unsent).toBeNull();
  });

  it('is left at the menu, unflagged, while nothing waits for it', async () => {
    const { client, sessionId, log, agent, recorder, from } = await pausedAgent(true);
    await client.call('agent.resume', { sessionId });
    await recorder.waitFor((e): e is HookEvent => e.type === 'hook' && e.sessionId === sessionId && e.event === 'SessionStart', from);
    // Longer than a menu is given before it is flagged.
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    expect((await agent()).flag).toBeNull();
    expect(log.some((line) => line.includes('resume menu'))).toBe(false);
    expect(recorder.events.slice(from).some((e) => e.type === 'hook' && e.event === 'PreCompact')).toBe(false);
  });

  it.each([
    ['its menu up', true],
    ['its menu opening late', 'late'],
  ] as const)('gets the next message after an app restart brought it back, %s', async (_when, resumeMenu) => {
    const [dataDir, worktreesDir] = [tempDataDir(), tempDataDir()];
    const agentEnv = fakeHarnessEnv({ scenario: 'output', home: tempDataDir(), idleNotifyMs: 200, repeat: true, rawInput: true, resumeMenu });
    const options = { dataDir, worktreesDir, agentEnv, submitConfirmMs: 300, resumeAfterRestart: true };
    const first = await startTestDaemon(options);
    const before = await connectTestClient(first);
    const zone = await before.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    const { sessionId } = await before.call('agent.spawn', { zoneId: zone.id, prompt: 'Run the tests', ...SIZE });
    await recordEvents(before).waitForAgent(sessionId, turnOver);
    await first.stop();

    const client = await connectTestClient(await startTestDaemon(options));
    const recorder = recordEvents(client);
    expect(await client.call('daemon.afterRestart')).toMatchObject({ agents: [expect.any(String)], notResumed: [] });
    await client.call('session.attach', { sessionId });
    await recorder.waitForText(sessionId, 'Resume from summary');
    // As it is drawn, or a moment later: not lost either way.
    await new Promise((resolve) => setTimeout(resolve, 500));
    await client.call('agent.answer', { sessionId, text: 'Carry on' });

    const submitted = (e: DaemonEvent): e is HookEvent => e.type === 'hook' && e.sessionId === sessionId && e.event === 'UserPromptSubmit';
    await recorder.waitFor(submitted);
    await recorder.waitForAgent(sessionId, turnOver);
    expect(recorder.events.filter(submitted).map((e) => e.payload.prompt)).toEqual(['Carry on']);
  });
});
