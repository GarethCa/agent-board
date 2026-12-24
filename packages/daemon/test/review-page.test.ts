import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { fakeHarnessEnv, McpClient } from '@agent-board/fake-harness';
import { createFakeGitHub, FAKE_GITHUB_STATE, type FakeGitHubState } from '@agent-board/tracker/testing';
import { runBoardCommand } from '../src/board-cli.ts';
import { BOARD_SOCKET_ENV, BOARD_TOKEN_ENV } from '../src/board-env.ts';
import { RPC_ERROR, type DaemonEvent, type ReviewPageUpdatedEvent } from '../src/protocol.ts';
import { paneIds } from '../src/pane-layout.ts';
import { connectTestClient, recordEvents, startTestDaemon, TEST_CLI_LAUNCHER, tempDataDir, tempRepo } from './helpers.ts';

type Client = Awaited<ReturnType<typeof connectTestClient>>;

/** A fake `gh` that sees only these pull requests, and their repos. */
function fakeGh(pullRequests: FakeGitHubState['pullRequests'] = []) {
  const github = createFakeGitHub({ ...FAKE_GITHUB_STATE, repos: pullRequests.map(({ repo }) => ({ nameWithOwner: repo, description: null })), pullRequests });
  onTestFinished(github.dispose);
  return github.gh;
}

/**
 * A daemon with one zone and two agents in it that printed their board tokens, each connected as itself. Its `gh` finds
 * no pull request unless one is given, so a page's commit stays null.
 */
async function agentsOnBoard(dataDir = tempDataDir(), gh = fakeGh()) {
  const daemon = await startTestDaemon({ dataDir, worktreesDir: tempDataDir(), agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir() }), gh });
  const client = await connectTestClient(daemon);
  const recorder = recordEvents(client);
  const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });
  const start = async () => {
    const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Print your board identity', cols: 120, rows: 40 });
    await client.call('session.attach', { sessionId: agent.sessionId });
    await recorder.waitForText(agent.sessionId, ':end\r\n');
    const token = /identity:(.*):end\r\n/.exec(recorder.screenText(agent.sessionId))![1]!;
    const connection = await connectTestClient(daemon);
    await connection.call('board.identify', { token });
    return { agent, token, connection };
  };
  const me = await start();
  const other = await start();
  return { daemon, client, recorder, zone, me, other };
}

const PR = 'northwind/checkout#2184';
const REVIEW = {
  pr: PR,
  verdict: 'changes',
  round: 1,
  tabs: [
    {
      name: 'Findings',
      icon: 'bug',
      blocks: [
        {
          kind: 'findings',
          items: [
            { id: 'f1', severity: 'blocker', title: 'Retry can charge twice', file: 'src/payments/charge.ts', line: 88, why: 'No idempotency key.' },
            { id: 'f2', severity: 'minor', title: 'Typo', file: 'README.md', line: 3, why: 'Spelling.' },
          ],
        },
        { kind: 'rounds' },
      ],
    },
  ],
  buttons: [{ id: 'request-changes', label: 'Request changes', primary: true, confirm: true }],
};

const reviewsOf = (client: Client, sessionId?: string) => client.call('reviewPage.read', sessionId === undefined ? undefined : { sessionId });

describe("an agent's review page", () => {
  it('is written by the agent, keyed by its pull request, reaches the windows, and is read back', async () => {
    const { client, recorder, me } = await agentsOnBoard();
    expect(await reviewsOf(client)).toEqual([]);

    const written = await me.connection.call('board.setReview', { token: me.token, ...REVIEW, pr: 'Northwind/Checkout#2184' });
    expect(written).toMatchObject({ sessionId: me.agent.sessionId, pr: PR, verdict: 'changes', round: 1, writtenAt: expect.any(String) });
    const event = await recorder.waitFor((e: DaemonEvent): e is ReviewPageUpdatedEvent => e.type === 'reviewPage.updated' && e.review !== null);
    expect(event).toEqual({ type: 'reviewPage.updated', sessionId: me.agent.sessionId, pr: PR, review: written });
    expect(await reviewsOf(client)).toEqual([written]);
    expect(await reviewsOf(client, me.agent.sessionId)).toEqual([written]);
  });

  it('is given the head commit of its pull request by the daemon', async () => {
    const head = 'b'.repeat(40);
    const pullRequest = { repo: 'northwind/checkout', number: 2184, title: 'Retry a failed charge', headRefName: 'retry', state: 'OPEN' as const, isDraft: false, statusCheckRollup: [], headRefOid: head };
    const { client, recorder, me } = await agentsOnBoard(tempDataDir(), fakeGh([pullRequest]));
    const written = await me.connection.call('board.setReview', { token: me.token, ...REVIEW });
    await recorder.waitFor((e: DaemonEvent): e is ReviewPageUpdatedEvent => e.type === 'reviewPage.updated' && e.review?.commit === head);
    expect(await reviewsOf(client)).toEqual([{ ...written, commit: head }]);
  });

  it('is replaced whole by a new write, its rounds block filled from the earlier ones, and dropped by clear', async () => {
    const { client, recorder, me } = await agentsOnBoard();
    await me.connection.call('board.setReview', { token: me.token, ...REVIEW });
    const second = await me.connection.call('board.setReview', {
      token: me.token,
      pr: PR,
      verdict: 'approve',
      round: 2,
      tabs: [{ name: 'Overview', icon: 'compass', blocks: [{ kind: 'markdown', text: 'Fixed.' }, { kind: 'rounds' }] }],
    });
    expect(second!.buttons).toEqual([]);
    expect(second!.tabs).toEqual([
      {
        name: 'Overview',
        icon: 'compass',
        blocks: [
          { kind: 'markdown', title: null, icon: null, text: 'Fixed.' },
          { kind: 'rounds', title: null, icon: null, rounds: [{ verdict: 'changes', round: 1, findings: { blocker: 1, major: 0, minor: 1 }, writtenAt: expect.any(String) }] },
        ],
      },
    ]);
    expect(await reviewsOf(client)).toEqual([second]);

    expect(await me.connection.call('board.setReview', { token: me.token, pr: PR, clear: true })).toBeNull();
    await recorder.waitFor((e: DaemonEvent): e is ReviewPageUpdatedEvent => e.type === 'reviewPage.updated' && e.review === null);
    expect(await reviewsOf(client)).toEqual([]);
    await expect(me.connection.call('board.setReview', { token: me.token, pr: PR, clear: true })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
      message: `you have no review page of ${PR} to clear`,
    });
    await expect(me.connection.call('board.setReview', { token: me.token, pr: PR, clear: true, verdict: 'approve' } as never)).rejects.toMatchObject({
      message: 'clear takes only pr; leave out verdict',
    });
  });

  it("is the agent's own: naming another agent is refused, and another agent's write on the same pull request is its own page", async () => {
    const { client, me, other } = await agentsOnBoard();
    await expect(me.connection.call('board.setReview', { token: me.token, ...REVIEW, agent: other.agent.sessionId })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
      message: `only an agent writes its own review page; ${other.agent.sessionId} is not you`,
    });
    expect(await reviewsOf(client)).toEqual([]);
    // Naming itself is fine.
    await me.connection.call('board.setReview', { token: me.token, ...REVIEW, agent: me.agent.sessionId });
    await other.connection.call('board.setReview', { token: other.token, ...REVIEW, verdict: 'approve' });
    expect((await reviewsOf(client, me.agent.sessionId)).map((page) => page.verdict)).toEqual(['changes']);
    expect((await reviewsOf(client, other.agent.sessionId)).map((page) => page.verdict)).toEqual(['approve']);
  });

  it('is of the pull request the agent recorded when it names none, or names it by #n', async () => {
    const { me } = await agentsOnBoard();
    const unnamed = Object.fromEntries(Object.entries(REVIEW).filter(([key]) => key !== 'pr'));
    await expect(me.connection.call('board.setReview', { token: me.token, ...unnamed })).rejects.toMatchObject({
      message: 'give pr, as owner/repo#n: you have no pull request recorded to review',
    });
    await me.connection.call('board.record', { token: me.token, kind: 'pr', url: 'https://github.com/northwind/checkout/pull/2184' });
    expect(await me.connection.call('board.setReview', { token: me.token, ...unnamed })).toMatchObject({ pr: PR });
    expect(await me.connection.call('board.setReview', { token: me.token, ...unnamed, pr: '#2184' })).toMatchObject({ pr: PR });
  });

  it('is kept across a daemon restart', async () => {
    const dataDir = tempDataDir();
    const first = await agentsOnBoard(dataDir);
    const written = await first.me.connection.call('board.setReview', { token: first.me.token, ...REVIEW });
    await first.daemon.stop();
    const second = await startTestDaemon({ dataDir, worktreesDir: tempDataDir() });
    expect(await reviewsOf(await connectTestClient(second))).toEqual([written]);
  });

  it('refuses a bad review and keeps the one it had', async () => {
    const { client, me } = await agentsOnBoard();
    const written = await me.connection.call('board.setReview', { token: me.token, ...REVIEW });
    await expect(me.connection.call('board.setReview', { token: me.token, ...REVIEW, verdict: 'lgtm' })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
      message: 'verdict must be one of approve, changes, comment, none',
    });
    expect(await reviewsOf(client)).toEqual([written]);
  });

  it("refuses a shell tile's token: only an agent writes a review page", async () => {
    const daemon = await startTestDaemon();
    const client = await connectTestClient(daemon);
    const recorder = recordEvents(client);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    const pane = paneIds((await client.call('shell.create', { zoneId: zone.id })).layout)[0]!;
    await client.call('session.attach', { sessionId: pane });
    await client.call('session.write', { sessionId: pane, data: 'echo "token:$AGENT_BOARD_IDENTITY:end"\r' });
    await recorder.waitForText(pane, ':end\r\n');
    const token = /token:(.*):end\r\n/.exec(recorder.screenText(pane))![1]!;
    const shellSide = await connectTestClient(daemon);
    await expect(shellSide.call('board.setReview', { token, ...REVIEW })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
      message: 'only an agent writes a review page; this is a shell tile',
    });
  });

  it('is written with `agent-board review`, --pr winning over the file, and cleared', async () => {
    const { daemon, client, me, other } = await agentsOnBoard();
    const env = { [BOARD_SOCKET_ENV]: daemon.socketPath, [BOARD_TOKEN_ENV]: me.token };
    const run = async (...args: string[]) => {
      let out = '';
      const code = await runBoardCommand('review', args, { out: (text) => (out += text), err: (text) => (out += text), env });
      return { code, out };
    };
    const file = join(me.agent.worktree, 'review.json');
    writeFileSync(file, JSON.stringify(REVIEW));
    expect(await run('--file', file)).toEqual({ code: 0, out: `Wrote your review page of ${PR} (changes, round 1), with 1 tab.\n` });
    expect(await run('--file', file, '--pr', 'northwind/web#7')).toMatchObject({ code: 0, out: expect.stringContaining('of northwind/web#7') });
    expect((await reviewsOf(client)).map((page) => page.pr)).toEqual([PR, 'northwind/web#7']);
    // A token in the file is not the caller's: the page is still written as the agent running the command.
    writeFileSync(file, JSON.stringify({ ...REVIEW, token: other.token, verdict: 'approve' }));
    expect(await run('--file', file)).toMatchObject({ code: 0 });
    expect(await reviewsOf(client, other.agent.sessionId)).toEqual([]);
    expect((await reviewsOf(client, me.agent.sessionId)).find((page) => page.pr === PR)!.verdict).toBe('approve');

    expect(await run()).toMatchObject({ code: 2, out: expect.stringContaining('give the review with --file') });
    expect(await run('--clear', '--file', file)).toMatchObject({ code: 2, out: expect.stringContaining('--clear takes no --file') });
    expect(await run('--clear', '--pr', PR)).toEqual({ code: 0, out: `Cleared your review page of ${PR}.\n` });
    expect((await reviewsOf(client)).map((page) => page.pr)).toEqual(['northwind/web#7']);
  });

  it('is written with the set_review tool', async () => {
    const { daemon, client, me } = await agentsOnBoard();
    const mcp = new McpClient(
      { command: TEST_CLI_LAUNCHER.command, args: [...TEST_CLI_LAUNCHER.args, 'mcp'], env: { ...process.env, AGENT_BOARD_SOCKET: daemon.socketPath, AGENT_BOARD_IDENTITY: me.token } },
      tempDataDir(),
    );
    await mcp.initialize();
    expect(await mcp.callTool('set_review', REVIEW)).toEqual({ text: `Wrote your review page of ${PR} (changes, round 1), with 1 tab.`, isError: false });
    expect(await mcp.callTool('set_review', { ...REVIEW, buttons: [{ id: 'merge', label: 'Merge', command: 'gh pr merge' }] })).toMatchObject({ isError: true });
    expect(await mcp.callTool('set_review', { pr: PR, verdict: 'approve', clear: true })).toMatchObject({ text: expect.stringContaining('clear takes only pr'), isError: true });
    expect(await reviewsOf(client)).toHaveLength(1);
    expect(await mcp.callTool('set_review', { pr: PR, clear: true })).toMatchObject({ isError: false });
    expect(await reviewsOf(client)).toEqual([]);
  });
});

describe("a press of a review page's button", () => {
  it('reaches the agent as the user’s message naming the button, and the agent answers it with board.reviewReply', async () => {
    const { client, recorder, me, other } = await agentsOnBoard();
    await me.connection.call('board.setReview', { token: me.token, ...REVIEW });
    await recorder.waitFor((e: DaemonEvent): e is ReviewPageUpdatedEvent => e.type === 'reviewPage.updated' && e.review !== null);

    const press = await client.call('reviewPage.press', { sessionId: me.agent.sessionId, pr: PR, buttonId: 'request-changes', note: 'Keep it short' });
    expect(press).toMatchObject({ buttonId: 'request-changes', findingId: null, label: 'Request changes', note: 'Keep it short', state: 'sent', reply: null });
    await recorder.waitForText(me.agent.sessionId, `press:${press.id}`);
    expect(recorder.screenText(me.agent.sessionId)).not.toContain('Retry can charge twice');
    await expect(client.call('reviewPage.press', { sessionId: me.agent.sessionId, pr: PR, buttonId: 'request-changes' })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
      message: expect.stringContaining('was pressed and is still sent'),
    });

    await expect(other.connection.call('board.reviewReply', { token: other.token, press: press.id, text: 'Done', ok: true })).rejects.toMatchObject({
      message: expect.stringContaining('you have no press'),
    });
    const answered = await me.connection.call('board.reviewReply', {
      token: me.token,
      press: `press:${press.id}`,
      text: 'Requested changes',
      link: 'https://github.com/northwind/checkout/pull/2184#pullrequestreview-1',
      ok: true,
    });
    expect(answered).toMatchObject({ id: press.id, state: 'answered', reply: { text: 'Requested changes', ok: true } });
    expect((await reviewsOf(client))[0]!.presses).toEqual([answered]);
  });

  it('is refused, and not kept, when the agent has written its review again since the user read it', async () => {
    const { client, me } = await agentsOnBoard();
    await me.connection.call('board.setReview', { token: me.token, ...REVIEW });
    const [read] = await reviewsOf(client);
    const press = { sessionId: me.agent.sessionId, pr: PR, buttonId: 'request-changes' };
    await expect(client.call('reviewPage.press', { ...press, writtenAt: '2026-01-01T00:00:00.000Z' })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
      message: expect.stringContaining('rewritten its review since'),
    });
    expect((await reviewsOf(client))[0]!.presses).toEqual([]);
    expect(await client.call('reviewPage.press', { ...press, writtenAt: read!.writtenAt })).toMatchObject({ state: 'sent' });
  });

  it('on a finding names the finding by its id, never its title or why', async () => {
    const { client, recorder, me } = await agentsOnBoard();
    const findings = REVIEW.tabs[0]!.blocks[0]!;
    const asking = {
      ...findings,
      items: findings.items!.map((item) => (item.id === 'f1' ? { ...item, buttons: [{ id: 'ask-maya', label: 'Ask Maya' }] } : item)),
    };
    await me.connection.call('board.setReview', { token: me.token, ...REVIEW, tabs: [{ ...REVIEW.tabs[0]!, blocks: [asking, ...REVIEW.tabs[0]!.blocks.slice(1)] }] });
    const press = await client.call('reviewPage.press', { sessionId: me.agent.sessionId, pr: PR, buttonId: 'ask-maya', findingId: 'f1' });
    expect(press).toMatchObject({ buttonId: 'ask-maya', findingId: 'f1', label: 'Ask Maya', state: 'sent' });
    await recorder.waitForText(me.agent.sessionId, `press:${press.id}`);
    const screen = recorder.screenText(me.agent.sessionId);
    expect(screen).toContain('on finding f1');
    expect(screen).not.toContain('Retry can charge twice');
    expect(screen).not.toContain('No idempotency key');
  });

  it('is answered with `agent-board review reply` and the review_reply tool', async () => {
    const { daemon, client, me } = await agentsOnBoard();
    await me.connection.call('board.setReview', { token: me.token, ...REVIEW, buttons: [...REVIEW.buttons, { id: 'approve', label: 'Approve' }] });
    const first = await client.call('reviewPage.press', { sessionId: me.agent.sessionId, pr: PR, buttonId: 'request-changes' });
    const env = { [BOARD_SOCKET_ENV]: daemon.socketPath, [BOARD_TOKEN_ENV]: me.token };
    const run = async (...args: string[]) => {
      let out = '';
      const code = await runBoardCommand('review', args, { out: (text) => (out += text), err: (text) => (out += text), env });
      return { code, out };
    };
    expect(await run('reply', `press:${first.id}`)).toMatchObject({ code: 2, out: expect.stringContaining('give the press and what you did') });
    expect(await run('--failed', '--pr', PR)).toMatchObject({ code: 2, out: expect.stringContaining('are for `review reply`') });
    expect(await run('reply', `press:${first.id}`, '--failed', '--', 'GitHub', 'refused', 'the', 'review')).toEqual({
      code: 0,
      out: `Answered press:${first.id} ("Request changes"), as not done: the user sees it on your review page.\n`,
    });

    const second = await client.call('reviewPage.press', { sessionId: me.agent.sessionId, pr: PR, buttonId: 'approve' });
    const mcp = new McpClient(
      { command: TEST_CLI_LAUNCHER.command, args: [...TEST_CLI_LAUNCHER.args, 'mcp'], env: { ...process.env, AGENT_BOARD_SOCKET: daemon.socketPath, AGENT_BOARD_IDENTITY: me.token } },
      tempDataDir(),
    );
    await mcp.initialize();
    expect(await mcp.callTool('review_reply', { press: `press:${second.id}`, text: 'Approved' })).toMatchObject({ isError: true, text: expect.stringContaining('give ok') });
    expect(await mcp.callTool('review_reply', { press: `press:${second.id}`, text: 'Approved', link: 'https://github.com/northwind/checkout/pull/2184', ok: true })).toEqual({
      text: `Answered press:${second.id} ("Approve"): the user sees it on your review page.`,
      isError: false,
    });
    const presses = (await reviewsOf(client))[0]!.presses;
    expect(presses.map((press) => [press.buttonId, press.state, press.reply?.ok])).toEqual([
      ['request-changes', 'answered', false],
      ['approve', 'answered', true],
    ]);
  });
});
