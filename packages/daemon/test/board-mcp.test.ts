import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fakeHarnessEnv, McpClient } from '@agent-board/fake-harness';
import { COMMAND_HELP, COMMAND_OPTIONS, runBoardCommand, TOOL_COMMANDS } from '../src/board-cli.ts';
import { waitForAgents } from '../src/board-ops.ts';
import { boardMcpHandlers, BOARD_MCP_INSTRUCTIONS, BOARD_MCP_TOOLS, CREW_HELP_INSTRUCTIONS, ORCHESTRATOR_INSTRUCTIONS, ORCHESTRATOR_MCP_TOOLS } from '../src/board-mcp.ts';
import { DEFAULT_ORCHESTRATOR_WAIT_MS, FIXED_MODELS, PAGE_ICONS, type Agent, type AgentUpdatedEvent, type DaemonEvent, type Harness } from '../src/protocol.ts';
import { connectTestClient, recordEvents, startTestDaemon, TEST_CLI_LAUNCHER, tempDataDir, tempRepo } from './helpers.ts';

const SIZE = { cols: 120, rows: 40 };

/** A daemon whose agents run the fake harnesses' `board` scenario, and a zone to start them in. */
async function boardDaemon() {
  const daemon = await startTestDaemon({
    worktreesDir: tempDataDir(),
    agentEnv: fakeHarnessEnv({ scenario: 'board', home: tempDataDir(), idleNotifyMs: 200 }),
  });
  const client = await connectTestClient(daemon);
  const recorder = recordEvents(client);
  const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });
  return { daemon, client, recorder, zone };
}

/** The command lines of every process under `pid`, however deep. */
function descendants(pid: number): string[] {
  const rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,command='], { encoding: 'utf8' })
    .split('\n')
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
    .filter((match) => match !== null)
    .map(([, child, parent, command]) => ({ pid: Number(child), ppid: Number(parent), command: command! }));
  const under = new Set([pid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const row of rows) {
      if (under.has(row.ppid) && !under.has(row.pid)) {
        under.add(row.pid);
        grew = true;
      }
    }
  }
  return rows.filter((row) => row.pid !== pid && under.has(row.pid)).map((row) => row.command);
}

/** Waits for an update in which the agent matches `match`. */
async function untilAgent(recorder: ReturnType<typeof recordEvents>, sessionId: string, match: (agent: Agent) => boolean): Promise<Agent> {
  const event = await recorder.waitFor(
    (e: DaemonEvent): e is AgentUpdatedEvent => e.type === 'agent.updated' && e.agent.sessionId === sessionId && match(e.agent),
  );
  return event.agent;
}

describe('the board MCP server in an agent', () => {
  it.each<Harness>(['claude', 'codex'])('lets a %s agent learn where it is and set its own status', async (harness) => {
    const { client, recorder, zone } = await boardDaemon();
    const agent = await client.call('agent.spawn', { zoneId: zone.id, harness, prompt: 'Moving session ids to the daemon', ...SIZE });
    await client.call('session.attach', { sessionId: agent.sessionId });

    // First set_status over MCP, then `agent-board status set` in its shell.
    for (const progress of [10, 20]) {
      const updated = await untilAgent(recorder, agent.sessionId, (seen) => seen.status?.progress === progress);
      expect(updated.status).toMatchObject({ summary: 'Moving session ids to the daemon', progress });
    }
    // A Claude agent's MCP calls went to the daemon over HTTP: it started no `agent-board mcp` of its own.
    // Codex keeps its stdio server until a real Codex has been seen calling the HTTP one.
    const { pid } = (await client.call('session.list')).find((session) => session.id === agent.sessionId)!;
    expect(descendants(pid).filter((command) => / mcp$/.test(command))).toHaveLength(harness === 'claude' ? 0 : 1);

    await recorder.waitForText(agent.sessionId, 'I know where I am.');
    const screen = recorder.screenText(agent.sessionId).replace(/\r/g, '');
    expect(screen).toContain(`The board says: ${BOARD_MCP_INSTRUCTIONS}`);
    // whoami, over MCP, and `agent-board identify`, in its shell, both find it in its zone.
    expect(screen.match(/you {6}agent:\w+ {2}Moving session ids to the daemon {2}\(an agent\)\n/g)).toHaveLength(2);
    expect(screen).toContain(`zone     zone:${zone.id.slice(0, 4)}`);
    expect(screen).toContain('Your tile now says: "Moving session ids to the daemon · 10%"');
    expect(screen).toContain('Your tile now says: "Moving session ids to the daemon · 20%"');
  });

  it('keeps the hook URL and token out of a Codex agent’s shell commands', async () => {
    const { client, recorder, zone } = await boardDaemon();
    const agent = await client.call('agent.spawn', { zoneId: zone.id, harness: 'codex', prompt: 'Look around', ...SIZE });
    await client.call('session.attach', { sessionId: agent.sessionId });

    await recorder.waitForText(agent.sessionId, 'I know where I am.');
    // The URL is in no default exclude of Codex's: only the daemon's own exclude keeps it out.
    expect(recorder.screenText(agent.sessionId)).toContain('hook env: none none');
  });

  it('starts no board MCP server in a zone that turns it off; the CLI still works', async () => {
    const { client, recorder, zone } = await boardDaemon();
    await client.call('zone.configure', { id: zone.id, boardMcp: false });
    const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Look around', ...SIZE });
    await client.call('session.attach', { sessionId: agent.sessionId });

    await recorder.waitForText(agent.sessionId, 'I know where I am.');
    const screen = recorder.screenText(agent.sessionId).replace(/\r/g, '');
    expect(screen).toContain('There is no agent-board MCP server here.');
    expect(screen).toContain('(an agent)');
    // Only `agent-board status set`, in its shell, set its status.
    // (A finished turn drops the progress, so watch the update that carried it rather than the list afterwards.)
    const updated = await untilAgent(recorder, agent.sessionId, (seen) => seen.status?.progress === 20);
    expect(updated.status).toMatchObject({ summary: 'Look around', progress: 20 });
  });
});

describe('agent-board mcp over stdio', () => {
  /** Starts `agent-board mcp` from source with `env`, as a harness would. */
  function startMcp(env: NodeJS.ProcessEnv) {
    return new McpClient({ command: TEST_CLI_LAUNCHER.command, args: [...TEST_CLI_LAUNCHER.args, 'mcp'], env: { ...process.env, ...env } }, tempDataDir());
  }

  it('says once where you are, and reads the board without a token', async () => {
    const { daemon } = await boardDaemon();
    const mcp = startMcp({ AGENT_BOARD_SOCKET: daemon.socketPath, AGENT_BOARD_IDENTITY: '' });

    expect((await mcp.initialize()).instructions).toBe(BOARD_MCP_INSTRUCTIONS);
    expect(await mcp.callTool('board', {})).toEqual({ text: expect.stringMatching(/^zone:\w+ {2}web {2}\(repo /), isError: false });
    expect(await mcp.callTool('whoami', {})).toMatchObject({ text: expect.stringMatching(/^You are not in an agent-board session/) });
    expect(await mcp.callTool('set_status', { summary: 'Sneaky' })).toMatchObject({
      text: expect.stringContaining('Only an agent in an agent-board session can set its status'),
      isError: true,
    });
  });

  it('refuses every tool with a token no live session holds', async () => {
    const { daemon } = await boardDaemon();
    const mcp = startMcp({ AGENT_BOARD_SOCKET: daemon.socketPath, AGENT_BOARD_IDENTITY: 'forged' });

    for (const tool of ['whoami', 'board', 'connections']) {
      expect(await mcp.callTool(tool, {})).toMatchObject({ text: expect.stringContaining('not a live session'), isError: true });
    }
  });
});

describe("the board MCP server's instructions", () => {
  // Claude defers the board's tools, so an agent reads only these instructions before it calls one: they name the moment.
  it('tell an orchestrator to take the next item from its queue when its crew has room, and finish it', () => {
    expect(ORCHESTRATOR_INSTRUCTIONS).toMatch(/when your crew has room[^.]*`queue_update` take/i);
    expect(ORCHESTRATOR_INSTRUCTIONS).toContain('done');
  });

  // Every agent reads them on every turn: an agent that leads no crew gets a line on where to read how, not the text.
  it('point an agent that leads no crew at the orchestrate help in a line, and stay short', () => {
    expect(CREW_HELP_INSTRUCTIONS).toContain('`agent-board help orchestrate`');
    expect(CREW_HELP_INSTRUCTIONS.length).toBeLessThan(200);
    expect(`${BOARD_MCP_INSTRUCTIONS} ${CREW_HELP_INSTRUCTIONS}`.length).toBeLessThan(1500);
  });

  // A name in backticks that is no tool, nor a tool's parameter, sends the model looking for something that is not there.
  it('name only real tools and their parameters', () => {
    const tools = [...BOARD_MCP_TOOLS, ...ORCHESTRATOR_MCP_TOOLS];
    const names = new Set(tools.flatMap((tool) => [tool.name, ...Object.keys((tool.inputSchema as { properties?: object }).properties ?? {})]));
    for (const text of [BOARD_MCP_INSTRUCTIONS, ORCHESTRATOR_INSTRUCTIONS, CREW_HELP_INSTRUCTIONS]) {
      const named = [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1]!).filter((name) => !name.startsWith('agent-board '));
      expect(named.filter((name) => !names.has(name))).toEqual([]);
    }
  });

  // An agent an orchestrator started asks it, not the user: said once here, not in each tool that asks.
  it('say once where a started agent\'s questions, plans and flags go', () => {
    expect(BOARD_MCP_INSTRUCTIONS).toMatch(/if an orchestrator started you/i);
    const schemas = [...BOARD_MCP_TOOLS, ...ORCHESTRATOR_MCP_TOOLS].map((tool) => JSON.stringify(tool));
    expect(schemas.filter((schema) => /if an orchestrator started you/i.test(schema))).toEqual([]);
  });

  // A lead sets a crew member's tile line only when that member can't: it is paused or parked.
  it("tell a lead to set a crew member's tile line only when it is paused or parked", () => {
    expect(ORCHESTRATOR_INSTRUCTIONS).toMatch(/`set_status` with `agent`[^.]*only[^.]*paused or parked/);
  });

  // A harness sends every tool's schema with every request, so what the instructions say once no tool says again.
  it("say once that most tools are a CLI command, so no tool's text names its command", () => {
    expect(BOARD_MCP_INSTRUCTIONS).toContain('`agent-board help <tool name>`');
    const schemas = [...BOARD_MCP_TOOLS, ...ORCHESTRATOR_MCP_TOOLS].map((tool) => JSON.stringify(tool));
    expect(schemas.filter((schema) => /As `(agent-board|status|--)/.test(schema) || / As --/.test(schema))).toEqual([]);
  });

  // Two tools read edges, from two sides: each points at the other, so an agent holding one finds the one it wants.
  it('make connections and list_edges name each other', () => {
    const description = (name: string) => [...BOARD_MCP_TOOLS, ...ORCHESTRATOR_MCP_TOOLS].find((tool) => tool.name === name)!.description;
    expect(description('connections')).toContain('list_edges');
    expect(description('list_edges')).toContain('connections');
  });

  // One call must outlast a long crew member without a model turn every minute; the CLI keeps its shorter default.
  it("send the daemon a 20 minute wait from the wait tool, and the CLI's 50 seconds from the command", async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> | undefined }> = [];
    const client = {
      call: async (method: string, params?: Record<string, unknown>) => {
        calls.push({ method, params });
        return method === 'orchestrator.wait' ? { agents: [], timedOut: true, events: [], cursor: '0', missed: false } : [];
      },
    };
    const session = { client, caller: null, token: 'tok', close: () => {} } as never;
    const handlers = boardMcpHandlers({ openSession: async () => session, cwd: () => process.cwd() });
    const signal = { signal: new AbortController().signal } as never;
    const waits = () => calls.filter((call) => call.method === 'orchestrator.wait').map((call) => call.params?.timeoutMs);

    await handlers['tools/call']({ name: 'wait', arguments: { crew: true } }, signal);
    await handlers['tools/call']({ name: 'wait', arguments: { crew: true, timeout_seconds: 30 } }, signal);
    expect(waits()).toEqual([1_200_000, 30_000]);

    await waitForAgents(session, [], { crew: true, timeoutMs: DEFAULT_ORCHESTRATOR_WAIT_MS });
    expect(waits().at(-1)).toBe(50_000);
  });

  it('name the models and efforts offered now in new_agent, and the fixed ones when the daemon can’t say', async () => {
    const codex = { models: [{ name: 'gpt-deep', efforts: ['low', 'high', 'ultra'] }, { name: 'gpt-quick', efforts: ['low', 'high'] }], efforts: ['low', 'high'] };
    const listed = async (models: () => unknown) => {
      const client = { call: async (method: string) => (method === 'harness.models' ? models() : []) };
      const session = { client, caller: { orchestrates: true, leads: false }, token: 'tok', close: () => {} } as never;
      const { tools } = await boardMcpHandlers({ openSession: async () => session, cwd: () => process.cwd() })['tools/list'](undefined as never, undefined as never);
      return tools.find((tool) => tool.name === 'new_agent')!.inputSchema.properties as Record<'model' | 'effort', { description: string }>;
    };

    const now = await listed(() => ({ ...FIXED_MODELS, codex }));
    expect(now.model.description).toContain('Codex: gpt-deep, gpt-quick');
    expect(now.effort.description).toContain('Codex: low, high (gpt-deep: low, high, ultra)');

    const unsaid = await listed(() => {
      throw new Error('method not found: harness.models');
    });
    expect(unsaid.model.description).toContain('Codex: gpt-5-codex, gpt-5');
    expect(unsaid.effort.description).toContain('Codex: low, medium, high, xhigh.');
  });

  it("list a page's icons once, on its tab's icon", () => {
    const page = JSON.stringify(BOARD_MCP_TOOLS.find((tool) => tool.name === 'set_page'));
    expect(page.split('"enum":["').filter((after) => after.startsWith(String(PAGE_ICONS[0]))).length).toBe(1);
  });
});

describe('the board MCP tools and the agent-board CLI', () => {
  /**
   * Each tool's CLI command, with the tool arguments that are positional there (no option) and the ones the CLI spells
   * differently. `options` is the CLI options it takes when that isn't the command's own.
   */
  const PARITY: { tool: string; command: string; positional?: string[]; renamed?: Record<string, string>; options?: string[] }[] = [
    { tool: 'whoami', command: 'identify' },
    { tool: 'board', command: 'tree' },
    { tool: 'boards', command: 'boards' },
    { tool: 'handoff', command: 'handoff', renamed: { handover_path: 'handover', json: 'data' } },
    // The tool's character, one object, is the CLI's --pose with its --face and --prop.
    {
      tool: 'set_status',
      command: 'status',
      positional: ['summary'],
      renamed: { character: 'pose', waiting_on: 'on' },
      options: ['progress', 'done', 'agent', 'pose', 'category', 'label', 'on', 'description'],
    },
    { tool: 'rest', command: 'rest', positional: ['line'] },
    { tool: 'needs_you', command: 'needs-you', positional: ['reason'] },
    { tool: 'alert', command: 'alert', positional: ['line'] },
    { tool: 'subscribe', command: 'subscribe', positional: ['kinds'] },
    { tool: 'unsubscribe', command: 'unsubscribe', positional: ['kinds'] },
    { tool: 'open_pr', command: 'open-pr' },
    // The tool holds your turn for a plan's decision, up to timeout_minutes; `doc --plan` returns at once.
    { tool: 'show_doc', command: 'doc', positional: ['path'], renamed: { on_board: 'board' }, options: ['title', 'board', 'plan', 'timeout_minutes'] },
    { tool: 'record_pr', command: 'record', positional: ['url'], options: ['title'] },
    { tool: 'record_doc', command: 'record', positional: ['path'], renamed: { for_orchestrator: 'for' }, options: ['for'] },
    { tool: 'pin', command: 'pin', positional: ['path', 'url'], renamed: { for_orchestrator: 'for' } },
    { tool: 'unpin', command: 'unpin', positional: ['path', 'url'], renamed: { for_orchestrator: 'for' } },
    // The CLI reads the blocks from a file, as JSON.
    { tool: 'set_page', command: 'page', renamed: { blocks: 'file' } },
    // The CLI reads the review, its verdict, round, tabs and buttons, from one file, as JSON.
    {
      tool: 'set_review',
      command: 'review',
      renamed: { verdict: 'file', round: 'file', tabs: 'file', buttons: 'file' },
      options: ['clear', 'file', 'file', 'file', 'file', 'pr'],
    },
    // `review reply` takes the press and the text as words, and --failed for ok false.
    { tool: 'reviews_read', command: 'reviews', positional: ['of'] },
    { tool: 'review_reply', command: 'review', positional: ['press', 'text'], renamed: { ok: 'failed' }, options: ['failed', 'link'] },
    // The tool's caller is an agent, whose `new` is never a huddle of its own, so it has no --solo to ask for.
    { tool: 'new_agent', command: 'new', renamed: { prompt: 'file', template: 'no-template', on_board: 'on-board' } },
    { tool: 'send', command: 'send', positional: ['agent'], renamed: { text: 'file' } },
    // With since, the tool is one round of `watch`, so it takes watch's --since and --only too.
    {
      tool: 'wait',
      command: 'wait',
      positional: ['agents'],
      renamed: { timeout_seconds: 'timeout', kinds: 'only' },
      options: ['until', 'any', 'timeout', 'crew', 'since', 'only'],
    },
    { tool: 'read', command: 'read', positional: ['agent', 'path'] },
    { tool: 'interrupt', command: 'interrupt', positional: ['agent'] },
    { tool: 'set_effort', command: 'effort', positional: ['agent', 'effort'] },
    { tool: 'rename', command: 'rename', positional: ['agent', 'name'] },
    // The CLI's --pin and --unpin are the tool's pinned.
    { tool: 'pin_expanded', command: 'expand', positional: ['agent'], renamed: { pinned: 'pin' }, options: ['pin'] },
    // The CLI's <kind>=<mode> words are the tool's watches object, and its next-round=on|off word is next_round.
    { tool: 'huddle_watches', command: 'watches', positional: ['agent', 'watches', 'next_round'], renamed: { every_minutes: 'every' } },
    { tool: 'new_agents_on', command: 'new-agents-on', positional: ['agent', 'on'] },
    { tool: 'give_role', command: 'role', positional: ['agent', 'role'], renamed: { send_template: 'send-template' } },
    { tool: 'continue_on_credits', command: 'continue', positional: ['agent'] },
    { tool: 'restart', command: 'restart', positional: ['agent'], renamed: { prompt: 'file' } },
    { tool: 'pause', command: 'pause', positional: ['agent'] },
    { tool: 'wake', command: 'wake', positional: ['agent'] },
    // `close --remove --ask` is ask_to_remove.
    { tool: 'close', command: 'close', positional: ['agent'], options: ['remove'] },
    { tool: 'ask_to_remove', command: 'close', positional: ['agents'], renamed: { timeout_minutes: 'timeout' }, options: ['timeout'] },
    { tool: 'handover', command: 'orchestrate', positional: ['from', 'to'], options: [] },
    { tool: 'add_edge', command: 'edge', positional: ['from', 'to'], renamed: { conditions: 'condition' }, options: ['carries', 'condition', 'path', 'trigger'] },
    { tool: 'list_edges', command: 'edges' },
    { tool: 'remove_edge', command: 'edge', positional: ['edge'], options: [] },
    { tool: 'move', command: 'move', positional: ['tile'] },
    // The CLI's --place pairs are the tool's placements object.
    { tool: 'arrange', command: 'arrange', positional: ['zone'], renamed: { placements: 'place' } },
    // `zone map`, `zone screenshot` and `zone layout` alone: the other zone commands change groups, the CLI's alone.
    { tool: 'map', command: 'zone', positional: ['zone'], options: ['boxes', 'sections'] },
    // The CLI writes the picture to a file (--out) as the tool hands it to the model.
    { tool: 'zone_screenshot', command: 'zone', positional: ['zone'], options: ['style'] },
    { tool: 'zone_layout', command: 'zone', positional: ['layout', 'zone'], options: [] },
    { tool: 'add_note', command: 'note', options: ['text', 'kind', 'color', 'lines', 'to', 'at', 'near', 'side'] },
    { tool: 'edit_note', command: 'note', positional: ['note'], options: ['text', 'color', 'size', 'lines'] },
    { tool: 'remove_note', command: 'note', positional: ['note'], options: [] },
    { tool: 'delete_item', command: 'delete', positional: ['item'], renamed: { timeout_minutes: 'timeout' }, options: ['force', 'ask', 'timeout'] },
    { tool: 'pass_note', command: 'note', positional: ['note', 'to'], options: [] },
    {
      tool: 'add_shape',
      command: 'shape',
      positional: ['shape'],
      renamed: { attributes: 'attribute', methods: 'method' },
      options: ['text', 'attribute', 'method', 'fill', 'to', 'at', 'near', 'side'],
    },
    {
      tool: 'edit_shape',
      command: 'shape',
      positional: ['item'],
      renamed: { shape: 'kind', attributes: 'attribute', methods: 'method' },
      options: ['kind', 'text', 'attribute', 'method', 'fill'],
    },
    { tool: 'remove_shape', command: 'shape', positional: ['item'], options: [] },
    { tool: 'add_diagram', command: 'diagram', positional: ['mermaid'], options: ['to', 'at', 'near', 'side'] },
    { tool: 'export_diagram', command: 'diagram', positional: ['refs'], options: [] },
    { tool: 'connect', command: 'connect', positional: ['from', 'to'], renamed: { from_label: 'from-label', to_label: 'to-label' } },
    { tool: 'edit_connector', command: 'connector', positional: ['connector'], renamed: { from_label: 'from-label', to_label: 'to-label' } },
    { tool: 'remove_connector', command: 'connector', positional: ['connector'], options: [] },
    { tool: 'add_schedule', command: 'schedule', positional: ['cron'], renamed: { prompt: 'file', handoff_to: 'handoff-to' }, options: ['conversation', 'file', 'fresh', 'handoff-to', 'harness', 'keep', 'model', 'result', 'role', 'template', 'to', 'zone'] },
    // `schedule add --self`: self is the tool, not an option.
    { tool: 'clock_add', command: 'schedule', positional: ['cron'], renamed: { prompt: 'file' }, options: ['after', 'conversation', 'file', 'template'] },
    { tool: 'list_schedules', command: 'schedule', options: ['full'] },
    { tool: 'save_clock_template', command: 'schedule', positional: ['name', 'cron'], renamed: { prompt: 'file' }, options: ['after', 'file', 'from', 'harness', 'keep', 'model', 'result', 'role'] },
    { tool: 'list_clock_templates', command: 'schedule', options: [] },
    { tool: 'remove_clock_template', command: 'schedule', positional: ['template'], options: [] },
    { tool: 'remove_schedule', command: 'schedule', positional: ['schedule'], options: [] },
    // `schedule set` and `schedule stop`: stop is the subcommand, not an option.
    { tool: 'clock_set', command: 'schedule', positional: ['schedule', 'stop'], options: ['after', 'conversation', 'until', 'why'] },
    { tool: 'steps_new', command: 'steps', renamed: { steps: 'file' }, options: ['title', 'file'] },
    { tool: 'steps_read', command: 'steps', positional: ['card'], options: ['mine'] },
    { tool: 'steps_update', command: 'steps', positional: ['card', 'action', 'step', 'answer'], renamed: { steps: 'file' }, options: ['file', 'undo', 'send'] },
    { tool: 'queue_new', command: 'queue', positional: ['title'], renamed: { for_user: 'for-user' }, options: ['for-user'] },
    // whole is `queue read` with a job, where the job alone is `queue history`.
    { tool: 'queue_read', command: 'queue', positional: ['queue', 'job', 'whole'], options: ['done', 'all'] },
    // A headline is the CLI's line, given with --body.
    { tool: 'queue_update', command: 'queue', positional: ['queue', 'action', 'job', 'text', 'headline', 'version', 'to', 'on'], options: ['kind', 'front', 'link', 'most', 'body', 'result'] },
    { tool: 'whiteboard_new', command: 'whiteboard', positional: ['title'], renamed: { on_board: 'on-board' }, options: ['on-board'] },
    { tool: 'whiteboard_read', command: 'whiteboard', positional: ['whiteboard', 'history'], options: ['all', 'item', 'from', 'before'] },
    // The CLI takes the steps from a --file too.
    { tool: 'whiteboard_update', command: 'whiteboard', positional: ['whiteboard', 'ops', 'undo', 'place'], options: ['seen'] },
    { tool: 'remind', command: 'remind', positional: ['text'], options: [] },
    { tool: 'remind_read', command: 'remind', options: ['mine'] },
    { tool: 'remind_update', command: 'remind', positional: ['action', 'line'], options: [] },
    { tool: 'usage', command: 'usage', options: [] },
    { tool: 'roles', command: 'roles', options: [] },
    { tool: 'prefabs', command: 'prefab', positional: ['name'], options: [] },
    { tool: 'prefab_draft', command: 'prefab', positional: ['file'], options: ['assumed'] },
    // read picks the CLI's subcommand: show, items or log; an item is `intake trail`.
    { tool: 'intake_read', command: 'intake', positional: ['flow', 'read', 'item'], options: ['board', 'zone'] },
    { tool: 'intake_draft', command: 'intake', positional: ['file'], options: ['flow', 'board', 'zone', 'assumed', 'why'] },
    // remove is --remove-node; node is JSON, the CLI's --node.
    { tool: 'intake_set', command: 'intake', positional: ['flow'], renamed: { remove: 'remove-node' }, options: ['node', 'remove-node', 'why'] },
    // A sample is an object here, the CLI's --sample file.
    { tool: 'intake_test_fire', command: 'intake', positional: ['flow'], options: ['item', 'sample', 'source', 'version'] },
    { tool: 'set_role', command: 'roles', positional: ['name'], renamed: { template: 'file' } },
    { tool: 'remove_role', command: 'roles', positional: ['name'], options: ['zone'] },
  ];
  /** Tools with no command of their own, and commands with no tool, each for a reason. */
  // A question and a plan wait minutes for the user: longer than a harness lets a shell command run.
  const MCP_ONLY = ['connections', 'ask'];
  // `watch` prints as things happen, as no tool call can: the wait tool with since is one round of it.
  // `models` prints what new_agent's own description lists.
  const CLI_ONLY = ['models', 'zones', 'agents', 'shells', 'show', 'mcp', 'activity', 'rpc', 'watch', 'crew'];

  const tools = [...BOARD_MCP_TOOLS, ...ORCHESTRATOR_MCP_TOOLS];
  const toolProperties = (name: string) => Object.keys((tools.find((t) => t.name === name)!.inputSchema.properties as object | undefined) ?? {});

  it('pairs every tool with a command, and every command with a tool', () => {
    expect(tools.map((t) => t.name).sort()).toEqual([...PARITY.map((p) => p.tool), ...MCP_ONLY].sort());
    expect(Object.keys(COMMAND_HELP).sort()).toEqual([...new Set(PARITY.map((p) => p.command)), ...CLI_ONLY].sort());
  });

  it('lists every tool it can call', () => {
    // The tools it answers are the keys of its call table: each one must be listed, or no harness ever offers it.
    const source = readFileSync(new URL('../src/board-mcp.ts', import.meta.url), 'utf8');
    const table = source.slice(source.indexOf('const TOOL_CALLS'), source.indexOf('\n};\n', source.indexOf('const TOOL_CALLS')));
    const callable = [...table.matchAll(/^ {2}(\w+): /gm)].map((match) => match[1]!);
    expect(callable.length).toBeGreaterThan(20);
    expect(callable.filter((name) => !tools.some((tool) => tool.name === name))).toEqual([]);
  });

  it('finds each tool its command, and `help <tool name>` its help', async () => {
    expect(PARITY.filter(({ tool, command }) => (TOOL_COMMANDS[tool] ?? tool) !== command)).toEqual([]);
    for (const { tool, command } of PARITY) {
      let out = '';
      const code = await runBoardCommand('help', [tool], { out: (text) => (out += text), err: () => {} });
      expect({ tool, code, usage: out.split('\n')[0] }).toEqual({ tool, code: 0, usage: expect.stringMatching(new RegExp(`^usage: agent-board ${command}\\b`)) });
    }
  });

  it.each(PARITY)('gives $tool the options of `agent-board $command`', ({ tool, command, positional = [], renamed = {}, options }) => {
    const fromTool = toolProperties(tool)
      .filter((name) => !positional.includes(name))
      .map((name) => renamed[name] ?? name)
      .sort();
    expect(fromTool).toEqual([...(options ?? COMMAND_OPTIONS[command] ?? [])].sort());
  });
});
