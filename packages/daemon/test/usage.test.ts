// Plan usage: the reading Claude agents' status lines post, and the one Codex agents' rollouts give.
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import { claudeSettings, claudeStatusLineCommand, configuredStatusLine } from '../src/agent-spawns.ts';
import { usageText } from '../src/board-ops.ts';
import { HOOK_TOKEN_ENV, HOOK_URL_ENV } from '../src/hook-forwarder.ts';
import { migrate } from '../src/migrate.ts';
import {
  USAGE_STALE_MS,
  type DaemonEvent,
  type UsageReading,
  type UsageUpdatedEvent,
} from '../src/protocol.ts';
import { createUsageHost, type UsageHost } from '../src/usage.ts';
import { countedWeek } from '../src/usage-pacing.ts';
import { connectTestClient, insertFakeSession, recordEvents, startTestDaemon, tempDataDir, tempRepo } from './helpers.ts';

const T0 = Date.parse('2026-10-28T10:00:00Z');
/** Epoch seconds `hours` after T0. */
const at = (hours: number) => Math.round(T0 / 1000 + hours * 3600);

const statusLine = (five: number, seven: number) => ({
  model: { display_name: 'Opus' },
  rate_limits: { five_hour: { used_percentage: five, resets_at: at(2) }, seven_day: { used_percentage: seven, resets_at: at(72) } },
});

function setup() {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  const events: DaemonEvent[] = [];
  let now = T0;
  const usage = createUsageHost({ db, broadcast: (event) => events.push(event), now: () => now });
  return { db, usage, events, tick: (ms: number) => (now += ms) };
}

describe('the usage reading', () => {
  it('is stale with no windows before any status line posted one', () => {
    const { usage } = setup();
    expect(usage.reading()).toEqual({ harnesses: [], latest: [], fiveHour: null, sevenDay: null, readAt: null, stale: true });
  });

  it("keeps a status line's rate limits as the newest reading, fresh, with what is left and when each window resets", () => {
    const { usage, events } = setup();

    usage.record('a', statusLine(72, 41));

    const fiveHour = { usedPercent: 72, remainingPercent: 28, resetsAt: new Date(at(2) * 1000).toISOString() };
    const sevenDay = { usedPercent: 41, remainingPercent: 59, resetsAt: new Date(at(72) * 1000).toISOString() };
    const age = { readAt: new Date(T0).toISOString(), stale: false };
    const windows = [
      { minutes: 300, ...fiveHour },
      { minutes: 10080, ...sevenDay },
    ];
    const harnesses: UsageReading['harnesses'] = [{ harness: 'claude', windows, ...age }];
    const reading: UsageReading = { harnesses, latest: harnesses, fiveHour, sevenDay, ...age };
    expect(usage.reading()).toEqual(reading);
    expect(events).toEqual([{ type: 'usage.updated', usage: reading }]);
  });

  it('ignores a status line without rate limits, or with nonsense in them', () => {
    const { usage, events } = setup();
    usage.record('a', { model: { display_name: 'Opus' } });
    usage.record('a', { rate_limits: { five_hour: { used_percentage: 'lots' } } });
    usage.record('a', 'not json');
    expect(usage.reading().readAt).toBeNull();
    expect(events).toEqual([]);
  });

  it('goes stale once it is older than the stale limit, or a window it read has reset', () => {
    const { usage, tick } = setup();
    usage.record('a', statusLine(72, 41));
    tick(USAGE_STALE_MS - 1000);
    expect(usage.reading().stale).toBe(false);
    tick(2000);
    expect(usage.reading().stale).toBe(true);

    usage.record('a', { rate_limits: { five_hour: { used_percentage: 10, resets_at: Math.round((T0 + USAGE_STALE_MS + 1000 + 60_000) / 1000) } } });
    expect(usage.reading()).toMatchObject({ stale: false, fiveHour: { usedPercent: 10 } });
    tick(120_000);
    expect(usage.reading().stale).toBe(true);
  });

  it('keeps the last figure of a window a newer reading leaves out, until that window resets', () => {
    const { usage, tick } = setup();
    const fiveHour = (used: number, resets: number) => ({ rate_limits: { five_hour: { used_percentage: used, resets_at: resets } } });
    usage.record('a', statusLine(72, 92));
    tick(3 * 3_600_000);
    usage.record('a', fiveHour(5, at(8)));
    expect(usage.reading()).toMatchObject({ stale: false, fiveHour: { usedPercent: 5 }, sevenDay: { usedPercent: 92, resetsAt: new Date(at(72) * 1000).toISOString() } });
    tick(70 * 3_600_000);
    usage.record('a', fiveHour(6, at(78)));
    expect(usage.reading()).toMatchObject({ stale: false, sevenDay: null });
  });

  it('takes a reset up to an hour further ahead than its window is long', () => {
    const { usage } = setup();
    const post = (five: number, seven: number) =>
      usage.record('a', { rate_limits: { five_hour: { used_percentage: 100, resets_at: five }, seven_day: { used_percentage: 100, resets_at: seven } } });
    // Up to an hour past its length is let through: this clock may run behind.
    post(at(6), at(7 * 24 + 1));
    expect(usage.reading()).toMatchObject({ fiveHour: { resetsAt: expect.any(String) }, sevenDay: { resetsAt: expect.any(String) } });
  });

  it('goes by age for a window whose reset is too far ahead to be true, with none kept', () => {
    const { usage, tick } = setup();
    const far = Date.parse('3000-01-01T00:00:00Z') / 1000;
    usage.record('a', { rate_limits: { five_hour: { used_percentage: 100, resets_at: at(6) + 1 }, seven_day: { used_percentage: 100, resets_at: far } } });
    expect(usage.reading()).toMatchObject({ fiveHour: { usedPercent: 100, resetsAt: null }, sevenDay: { usedPercent: 100, resetsAt: null } });
    expect(countedWeek(usage.reading(), T0)).toBe(100);
    tick(USAGE_STALE_MS + 1000);
    expect(countedWeek(usage.reading(), T0 + USAGE_STALE_MS + 1000)).toBeNull();
  });

  describe('of a week over the hold', () => {
    const week = (used: number, resets?: number) => ({ seven_day: { used_percentage: used, ...(resets === undefined ? {} : { resets_at: resets }) } });
    const FIVE = { five_hour: { used_percentage: 5, resets_at: at(4) } };
    const DAY = 24 * 3_600_000;

    it('keeps the reset it knew when a newer reading of the week gives none, and takes its figure', () => {
      const { usage, tick } = setup();
      usage.record('a', { rate_limits: week(92, at(72)) });
      tick(60_000);
      usage.record('a', { rate_limits: week(93) });
      tick(DAY);
      expect(countedWeek(usage.reading(), T0 + 60_000 + DAY)).toBe(93);
      usage.record('a', { rate_limits: week(40) });
      expect(countedWeek(usage.reading(), T0 + 60_000 + DAY)).toBe(40);
      expect(countedWeek(usage.reading(), at(72) * 1000)).toBeNull();
    });

    it('passes over a newer reading of a week that was over before this one', () => {
      const { usage, events, tick } = setup();
      usage.record('a', { rate_limits: week(92, at(72)) });
      tick(60_000);
      usage.record('a', { rate_limits: week(50, at(-1)) });
      expect(usage.reading()).toMatchObject({ readAt: new Date(T0).toISOString(), sevenDay: { usedPercent: 92 } });
      expect(events).toHaveLength(1);
      usage.record('a', { rate_limits: { ...FIVE, ...week(50, at(-1)) } });
      expect(usage.reading()).toMatchObject({ fiveHour: { usedPercent: 5 }, sevenDay: { usedPercent: 92 } });
    });

    it('keeps one with no reset through readings of the 5 hours, only until it is stale by its own age, and tells clients then', async () => {
      vi.useFakeTimers({ now: T0 });
      try {
        const db = new DatabaseSync(':memory:');
        migrate(db);
        const told: (number | null)[] = [];
        const usage = createUsageHost({ db, broadcast: (event) => told.push(countedWeek((event as UsageUpdatedEvent).usage, Date.now())) });
        usage.record('a', { rate_limits: week(92) });
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        usage.record('a', { rate_limits: FIVE });
        expect(told).toEqual([92, 92]);
        await vi.advanceTimersByTimeAsync(USAGE_STALE_MS - 10 * 60_000 + 1);
        expect(told).toEqual([92, 92, null]);
        usage.close();
      } finally {
        vi.useRealTimers();
      }
    });

    it('goes by the newest time it was read, though the same figure came seconds after a reading that left it out', () => {
      const { usage, tick } = setup();
      usage.record('a', { rate_limits: week(92) });
      tick(USAGE_STALE_MS - 12_000);
      usage.record('a', { rate_limits: FIVE });
      tick(6000);
      usage.heard('a', 'Stop');
      usage.record('a', { rate_limits: week(92) });
      expect(countedWeek(usage.reading(), T0 + USAGE_STALE_MS + 1000)).toBe(92);
    });

    it('says when it was itself read, once a newer reading leaves it out', () => {
      const { usage, tick } = setup();
      usage.record('a', { rate_limits: week(92, at(72)) });
      tick(3_600_000);
      usage.record('a', { rate_limits: FIVE });
      const [claude] = usage.reading().harnesses;
      expect(claude).toMatchObject({ readAt: new Date(T0 + 3_600_000).toISOString(), stale: false });
      expect(claude!.windows.map(({ readAt }) => readAt)).toEqual([undefined, new Date(T0).toISOString()]);
      expect(usageText(usage.reading(), T0 + 3_600_000)).toMatch(/7-day window : 92% used.*, read 1h 0m ago$/m);
    });
  });

  it('takes a window a minute shorter as the same one, not one left out', () => {
    const { usage } = setup();
    usage.recordCodex({ windows: [{ minutes: 300, used: 90, resetsAt: at(2) }], readAt: T0 });
    usage.recordCodex({ windows: [{ minutes: 299, used: 91, resetsAt: at(2) }], readAt: T0 + 1000 });
    expect(usage.reading().latest).toMatchObject([{ windows: [{ minutes: 299, usedPercent: 91 }] }]);
  });

  it('tells clients as each window resets, long after its reading went stale', async () => {
    vi.useFakeTimers({ now: T0 });
    try {
      const db = new DatabaseSync(':memory:');
      migrate(db);
      const told: number[] = [];
      const usage = createUsageHost({ db, broadcast: () => told.push(Date.now()) });
      usage.record('a', statusLine(72, 92));
      told.length = 0;
      await vi.advanceTimersByTimeAsync(73 * 3_600_000);
      expect(told).toEqual([T0 + USAGE_STALE_MS + 1, at(2) * 1000, at(72) * 1000]);
      usage.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('tells clients of the same reading again at most once a minute, and of a changed one at once', () => {
    const { usage, events, tick } = setup();
    usage.record('a', statusLine(72, 41));
    tick(5000);
    usage.record('a', statusLine(72, 41));
    expect(events).toHaveLength(1);
    usage.record('a', statusLine(73, 41));
    expect(events).toHaveLength(2);
    tick(61_000);
    usage.heard('a', 'Stop');
    usage.record('a', statusLine(73, 41));
    expect(events).toHaveLength(3);
  });

  it('tells clients when a reading kept across a restart goes stale, with no newer one', async () => {
    const { usage, db } = setup();
    usage.record('a', statusLine(72, 41));
    usage.close();
    const events: DaemonEvent[] = [];
    vi.useFakeTimers({ now: T0 + 60_000 });
    try {
      const again = createUsageHost({
        db,
        broadcast: (event) => events.push(event),
      });
      expect(events).toEqual([]);
      await vi.advanceTimersByTimeAsync(USAGE_STALE_MS);
      expect(events).toEqual([{ type: 'usage.updated', usage: expect.objectContaining({ stale: true }) }]);
      again.close();
    } finally {
      vi.useRealTimers();
    }
  });

});

describe("a Claude agent's status line", () => {
  /** Runs `command` as Claude runs a status line, `input` on its stdin, with the session's hook env; what it posts and prints. */
  async function runStatusLine(command: string, input: string) {
    const posts: { path: string; auth: string | undefined; body: string }[] = [];
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk: Buffer) => (body += chunk.toString()));
      request.on('end', () => {
        posts.push({ path: request.url ?? '', auth: request.headers.authorization, body });
        response.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const printed = await new Promise<string>((resolve, reject) => {
        const child = execFile('/bin/sh', ['-c', command], { env: { PATH: process.env.PATH, [HOOK_URL_ENV]: `http://127.0.0.1:${port}/hooks`, [HOOK_TOKEN_ENV]: 'tok' } }, (error, stdout) =>
          error ? reject(error) : resolve(stdout),
        );
        child.stdin!.end(input);
      });
      return { posts, printed };
    } finally {
      server.close();
    }
  }

  it("posts what Claude passes it to the daemon's /usage with the session's token, then runs the status line the user had", async () => {
    const input = JSON.stringify(statusLine(72, 41));

    const { posts, printed } = await runStatusLine(claudeStatusLineCommand("sed 's/Opus/OPUS/' | cut -c1-30"), input);

    expect(posts).toEqual([{ path: '/usage', auth: 'Bearer tok', body: input }]);
    expect(printed).toBe(`${input.replace('Opus', 'OPUS').slice(0, 30)}\n`);
  });

  it("prints nothing of its own when the user had no status line, and never fails when the daemon isn't there", async () => {
    const { printed } = await runStatusLine(claudeStatusLineCommand(undefined).replace(HOOK_URL_ENV, 'NO_SUCH_URL'), '{}');
    expect(printed).toBe('');
  });

  it("chains the user's own status line, and leaves a project's alone: it never runs a repo's command from trusted settings", () => {
    const home = mkdtempSync(join(tmpdir(), 'statusline-home-'));
    const project = mkdtempSync(join(tmpdir(), 'statusline-project-'));
    const write = (file: string, settings: unknown) => {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(settings));
    };
    const env = { HOME: home };
    const folder = join(project, 'apps', 'web');
    const at = [folder, project];
    expect(configuredStatusLine(at, env)).toBeUndefined();
    expect(claudeSettings('http://127.0.0.1:1/hooks', 1000).statusLine?.command).toBe(claudeStatusLineCommand(undefined));
    write(join(home, '.claude', 'settings.json'), { statusLine: { type: 'command', command: '~/user-line.sh' } });
    expect(configuredStatusLine(at, env)).toEqual({ user: '~/user-line.sh' });
    expect(configuredStatusLine(at, { HOME: home, CLAUDE_CONFIG_DIR: join(home, 'elsewhere') })).toBeUndefined();
    write(join(project, '.claude', 'settings.json'), { statusLine: { type: 'command', command: 'project-line' } });
    expect(configuredStatusLine(at, env)).toEqual({ project: true });
    expect(claudeSettings('http://127.0.0.1:1/hooks', 1000, null)).not.toHaveProperty('statusLine');
  });
});

describe("an idle Claude session's status line, run again with the figures of its last answer", () => {
  /** A turn of a session's: its prompt, its answer's figures, and its end. */
  const turn = (usage: UsageHost, sessionId: string, five: number, seven: number) => {
    usage.heard(sessionId, 'UserPromptSubmit');
    usage.record(sessionId, statusLine(five, seven));
    usage.heard(sessionId, 'Stop');
  };

  it.each([
    ['higher, after a reset by hand', 97, 2],
    ['lower', 10, 50],
  ])('leaves a newer reading alone when its own is %s', (_which, old, newer) => {
    const { usage, events, tick } = setup();
    turn(usage, 'idle', old, old);
    tick(3_600_000);
    turn(usage, 'busy', newer, newer);
    const kept = usage.reading();
    const told = events.length;
    tick(60_000);

    // The first run after its turn ended, then more of them.
    usage.record('idle', statusLine(old, old));
    usage.record('idle', statusLine(old, old));

    expect(usage.reading()).toEqual(kept);
    expect(events).toHaveLength(told);
  });

  it('leaves the week alone as its 5 hours reset, when Claude Code runs it again with only the week', () => {
    const { usage, tick } = setup();
    turn(usage, 'idle', 60, 97);
    tick(3_600_000);
    turn(usage, 'busy', 1, 2);
    tick(3_600_000);
    usage.record('idle', { rate_limits: { seven_day: statusLine(60, 97).rate_limits.seven_day } });
    expect(usage.reading()).toMatchObject({ readAt: new Date(T0 + 3_600_000).toISOString(), sevenDay: { usedPercent: 2 } });
  });

  it("doesn't make its own reading any newer", () => {
    const { usage, tick } = setup();
    turn(usage, 'idle', 72, 41);
    tick(USAGE_STALE_MS + 1000);
    usage.record('idle', statusLine(72, 41));
    expect(usage.reading()).toMatchObject({ readAt: new Date(T0).toISOString(), stale: true });
  });

  it('still has its old figures as it is prompted again, until Claude answers', () => {
    const { usage, tick } = setup();
    turn(usage, 'idle', 97, 97);
    tick(3_600_000);
    turn(usage, 'busy', 2, 2);
    tick(60_000);
    usage.heard('idle', 'UserPromptSubmit');
    usage.record('idle', statusLine(97, 97));
    expect(usage.reading()).toMatchObject({ sevenDay: { usedPercent: 2 } });
    usage.record('idle', statusLine(3, 3));
    expect(usage.reading()).toMatchObject({ readAt: new Date(T0 + 3_660_000).toISOString(), sevenDay: { usedPercent: 3 } });
  });

  it.each(['Stop', 'SubagentStop', 'PreToolUse'])('counts at once after an answer (%s), though the figures are the same', (event) => {
    const { usage, tick } = setup();
    turn(usage, 'a', 50, 50);
    tick(3_600_000);
    usage.heard('a', event);
    usage.record('a', statusLine(50, 50));
    expect(usage.reading()).toMatchObject({ readAt: new Date(T0 + 3_600_000).toISOString(), stale: false });
  });

  it('brings no old figures back after the daemon restarts, and counts again from its next turn', () => {
    const { db, usage, tick } = setup();
    turn(usage, 'idle', 97, 97);
    tick(3_600_000);
    turn(usage, 'busy', 2, 2);
    const kept = usage.reading();
    usage.close();

    let now = T0 + 3_660_000;
    const again = createUsageHost({ db, broadcast: () => {}, now: () => now });
    again.record('idle', statusLine(97, 97));
    again.record('idle', statusLine(97, 97));
    expect(again.reading()).toEqual(kept);

    now += 60_000;
    turn(again, 'idle', 3, 3);
    expect(again.reading()).toMatchObject({ readAt: new Date(now).toISOString(), sevenDay: { usedPercent: 3 } });
    // One first heard of in a turn counts from its first figures: they come with Claude's first answer.
    now += 60_000;
    again.heard('new', 'UserPromptSubmit');
    again.record('new', statusLine(4, 4));
    expect(again.reading()).toMatchObject({ sevenDay: { usedPercent: 4 } });
    again.close();
  });

  it('counts new figures after the clock is set back, and still none of its old ones', () => {
    const { usage, tick } = setup();
    turn(usage, 'idle', 97, 97);
    turn(usage, 'busy', 10, 10);
    tick(-24 * 3_600_000);
    usage.record('idle', statusLine(97, 97));
    expect(usage.reading()).toMatchObject({ sevenDay: { usedPercent: 10 } });
    // The same figures again, then others: each is read now, by the clock as it is.
    usage.heard('busy', 'Stop');
    usage.record('busy', statusLine(10, 10));
    expect(usage.reading()).toMatchObject({ readAt: new Date(T0 - 24 * 3_600_000).toISOString(), sevenDay: { usedPercent: 10 } });
    tick(60_000);
    turn(usage, 'busy', 20, 20);
    expect(usage.reading()).toMatchObject({ readAt: new Date(T0 - 24 * 3_600_000 + 60_000).toISOString(), sevenDay: { usedPercent: 20 } });
  });

  it("gives a window left out no time ahead of the clock, once that is set back", () => {
    const { usage, tick } = setup();
    turn(usage, 'a', 10, 10);
    tick(-3_600_000);
    usage.record('a', { rate_limits: { five_hour: { used_percentage: 20, resets_at: at(2) } } });
    expect(usage.reading()).toMatchObject({ readAt: new Date(T0 - 3_600_000).toISOString(), fiveHour: { usedPercent: 20 }, sevenDay: { usedPercent: 10 } });
  });

  it('counts at once when its status line comes moments before the hook of its answer', () => {
    const { usage, tick } = setup();
    turn(usage, 'a', 50, 50);
    tick(3_600_000);
    usage.heard('a', 'UserPromptSubmit');
    usage.record('a', statusLine(50, 50));
    tick(300);
    usage.heard('a', 'Stop');
    expect(usage.reading()).toMatchObject({ readAt: new Date(T0 + 3_600_300).toISOString(), stale: false });
  });

  it('counts figures of no known age once an answer comes moments after them, and not one long after', () => {
    const { db, usage } = setup();
    turn(usage, 'busy', 97, 97);
    usage.close();
    let now = T0 + 60_000;
    const again = createUsageHost({ db, broadcast: () => {}, now: () => now });
    again.record('idle', statusLine(50, 50));
    now += 60_000;
    again.heard('idle', 'PreToolUse');
    expect(again.reading()).toMatchObject({ sevenDay: { usedPercent: 97 } });
    again.record('working', statusLine(3, 3));
    now += 300;
    again.heard('working', 'Stop');
    expect(again.reading()).toMatchObject({ sevenDay: { usedPercent: 3 } });
    again.close();
  });

  it('has figures of no known age again once its session has ended and is resumed', () => {
    const { usage, tick } = setup();
    turn(usage, 'idle', 97, 97);
    tick(60_000);
    turn(usage, 'busy', 2, 2);
    usage.forget('idle');
    tick(60_000);
    usage.record('idle', statusLine(97, 97));
    expect(usage.reading()).toMatchObject({ sevenDay: { usedPercent: 2 } });
  });

  it("is told from a new answer by the session's own hooks", async () => {
    const dataDir = tempDataDir();
    const daemon = await startTestDaemon({ dataDir });
    const client = await connectTestClient(daemon);
    for (const id of ['idle', 'busy']) insertFakeSession(dataDir, { id, hookToken: `${id}-token` });
    const post = async (id: string, path: string, body: object) => {
      const response = await fetch(`http://127.0.0.1:${daemon.hookPort}${path}`, { method: 'POST', headers: { authorization: `Bearer ${id}-token` }, body: JSON.stringify(body) });
      expect(response.status).toBe(200);
    };
    const week = (used: number) => ({ rate_limits: { seven_day: { used_percentage: used, resets_at: Math.round(Date.now() / 1000 / 3600) * 3600 + 86_400 } } });
    const used = async () => (await client.call('usage.get', undefined)).sevenDay?.usedPercent;
    const [old, newer] = [week(97), week(2)];

    await post('idle', '/usage', old);
    await post('busy', '/hooks', { hook_event_name: 'UserPromptSubmit' });
    await post('busy', '/usage', newer);
    await post('idle', '/usage', old);
    expect(await used()).toBe(2);
    await post('idle', '/hooks', { hook_event_name: 'Stop' });
    await post('idle', '/usage', old);
    expect(await used()).toBe(97);
  });
});

describe("Codex's usage reading", () => {
  const codex = (used: number, readAt = T0) => ({ windows: [{ minutes: 43200, used, resetsAt: at(400) }], readAt });

  it("is kept beside Claude's, each with its own windows and age, and neither touches the other", () => {
    const { usage, tick } = setup();
    usage.recordCodex(codex(8));
    expect(usage.reading()).toMatchObject({ harnesses: [{ harness: 'codex', windows: [{ minutes: 43200, usedPercent: 8, remainingPercent: 92 }], stale: false }], fiveHour: null, readAt: null, stale: true });

    tick(USAGE_STALE_MS + 1000);
    usage.record('a', statusLine(72, 41));

    expect(usage.reading()).toMatchObject({
      harnesses: [
        { harness: 'claude', windows: [{ minutes: 300 }, { minutes: 10080 }], stale: false },
        { harness: 'codex', readAt: new Date(T0).toISOString(), stale: true },
      ],
      sevenDay: { usedPercent: 41 },
      stale: false,
    });
  });

  it('is the newest of its agents\' rollouts: an older line never takes its place', () => {
    const { usage, events } = setup();
    usage.recordCodex(codex(8));
    usage.recordCodex(codex(3, T0 - 60_000));
    usage.recordCodex(codex(3));
    expect(usage.reading().harnesses).toMatchObject([{ windows: [{ usedPercent: 8 }] }]);
    expect(events).toHaveLength(1);
  });

  it('counts new readings after the clock is set back, and still none older than the last of them', () => {
    const { usage, tick } = setup();
    usage.recordCodex(codex(8));
    tick(-24 * 3_600_000);
    const back = T0 - 24 * 3_600_000;
    usage.recordCodex(codex(20, back - 1000));
    expect(usage.reading().harnesses).toMatchObject([{ readAt: new Date(back - 1000).toISOString(), windows: [{ usedPercent: 20 }] }]);
    usage.recordCodex(codex(3, back - 60_000));
    expect(usage.reading().harnesses).toMatchObject([{ windows: [{ usedPercent: 20 }] }]);
    tick(60_000);
    usage.recordCodex(codex(21, back + 60_000));
    expect(usage.reading().harnesses).toMatchObject([{ readAt: new Date(back + 60_000).toISOString(), windows: [{ usedPercent: 21 }] }]);
  });

  it('tells clients as each harness goes stale', async () => {
    vi.useFakeTimers({ now: T0 });
    try {
      const { usage, events, tick } = setup();
      const pass = async (ms: number) => {
        tick(ms);
        await vi.advanceTimersByTimeAsync(ms);
      };
      usage.recordCodex(codex(8));
      await pass(60_000);
      usage.record('a', statusLine(72, 41));
      events.length = 0;
      const stale = () => events.map((event) => (event as UsageUpdatedEvent).usage.harnesses.map((each) => each.stale));
      await pass(USAGE_STALE_MS - 59_000);
      expect(stale()).toEqual([[false, true]]);
      await pass(60_000);
      expect(stale()).toEqual([[false, true], [true, true]]);
      usage.close();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('`agent-board usage`', () => {
  const claude = {
    harness: 'claude' as const,
    windows: [{ minutes: 300, usedPercent: 72, remainingPercent: 28, resetsAt: '2026-10-28T12:00:00.000Z' }],
    readAt: '2026-10-28T09:59:00.000Z',
    stale: false,
  };
  const codex = { harness: 'codex' as const, windows: [{ minutes: 43200, usedPercent: 1, remainingPercent: 99, resetsAt: null }], readAt: '2026-10-28T09:08:00.000Z', stale: true };
  const reading = (...harnesses: UsageReading['harnesses']): UsageReading => ({ harnesses, latest: harnesses, fiveHour: null, sevenDay: null, readAt: null, stale: true });

  it('says each window, what is left and when it resets, and how old the reading is', () => {
    expect(usageText(reading(claude), T0)).toBe(
      ['5-hour window: 72% used, 28% left, resets 2026-10-28T12:00:00.000Z (in 2h 0m)', '7-day window : not in the reading', 'Read 1 min ago.'].join('\n'),
    );
    expect(usageText(reading({ ...claude, stale: true, readAt: '2026-10-28T09:08:00.000Z' }), T0)).toMatch(/^Stale: read 52 min ago/m);
    expect(usageText(reading(), T0)).toMatch(/^No usage reading yet/);
  });

  it("names each harness, its windows and its reading's age, once Codex has one", () => {
    const codexLines = ['Codex', '  30-day window: 1% used, 99% left', '  Stale: read 52 min ago, or a window has reset since. A Codex agent updates it as it runs.'];
    expect(usageText(reading(codex), T0).split('\n')).toEqual(codexLines);
    expect(usageText(reading(claude, codex), T0).split('\n')).toEqual(['Claude', expect.stringContaining('  5-hour window: 72% used'), '  7-day window : not in the reading', '  Read 1 min ago.', ...codexLines]);
  });

  it('names a window Codex gives a minute short by the length it is', () => {
    expect(usageText(reading({ ...codex, windows: [299, 10079, 45].map((minutes) => ({ ...codex.windows[0]!, minutes })) }), T0)).toMatch(/45-minute window[^]*5-hour window[^]*7-day window/);
  });
});

describe('a reading from a running agent', () => {
  it("comes from a Claude agent's status line as its turn ends, the user's own status line still run", async () => {
    const resetsAt = Math.round(Date.now() / 1000) + 3600;
    const daemon = await startTestDaemon({
      worktreesDir: tempDataDir(),
      agentEnv: fakeHarnessEnv({ scenario: 'output', home: tempDataDir(), rateLimits: { five_hour: { used_percentage: 64, resets_at: resetsAt }, seven_day: { used_percentage: 12 } } }),
    });
    const client = await connectTestClient(daemon);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    const updated = recordEvents(client).waitFor((event): event is UsageUpdatedEvent => event.type === 'usage.updated');

    await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Write the code', cols: 100, rows: 30 });

    expect((await updated).usage).toMatchObject({ fiveHour: { usedPercent: 64, remainingPercent: 36 }, sevenDay: { usedPercent: 12, resetsAt: null }, stale: false });
    expect(await client.call('usage.get', undefined)).toMatchObject({ fiveHour: { usedPercent: 64 } });
  });

  it("comes from a Codex agent's rollout as its turn ends", async () => {
    const resetsAt = Math.round(Date.now() / 1000) + 3600;
    const codexRateLimits = { limit_id: 'codex', primary: { used_percent: 12, window_minutes: 43200, resets_at: resetsAt }, secondary: null, rate_limit_reached_type: null };
    const daemon = await startTestDaemon({ worktreesDir: tempDataDir(), agentEnv: fakeHarnessEnv({ scenario: 'output', home: tempDataDir(), codexRateLimits }) });
    const client = await connectTestClient(daemon);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    const updated = recordEvents(client).waitFor((event): event is UsageUpdatedEvent => event.type === 'usage.updated');

    await client.call('agent.spawn', { zoneId: zone.id, harness: 'codex', prompt: 'Write the code', cols: 100, rows: 30 });

    expect((await updated).usage).toMatchObject({ harnesses: [{ harness: 'codex', windows: [{ minutes: 43200, usedPercent: 12 }], stale: false }], fiveHour: null, readAt: null });
  });

  it('shows just the harness the board has agents of, once the other has none', async () => {
    const daemon = await startTestDaemon({
      worktreesDir: tempDataDir(),
      agentEnv: fakeHarnessEnv({
        scenario: 'output',
        home: tempDataDir(),
        rateLimits: { five_hour: { used_percentage: 64 } },
        codexRateLimits: { primary: { used_percent: 12, window_minutes: 43200 } },
      }),
    });
    const client = await connectTestClient(daemon);
    const recorder = recordEvents(client);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    const told = (from: number, ...harnesses: string[]) =>
      recorder.waitFor(
        (event): event is UsageUpdatedEvent =>
          event.type === 'usage.updated' && recorder.events.indexOf(event) >= from && event.usage.harnesses.map(({ harness }) => harness).join() === harnesses.join(),
      );
    const spawn = (harness: 'claude' | 'codex') => client.call('agent.spawn', { zoneId: zone.id, harness, prompt: 'Write the code', cols: 100, rows: 30 });

    await spawn('codex');
    await told(0, 'codex');
    const claude = await spawn('claude');
    await told(0, 'claude', 'codex');
    const before = recorder.events.length;
    await client.call('agent.delete', { sessionId: claude.sessionId, force: true });

    // Claude's reading is still kept, for what holds work by it.
    expect((await told(before, 'codex')).usage).toMatchObject({ fiveHour: { usedPercent: 64 }, latest: [{ harness: 'claude' }, { harness: 'codex' }] });
  });
});
