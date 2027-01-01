import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { submittedText } from '../src/terminal-input.ts';
import { drawRateLimitMenu, rateLimitMenuRows } from '@agent-board/fake-harness';
import { createDeliveries, refusedForNow, OUTBOX_CAP, RETRY_FIRST_MS, RETRY_MOST_MS, USER_IDLE_MS, type DeliveryRow, type KeptWaiting, type OutboxStore, type PromptNow } from '../src/deliveries.ts';
import { invalidParams } from '../src/params.ts';
import { CREW_FLAG_GATHER_MS, createCrewFlags } from '../src/crew-flags.ts';
import type { Agent, AgentState, PermissionPrompt } from '../src/protocol.ts';
import type { RunStart } from '../src/schedules.ts';
import { createReviewPageStore, reviewFor } from '../src/review-page.ts';
import { createReviewPresses, pressSender } from '../src/review-presses.ts';
import { promptsIn } from '../src/transcript-adapters.ts';
import { createHookStates, type HookStateRow } from '../src/hook-states.ts';
import { createPermissionHolds } from '../src/permissions.ts';
import { createSubagentStore } from '../src/subagents.ts';
import { createFakeClock } from './fake-clock.ts';

interface Row extends DeliveryRow {
  session_id: string;
}

const row = (sessionId: string, fields: Partial<Row> = {}): Row => ({
  session_id: sessionId,
  name: sessionId,
  ended_at: null,
  harness: 'claude',
  harness_session_id: null,
  hibernated_at: null,
  ...fields,
});

/** Lets what was waiting on settled promises run: deliveries wait on nothing else. */
const flush = async () => {
  for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
};

/** An outbox in memory, as the daemon keeps it in its database: what outlives a restart. Delivered rows stay, marked. */
function memoryStore(): OutboxStore & { rows: (KeptWaiting & { delivered?: true })[] } {
  let last = 0;
  const rows: (KeptWaiting & { delivered?: true })[] = [];
  const find = (id: number) => rows.find((each) => each.id === id);
  return {
    rows,
    add(sessionId, item, key) {
      const before = key === undefined ? undefined : rows.find((each) => each.key === key);
      if (before !== undefined) return { id: before.id, key: before.key, duplicate: before.delivered ? 'delivered' : 'waiting' };
      last += 1;
      rows.push({ id: last, key: key ?? `k${last}`, sessionId, since: 0, ...item });
      return { id: last, key: key ?? `k${last}` };
    },
    typed(id, mark) {
      const row = find(id);
      if (row !== undefined && !row.delivered) row.typed = mark ?? null;
    },
    delivered(id) {
      const row = find(id);
      if (row === undefined) return;
      row.delivered = true;
      delete row.typed;
    },
    untyped(id) {
      const row = find(id);
      if (row !== undefined && !row.delivered) delete row.typed;
    },
    withdrawn(id) {
      const row = find(id);
      if (row !== undefined) row.withdrawn = true;
    },
    retext(id, text) {
      const row = find(id);
      if (row === undefined || row.delivered || row.typed !== undefined) return false;
      row.text = text;
      return true;
    },
    remove(id) {
      const at = rows.findIndex((each) => each.id === id);
      if (at !== -1) rows.splice(at, 1);
    },
    all: () =>
      rows
        .filter((each) => !each.delivered)
        .map((each) => {
          const { delivered, ...kept } = each;
          void delivered;
          return kept;
        }),
    state(key, sessionId) {
      const row = rows.find((each) => each.key === key);
      if (row === undefined) return undefined;
      if (sessionId !== undefined && row.sessionId !== sessionId) return 'elsewhere';
      return row.delivered ? 'delivered' : 'waiting';
    },
    waiting: (sessionId) => rows.filter((each) => each.sessionId === sessionId && !each.delivered && each.typed === undefined && each.about === undefined).length,
  };
}

/**
 * Deliveries over the agents `rows`, on a fake clock, recording what is written, relaunched and announced. Each prompt
 * stands where `prompt` says.
 */
function setup(
  rows: Row[],
  notReady?: string,
  waiting?: OutboxStore,
  draftHeldFor?: (sessionId: string) => number | undefined,
  userQueued?: (sessionId: string) => boolean,
) {
  const writes: [string, string][] = [];
  const wakes: { sessionId: string; prompt: string | undefined; why: string; codexSessionId: string | null | undefined }[] = [];
  /** What waking an agent answers: started, unless a test says otherwise (a busy shell's refusal, after a look). */
  const waking: { answer: () => RunStart | Promise<RunStart> } = { answer: () => ({ started: true }) };
  const announced: { sessionId: string; handingOff: boolean }[] = [];
  /** Whether each change told tries what waits for the agent, as the daemon does on its `agent.updated`. */
  const daemon = { triesOnChange: false };
  const logged: string[] = [];
  /** The fresh starts asked for (`wakeFresh`), what each answers, and whether an agent shows being started fresh. */
  const freshStarts: { sessionId: string; prompt: string; why: string }[] = [];
  const fresh: { starting: boolean; answer: () => Promise<RunStart> } = { starting: false, answer: async () => ({ started: true }) };
  /** What was handed back, never typed: `sessionId what: text (reason)`, and ` from <sender>` for an agent's. */
  const undelivered: string[] = [];
  /** The agents a message typed before a restart was found taken up by. */
  const takenBefore: string[] = [];
  /** What the user was told of messages given up on at a prompt, and of them going: `notSent`'s arguments. */
  const notSent: unknown[][] = [];
  /** The texts Enter was heard pressed on (`pressing`), and whether a first prompt kept is to be typed no more. */
  const pressed: string[] = [];
  const firstPrompt = { over: false, dropped: [] as string[] };
  /** Whether a queue's job has left its agent (`jobGone`). */
  const job = { gone: false };
  const byId = new Map(rows.map((each) => [each.session_id, each]));
  const clock = createFakeClock(new Date('2026-10-22T10:00:00Z'));
  const prompt: { now: PromptNow } = { now: 'at-prompt' };
  /** The hook states whose drafts these deliveries drop, where a test joins them. */
  const keys: { states?: ReturnType<typeof createHookStates<HookStateRow>> } = {};
  /** What a Codex agent's screen shows, or the read of it under way; `unreadable`, reading it fails. */
  const screen: { lines: string[]; reading?: Promise<string[]> | undefined; unreadable?: boolean } = { lines: ['› Ask Codex to do anything'] };
  /** The state the agents show, and what they last said. */
  const shown: { state: AgentState; lastMessage?: string; permissions?: PermissionPrompt[] } = { state: 'idle' };
  /**
   * Why the agents can't take a run now, if they can't; and what a draft past its hold refuses, for all but a message
   * others sent (`lapsedDrafts` false).
   */
  const ready: { why: string | undefined; lapsedDraft?: string } = { why: notReady };
  /** What writing to an agent's terminal throws, if it fails. */
  const failing: { write: Error | undefined } = { write: undefined };
  /** Whether a kept run that would start its ended agent again waits or goes, by its key (`wakeHeld`): neither, unless a test says. */
  const held: { answer: (sessionId: string, key: string | undefined) => { hold: string } | { drop: string } | undefined } = { answer: () => undefined };
  /**
   * Whether the agents' database has closed, as the daemon's does, and how many reads of it came after: each then
   * throws, as a finalized statement does.
   */
  const database = { closed: false, readsAfterClose: 0 };
  /** The prompts the agents' transcript records their harness taking, oldest first. */
  const transcript: string[] & { unreadable?: boolean } = [];
  /** How many compactions by hand Claude's resume menu began, and whether its prompt is seen empty after one. */
  const menu = { compactions: 0, empty: true };
  const read = () => {
    if (!database.closed) return;
    database.readsAfterClose += 1;
    throw new Error('statement has been finalized');
  };
  const deliveries = createDeliveries<Row>({
    write(sessionId, data) {
      if (failing.write !== undefined) throw failing.write;
      writes.push([sessionId, data]);
    },
    getRow(sessionId) {
      read();
      return byId.get(sessionId);
    },
    requireAgent(sessionId) {
      read();
      const found = byId.get(sessionId);
      if (found === undefined) throw invalidParams(`no agent ${sessionId}`);
      return { name: found.name, harness: 'claude', endedAt: found.ended_at, state: shown.state, lastMessage: shown.lastMessage ?? null, permissions: shown.permissions ?? [] };
    },
    whyNotReady: (_row, _evenAsking, lapsedDrafts) => ready.why ?? (lapsedDrafts === false ? undefined : ready.lapsedDraft),
    pausing: () => undefined,
    wake(target, prompt, why, codexSessionId) {
      wakes.push({ sessionId: target.session_id, prompt, why, codexSessionId });
      return waking.answer();
    },
    wakeFresh(sessionId, prompt, why) {
      freshStarts.push({ sessionId, prompt, why });
      return fresh.answer();
    },
    startingFresh: () => fresh.starting,
    wakeHeld: (sessionId, key) => held.answer(sessionId, key),
    promptNow() {
      read();
      return prompt.now;
    },
    lookedAtKeys: (sessionId) => keys.states?.lookedAtKeys(sessionId) ?? (() => {}),
    codexScreen(sessionId) {
      if (byId.get(sessionId)?.harness !== 'codex') return undefined;
      if (screen.unreadable) return Promise.reject(new Error('no such session'));
      return screen.reading ?? Promise.resolve(screen.lines);
    },
    announce(sessionId) {
      announced.push({ sessionId, handingOff: deliveries.isHandingOff(sessionId) });
      if (daemon.triesOnChange) deliveries.deliverAfterTurn(sessionId);
    },
    undelivered: (sessionId, what, text, reason, from) =>
      void undelivered.push(`${sessionId} ${what}: ${text} (${reason})${from === undefined ? '' : ` from ${from}`}`),
    takenBefore: (sessionId) => void takenBefore.push(sessionId),
    notSent: (...args) => void notSent.push(args),
    pressing: (_sessionId, text) => void pressed.push(text),
    jobGone: () => job.gone,
    firstPromptOver: () => firstPrompt.over,
    firstPromptDropped: (_sessionId, text) => void firstPrompt.dropped.push(text),
    compactions: () => menu.compactions,
    emptyAfterCompaction: async () => menu.empty,
    promptsFromNow() {
      const mark = transcript.length;
      return () => transcript.slice(mark);
    },
    transcriptMark: () => (transcript.unreadable ? undefined : { path: '/transcript.jsonl', at: transcript.length }),
    promptsSince: (_sessionId, mark) => (transcript.unreadable ? undefined : transcript.slice(mark.at)),
    log: (line) => void logged.push(line),
    clock,
    submitConfirmMs: 1_000,
    ...(waiting === undefined ? {} : { waiting }),
    ...(draftHeldFor === undefined ? {} : { draftHeldFor }),
    ...(userQueued === undefined ? {} : { userQueued }),
  });

  /** Moves the fake clock on by `ms` a millisecond at a time, letting what waits on each timer run before the next. */
  const advance = async (ms: number) => {
    await flush();
    for (let step = 0; step < ms; step += 1) {
      clock.advance(1);
      await flush();
    }
  };

  /** The harness draws what was typed at once, Enter lands once the terminal is quiet, and its turn starts. */
  const land = async (sessionId: string) => {
    await flush();
    deliveries.outputSeen(sessionId);
    await advance(150);
    deliveries.turnSeen(sessionId);
    await flush();
  };

  /** Closes the deliveries, then their database, as the daemon closes. */
  const closeDaemon = () => {
    deliveries.close();
    database.closed = true;
  };

  return { deliveries, writes, wakes, waking, freshStarts, fresh, announced, daemon, logged, undelivered, takenBefore, notSent, pressed, firstPrompt, job, prompt, keys, screen, shown, ready, failing, held, database, transcript, menu, clock, advance, land, closeDaemon };
}

describe('a long message at a Claude prompt', () => {
  const text = Array.from({ length: 12 }, (_, index) => `Line ${index} of the plan.`).join('\n');
  const pieces = (data: string) => data.split('\x1b[200~').length - 1;

  it('is never pressed once the daemon closes while it settles, its terminal drawing on: nothing reads the closed database', async () => {
    const run = setup([row('a')]);
    const answered = run.deliveries.answer('a', text).catch((error: unknown) => error);
    await flush();
    expect(run.writes).toHaveLength(1);
    run.closeDaemon();
    // Its terminal draws on after the close: no settle starts on it, and the longest wait is cancelled.
    run.deliveries.outputSeen('a');
    await run.advance(20_000);
    expect(run.database.readsAfterClose).toBe(0);
    expect(run.writes).toHaveLength(1);
    void answered;
  });

  it('goes as small pastes in one write, and Enter after it lands', async () => {
    const run = setup([row('a')]);
    const answered = run.deliveries.answer('a', text);
    await flush();
    expect(run.writes).toHaveLength(1);
    expect(pieces(run.writes[0]![1])).toBeGreaterThan(1);
    expect(submittedText(run.writes[0]![1]).replaceAll('\r', '\n')).toBe(text);
    await run.land('a');
    await answered;
    expect(run.writes.map(([, data]) => data).slice(1)).toEqual(['\r']);
  });

  it('counts every row when an unsent one is cleared, as Ctrl-U clears only one of a long line\'s', async () => {
    const run = setup([row('a')]);
    const long = 'word '.repeat(50).trim();
    const answered = run.deliveries.answer('a', long);
    await flush();
    run.deliveries.outputSeen('a');
    await run.advance(150);
    await run.advance(8_000);
    expect(await answered).toMatchObject({ unsent: expect.any(String) });
    expect(run.deliveries.clear('a')).toBe(`\x15${'\x7f\x15'.repeat(12)}`);
  });

  it('goes in pieces as a first prompt, a hand-off or a flag, but not with an image, nor at Codex', async () => {
    const first = setup([row('a')]);
    first.deliveries.firstPrompt('a', text, Promise.resolve(true));
    await flush();
    expect(pieces(first.writes[0]![1])).toBeGreaterThan(1);

    const crew = setup([row('a')]);
    void crew.deliveries.tell('a', text);
    await flush();
    expect(pieces(crew.writes[0]![1])).toBeGreaterThan(1);

    const image = setup([row('a')]);
    void image.deliveries.answer('a', text, true);
    await flush();
    expect(pieces(image.writes[0]![1])).toBe(1);

    const codex = setup([row('a', { harness: 'codex' })]);
    void codex.deliveries.answer('a', text);
    await flush();
    expect(pieces(codex.writes[0]![1])).toBe(1);
  });
});

describe('a session ending with a message at its prompt', () => {
  it('keeps nothing unsent for a prompt that has gone, so the next session is sent what it is sent', async () => {
    const ended = row('a');
    const run = setup([ended]);
    const answered = run.deliveries.answer('a', 'Fix the tests');
    await flush();
    ended.ended_at = '2026-10-22T10:00:01Z';
    run.deliveries.ended('a');
    run.prompt.now = 'moved-on';
    run.deliveries.outputSeen('a');
    await run.advance(150);
    await answered;
    expect(run.deliveries.unsent('a')).toBeUndefined();
  });

  it('forgets what the last session left at its prompt, so the first prompt of the next is typed', async () => {
    const run = setup([row('a')]);
    const answered = run.deliveries.answer('a', 'Left behind');
    await flush();
    run.deliveries.outputSeen('a');
    await run.advance(8_200);
    await answered;
    expect(run.deliveries.unsent('a')).toBe('A message');

    run.deliveries.firstPrompt('a', 'Resent whole', Promise.resolve(true));
    await flush();
    expect(run.deliveries.unsent('a')).toBeUndefined();
    expect(run.writes.at(-1)![1]).toBe('\x1b[200~Resent whole\x1b[201~');
    expect(run.undelivered).toEqual([]);
  });

  it('keeps the old count at Codex, whose clearing was not measured', async () => {
    const run = setup([row('a', { harness: 'codex' })]);
    const answered = run.deliveries.answer('a', 'word '.repeat(50).trim());
    await flush();
    run.deliveries.outputSeen('a');
    await run.advance(8_200);
    await answered;
    expect(run.deliveries.clear('a')).toBe('\x15');
  });

  it('hands back a first prompt that can\'t be typed, never dropping it', async () => {
    const gone = row('a', { ended_at: '2026-10-22T10:00:01Z' });
    const run = setup([gone]);
    run.deliveries.firstPrompt('a', 'Resent whole', Promise.resolve(true));
    await flush();
    await flush();
    expect(run.writes).toEqual([]);
    expect(run.undelivered).toEqual(['a Its first prompt: Resent whole (its session has ended)']);
  });
});

describe('the press of Enter on a message', () => {
  /** A message left unsent at the prompt, the user typing there before its Enter: none pressed on it yet. */
  const leftUnsent = async () => {
    const run = setup([row('a')]);
    const answered = run.deliveries.answer('a', '!make test');
    await flush();
    run.prompt.now = 'typing';
    run.deliveries.outputSeen('a');
    await run.advance(200);
    expect(await answered).toMatchObject({ unsent: expect.any(String) });
    expect(run.pressed).toEqual([]);
    return run;
  };

  it.each([
    ['Enter', '\r', ['!make test']],
    ['Ctrl-C', '\x03', []],
    ['Ctrl-U', '\x15', []],
    ['Ctrl-U and Enter in one', '\x15\r', []],
  ])('is heard of one left unsent, as the user types %s in the terminal, only if that sends it', async (_keys, data, heard) => {
    const { deliveries, pressed } = await leftUnsent();
    deliveries.typed('a', data);
    expect(deliveries.unsent('a')).toBeUndefined();
    expect(pressed).toEqual(heard);
  });

  it('is heard once of one the user sends with Send', async () => {
    const run = await leftUnsent();
    run.prompt.now = 'at-prompt';
    const sent = run.deliveries.send('a');
    await flush();
    run.deliveries.turnSeen('a');
    expect(await sent).toEqual({ started: true });
    expect(run.pressed).toEqual(['!make test']);
  });

  it.each([
    ['a first prompt', (run: ReturnType<typeof setup>) => void run.deliveries.firstPrompt('a', '!make test', Promise.resolve(true)), 0],
    ['a crew’s send', (run: ReturnType<typeof setup>) => void run.deliveries.tell('a', '!make test'), 0],
    ['a message of the user’s', (run: ReturnType<typeof setup>) => void run.deliveries.answer('a', '!make test'), 1],
  ])('comes only while the job is its agent’s, put back once typed: %s', async (_what, type, presses) => {
    const run = setup([row('a')]);
    type(run);
    await flush();
    expect(run.writes).toHaveLength(1);
    run.job.gone = true;
    run.deliveries.outputSeen('a');
    await run.advance(200);
    expect(run.pressed).toHaveLength(presses);
    expect(run.writes[1]?.[1]).toBe(presses === 1 ? '\r' : '\x15');
    expect(run.deliveries.unsent('a')).toBeUndefined();
  });

  it('is refused on Send for a job left unsent and put back since, which can be cleared', async () => {
    const run = setup([row('a')]);
    const told = run.deliveries.tell('a', '!make test');
    await flush();
    run.prompt.now = 'typing';
    run.deliveries.outputSeen('a');
    await run.advance(200);
    await told;
    run.prompt.now = 'at-prompt';
    run.job.gone = true;
    await expect(run.deliveries.send('a', false)).rejects.toThrow('its queue job is no longer the agent’s: clear it');
    expect(run.pressed).toEqual([]);
    run.deliveries.clear('a');
    expect(run.deliveries.unsent('a')).toBeUndefined();
  });

  it('is never due on one to go only now, its agent not up yet: it is refused, and nothing of it waits', async () => {
    const run = setup([row('a')], undefined, memoryStore());
    run.deliveries.firstPrompt('a', undefined, new Promise(() => {}));
    await expect(run.deliveries.answer('a', '!make test', false, undefined, undefined, undefined, () => true)).rejects.toThrow("a isn't ready yet");
    expect(run.deliveries.queuedUntilUp('a')).toBe(0);
  });

  it('never comes on one that goes only while its job is its agent’s, put back as it waits behind another or once typed', async () => {
    const run = setup([row('a')]);
    const first = run.deliveries.answer('a', 'Say hello');
    let its = true;
    const handed = expect(run.deliveries.answer('a', '!make test', false, undefined, undefined, undefined, () => its)).rejects.toThrow('its queue job is no longer the agent’s');
    await flush();
    its = false;
    run.deliveries.outputSeen('a');
    await run.advance(200);
    run.deliveries.turnSeen('a');
    await first;
    await handed;
    expect(run.writes.filter(([, data]) => data.includes('!make test'))).toEqual([]);

    its = true;
    const typed = expect(run.deliveries.answer('a', '!make test', false, undefined, undefined, undefined, () => its)).rejects.toThrow('its queue job is no longer the agent’s');
    await flush();
    its = false;
    run.deliveries.outputSeen('a');
    await run.advance(200);
    await typed;
    expect(run.pressed).toEqual(['Say hello']);
    expect(run.writes.at(-1)?.[1]).toBe('\x15');
  });

  it.each([
    ['an ordinary job put back after an Enter that was lost, which is cleared', () => false, 1],
    ['a job done once Enter was pressed, which is pressed again', (pressed: boolean) => pressed, 2],
  ])('is asked about again before each one: %s', async (_what, afterwards, presses) => {
    const run = setup([row('a')]);
    let its = true;
    const answered = run.deliveries.answer('a', 'Fix the login', false, undefined, undefined, undefined, (pressed) => its || afterwards(pressed)).catch((error: Error) => error.message);
    await flush();
    run.deliveries.outputSeen('a');
    await run.advance(200);
    const enters = () => run.writes.filter(([, data]) => data === '\r').length;
    expect(enters()).toBe(1);
    its = false;
    await run.advance(1_000);
    expect(enters()).toBe(presses);
    if (presses === 2) run.deliveries.turnSeen('a');
    expect(await answered).toEqual(presses === 2 ? { queued: false, inTurn: undefined } : 'its queue job is no longer the agent’s');
    expect(run.writes.at(-1)?.[1]).toBe(presses === 2 ? '\r' : '\x15');
    expect(run.deliveries.unsent('a')).toBeUndefined();
  });

  it('never comes on a first prompt kept as its terminal refused it, its job put back once it is typed', async () => {
    const run = setup([row('a')], undefined, memoryStore());
    run.failing.write = new Error('no terminal');
    run.deliveries.firstPrompt('a', '!make test', Promise.resolve(true));
    await flush();
    run.failing.write = undefined;
    const typed = () => run.writes.filter(([, data]) => data.includes('!make test')).length;
    Object.defineProperty(run.job, 'gone', { get: () => typed() > 0 });
    await run.advance(RETRY_MOST_MS);
    expect(typed()).toBe(1);
    expect(run.pressed).toEqual([]);
    expect(run.writes.at(-1)?.[1]).toBe('\x15');
  });

  it.each([
    [true, 0],
    [false, 1],
  ])('comes for a first prompt kept as its terminal refused it, unless it is over: %s', async (over, typed) => {
    const store = memoryStore();
    const run = setup([row('a')], undefined, store);
    run.failing.write = new Error('no terminal');
    run.deliveries.firstPrompt('a', '!make test', Promise.resolve(true));
    await flush();
    expect(store.all().map((each) => each.text)).toEqual(['!make test']);
    run.failing.write = undefined;
    run.firstPrompt.over = over;
    await run.advance(RETRY_MOST_MS);
    expect(run.writes.filter(([, data]) => data.includes('!make test'))).toHaveLength(typed);
    if (over) expect(store.all()).toEqual([]);
    expect(run.firstPrompt.dropped).toEqual(over ? ['!make test'] : []);
  });
});

describe("a message to a Codex agent, whose own prompts take one key, and Enter for a yes", () => {
  const ASKS = ['Would you like to make the following edits?', '› 1. Yes, proceed (y)', "2. Yes, and don't ask again for these files (a)", '3. No, and tell Codex what to do differently (esc)', 'Press enter to confirm or esc to cancel'];
  const PASTED = '\x1b[200~Also lint\x1b[201~';
  const WAITS = 'has a prompt up in its terminal, to be answered there first';

  /** Its message pasted as a prompt came up, so with no Enter; `advance` it, then answer the prompt. */
  const heldUp = async (text = 'Also lint') => {
    const run = setup([row('a', { harness: 'codex' })]);
    run.prompt.now = 'working';
    const answered = run.deliveries.answer('a', text);
    await flush();
    run.screen.lines = ASKS;
    await run.advance(2_000);
    expect(await answered).toEqual({ queued: false, unsent: 'a prompt came up in its terminal first' });
    expect(run.writes).toEqual([['a', PASTED.replace('Also lint', text)]]);
    expect(run.notSent.at(-1)).toEqual(['a', 'A message', 'a prompt came up in its terminal first', false]);
    return run;
  };

  it('goes as a paste, however short, which such a prompt drops; to Claude as before', async () => {
    const { deliveries, writes, land } = setup([row('a', { harness: 'codex' }), row('b')]);
    for (const to of ['a', 'b']) {
      const answered = deliveries.answer(to, 'Also lint');
      await land(to);
      await answered;
    }
    expect(writes).toEqual([['a', PASTED], ['a', '\r'], ['b', 'Also lint'], ['b', '\r']]);
  });

  it('is refused, with nothing typed, while one is on its screen', async () => {
    const { deliveries, writes, screen, prompt } = setup([row('a', { harness: 'codex' })]);
    prompt.now = 'working';
    screen.lines = ASKS;
    await expect(deliveries.answer('a', 'Also lint')).rejects.toThrow(`a ${WAITS}`);
    expect(writes).toEqual([]);
    expect(deliveries.unsent('a')).toBeUndefined();
  });

  it("from another agent waits, its tile saying why, and holds up neither what is behind it nor the user's own", async () => {
    const { deliveries, writes, screen, land, advance } = setup([row('a', { harness: 'codex' })]);
    const settled: string[] = [];
    screen.lines = ASKS;
    for (const text of ['First', 'Second']) deliveries.queueAfterTurn('a', { text, from: 'b', typing: () => {}, settled: (sent) => void settled.push(`${text} ${sent}`) });
    deliveries.deliverAfterTurn('a');
    await advance(100);
    expect(writes).toEqual([]);
    expect(deliveries.waitingWhy('a')).toBe(`a ${WAITS}`);
    // The user's own is told at once, to send again.
    await expect(deliveries.answer('a', 'Stop that')).rejects.toThrow(WAITS);

    screen.lines = ['› Ask Codex to do anything'];
    const own = deliveries.answer('a', 'Stop that');
    await land('a');
    await own;
    expect(writes).toEqual([['a', '\x1b[200~Stop that\x1b[201~'], ['a', '\r']]);
    for (let turn = 0; turn < 2; turn += 1) {
      deliveries.deliverAfterTurn('a');
      await land('a');
    }
    expect(writes.filter(([, data]) => data !== '\r').map(([, data]) => data)).toEqual(['Stop that', 'First', 'Second'].map((text) => `\x1b[200~${text}\x1b[201~`));
    expect(settled.slice(-2)).toEqual(['First true', 'Second true']);
  });

  const EMPTY = ['• Working', '› Ask Codex to do anything', 'gpt-5.5 high · ~/work/proj'];
  const HOLDING = ['• Working', '› Also lint', 'gpt-5.5 high · ~/work/proj'];

  it('gets no Enter where one came up as it was typed, and stays unsent, untouched, whatever the agent does next', async () => {
    const { deliveries, writes, screen, prompt, advance } = await heldUp();
    for (const lines of [ASKS, HOLDING, EMPTY]) {
      screen.lines = lines;
      deliveries.turnSeen('a');
      await advance(10_000);
    }
    prompt.now = 'at-prompt';
    deliveries.turnEnded('a', true);
    await advance(10_000);
    expect(writes).toHaveLength(1);
    expect(deliveries.unsent('a')).toBe('A message');
  });

  it.each([
    ['gets Enter where the composer holds it', HOLDING, [['a', PASTED], ['a', '\r']]],
    ['is typed again where the prompt dropped it', EMPTY, [['a', PASTED], ['a', PASTED], ['a', '\r']]],
  ])("on the user's Send, %s", async (_what, lines, written) => {
    const { deliveries, writes, screen, prompt, advance } = await heldUp();
    prompt.now = 'at-prompt';
    screen.lines = lines;
    const sent = deliveries.send('a');
    await advance(800);
    deliveries.turnSeen('a');
    expect(await sent).toEqual({ started: true });
    expect(writes).toEqual(written);
    expect(deliveries.unsent('a')).toBeUndefined();
  });

  it.each([
    ['the prompt is still up', ASKS, WAITS],
    ['the composer holds more', ['› Also lint and more', 'gpt-5.5 high · ~/work/proj'], "its terminal doesn't show whether it is still at its prompt: send or clear it there"],
    ['no composer shows', ['• Working'], "its terminal doesn't show whether it is still at its prompt: send or clear it there"],
  ])('is left as it is by Send where %s, which says so', async (_what, lines, why) => {
    const { deliveries, writes, screen, prompt } = await heldUp();
    prompt.now = 'at-prompt';
    screen.lines = lines;
    expect(await deliveries.send('a')).toEqual({ started: false, why });
    expect(writes).toHaveLength(1);
    expect(deliveries.unsent('a')).toBe('A message');
  });

  it('is typed again by one Send only, though a prompt was in the way of that one too', async () => {
    const { deliveries, writes, screen, prompt, advance } = await heldUp();
    prompt.now = 'at-prompt';
    screen.lines = EMPTY;
    const second = deliveries.send('a');
    await flush();
    screen.lines = ASKS;
    await advance(1_000);
    expect(await second).toEqual({ started: false, why: 'a prompt came up in its terminal first' });
    deliveries.turnSeen('a');
    expect(deliveries.unsent('a')).toBe('A message');
    // It landed after all.
    screen.lines = HOLDING;
    const third = deliveries.send('a', false);
    await advance(20_000);
    expect(await third).toEqual({ started: false, why: 'no turn started on it after 3 presses of Enter' });
    expect(writes.map(([, data]) => data)).toEqual([PASTED, PASTED, '\r', '\r', '\r']);
    // An Enter may have sent it: never typed again.
    screen.lines = EMPTY;
    const fourth = deliveries.send('a');
    await advance(20_000);
    await fourth;
    expect(writes.filter(([, data]) => data === PASTED)).toHaveLength(2);
  });

  it('gets its Enter within the second in which Codex holds its prompts back, however much its spinner prints', async () => {
    const { deliveries, writes, prompt, advance } = setup([row('a', { harness: 'codex' })]);
    prompt.now = 'working';
    void deliveries.answer('a', 'Also lint');
    for (let ms = 0; ms < 900; ms += 50) {
      await advance(50);
      deliveries.outputSeen('a');
    }
    expect(writes).toEqual([['a', PASTED], ['a', '\r']]);
  });

  /** A message a prompt held up, with the board's real account of what the user types, and their keys: `press`, or `quick` ones with no look between. */
  const typedAtPrompt = async () => {
    const { deliveries, screen, keys, clock } = await heldUp();
    const permissions = createPermissionHolds({ holdMs: 60_000, askingHoldMs: 600_000, onChange: () => {} });
    onTestFinished(() => permissions.close());
    const working: HookStateRow = { session_id: 'a', harness: 'codex', state: 'running', description: 'a task', ended_at: null };
    const states = createHookStates<HookStateRow>({
      permissions,
      subagents: createSubagentStore(),
      firstPromptDue: () => false,
      onCommand: () => false,
      save: () => {},
      unsee: () => {},
      clock,
      startingEnded: () => {},
      recordFinal: () => {},
      finished: () => {},
      log: () => {},
      userQueueLapsed: () => {},
    });
    keys.states = states;
    const quick = async (...pressed: { key: string; lines: string[] }[]) => {
      for (const { key, lines } of pressed) {
        screen.lines = lines;
        states.typed('a', key, working);
        deliveries.typed('a', key);
      }
      await flush();
    };
    return { states, working, screen, quick, press: (key: string) => quick({ key, lines: screen.lines }) };
  };

  it('leaves no draft of the key the user answered the prompt with, only of what they type at the composer', async () => {
    const { states, working, screen, press } = await typedAtPrompt();
    await press('y');
    expect(states.promptNow(working)).toBe('working');

    screen.lines = EMPTY;
    await press('y');
    expect(states.promptNow(working)).toBe('typing');
    // A prompt drawn over that draft: whatever answers it, the draft is still there.
    screen.lines = ASKS;
    for (const key of ['y', '\x7f', '\r', '\x15']) {
      await press(key);
      expect(states.promptNow(working)).toBe('typing');
      expect(states.isUserQueued('a')).toBe(false);
    }
    screen.lines = ['› y', 'gpt-5.5 high · ~/work/proj'];
    await press('\x7f');
    expect(states.promptNow(working)).toBe('working');
  });

  /** A subagent's prompt over the agent's own composer, and an MCP server's question: a no to either lets the turn go on. */
  const THEIRS = [ASKS[0]!, '', 'Thread: Robie [explorer]', '', ...ASKS.slice(1, -1), `${ASKS.at(-1)!} or o to open thread`];
  const REQUEST = ['› 1. Yes, provide the requested info (y)', '2. No, but continue without it (n)', '3. Cancel this request (esc)', ASKS.at(-1)!];

  /** `ASKS`, its pointer on the no. */
  const ON_NO = ASKS.map((line) => (line.startsWith('›') ? line.slice(2) : line.startsWith('3.') ? `› ${line}` : line));

  it.each([
    ['Escape', '\x1b', ASKS],
    ['n', 'n', ASKS],
    ['Ctrl-C', '\x03', ASKS],
    ["its row's number", '3', ASKS],
    ['Enter on its row', '\r', ON_NO],
  ])('leaves the line the user queued as their draft, where they say no to the prompt with %s and Codex puts it back', async (_how, key, lines) => {
    const { states, working, screen, press } = await typedAtPrompt();
    screen.lines = EMPTY;
    await press('Then lint');
    await press('\r');
    expect(states.isUserQueued('a')).toBe(true);
    screen.lines = lines;
    await press(key);
    expect(states.promptNow(working)).toBe('typing');
    expect(states.isUserQueued('a')).toBe(false);
  });

  it.each([
    ['Escape', '\x1b', true],
    ['n', 'n', true],
    ['y', 'y', false],
  ])('does so at a prompt a hook told of too: %s', async (_how, key, back) => {
    const { states, working, screen, press } = await typedAtPrompt();
    screen.lines = EMPTY;
    await press('Then lint');
    await press('\r');
    working.state = 'needs-permission';
    screen.lines = ASKS;
    await press(key);
    working.state = 'thinking';
    expect(states.isDrafting('a')).toBe(back);
    expect(states.isUserQueued('a')).toBe(!back);
  });

  it.each([
    ["n to a subagent's prompt", 'n', THEIRS],
    ["Escape at a subagent's prompt", '\x1b', THEIRS],
    ["Escape at an MCP server's question", '\x1b', REQUEST],
  ])('keeps the line the user queued as queued, where the turn goes on past %s, told of by a hook or not', async (_how, key, lines) => {
    for (const state of ['running', 'needs-permission'] as const) {
      const { states, working, screen, press } = await typedAtPrompt();
      screen.lines = EMPTY;
      await press('Then lint');
      await press('\r');
      working.state = state;
      screen.lines = lines;
      await press(key);
      expect([states.isUserQueued('a'), states.isDrafting('a')]).toEqual([true, false]);
    }
  });

  it.each([
    ['y', 'y'],
    ['Enter on a yes', '\r'],
  ])('keeps the line the user queued as queued, where they allow what the prompt asks with %s', async (_how, key) => {
    const { states, working, screen, press } = await typedAtPrompt();
    screen.lines = EMPTY;
    await press('Then lint');
    await press('\r');
    screen.lines = ASKS;
    await press(key);
    expect(states.promptNow(working)).toBe('working');
    expect(states.isUserQueued('a')).toBe(true);
  });

  it.each([
    ['n', 'n', ASKS, 'A message'],
    ['Enter on its no', '\r', ON_NO, 'A message'],
    ['Escape', '\x1b', ASKS, 'A message'],
    ['Enter on a yes', '\r', ASKS, undefined],
    ["n, the prompt a subagent's", 'n', THEIRS, undefined],
    ["Escape, the prompt a subagent's", '\x1b', THEIRS, undefined],
    ["Ctrl-C, the prompt an MCP server's question", '\x03', REQUEST, undefined],
  ])('queued in its turn is unsent once Codex puts it back, as the user answers a prompt with %s', async (_how, key, lines, unsent) => {
    const { deliveries, screen } = await queuedInTurn();
    screen.lines = lines;
    deliveries.typed('a', key);
    await flush();
    expect(deliveries.unsent('a')).toBe(unsent);
    // Allowed, the turn goes on with it still queued: the interrupt after tells it was put back.
    deliveries.turnEnded('a', false, 'interrupted');
    expect(deliveries.unsent('a')).toBe('A message');
  });

  /** `Also lint` queued in the agent's turn, from the board. */
  const queuedInTurn = async () => {
    const run = setup([row('a', { harness: 'codex' })]);
    run.prompt.now = 'working';
    const answered = run.deliveries.answer('a', 'Also lint');
    await run.advance(2_000);
    expect(await answered).toMatchObject({ inTurn: true });
    return run;
  };

  it.each([
    ['Enter', '\r', false],
    ['Ctrl-U', '\x15', false],
    ['Enter, the screen not to be read', '\r', true],
  ])("is let go of once the user presses %s at the agent's own prompt", async (_how, key, unreadable) => {
    const { deliveries, screen } = await queuedInTurn();
    screen.lines = EMPTY;
    screen.unreadable = unreadable;
    deliveries.typed('a', key);
    await flush();
    deliveries.turnEnded('a', false, 'interrupted');
    expect(deliveries.unsent('a')).toBeUndefined();
  });

  it("is let go of by no look at the screen from before it was queued", async () => {
    const { deliveries, screen, advance } = await queuedInTurn();
    let shown: (lines: string[]) => void = () => {};
    screen.reading = new Promise((resolve) => (shown = resolve));
    deliveries.typed('a', '\r');
    screen.reading = undefined;
    deliveries.promptSubmitted('a', 'Also lint');
    const answered = deliveries.answer('a', 'Then test');
    await advance(2_000);
    expect(await answered).toMatchObject({ inTurn: true });
    shown(EMPTY);
    await flush();
    deliveries.turnEnded('a', false, 'interrupted');
    expect(deliveries.unsent('a')).toBe('A message');
  });

  it.each([
    ['y and Enter, both at the prompt', [{ key: 'y', lines: ASKS }, { key: '\r', lines: ASKS }], 'working'],
    ['y twice, both at the prompt', [{ key: 'y', lines: ASKS }, { key: 'y', lines: ASKS }], 'working'],
    ['Up and Enter, both at the prompt', [{ key: '\x1b[A', lines: ASKS }, { key: '\r', lines: ASKS }], 'working'],
    ['y at the prompt and a letter at the composer', [{ key: 'y', lines: ASKS }, { key: 'n', lines: EMPTY }], 'typing'],
  ])('knows what is at the composer after two keys pressed before the screen is read: %s', async (_name, pressed, now) => {
    const { states, working, quick } = await typedAtPrompt();
    await quick(...pressed);
    expect(states.promptNow(working)).toBe(now);
    expect(states.isUserQueued('a')).toBe(false);
  });

  it('is unsent no more once the user sent it in the terminal with words of theirs, as its prompt tells', async () => {
    const { deliveries, writes, screen, advance } = await heldUp();
    screen.lines = ['› Also lint and more', 'gpt-5.5 high · ~/work/proj'];
    deliveries.typed('a', '\r');
    await flush();
    deliveries.promptSubmitted('a', 'Something else');
    expect(deliveries.unsent('a')).toBe('A message');
    deliveries.promptSubmitted('a', 'Also lint and more');
    expect(deliveries.unsent('a')).toBeUndefined();
    deliveries.turnSeen('a');
    await advance(10_000);
    expect(writes).toHaveLength(1);
  });

  it('of a word stays unsent where the user submits a prompt with that word in it, until one that is it', async () => {
    const { deliveries } = await heldUp('ok');
    deliveries.promptSubmitted('a', 'that is ok for now');
    expect(deliveries.unsent('a')).toBe('A message');
    deliveries.promptSubmitted('a', 'ok');
    expect(deliveries.unsent('a')).toBeUndefined();
  });

  it.each([
    ['Ctrl-U', '\x15'],
    ['Ctrl-C', '\x03'],
    ['Enter', '\r'],
  ])('is unsent no more once the user cleared or sent it in the terminal with %s; one the prompt dropped stays', async (_key, data) => {
    const { deliveries, writes, screen, advance } = await heldUp();
    screen.lines = EMPTY;
    deliveries.typed('a', data);
    await advance(10);
    expect(deliveries.unsent('a')).toBe('A message');
    screen.lines = HOLDING;
    deliveries.typed('a', 'x');
    await advance(10);
    expect(deliveries.unsent('a')).toBe('A message');
    deliveries.typed('a', data);
    await advance(10);
    expect(deliveries.unsent('a')).toBeUndefined();
    expect(writes).toHaveLength(1);
  });

  it('keeps its flag where Ctrl-C went to the prompt, not its composer', async () => {
    const { deliveries } = await heldUp();
    deliveries.typed('a', '\x03');
    await flush();
    expect(deliveries.unsent('a')).toBe('A message');
  });

  it("given an Enter that started no turn before another thread's prompt came up, is left unsent, and never typed again", async () => {
    const { deliveries, writes, screen, advance } = setup([row('a', { harness: 'codex' })]);
    const answered = deliveries.answer('a', 'Also lint');
    await advance(800);
    expect(writes).toHaveLength(2);
    screen.lines = ASKS;
    await advance(2_000);
    expect(await answered).toEqual({ queued: false, unsent: 'a prompt came up in its terminal first' });
    expect(deliveries.unsent('a')).toBe('A message');
    screen.lines = EMPTY;
    const sent = deliveries.send('a');
    await advance(20_000);
    await sent;
    expect(writes.filter(([, data]) => data === PASTED)).toHaveLength(1);
  });

  it("queued in a turn, is not taken for sent where another thread's prompt is up as the turn has ended", async () => {
    const { deliveries, writes, screen, prompt, advance } = setup([row('a', { harness: 'codex' })]);
    prompt.now = 'working';
    const answered = deliveries.answer('a', 'Also lint');
    await advance(1_000);
    expect(await answered).toEqual({ queued: false, inTurn: true });
    prompt.now = 'at-prompt';
    screen.lines = ASKS;
    deliveries.turnEnded('a', true);
    await advance(2_000);
    expect(deliveries.unsent('a')).toBe('A message');
    screen.lines = HOLDING;
    const sent = deliveries.send('a');
    await advance(100);
    deliveries.turnSeen('a');
    expect(await sent).toEqual({ started: true });
    expect(writes).toEqual([['a', PASTED], ['a', '\r'], ['a', '\r']]);
  });

  it('left unsent for another reason, gets no Enter from Send while one is up', async () => {
    const { deliveries, writes, screen, advance } = setup([row('a', { harness: 'codex' })]);
    const answered = deliveries.answer('a', 'Also lint');
    await advance(20_000);
    await answered;
    expect(deliveries.unsent('a')).toBe('A message');
    const before = writes.length;
    screen.lines = ASKS;
    expect(await deliveries.send('a')).toEqual({ started: false, why: 'a prompt came up in its terminal first' });
    expect(writes).toHaveLength(before);
    expect(deliveries.unsent('a')).toBe('A message');
  });
});

describe('deliveries', () => {
  it('types a command the harness runs itself only at a free prompt, and keeps it as unsent should the user type meanwhile', async () => {
    const { deliveries, writes, prompt, advance, notSent } = setup([row('a')]);
    prompt.now = 'working';
    expect(await deliveries.typeCommand('a', '/effort high')).toBe('it is not at its prompt');
    expect(writes).toEqual([]);

    prompt.now = 'at-prompt';
    const typed = deliveries.typeCommand('a', '/effort high');
    await advance(10);
    // The user starts typing in its terminal before Enter is pressed: what is at the prompt is theirs to send or clear.
    prompt.now = 'typing';
    await advance(2_000);
    expect(await typed).toBe('you are typing at its prompt');
    expect(writes).toEqual([['a', '/effort high']]);
    expect(deliveries.unsent('a')).toBe('Reasoning (/effort high)');
    expect(notSent.at(-1)).toEqual(['a', 'Reasoning (/effort high)', 'you typed at its prompt meanwhile', true]);
    // Nothing more is typed onto it.
    prompt.now = 'at-prompt';
    expect(await deliveries.typeCommand('a', '/effort high')).toBe('a message typed at its prompt was never sent');
  });

  it("types an agent's first prompt only once its session is up, then the messages and runs sent to it before then, in order", async () => {
    const { deliveries, writes, land, advance, prompt } = setup([row('a'), row('from', { name: 'planner' })]);
    const { promise: up, resolve: comeUp } = Promise.withResolvers<boolean>();
    deliveries.firstPrompt('a', 'Fix the tests\nthen push', up);
    // However long its session takes: nothing is typed blind, and nothing else is typed first.
    await advance(5_000);
    expect(await deliveries.answer('a', 'Also lint')).toEqual({ queued: true });
    // A hand-off is busy at once, for its edge to keep and try again: never holding its sender handing off meanwhile.
    expect(await deliveries.deliver('from', 'a', 'plan', 'the plan')).toEqual({
      started: false,
      reason: "its session isn't up yet: its first prompt goes first",
      busy: true,
    });
    expect(deliveries.isHandingOff('from')).toBe(false);
    expect(deliveries.runScheduled('a', 'Nightly')).toEqual({ started: true, queued: true });
    expect(deliveries.queuedUntilUp('a')).toBe(2);
    expect(deliveries.whyNotUp('a')).toBe("its session isn't up yet: its first prompt goes first");
    expect(writes).toEqual([]);

    comeUp(true);
    await land('a');
    expect(deliveries.whyNotUp('a')).toBeUndefined();
    expect(writes.slice(0, 2)).toEqual([
      ['a', '\x1b[200~Fix the tests\rthen push\x1b[201~'],
      ['a', '\r'],
    ]);
    // At work on its first prompt: each queued message gets one Enter, which queues it for after that turn.
    prompt.now = 'working';
    for (let each = 0; each < 3; each += 1) {
      deliveries.outputSeen('a');
      await advance(200);
    }
    expect(writes.slice(2).map(([, data]) => data)).toEqual(['Also lint', '\r', 'Nightly', '\r']);
    expect(deliveries.queuedUntilUp('a')).toBe(0);
  });

  it('keeps pressing Enter on a first prompt longer than on a message, waiting longer each time up to a cap, before calling it not sent', async () => {
    const { deliveries, writes, advance, notSent } = setup([row('a')]);
    deliveries.firstPrompt('a', 'Fix the tests', Promise.resolve(true));
    // Typed, settled; then six presses, waiting 1, 2, 4, 8, then 10 and 10 seconds (the cap) for a turn to start.
    await advance(2_000);
    const presses = () => writes.filter(([, data]) => data === '\r').length;
    expect(presses()).toBe(1);
    await advance(1_000 + 2_000 + 4_000 + 8_000);
    expect(presses()).toBe(5);
    await advance(10_000);
    expect(presses()).toBe(6);
    expect(notSent).toEqual([]);
    await advance(10_000);
    expect(presses()).toBe(6);
    expect(deliveries.unsent('a')).toBe('Its first prompt');
    expect(notSent).toEqual([['a', 'Its first prompt', 'no turn started on it after 6 presses of Enter', false]]);
  });

  describe("a first prompt typed as Claude's resume menu opens, which compacts the conversation", () => {
    /** Typed, and its first Enter taken by the menu; `before` says what the transcript and the prompt show by then. */
    const lost = async (before: (run: ReturnType<typeof setup>) => void) => {
      const run = setup([row('a')]);
      run.deliveries.firstPrompt('a', 'Fix the tests', Promise.resolve(true));
      await run.advance(2_000);
      run.menu.compactions += 1;
      before(run);
      await run.advance(4_000);
      return { ...run, typed: run.writes.filter(([, data]) => data.includes('Fix the tests')).length };
    };

    it('is typed once more where the transcript has none of it and the prompt is empty', async () => {
      const { typed, notSent } = await lost(() => {});
      expect(typed).toBe(2);
      expect(notSent).toEqual([]);
    });

    it('is not typed again where the transcript has it', async () => {
      const { typed, notSent, deliveries } = await lost(({ transcript }) => transcript.push('Fix the tests'));
      expect(typed).toBe(1);
      expect(notSent).toEqual([]);
      expect(deliveries.unsent('a')).toBeUndefined();
    });

    it.each([
      ['the prompt is not seen empty', ({ menu }: ReturnType<typeof setup>) => void (menu.empty = false)],
      ['something is typed at the prompt', ({ prompt }: ReturnType<typeof setup>) => void (prompt.now = 'typing')],
    ])('is flagged, not typed again, where %s', async (_what, before) => {
      const { typed, notSent, deliveries } = await lost(before);
      expect(typed).toBe(1);
      expect(deliveries.unsent('a')).toBe('Its first prompt');
      expect(notSent).toHaveLength(1);
      expect(notSent[0]![2]).toContain('it may be lost');
    });
  });

  it('stops pressing Enter on a first prompt at once when its session ends, not after its wait', async () => {
    const a = row('a');
    const { deliveries, writes, advance, notSent } = setup([a]);
    deliveries.firstPrompt('a', 'Fix the tests', Promise.resolve(true));
    // Typed, settled, then pressed at 2, 3, 5 and 9 seconds: the fifth press would come after a 16 s wait.
    await advance(2_000 + 1_000 + 2_000 + 4_000 + 1_000);
    const presses = () => writes.filter(([, data]) => data === '\r').length;
    expect(presses()).toBe(4);
    expect(deliveries.isTypingFirst('a')).toBe(true);
    a.ended_at = '2026-10-22T10:00:01Z';
    deliveries.ended('a');
    await advance(100);
    expect(deliveries.isTypingFirst('a')).toBe(false);
    expect(presses()).toBe(4);
    expect(notSent).toEqual([]);
  });

  it('holds what is sent to an agent launched with no first prompt until its session is up, then types it', async () => {
    const { deliveries, writes, land, advance } = setup([row('a'), row('from', { name: 'planner' })]);
    const { promise: up, resolve: comeUp } = Promise.withResolvers<boolean>();
    deliveries.firstPrompt('a', undefined, up);
    await advance(5_000);
    expect(await deliveries.answer('a', 'Also lint')).toEqual({ queued: true });
    expect(await deliveries.deliver('from', 'a', 'plan', 'the plan')).toEqual({
      started: false,
      reason: "its session isn't up yet",
      busy: true,
    });
    expect(deliveries.whyNotUp('a')).toBe("its session isn't up yet");
    expect(writes).toEqual([]);

    comeUp(true);
    await land('a');
    expect(deliveries.whyNotUp('a')).toBeUndefined();
    // Nothing of its own is typed: the message is first.
    expect(writes).toEqual([
      ['a', 'Also lint'],
      ['a', '\r'],
    ]);
    expect(deliveries.queuedUntilUp('a')).toBe(0);
  });

  it('hands back the messages and runs queued for an agent whose session ended before it was up', async () => {
    const a = row('a');
    const { deliveries, writes, land, undelivered } = setup([a]);
    const { promise: up, resolve: comeUp } = Promise.withResolvers<boolean>();
    deliveries.firstPrompt('a', 'Fix the tests', up);
    expect(await deliveries.answer('a', 'Also lint')).toEqual({ queued: true });
    const notTyped: string[] = [];
    expect(deliveries.runScheduled('a', 'Nightly', (reason) => notTyped.push(reason))).toEqual({ started: true, queued: true });
    a.ended_at = '2026-10-22T10:00:01Z';
    comeUp(false);
    await land('a');
    expect(writes).toEqual([]);
    expect(undelivered).toEqual(['a A message: Also lint (a has ended)', 'a A scheduled run: Nightly (a has ended)']);
    // Its clock hears it too: no turn of it will end.
    expect(notTyped).toEqual(['a has ended']);
    expect(deliveries.queuedUntilUp('a')).toBe(0);
  });

  it('hands back what is still queued for an agent not up yet as the daemon closes, once only', async () => {
    const a = row('a');
    const { deliveries, writes, land, undelivered } = setup([a]);
    const { promise: up, resolve: comeUp } = Promise.withResolvers<boolean>();
    deliveries.firstPrompt('a', 'Fix the tests', up);
    expect(await deliveries.answer('a', 'Also lint')).toEqual({ queued: true });
    expect(deliveries.runScheduled('a', 'Nightly')).toEqual({ started: true, queued: true });
    deliveries.handBackQueued();
    expect(undelivered).toEqual([
      'a A message: Also lint (the daemon shut down before it was up)',
      'a A scheduled run: Nightly (the daemon shut down before it was up)',
    ]);
    // Its session then ends with the daemon: nothing is handed back twice.
    a.ended_at = '2026-10-22T10:00:01Z';
    comeUp(false);
    await land('a');
    deliveries.handBackQueued();
    expect(writes).toEqual([]);
    expect(undelivered).toHaveLength(2);
  });

  it('hands back nothing as the daemon closes that is being typed, its Enter not yet seen to start a turn', async () => {
    const { deliveries, writes, advance, undelivered } = setup([row('a')]);
    const { promise: up, resolve: comeUp } = Promise.withResolvers<boolean>();
    deliveries.firstPrompt('a', undefined, up);
    await deliveries.answer('a', 'Also lint');
    comeUp(true);
    // Drawn, and Enter pressed once its terminal is quiet: no turn has started on it yet.
    await advance(0);
    deliveries.outputSeen('a');
    await advance(150);
    expect(writes).toEqual([
      ['a', 'Also lint'],
      ['a', '\r'],
    ]);
    // Its prompt has it now, its `UserPromptSubmit` still to come.
    deliveries.handBackQueued();
    expect(undelivered).toEqual([]);
  });

  it('keeps on handing back as the daemon closes when one could not be kept', async () => {
    const { deliveries, undelivered } = setup([row('a'), row('b')]);
    for (const id of ['a', 'b']) {
      deliveries.firstPrompt(id, undefined, new Promise<boolean>(() => {}));
      await deliveries.answer(id, `Also lint ${id}`);
    }
    const push = undelivered.push.bind(undelivered);
    let failed = false;
    undelivered.push = (...kept) => {
      if (failed) return push(...kept);
      failed = true;
      throw new Error('disk full');
    };
    expect(() => deliveries.handBackQueued()).not.toThrow();
    expect([...undelivered]).toEqual(['b A message: Also lint b (the daemon shut down before it was up)']);
  });

  it('hands back nothing as the daemon closes that its queue already settled', async () => {
    const a = row('a');
    const { deliveries, land, undelivered } = setup([a]);
    const { promise: up, resolve: comeUp } = Promise.withResolvers<boolean>();
    deliveries.firstPrompt('a', 'Fix the tests', up);
    await deliveries.answer('a', 'Also lint');
    a.ended_at = '2026-10-22T10:00:01Z';
    comeUp(false);
    await land('a');
    deliveries.handBackQueued();
    expect(undelivered).toEqual(['a A message: Also lint (a has ended)']);
  });

  it('hands back what was queued behind a first prompt left unsent, never typing onto it', async () => {
    const { deliveries, writes, advance, undelivered } = setup([row('a')]);
    const { promise: up, resolve: comeUp } = Promise.withResolvers<boolean>();
    deliveries.firstPrompt('a', 'Fix the tests', up);
    expect(await deliveries.answer('a', 'Also lint')).toEqual({ queued: true });
    comeUp(true);
    // No turn starts on it: Enter is pressed again while its prompt holds only it, then it is kept unsent.
    await advance(40_000);
    expect(deliveries.unsent('a')).toBe('Its first prompt');
    expect(writes.map(([, data]) => data)).not.toContain('Also lint');
    expect(undelivered).toEqual([`a A message: Also lint (a message typed at its prompt was never sent)`]);
  });

  it('keeps what was queued for an agent relaunched before it came up for its new session, after that one\'s first prompt', async () => {
    const { deliveries, writes, land, advance, prompt, undelivered } = setup([row('a')]);
    const first = Promise.withResolvers<boolean>();
    deliveries.firstPrompt('a', 'Fix the tests', first.promise);
    expect(await deliveries.answer('a', 'Also lint')).toEqual({ queued: true });
    first.resolve(false);
    const second = Promise.withResolvers<boolean>();
    deliveries.firstPrompt('a', 'Fix the tests again', second.promise);
    await land('a');
    expect(writes).toEqual([]);
    expect(deliveries.queuedUntilUp('a')).toBe(1);

    second.resolve(true);
    await land('a');
    prompt.now = 'working';
    deliveries.outputSeen('a');
    await advance(200);
    expect(writes.map(([, data]) => data)).toEqual(['\x1b[200~Fix the tests again\x1b[201~', '\r', 'Also lint', '\r']);
    expect(undelivered).toEqual([]);
  });

  it('types no first prompt once the session it waited on has ended, and takes messages again', async () => {
    const { deliveries, writes, land } = setup([row('a')]);
    deliveries.firstPrompt('a', 'Fix the tests', Promise.resolve(false));
    await land('a');
    expect(writes).toEqual([]);
    expect(deliveries.whyNotUp('a')).toBeUndefined();
  });

  it("types a hand-off at a live agent's prompt and submits it, showing the sender handing off until it lands", async () => {
    const { deliveries, writes, announced, land } = setup([row('from', { name: 'planner' }), row('to')]);
    const delivered = deliveries.deliver('from', 'to', 'plan', 'the plan');
    await land('to');
    expect(await delivered).toEqual({ started: true });
    expect(writes.map(([sessionId]) => sessionId)).toEqual(['to', 'to']);
    expect(writes[0]![1]).toContain('the plan');
    expect(writes[1]![1]).toBe('\r');
    expect(announced).toEqual([
      { sessionId: 'from', handingOff: true },
      { sessionId: 'from', handingOff: false },
    ]);
  });

  it('wakes an ended agent with the hand-off, carrying on its Codex conversation', async () => {
    const { deliveries, writes, wakes } = setup([row('from'), row('to', { ended_at: '2026-10-15T10:00:00Z', harness_session_id: 'conv' })]);
    expect(await deliveries.deliver('from', 'to', 'plan', 'the plan')).toEqual({ started: true });
    expect(writes).toEqual([]);
    expect(wakes).toEqual([{ sessionId: 'to', prompt: expect.stringContaining('the plan'), why: 'for a hand-off from from', codexSessionId: 'conv' }]);
  });

  it("never wakes an ended agent over a shell that runs something: keeps the hand-off as not delivered, for the user, and skips it", async () => {
    const { deliveries, wakes, waking, undelivered, writes } = setup([row('from'), row('to', { ended_at: '2026-10-15T10:00:00Z' })]);
    waking.answer = async () => ({ started: false, reason: 'its shell is running something', askUser: true });
    expect(await deliveries.deliver('from', 'to', 'plan', 'the plan')).toEqual({
      started: false,
      reason: 'its shell is running something: kept as not delivered',
    });
    expect(wakes).toHaveLength(1);
    expect(undelivered).toEqual([expect.stringMatching(/^to Hand-off from from: .*the plan.* \(its shell is running something\)$/s)]);
    expect(writes).toEqual([]);
    expect(deliveries.isHandingOff('from')).toBe(false);
  });

  it('never wakes a paused agent with what the board tells it, busy for its caller to keep, nor an ended one', async () => {
    const paused = setup([row('a', { ended_at: '2026-10-15T10:00:00Z', harness_session_id: 'conv', hibernated_at: '2026-10-15T09:00:00Z' })]);
    expect(await paused.deliveries.tell('a', 'Your crew needs you', 'A crew flag')).toEqual({ started: false, reason: 'it is paused', busy: true });
    expect(paused.wakes).toEqual([]);
    const ended = setup([row('a', { ended_at: '2026-10-15T10:00:00Z' })]);
    expect(await ended.deliveries.tell('a', 'Your crew needs you')).toEqual({ started: false, reason: 'a has ended', busy: false });
    expect(ended.wakes).toEqual([]);
  });

  it('skips a hand-off to a reviewer whose round is over, keeping nothing', async () => {
    const { deliveries, waking, undelivered } = setup([row('from'), row('to', { ended_at: '2026-10-15T10:00:00Z' })]);
    waking.answer = () => ({ started: false, reason: 'it is a reviewer whose round is over' });
    expect(await deliveries.deliver('from', 'to', 'plan', 'the plan')).toEqual({ started: false, reason: 'it is a reviewer whose round is over' });
    expect(undelivered).toEqual([]);
  });

  it('holds a hand-off back as busy while the live agent is not ready', async () => {
    const { deliveries, writes } = setup([row('from'), row('to')], 'it was still working');
    expect(await deliveries.deliver('from', 'to', 'plan', 'the plan')).toEqual({ started: false, reason: 'it was still working', busy: true });
    expect(writes).toEqual([]);
  });

  it("forgets a deleted sender's hand-offs still landing", async () => {
    const { deliveries, land } = setup([row('from'), row('to')]);
    const delivered = deliveries.deliver('from', 'to', 'plan', 'the plan');
    expect(deliveries.isHandingOff('from')).toBe(true);
    deliveries.forget('from');
    expect(deliveries.isHandingOff('from')).toBe(false);
    await land('to');
    await delivered;
    expect(deliveries.isHandingOff('from')).toBe(false);
  });

  it("types a scheduled run at a ready agent's prompt as one line, and submits it", async () => {
    const { deliveries, writes, land } = setup([row('a')]);
    expect(deliveries.runScheduled('a', 'Check the build\n\n  then the tests')).toEqual({ started: true });
    await land('a');
    expect(writes).toEqual([['a', 'Check the build then the tests'], ['a', '\r']]);
  });

  it('wakes an ended agent for its scheduled run', () => {
    const { deliveries, writes, wakes } = setup([row('a', { ended_at: '2026-10-15T10:00:00Z', harness_session_id: 'conv' })]);
    expect(deliveries.runScheduled('a', 'run')).toEqual({ started: true });
    expect(wakes).toEqual([{ sessionId: 'a', prompt: 'run', why: 'for its scheduled run', codexSessionId: undefined }]);
    expect(writes).toEqual([]);
  });

  it('tells a scheduled run refused once its shell is looked at that it was not typed, and keeps it for the user', async () => {
    const { deliveries, waking, undelivered } = setup([row('a', { ended_at: '2026-10-15T10:00:00Z' })]);
    waking.answer = async () => ({ started: false, reason: 'claude is running in its shell: exit it first', askUser: true });
    const notTyped = vi.fn();
    expect(deliveries.runScheduled('a', 'run', notTyped)).toEqual({ started: true });
    await new Promise((resolve) => setImmediate(resolve));
    expect(notTyped).toHaveBeenCalledWith('claude is running in its shell: exit it first');
    expect(undelivered).toEqual(['a A scheduled run: run (claude is running in its shell: exit it first)']);
  });

  it("wakes a paused agent for its scheduled run in its own conversation, Codex's too, and skips one being paused", () => {
    const paused = setup([row('a', { ended_at: '2026-10-15T10:00:00Z', harness_session_id: 'conv', hibernated_at: '2026-10-15T09:00:00Z' })]);
    expect(paused.deliveries.runScheduled('a', 'run')).toEqual({ started: true });
    expect(paused.wakes).toEqual([{ sessionId: 'a', prompt: 'run', why: 'for its scheduled run', codexSessionId: 'conv' }]);
    const pausing = setup([row('a', { hibernated_at: '2026-10-15T09:00:00Z' })]);
    expect(pausing.deliveries.runScheduled('a', 'run')).toEqual({ started: false, reason: 'it was being paused' });
    expect(pausing.writes).toEqual([]);
  });

  it('is busy at an agent while a message is being typed or sent to it, its turn not yet started', async () => {
    const { deliveries, land } = setup([row('a')]);
    expect(deliveries.busy('a')).toBe(false);
    const answered = deliveries.answer('a', 'hello');
    expect(deliveries.busy('a')).toBe(true);
    await land('a');
    await answered;
    expect(deliveries.busy('a')).toBe(false);
  });

  it('tells why a scheduled run is not started in an agent not ready, or deleted', () => {
    expect(setup([row('a')], 'it was waiting for you').deliveries.runScheduled('a', 'run')).toEqual({ started: false, reason: 'it was waiting for you' });
    expect(setup([]).deliveries.runScheduled('a', 'run')).toEqual({ started: false, reason: 'the agent has been deleted' });
  });

  it('types an answer after the one still landing, never into it', async () => {
    const { deliveries, writes, land } = setup([row('a')]);
    const both = Promise.all([deliveries.answer('a', 'one'), deliveries.answer('a', 'two')]);
    await flush();
    expect(writes.map(([, data]) => data)).toEqual(['one']);
    await land('a');
    expect(writes.map(([, data]) => data)).toEqual(['one', '\r', 'two']);
    await land('a');
    await both;
    expect(writes.map(([, data]) => data)).toEqual(['one', '\r', 'two', '\r']);
  });
});

describe('submitting what is typed', () => {
  it('presses Enter once the harness has drawn the text and its terminal has gone quiet, however long it draws', async () => {
    const { deliveries, writes, advance } = setup([row('a')]);
    void deliveries.answer('a', 'the plan');
    await flush();
    expect(writes).toEqual([['a', 'the plan']]);
    // A slow machine draws the text in pieces: Enter waits for the last.
    for (let piece = 0; piece < 3; piece += 1) {
      await advance(100);
      deliveries.outputSeen('a');
    }
    await advance(149);
    expect(writes).toHaveLength(1);
    await advance(1);
    expect(writes.at(-1)).toEqual(['a', '\r']);
  });

  it('presses Enter all the same once the longest wait has passed, if the terminal draws nothing', async () => {
    const { deliveries, writes, advance } = setup([row('a')]);
    void deliveries.answer('a', 'the plan');
    await advance(1_999);
    expect(writes).toHaveLength(1);
    await advance(1);
    expect(writes.at(-1)).toEqual(['a', '\r']);
  });

  it('presses Enter again, waiting longer each time, while no turn starts; never types the text again', async () => {
    const { deliveries, writes, advance } = setup([row('from', { name: 'planner' }), row('to')]);
    const delivered = deliveries.deliver('from', 'to', 'plan', 'the plan');
    await flush();
    deliveries.outputSeen('to');
    await advance(150);
    // The harness lost that Enter: a second follows a wait, a third twice that.
    await advance(1_000);
    expect(writes.map(([, data]) => data).slice(1)).toEqual(['\r', '\r']);
    await advance(1_999);
    expect(writes).toHaveLength(3);
    deliveries.turnSeen('to');
    expect(await delivered).toEqual({ started: true });
    expect(deliveries.unsent('to')).toBeUndefined();
    expect(writes.filter(([, data]) => data.includes('the plan'))).toHaveLength(1);
  });

  it('presses Enter no more once its turn has started, though no hook said so', async () => {
    const { deliveries, writes, advance, prompt } = setup([row('from'), row('to')]);
    const delivered = deliveries.deliver('from', 'to', 'plan', 'the plan');
    await advance(2_000);
    prompt.now = 'moved-on';
    await advance(10_000);
    expect(await delivered).toEqual({ started: true });
    expect(writes.map(([, data]) => data).slice(1)).toEqual(['\r']);
    expect(deliveries.unsent('to')).toBeUndefined();
  });

  it("never presses Enter on a prompt the user started typing at while the text landed: it keeps it unsent instead", async () => {
    const { deliveries, writes, advance, prompt } = setup([row('a')]);
    const answered = deliveries.answer('a', 'the plan');
    await advance(1_000);
    prompt.now = 'typing';
    await advance(1_000);
    expect(await answered).toEqual({ queued: false, unsent: 'you typed at its prompt meanwhile' });
    expect(writes.map(([, data]) => data)).toEqual(['the plan']);
    expect(deliveries.unsent('a')).toBe('A message');
  });

  it('says a message whose last Enter started no turn was not sent, never that it was', async () => {
    const { deliveries, advance } = setup([row('a')]);
    const answered = deliveries.answer('a', 'the plan');
    await advance(2_000 + 1_000 + 2_000 + 4_000);
    expect(await answered).toEqual({ queued: false, unsent: 'no turn started on it after 3 presses of Enter' });
    expect(deliveries.unsent('a')).toBe('A message');
  });

  it("keeps a hand-off still unsent after the last Enter as the agent's unsent message, and types nothing more after it", async () => {
    const { deliveries, writes, advance, announced } = setup([row('from', { name: 'planner' }), row('to')]);
    const delivered = deliveries.deliver('from', 'to', 'plan', 'the plan');
    await advance(2_000 + 1_000 + 2_000 + 4_000);
    expect(await delivered).toEqual({ started: true, unsent: true });
    expect(writes.map(([, data]) => data).slice(1)).toEqual(['\r', '\r', '\r']);
    expect(deliveries.unsent('to')).toBe('Hand-off from planner');
    expect(announced).toContainEqual({ sessionId: 'to', handingOff: false });

    const reason = 'a message typed at its prompt was never sent';
    expect(await deliveries.deliver('from', 'to', 'plan', 'more')).toEqual({ started: false, reason, busy: true });
    expect(deliveries.runScheduled('to', 'run')).toEqual({ started: false, reason });
    await expect(deliveries.answer('to', 'hello')).rejects.toThrow('to has a message typed at its prompt that was never sent: send or clear it first');
    expect(writes).toHaveLength(4);
  });

  it('answers a hand-off queued behind one that ends unsent as busy, typing nothing, so its edge queues it', async () => {
    const { deliveries, writes, advance } = setup([row('from'), row('other'), row('to')]);
    const first = deliveries.deliver('from', 'to', 'plan', 'the plan');
    const second = deliveries.deliver('other', 'to', 'review', 'the review');
    await advance(9_000);
    expect(await first).toEqual({ started: true, unsent: true });
    expect(await second).toEqual({ started: false, reason: 'a message typed at its prompt was never sent', busy: true });
    expect(writes.filter(([, data]) => data.includes('the review'))).toEqual([]);
  });

  it('answers a hand-off queued behind one whose turn started as busy: it waits for that turn to end', async () => {
    const { deliveries, writes, ready, land } = setup([row('from'), row('other'), row('to')]);
    const first = deliveries.deliver('from', 'to', 'plan', 'the plan');
    const second = deliveries.deliver('other', 'to', 'review', 'the review');
    await flush();
    ready.why = 'it was still working';
    await land('to');
    expect(await first).toEqual({ started: true });
    expect(await second).toEqual({ started: false, reason: 'it was still working', busy: true });
    expect(writes.filter(([, data]) => data.includes('the review'))).toEqual([]);
  });

  it('keeps what it typed unsent when the prompt moved on before the first Enter: nothing submitted it', async () => {
    const { deliveries, writes, advance, prompt } = setup([row('from', { name: 'planner' }), row('to')]);
    const delivered = deliveries.deliver('from', 'to', 'plan', 'the plan');
    await advance(1_000);
    // A subagent's permission prompt came up while the text landed.
    prompt.now = 'moved-on';
    await advance(1_000);
    expect(await delivered).toEqual({ started: true, unsent: true });
    expect(writes.map(([, data]) => data)).toEqual([expect.stringContaining('the plan')]);
    expect(deliveries.unsent('to')).toBe('Hand-off from planner');
  });

  it("presses Enter once on an answer to an agent found working, queueing it for after its turn as the user's own would", async () => {
    const { deliveries, writes, advance, prompt } = setup([row('a')]);
    prompt.now = 'working';
    const answered = deliveries.answer('a', 'and the tests');
    await advance(2_000);
    expect(await answered).toEqual({ queued: false, inTurn: true });
    await advance(10_000);
    expect(writes.map(([, data]) => data)).toEqual(['and the tests', '\r']);
    expect(deliveries.unsent('a')).toBeUndefined();
  });

  it('queues a hand-off with one Enter for after the turn its agent started while it landed, as an answer is', async () => {
    const { deliveries, writes, advance, prompt } = setup([row('from'), row('to')]);
    const delivered = deliveries.deliver('from', 'to', 'plan', 'the plan');
    await advance(1_000);
    prompt.now = 'working';
    await advance(1_000);
    expect(await delivered).toEqual({ started: true });
    expect(writes.map(([, data]) => data)).toEqual([expect.stringContaining('the plan'), '\r']);
    expect(deliveries.unsent('to')).toBeUndefined();

    // That turn ends and none starts on it: Enter is pressed again, and it is unsent only if still none does.
    prompt.now = 'at-prompt';
    deliveries.turnEnded('to', true);
    await advance(1_000);
    deliveries.turnSeen('to');
    await advance(1_000);
    expect(writes.map(([, data]) => data)).toEqual([expect.stringContaining('the plan'), '\r', '\r']);
    expect(deliveries.unsent('to')).toBeUndefined();
  });

  it('never presses Enter again on a prompt the user is typing at: it would send their words', async () => {
    const { deliveries, writes, advance, prompt, notSent } = setup([row('a')]);
    const answered = deliveries.answer('a', 'the plan');
    await advance(2_000);
    prompt.now = 'typing';
    await advance(1_000);
    await answered;
    expect(writes.map(([, data]) => data)).toEqual(['the plan', '\r']);
    expect(deliveries.unsent('a')).toBe('A message');
    // The board's Send refuses a prompt the user typed at: they are told to see to it in its terminal.
    expect(notSent).toEqual([['a', 'A message', 'you typed at its prompt meanwhile', true]]);
  });
});

describe('an answer that waited its turn', () => {
  it('types nothing once a permission prompt came up while it waited, where its keys would answer that, and says why', async () => {
    const { deliveries, writes, advance, prompt, shown } = setup([row('from'), row('a')]);
    const delivered = deliveries.deliver('from', 'a', 'plan', 'the plan');
    const answered = deliveries.answer('a', '1');
    const refused = expect(answered).rejects.toMatchObject({ message: 'a needs permission first' });
    await flush();
    deliveries.outputSeen('a');
    await advance(150);
    // The hand-off's turn starts, and asks for permission straight away.
    prompt.now = 'moved-on';
    shown.state = 'needs-permission';
    deliveries.turnSeen('a');
    expect(await delivered).toEqual({ started: true });
    await refused;
    await advance(10_000);
    expect(writes.map(([, data]) => data)).toEqual([expect.stringContaining('the plan'), '\r']);
  });

  it('types nothing at a rate-limited agent, whose harness may show a menu where Enter would pick one', async () => {
    const { deliveries, writes, prompt, shown } = setup([row('a')]);
    prompt.now = 'moved-on';
    shown.state = 'rate-limited';
    await expect(deliveries.answer('a', 'carry on')).rejects.toMatchObject({ message: 'a is rate-limited: answer it in its terminal, or Continue on credits' });
    expect(writes).toEqual([]);
  });

  it('types nothing once a question came up while it waited', async () => {
    const { deliveries, writes, advance, prompt, shown } = setup([row('from'), row('a')]);
    const delivered = deliveries.deliver('from', 'a', 'plan', 'the plan');
    const answered = deliveries.answer('a', 'yes');
    const refused = expect(answered).rejects.toMatchObject({
      message: 'a is waiting on a question or dialog of its own, "Which branch should I use?": answer it in its terminal',
    });
    await flush();
    deliveries.outputSeen('a');
    await advance(150);
    prompt.now = 'moved-on';
    shown.state = 'waiting';
    shown.lastMessage = 'Which branch should I use?';
    deliveries.turnSeen('a');
    await delivered;
    await refused;
    expect(writes).toHaveLength(2);
  });

  it("types nothing at an agent whose question tool's dialog is up, where its keys would pick an answer", async () => {
    const { deliveries, writes, shown } = setup([row('a')]);
    shown.state = 'waiting';
    const questions = [{ question: 'Which cache?', header: 'Cache', options: [{ label: 'Redis', description: '' }], multiSelect: false }];
    shown.permissions = [{ id: 'q', toolName: 'AskUserQuestion', toolInput: { questions }, subagent: null, requestedAt: '2026-10-09T10:00:00.000Z', heldUntil: null, asksInTerminal: true, sessionGrant: null, questions, dialog: null, plan: null }];

    // Read only (no dialog the board can answer): only its terminal answers it.
    await expect(deliveries.answer('a', 'Redis')).rejects.toMatchObject({ message: 'a is asking you questions: answer them in its terminal' });
    const held = { ...shown.permissions[0]!, heldUntil: '2026-10-10T10:00:00.000Z', dialog: { answers: [null], sentAt: null, keptOpen: false } };
    shown.permissions = [held];
    await expect(deliveries.answer('a', 'Redis')).rejects.toMatchObject({ message: 'a is asking you questions: answer them on the board or in its terminal' });
    // Sent from the board already: the board can't answer it again.
    shown.permissions = [{ ...held, heldUntil: null, dialog: { answers: [{ option: 0 }], sentAt: '2026-10-09T10:01:00.000Z', keptOpen: false } }];
    await expect(deliveries.answer('a', 'Redis')).rejects.toMatchObject({ message: 'a is asking you questions: answer them in its terminal' });
    expect(writes).toEqual([]);
  });

  it('is typed as before while the agent works through the turn it waited behind: its Enter queues it', async () => {
    const { deliveries, writes, advance, prompt, shown } = setup([row('from'), row('a')]);
    const delivered = deliveries.deliver('from', 'a', 'plan', 'the plan');
    const answered = deliveries.answer('a', 'and the tests');
    await flush();
    deliveries.outputSeen('a');
    await advance(150);
    prompt.now = 'working';
    shown.state = 'running';
    deliveries.turnSeen('a');
    await delivered;
    await advance(2_000);
    await answered;
    expect(writes.map(([, data]) => data)).toEqual([expect.stringContaining('the plan'), '\r', 'and the tests', '\r']);
  });
});

describe('an answer queued mid-turn', () => {
  /** An agent at work, sent `text`: typed, and its one Enter pressed for its harness to queue. */
  const queuedAnswer = async (text = 'and the tests') => {
    const each = setup([row('from', { name: 'planner' }), row('a')]);
    each.prompt.now = 'working';
    each.shown.state = 'running';
    const answered = each.deliveries.answer('a', text);
    await each.advance(2_000);
    await answered;
    return each;
  };

  it('is not pressed once the daemon has closed with its Enter pending: nothing reads the closed database', async () => {
    const { deliveries, writes, advance, prompt, database, closeDaemon } = await queuedAnswer();
    deliveries.turnEnded('a', true);
    prompt.now = 'at-prompt';
    await advance(10);
    closeDaemon();
    await advance(20_000);
    expect(database.readsAfterClose).toBe(0);
    expect(writes.map(([, data]) => data)).toEqual(['and the tests', '\r']);
  });

  it('is not pressed when its wait for a turn runs out just as the daemon closes', async () => {
    const { deliveries, writes, advance, clock, prompt, database, closeDaemon } = await queuedAnswer();
    deliveries.turnEnded('a', true);
    prompt.now = 'at-prompt';
    // The wait for its turn to start runs out, and the daemon closes before what waited on it runs.
    await advance(999);
    clock.advance(1);
    closeDaemon();
    await advance(20_000);
    expect(database.readsAfterClose).toBe(0);
    expect(writes.map(([, data]) => data)).toEqual(['and the tests', '\r']);
  });

  it('presses nothing for a turn that ends after the daemon has closed', async () => {
    const { deliveries, writes, advance, prompt, database, closeDaemon } = await queuedAnswer();
    closeDaemon();
    deliveries.turnEnded('a', true);
    prompt.now = 'at-prompt';
    await advance(20_000);
    expect(database.readsAfterClose).toBe(0);
    expect(writes.map(([, data]) => data)).toEqual(['and the tests', '\r']);
  });

  it('is taken up when its harness submits it after the turn: nothing more is pressed', async () => {
    const { deliveries, writes, advance, prompt } = await queuedAnswer();
    // Hooks of the turn under way are no news of it, nor is its own prompt's, late.
    deliveries.turnSeen('a');
    deliveries.promptSubmitted('a', 'Run the tests');
    deliveries.turnEnded('a', true);
    prompt.now = 'at-prompt';
    await advance(500);
    deliveries.turnSeen('a');
    deliveries.promptSubmitted('a', 'and the tests');
    await advance(20_000);
    expect(writes.map(([, data]) => data)).toEqual(['and the tests', '\r']);
    expect(deliveries.unsent('a')).toBeUndefined();
  });

  it('is taken up when its harness takes it into the turn under way: the turn ends with nothing left to press', async () => {
    const { deliveries, writes, advance } = await queuedAnswer();
    deliveries.turnSeen('a');
    deliveries.promptSubmitted('a', 'and the tests');
    deliveries.turnEnded('a', true);
    await advance(20_000);
    expect(writes).toHaveLength(2);
    expect(deliveries.unsent('a')).toBeUndefined();
  });

  it('is taken up when its harness submits it pasted, its line breaks kept', async () => {
    const { deliveries, writes, advance, prompt } = await queuedAnswer('first line\nsecond line');
    expect(writes[0]![1]).toBe('\x1b[200~first line\rsecond line\x1b[201~');
    deliveries.turnSeen('a');
    deliveries.promptSubmitted('a', 'first line\nsecond line');
    deliveries.turnEnded('a', true);
    prompt.now = 'at-prompt';
    await advance(20_000);
    expect(writes).toHaveLength(2);
  });

  it('is taken up when its harness submits it with each tab made four spaces, as Claude does', async () => {
    const { deliveries, writes, advance, prompt } = await queuedAnswer('first line\nname\tvalue');
    deliveries.turnSeen('a');
    deliveries.promptSubmitted('a', 'first line\nname    value');
    deliveries.turnEnded('a', true);
    prompt.now = 'at-prompt';
    await advance(20_000);
    expect(writes).toHaveLength(2);
    expect(deliveries.unsent('a')).toBeUndefined();
  });

  it('gets Enter again once the turn has ended with no turn of its own started: a slow harness lost the first', async () => {
    const { deliveries, writes, advance, prompt } = await queuedAnswer();
    deliveries.turnEnded('a', true);
    prompt.now = 'at-prompt';
    await advance(1_000);
    expect(writes.map(([, data]) => data)).toEqual(['and the tests', '\r', '\r']);
    deliveries.turnSeen('a');
    deliveries.promptSubmitted('a', 'and the tests');
    await advance(20_000);
    expect(writes).toHaveLength(3);
    expect(deliveries.unsent('a')).toBeUndefined();
  });

  it('is kept unsent once no Enter starts a turn on it, so the next hand-off types nothing onto it', async () => {
    const { deliveries, writes, advance, prompt, shown } = await queuedAnswer();
    deliveries.turnEnded('a', true);
    prompt.now = 'at-prompt';
    shown.state = 'idle';
    await advance(1_000 + 1_000 + 2_000 + 4_000);
    expect(writes.map(([, data]) => data)).toEqual(['and the tests', '\r', '\r', '\r', '\r']);
    expect(deliveries.unsent('a')).toBe('A message');
    expect(await deliveries.deliver('from', 'a', 'plan', 'the plan')).toEqual({ started: false, reason: 'a message typed at its prompt was never sent', busy: true });
    expect(writes).toHaveLength(5);
  });

  it('keeps a hand-off that arrives as the turn ends waiting behind it, then busy', async () => {
    const { deliveries, writes, advance, prompt } = await queuedAnswer();
    deliveries.turnEnded('a', true);
    prompt.now = 'at-prompt';
    const delivered = deliveries.deliver('from', 'a', 'plan', 'the plan');
    await advance(1_000 + 1_000 + 2_000 + 4_000);
    expect(await delivered).toEqual({ started: false, reason: 'a message typed at its prompt was never sent', busy: true });
    expect(writes.filter(([, data]) => data.includes('the plan'))).toEqual([]);
  });

  it('is kept unsent at once, with no Enter, when its turn is interrupted: the user may want it back', async () => {
    const { deliveries, writes, advance } = await queuedAnswer();
    deliveries.turnEnded('a', false);
    expect(deliveries.unsent('a')).toBe('A message');
    // Codex's own Interrupt hook, after the board's interrupt, is no news it was taken.
    deliveries.turnSeen('a', true);
    deliveries.turnEnded('a', false);
    expect(deliveries.unsent('a')).toBe('A message');
    await advance(20_000);
    expect(writes).toHaveLength(2);
    // Its harness submits it after all.
    deliveries.turnSeen('a');
    deliveries.promptSubmitted('a', 'and the tests');
    expect(deliveries.unsent('a')).toBeUndefined();
  });

  it('is kept unsent at once, with no Enter, when its turn hits a rate limit: its harness may show a menu there', async () => {
    const { deliveries, writes, advance, prompt, notSent } = await queuedAnswer();
    deliveries.turnEnded('a', false, 'rate-limited');
    prompt.now = 'moved-on';
    expect(deliveries.unsent('a')).toBe('A message');
    await advance(20_000);
    expect(writes).toHaveLength(2);
    // The user is told: only their Send moves it on once the limit lifts.
    expect(notSent).toEqual([['a', 'A message', 'its turn hit a rate limit', false]]);
  });

  it('is kept unsent when the user interrupts its turn in the terminal, until they submit or clear what is there', async () => {
    const { deliveries, writes, advance, prompt } = await queuedAnswer();
    deliveries.typed('a', '\x1b');
    expect(deliveries.unsent('a')).toBe('A message');
    prompt.now = 'at-prompt';
    deliveries.turnEnded('a', true);
    await advance(20_000);
    expect(writes).toHaveLength(2);
    deliveries.typed('a', '\r');
    expect(deliveries.unsent('a')).toBeUndefined();
  });

  it('is the user’s once they press Enter or Ctrl-U in the terminal: their turn’s end presses nothing for it', async () => {
    for (const key of ['\r', '\x15']) {
      const { deliveries, writes, advance, prompt } = await queuedAnswer();
      deliveries.typed('a', key);
      prompt.now = 'at-prompt';
      deliveries.turnEnded('a', true);
      await advance(20_000);
      expect(writes).toHaveLength(2);
      expect(deliveries.unsent('a')).toBeUndefined();
    }
  });

  it('is gone once a prompt of the user’s own starts a turn at its prompt: the next turn’s end presses nothing for it', async () => {
    const { deliveries, writes, advance, prompt } = await queuedAnswer();
    // Interrupted in the terminal by some key no one could tell, the text came back, and the user rewrote it.
    prompt.now = 'at-prompt';
    deliveries.promptSubmitted('a', 'and the lint');
    deliveries.turnSeen('a');
    deliveries.turnEnded('a', true);
    await advance(20_000);
    expect(writes).toHaveLength(2);
    expect(deliveries.unsent('a')).toBeUndefined();
  });

  it('is taken up only by a prompt that is it, or ends with it: a short answer is not in every prompt', async () => {
    const { deliveries, writes, advance, prompt } = await queuedAnswer('1');
    deliveries.promptSubmitted('a', 'Run step 1');
    deliveries.promptSubmitted('a', '1st thing');
    deliveries.turnEnded('a', true);
    prompt.now = 'at-prompt';
    await advance(1_000);
    expect(writes.map(([, data]) => data)).toEqual(['1', '\r', '\r']);

    const together = await queuedAnswer('first');
    const second = together.deliveries.answer('a', 'second');
    await together.advance(2_000);
    await second;
    together.deliveries.promptSubmitted('a', 'first\nsecond');
    together.deliveries.turnEnded('a', true);
    together.prompt.now = 'at-prompt';
    await together.advance(20_000);
    expect(together.writes).toHaveLength(4);
  });

  it('never calls what the user is typing at its prompt, as its turn ends, the board’s unsent message', async () => {
    const { deliveries, writes, advance, prompt } = await queuedAnswer();
    deliveries.turnEnded('a', true);
    prompt.now = 'typing';
    await advance(20_000);
    expect(writes).toHaveLength(2);
    expect(deliveries.unsent('a')).toBeUndefined();
  });

  it('counts the lines of every message queued in the turn, so Clear clears them all', async () => {
    const { deliveries, advance, prompt, writes } = await queuedAnswer('first');
    const second = deliveries.answer('a', 'second');
    await advance(2_000);
    await second;
    deliveries.turnEnded('a', false);
    prompt.now = 'at-prompt';
    expect(deliveries.clear('a')).toBe('\x15\x7f\x15');
    expect(writes.at(-1)).toEqual(['a', '\x15\x7f\x15']);
  });

  it('is forgotten when the session ends, and handed back: it went with its harness, never taken up', async () => {
    const { deliveries, advance, prompt, undelivered } = await queuedAnswer();
    deliveries.ended('a');
    deliveries.turnEnded('a', true);
    prompt.now = 'at-prompt';
    await advance(20_000);
    expect(deliveries.unsent('a')).toBeUndefined();
    expect(undelivered).toEqual(['a A message: and the tests (its session ended before its turn took it up)']);
  });

  it('is handed back, each one, when the daemon shuts down before the turn takes them up', async () => {
    const { deliveries, advance, undelivered, closeDaemon } = await queuedAnswer('first');
    const second = deliveries.answer('a', 'second');
    await advance(2_000);
    await second;
    deliveries.ended('a', true);
    closeDaemon();
    const reason = 'the daemon shut down before its turn ended';
    expect(undelivered).toEqual([`a A message: first (${reason})`, `a A message: second (${reason})`]);
  });

  it('is handed back to the agent that sent it, as the daemon closes with its session still up', async () => {
    const { deliveries, advance, prompt, shown, undelivered, closeDaemon } = setup([row('from', { name: 'planner' }), row('a')]);
    prompt.now = 'working';
    shown.state = 'running';
    const answered = deliveries.answer('a', 'Then lint', false, undefined, 'from');
    await advance(2_000);
    await answered;
    closeDaemon();
    expect(undelivered).toEqual(['a A message: Then lint (the daemon shut down before its turn ended) from from']);
  });

  it('is not handed back once its harness has taken it up', async () => {
    const { deliveries, undelivered, closeDaemon } = await queuedAnswer();
    deliveries.promptSubmitted('a', 'and the tests');
    deliveries.ended('a', true);
    closeDaemon();
    expect(undelivered).toEqual([]);
  });

  it('is not handed back once its transcript shows it taken at a step of the turn, with no prompt of its own', async () => {
    const shutDown = await queuedAnswer();
    shutDown.transcript.push('and the tests');
    shutDown.deliveries.ended('a', true);
    shutDown.closeDaemon();
    expect(shutDown.undelivered).toEqual([]);

    const stopped = await queuedAnswer();
    stopped.transcript.push('and the tests');
    stopped.deliveries.ended('a');
    expect(stopped.undelivered).toEqual([]);
  });

  it('is handed back when only a prompt from before it was typed is the same', async () => {
    const each = setup([row('a')]);
    each.transcript.push('and the tests');
    each.prompt.now = 'working';
    each.shown.state = 'running';
    const answered = each.deliveries.answer('a', 'and the tests');
    await each.advance(2_000);
    await answered;
    each.deliveries.ended('a', true);
    each.closeDaemon();
    expect(each.undelivered).toEqual(['a A message: and the tests (the daemon shut down before its turn ended)']);
  });

  it('is handed back without the one of several its harness took up on its own', async () => {
    const { deliveries, advance, undelivered, closeDaemon } = await queuedAnswer('first');
    const second = deliveries.answer('a', 'second');
    await advance(2_000);
    await second;
    deliveries.promptSubmitted('a', 'first');
    deliveries.ended('a', true);
    closeDaemon();
    expect(undelivered).toEqual(['a A message: second (the daemon shut down before its turn ended)']);
  });

  it('is handed back after the user pressed Enter or Ctrl-U in its terminal: its harness still held it', async () => {
    for (const keys of ['more\r', '\x15']) {
      const { deliveries, undelivered, closeDaemon } = await queuedAnswer();
      deliveries.typed('a', keys);
      deliveries.ended('a', true);
      closeDaemon();
      expect(undelivered).toEqual(['a A message: and the tests (the daemon shut down before its turn ended)']);
    }
  });

  it('is handed back when the daemon shuts down after its turn ended, before a turn of its own was seen', async () => {
    const { deliveries, advance, undelivered, closeDaemon } = await queuedAnswer();
    deliveries.turnEnded('a', true);
    await advance(100);
    deliveries.ended('a', true);
    closeDaemon();
    expect(undelivered).toEqual(['a A message: and the tests (the daemon shut down before its turn ended)']);
  });

  it('is let go, never handed back, once it is left unsent at its prompt, or a turn after its own ends without it', async () => {
    const unsent = await queuedAnswer();
    unsent.deliveries.turnEnded('a', true);
    unsent.prompt.now = 'at-prompt';
    await unsent.advance(20_000);
    expect(unsent.deliveries.unsent('a')).toBe('A message');
    unsent.deliveries.ended('a', true);
    unsent.closeDaemon();
    expect(unsent.undelivered).toEqual([]);

    const unseen = await queuedAnswer();
    unseen.deliveries.turnEnded('a', true);
    unseen.deliveries.turnSeen('a');
    await unseen.advance(2_000);
    unseen.deliveries.turnEnded('a', true);
    unseen.deliveries.ended('a', true);
    unseen.closeDaemon();
    expect(unseen.undelivered).toEqual([]);
  });
});

describe('an unsent message', () => {
  /** Deliveries whose agent `a` holds a scheduled run that was never sent. */
  const unsentOn = async () => {
    const made = setup([row('from'), row('a')]);
    void made.deliveries.runScheduled('a', 'run');
    await made.advance(9_000);
    expect(made.deliveries.unsent('a')).toBe('A scheduled run');
    made.writes.length = 0;
    return made;
  };

  it("is sent on the user's Send, which keeps it unsent, so nothing is typed onto it, until its turn starts", async () => {
    const { deliveries, writes, advance } = await unsentOn();
    const sent = deliveries.send('a');
    await flush();
    expect(writes).toEqual([['a', '\r']]);
    // A hand-off arriving while Send waits finds the prompt still holding the run.
    expect(await deliveries.deliver('from', 'a', 'plan', 'the plan')).toEqual({
      started: false,
      reason: 'a message typed at its prompt was never sent',
      busy: true,
    });
    await expect(deliveries.send('a')).rejects.toThrow("a's unsent message is being sent");
    await advance(1_000);
    expect(writes).toEqual([['a', '\r'], ['a', '\r']]);
    deliveries.turnSeen('a');
    expect(await sent).toEqual({ started: true });
    expect(deliveries.unsent('a')).toBeUndefined();
    expect(writes.filter(([, data]) => data.includes('the plan'))).toEqual([]);
  });

  it('is taken as gone once Send starts no turn either: the prompt holds nothing to send', async () => {
    const { deliveries, writes, advance } = await unsentOn();
    const sent = deliveries.send('a');
    await advance(1_000 + 2_000 + 4_000);
    expect(await sent).toEqual({ started: false, why: 'no turn started on it after 3 presses of Enter' });
    expect(writes.map(([, data]) => data)).toEqual(['\r', '\r', '\r']);
    expect(deliveries.unsent('a')).toBeUndefined();
  });

  it("stays unsent when an orchestrator's Send starts no turn: it sees no prompt, and Enters can be lost", async () => {
    const { deliveries, writes, advance } = await unsentOn();
    const sent = deliveries.send('a', false);
    await advance(1_000 + 2_000 + 4_000);
    expect(await sent).toEqual({ started: false, why: 'no turn started on it after 3 presses of Enter' });
    expect(writes.map(([, data]) => data)).toEqual(['\r', '\r', '\r']);
    expect(deliveries.unsent('a')).toBe('A scheduled run');
  });

  it('types an answer that came while Send waited once its turn starts: Send settles first, in its own step', async () => {
    const { deliveries, writes, land } = await unsentOn();
    const sent = deliveries.send('a');
    await flush();
    const answered = deliveries.answer('a', 'and the tests');
    deliveries.turnSeen('a');
    await sent;
    expect(deliveries.unsent('a')).toBeUndefined();
    await land('a');
    await answered;
    expect(writes.map(([, data]) => data)).toEqual(['\r', 'and the tests', '\r']);
  });

  it('stays unsent when the user types at its prompt while Send waits: what is there now is theirs too', async () => {
    const { deliveries, advance, prompt } = await unsentOn();
    const sent = deliveries.send('a');
    await advance(500);
    prompt.now = 'typing';
    await advance(500);
    expect(await sent).toEqual({ started: false, why: 'you typed at its prompt meanwhile' });
    expect(deliveries.unsent('a')).toBe('A scheduled run');
  });

  it('is never sent from the board on a prompt the user is typing at, nor sent or cleared on one not at its prompt', async () => {
    const { deliveries, writes, prompt } = await unsentOn();
    prompt.now = 'typing';
    await expect(deliveries.send('a')).rejects.toThrow("you are typing in a's terminal");
    prompt.now = 'moved-on';
    await expect(deliveries.send('a')).rejects.toThrow('a is not at its prompt');
    expect(() => deliveries.clear('a')).toThrow('a is not at its prompt');
    expect(writes).toEqual([]);
  });

  it("is never sent or cleared for an orchestrator while the user is typing there: their words would go with it", async () => {
    const { deliveries, writes, prompt } = await unsentOn();
    prompt.now = 'typing';
    await expect(deliveries.send('a', false)).rejects.toThrow("the user is typing in a's terminal");
    expect(() => deliveries.clear('a', false)).toThrow("the user is typing in a's terminal");
    expect(writes).toEqual([]);
    expect(deliveries.unsent('a')).toBe('A scheduled run');
  });

  it('is cleared on Clear with what the user typed there too, so a draft they emptied with Backspace never blocks it', async () => {
    const { deliveries, writes, prompt } = await unsentOn();
    prompt.now = 'typing';
    expect(deliveries.clear('a')).toBe('\x15');
    expect(writes).toEqual([['a', '\x15']]);
    expect(deliveries.unsent('a')).toBeUndefined();
  });

  it('clears every line of a message of several lines on Clear, joining each to the one above', async () => {
    const { deliveries, writes, advance } = setup([row('a')]);
    void deliveries.answer('a', 'one\ntwo\nthree');
    await advance(9_000);
    expect(deliveries.unsent('a')).toBe('A message');
    deliveries.clear('a');
    expect(writes.at(-1)).toEqual(['a', '\x15\x7f\x15\x7f\x15']);
  });

  it("is cleared on the user's Clear, which clears the line at its prompt, so deliveries type at it again", async () => {
    const { deliveries, writes, land } = await unsentOn();
    expect(deliveries.clear('a')).toBe('\x15');
    expect(writes).toEqual([['a', '\x15']]);
    expect(deliveries.unsent('a')).toBeUndefined();
    expect(() => deliveries.clear('a')).toThrow('a has no unsent message at its prompt');
    const delivered = deliveries.deliver('from', 'a', 'plan', 'the plan');
    await land('a');
    expect(await delivered).toEqual({ started: true });
  });

  it("is forgotten once a hook of its turn says it was taken, even with its UserPromptSubmit lost", async () => {
    const { deliveries } = await unsentOn();
    // A short turn's Stop, its prompt hook lost on the way.
    deliveries.turnSeen('a');
    expect(deliveries.unsent('a')).toBeUndefined();
  });

  it('is forgotten once its prompt is submitted or cleared in its terminal, or its session ends', async () => {
    const typedOn = (await unsentOn()).deliveries;
    typedOn.typed('a', ' and the tests');
    expect(typedOn.unsent('a')).toBe('A scheduled run');
    typedOn.typed('a', '\x15');
    expect(typedOn.unsent('a')).toBeUndefined();
    const ended = (await unsentOn()).deliveries;
    ended.ended('a');
    expect(ended.unsent('a')).toBeUndefined();
  });
});

describe('messages waiting for a turn to end', () => {
  /** A message kept until the agent's turn ends, recording how it went: `typing`, then `started`, `not started` or `still waiting`. */
  const waiting = (text: string, heard: string[]) => ({
    text,
    typing: () => void heard.push(`${text}: typing`),
    settled: (started: boolean, _why?: string, kept?: boolean) =>
      void heard.push(`${text}: ${started ? 'started' : kept === true ? 'still waiting' : 'not started'}`),
  });

  it('types the oldest at a ready prompt, counting it until it is typed, and keeps the rest for the next turn to end', async () => {
    const { deliveries, writes, land } = setup([row('a')]);
    const heard: string[] = [];
    deliveries.queueAfterTurn('a', waiting('First', heard));
    deliveries.queueAfterTurn('a', waiting('Second', heard));
    deliveries.deliverAfterTurn('a');
    // Being typed, it is still counted: a send meanwhile goes behind it.
    expect(deliveries.waitingAfterTurn('a')).toBe(2);
    await land('a');
    expect(writes).toEqual([
      ['a', 'First'],
      ['a', '\r'],
    ]);
    expect(heard).toEqual(['First: typing', 'First: started']);
    expect(deliveries.waitingAfterTurn('a')).toBe(1);
  });

  it('keeps one first in line when the agent goes to work before it is typed', async () => {
    const { deliveries, writes, ready, advance } = setup([row('a')]);
    const heard: string[] = [];
    deliveries.queueAfterTurn('a', waiting('First', heard));
    // A crew flag is being typed at it first; by the time that is done, it is at work.
    void deliveries.tell('a', 'A crew flag');
    deliveries.deliverAfterTurn('a');
    ready.why = 'it is at work';
    await advance(10_000);
    expect(writes.filter(([, data]) => data === 'First')).toEqual([]);
    expect(heard).toEqual(['First: typing', 'First: still waiting']);
    expect(deliveries.waitingAfterTurn('a')).toBe(1);

    ready.why = undefined;
    deliveries.deliverAfterTurn('a');
    await advance(200);
    expect(writes.filter(([, data]) => data === 'First')).toHaveLength(1);
  });

  it('hands back the one being typed, with those behind it, when its session ends, settling each once', async () => {
    const a = row('a');
    const { deliveries, undelivered, land } = setup([a]);
    const heard: string[] = [];
    deliveries.queueAfterTurn('a', waiting('First', heard));
    deliveries.queueAfterTurn('a', waiting('Second', heard));
    deliveries.deliverAfterTurn('a');
    a.ended_at = '2026-10-22T10:00:01Z';
    deliveries.ended('a');
    await land('a');
    const reason = 'its session ended before its turn did';
    expect(undelivered).toEqual([`a A message: First (${reason})`, `a A message: Second (${reason})`]);
    expect(heard).toEqual(['First: typing', 'First: not started', 'Second: not started']);
    expect(deliveries.waitingAfterTurn('a')).toBe(0);
  });

  it('keeps every one in its store as the daemon shuts down, and the next daemon types them once the agent is ready', async () => {
    const store = memoryStore();
    const first = setup([row('a')], 'it is at work', store);
    const heard: string[] = [];
    first.deliveries.queueAfterTurn('a', { ...waiting('First', heard), from: 'lead' });
    first.deliveries.queueAfterTurn('a', waiting('Second', heard));
    expect(store.rows.map(({ sessionId, text, from }) => ({ sessionId, text, from }))).toEqual([
      { sessionId: 'a', text: 'First', from: 'lead' },
      { sessionId: 'a', text: 'Second', from: undefined },
    ]);
    first.deliveries.ended('a', true);
    first.deliveries.handBackQueued();
    first.closeDaemon();
    expect(first.undelivered).toEqual([]);
    expect(heard).toEqual(['First: still waiting', 'Second: still waiting']);
    expect(store.rows.map(({ text }) => text)).toEqual(['First', 'Second']);

    const again = setup([row('a')], undefined, store);
    expect(again.deliveries.waitingAfterTurn('a')).toBe(2);
    again.deliveries.deliverAfterTurn('a');
    await again.land('a');
    again.deliveries.deliverAfterTurn('a');
    await again.land('a');
    expect(again.writes).toEqual([
      ['a', 'First'],
      ['a', '\r'],
      ['a', 'Second'],
      ['a', '\r'],
    ]);
    expect(again.deliveries.waitingAfterTurn('a')).toBe(0);
    expect(store.all()).toEqual([]);
  });

  /** A daemon whose `text` was typed and its Enter pressed as it shut down, before the turn it started was seen. */
  const shutDownMidSend = async (text = 'First') => {
    const store = memoryStore();
    const first = setup([row('a')], undefined, store);
    const heard: string[] = [];
    first.deliveries.queueAfterTurn('a', { ...waiting(text, heard), from: 'lead' });
    first.deliveries.queueAfterTurn('a', waiting('Second', heard));
    first.deliveries.deliverAfterTurn('a');
    await flush();
    first.deliveries.outputSeen('a');
    await first.advance(150);
    expect(first.writes).toEqual([
      ['a', text],
      ['a', '\r'],
    ]);
    first.deliveries.ended('a', true);
    first.closeDaemon();
    await first.advance(10_000);
    expect(first.undelivered).toEqual([]);
    // Both stay in the outbox, the one typed marked so, and each is told it is kept.
    expect(heard.slice(0, 3)).toEqual([`${text}: typing`, `${text}: still waiting`, 'Second: still waiting']);
    expect(store.all().map(({ text, typed }) => ({ text, typed }))).toEqual([
      { text, typed: { path: '/transcript.jsonl', at: 0 } },
      { text: 'Second', typed: undefined },
    ]);
    return store;
  };

  it("delivers a plugin's skill typed without its plugin's name before a restart, without typing it again", async () => {
    const store = await shutDownMidSend('/check the page');
    const again = setup([row('a')], undefined, store);
    const content = '<command-message>kit:check</command-message>\n<command-name>/kit:check</command-name>\n<command-args>the page</command-args>';
    again.transcript.push(...promptsIn('claude', JSON.stringify({ type: 'user', message: { role: 'user', content } })));
    again.deliveries.deliverAfterTurn('a');
    await again.land('a');
    expect(again.writes).toEqual([
      ['a', 'Second'],
      ['a', '\r'],
    ]);
    expect(store.all()).toEqual([]);
  });

  it('delivers one typed as the daemon was killed mid-send without typing it again, once its transcript shows it taken up', async () => {
    const store = await shutDownMidSend();
    const again = setup([row('a')], undefined, store);
    again.transcript.push('First');
    expect(again.deliveries.waitingAfterTurn('a')).toBe(2);
    again.deliveries.deliverAfterTurn('a');
    await again.land('a');
    expect(again.writes).toEqual([
      ['a', 'Second'],
      ['a', '\r'],
    ]);
    expect(store.all()).toEqual([]);
    expect(again.takenBefore).toEqual(['a']);
  });

  it('types again, once, one typed as the daemon was killed mid-send that its transcript shows never taken up', async () => {
    const store = await shutDownMidSend();
    const again = setup([row('a')], undefined, store);
    again.transcript.push('Something else');
    again.deliveries.deliverAfterTurn('a');
    await again.land('a');
    again.deliveries.deliverAfterTurn('a');
    await again.land('a');
    expect(again.writes).toEqual([
      ['a', 'First'],
      ['a', '\r'],
      ['a', 'Second'],
      ['a', '\r'],
    ]);
    expect(store.all()).toEqual([]);
  });

  describe('one with an image, typed before a restart, where Claude wrote a placeholder for it', () => {
    const SHOT = '/data/Application\\ Support/pasted-images/a1.png';
    /** What is typed after the restart, with these prompts taken since (as Claude writes one it took mid-turn). */
    const typedAfter = async (text: string, ...prompts: string[]) => {
      const store = await shutDownMidSend(text);
      const again = setup([row('a')], undefined, store);
      for (const each of prompts) {
        const prompt = [{ type: 'text', text: each }, { type: 'image', source: {} }];
        again.transcript.push(...promptsIn('claude', JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command', prompt, commandMode: 'prompt' } })));
      }
      again.deliveries.deliverAfterTurn('a');
      await again.land('a');
      return again.writes[0]![1];
    };

    it('is delivered, not typed again, by its words with a placeholder where each image was', async () => {
      expect(await typedAfter(`Look at this ${SHOT}`, '[Image #1] before', 'Look at this [Image #3]')).toBe('Second');
      expect(await typedAfter(`${SHOT} is the header, ${SHOT} the footer`, '[Image #1]\n\nis the header,[Image #2]\nthe footer')).toBe('Second');
    });

    it('is typed again where that is not all the prompt says, or the images are elsewhere, fewer or another by name', async () => {
      const text = `Look at this ${SHOT}`;
      for (const prompt of ['Look at this [Image #1] please', '[Image #1] Look at this', 'Look at this', 'Look at this [Image #1] [Image #2]', 'Look at this /data/other.png'])
        expect(await typedAfter(text, prompt), prompt).toBe(text);
    });

    it('is typed again with no words of its own: any image would be it', async () => {
      expect(await typedAfter(SHOT, '[Image #1]')).toBe(SHOT);
    });

    it('is typed again, and so is another with the same words, when one copy could be either', async () => {
      const store = memoryStore();
      const mark = { path: '/transcript.jsonl', at: 0 };
      const other = SHOT.replace('a1', 'b2');
      const first = setup([row('a')], undefined, store);
      for (const path of [SHOT, other]) first.deliveries.queueAfterTurn('a', waiting(`Look at this ${path}`, []));
      first.closeDaemon();
      for (const { id } of store.all()) store.typed(id, mark);
      const again = setup([row('a')], undefined, store);
      again.transcript.push('Look at this [Image #1]');
      again.deliveries.deliverAfterTurn('a');
      await again.land('a');
      again.deliveries.deliverAfterTurn('a');
      await again.land('a');
      expect(again.writes.map(([, text]) => text)).toEqual([`Look at this ${SHOT}`, '\r', `Look at this ${other}`, '\r']);
    });
  });

  it('types again one typed before a restart whose transcript cannot be read: never lost', async () => {
    const store = await shutDownMidSend();
    const again = setup([row('a')], undefined, store);
    again.transcript.unreadable = true;
    again.deliveries.deliverAfterTurn('a');
    await again.land('a');
    expect(again.writes).toEqual([
      ['a', 'First'],
      ['a', '\r'],
    ]);
  });

  describe('a press of a review page’s button, kept for a busy agent', () => {
    /** Presses on a review page of agent `a`, sent through `deliveries` as a `send` is, the agent at work. */
    const pressesOn = (deliveries: ReturnType<typeof setup>['deliveries'], db = new DatabaseSync(':memory:')) => {
      db.exec(`CREATE TABLE IF NOT EXISTS agent_records (session_id TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, data TEXT NOT NULL,
        recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), deleted_at TEXT, PRIMARY KEY (session_id, kind, key))`);
      const reviews = createReviewPageStore(db);
      if (reviews.get('a', 'acme/shop#12') === undefined) reviews.put('a', 'acme/shop#12', reviewFor('/', { verdict: 'changes', tabs: [{ name: 'Findings', icon: 'bug', blocks: [{ kind: 'markdown', text: 'Looks fine.' }] }], buttons: [{ id: 'approve', label: 'Approve' }] }));
      const agent = { sessionId: 'a', name: 'Maya', endedAt: null, state: 'running', permissions: [], messagesWaiting: 0, ask: null, removeAsk: null, plan: null } as unknown as Agent;
      const presses = createReviewPresses({ reviews, send: pressSender({ ...deliveries, get: () => agent, sendTrail: () => () => {} }) });
      const press = () => presses.press({ sessionId: 'a', pr: 'acme/shop#12', buttonId: 'approve' });
      const states = () => reviews.get('a', 'acme/shop#12')!.presses.map((one) => one.state);
      return { db, presses, press, states };
    };

    it('stays queued, its button refused, when the agent goes to work again before it is typed', async () => {
      const { deliveries, ready, advance, land } = setup([row('a')]);
      const { press, states } = pressesOn(deliveries);
      await press();
      expect(states()).toEqual(['queued']);
      // A crew flag is being typed at it first; by the time that is done, it is at work.
      void deliveries.tell('a', 'A crew flag');
      deliveries.deliverAfterTurn('a');
      ready.why = 'it is at work';
      await advance(10_000);
      expect(states()).toEqual(['queued']);
      await expect(press()).rejects.toThrow('still queued');
      ready.why = undefined;
      deliveries.deliverAfterTurn('a');
      await land('a');
      expect(states()).toEqual(['sent']);
    });

    it('stays queued as the daemon shuts down, and the next daemon counts it from the agent’s next turn end', async () => {
      const store = memoryStore();
      const first = setup([row('a')], 'it is at work', store);
      const before = pressesOn(first.deliveries);
      await before.press();
      first.deliveries.ended('a', true);
      first.deliveries.handBackQueued();
      first.closeDaemon();
      expect(before.states()).toEqual(['queued']);
      expect(store.rows).toHaveLength(1);

      const again = setup([row('a')], undefined, store);
      const after = pressesOn(again.deliveries, before.db);
      after.presses.queuedAcrossRestart();
      expect(after.states()).toEqual(['queued']);
      await expect(after.press()).rejects.toThrow('still queued');
      // The turn it waited on ends: it is typed, and its own turn starts.
      after.presses.turnEnded('a');
      again.deliveries.deliverAfterTurn('a');
      await again.land('a');
      expect(after.states()).toEqual(['sent']);
      after.presses.turnEnded('a');
      expect(after.states()).toEqual(['no-answer']);
    });
  });

  it('keeps nothing in its store for an agent deleted meanwhile, nor one handed back', async () => {
    const store = memoryStore();
    const a = row('a');
    const { deliveries } = setup([a, row('b')], 'it is at work', store);
    deliveries.queueAfterTurn('a', waiting('First', []));
    deliveries.queueAfterTurn('b', waiting('Second', []));
    deliveries.forget('a');
    expect(store.rows.map(({ text }) => text)).toEqual(['Second']);
    expect(setup([row('b')], 'it is at work', store).deliveries.waitingAfterTurn('a')).toBe(0);
  });

  it("keeps what waits for an agent whose session ends, and types it in the agent's next session", async () => {
    const store = memoryStore();
    const a = row('a');
    const { deliveries, undelivered, writes, land, ready } = setup([a], 'it is at work', store);
    const heard: string[] = [];
    deliveries.queueAfterTurn('a', { ...waiting('From the lead', heard), from: 'lead' });
    a.ended_at = '2026-10-22T10:00:01Z';
    deliveries.ended('a');
    deliveries.deliverAfterTurn('a');
    expect(undelivered).toEqual([]);
    expect(heard).toEqual([]);
    expect(deliveries.waitingAfterTurn('a')).toBe(1);

    // Resumed, and its turn over.
    a.ended_at = null;
    ready.why = undefined;
    deliveries.deliverAfterTurn('a');
    await land('a');
    expect(writes).toEqual([
      ['a', 'From the lead'],
      ['a', '\r'],
    ]);
    expect(heard).toEqual(['From the lead: typing', 'From the lead: started']);
    expect(store.all()).toEqual([]);
  });

  it('keeps one whose session ends as it is typed, to be typed again in its next session', async () => {
    const store = memoryStore();
    const a = row('a');
    const { deliveries, writes, prompt, advance, land } = setup([a], undefined, store);
    deliveries.queueAfterTurn('a', waiting('First', []));
    deliveries.deliverAfterTurn('a');
    await flush();
    a.ended_at = '2026-10-22T10:00:01Z';
    deliveries.ended('a');
    prompt.now = 'at-prompt';
    deliveries.outputSeen('a');
    await advance(30_000);
    expect(store.all().map(({ text, typed }) => ({ text, typed }))).toEqual([{ text: 'First', typed: undefined }]);
    expect(deliveries.waitingAfterTurn('a')).toBe(1);

    a.ended_at = null;
    writes.length = 0;
    deliveries.deliverAfterTurn('a');
    await land('a');
    expect(writes).toEqual([
      ['a', 'First'],
      ['a', '\r'],
    ]);
  });

  it('tries a waiting message again with backoff, with no word from its agent, and types it once it is ready', async () => {
    const store = memoryStore();
    const { deliveries, writes, ready, advance, land } = setup([row('a')], 'it is at work', store);
    deliveries.queueAfterTurn('a', waiting('Lost hook', []));
    deliveries.deliverAfterTurn('a');
    // Its turn ends with no hook to say so.
    await advance(RETRY_FIRST_MS);
    expect(writes).toEqual([]);
    ready.why = undefined;
    await advance(RETRY_FIRST_MS * 2);
    await land('a');
    expect(writes).toEqual([
      ['a', 'Lost hook'],
      ['a', '\r'],
    ]);
  });

  it('answers a message sent again under its key as the first, though the agent is at the cap', () => {
    const store = memoryStore();
    const { deliveries } = setup([row('a')], 'it is at work', store);
    expect(deliveries.queueAfterTurn('a', { ...waiting('First', []), key: 'send-1' })).toEqual({});
    for (let index = 1; index < OUTBOX_CAP; index += 1) deliveries.queueAfterTurn('a', waiting(`Message ${index}`, []));
    expect(deliveries.queueAfterTurn('a', { ...waiting('First', []), key: 'send-1' })).toEqual({ duplicate: 'waiting' });
  });

  it('tries what it kept soon after the daemon starts, with no word from the agent', async () => {
    const store = memoryStore();
    store.add('a', { text: 'Kept over a restart' });
    const { writes, advance, land } = setup([row('a')], undefined, store);
    await advance(RETRY_FIRST_MS);
    await land('a');
    expect(writes).toEqual([
      ['a', 'Kept over a restart'],
      ['a', '\r'],
    ]);
  });

  it('refuses a message past the cap of those waiting for one agent, but never the board’s own notices', () => {
    const store = memoryStore();
    const { deliveries } = setup([row('a')], 'it is at work', store);
    for (let index = 0; index < OUTBOX_CAP; index += 1) deliveries.queueAfterTurn('a', waiting(`Message ${index}`, []));
    expect(() => deliveries.queueAfterTurn('a', waiting('One too many', []))).toThrow(`a has ${OUTBOX_CAP} messages waiting to be delivered already`);
    expect(() => deliveries.queueAfterTurn('a', { ...waiting('[agent-board] Your message to b was not delivered', []), about: 'b' })).not.toThrow();
    expect(deliveries.waitingAfterTurn('a')).toBe(OUTBOX_CAP + 1);
  });

  it('queues a message sent again under the same key once, whether the first still waits or was delivered', async () => {
    const store = memoryStore();
    const { deliveries, writes, land } = setup([row('a')], undefined, store);
    expect(deliveries.queueAfterTurn('a', { ...waiting('Once', []), key: 'send-1' })).toEqual({});
    expect(deliveries.queueAfterTurn('a', { ...waiting('Once', []), key: 'send-1' })).toEqual({ duplicate: 'waiting' });
    deliveries.deliverAfterTurn('a');
    await land('a');
    expect(deliveries.queueAfterTurn('a', { ...waiting('Once', []), key: 'send-1' })).toEqual({ duplicate: 'delivered' });
    deliveries.deliverAfterTurn('a');
    await land('a');
    expect(writes.filter(([, data]) => data === 'Once')).toHaveLength(1);
  });

  it('hands back a message with the agent that sent it, and drops a board notice that could not be typed', async () => {
    const a = row('a');
    const { deliveries, undelivered, land } = setup([a], 'it is at work');
    deliveries.queueAfterTurn('a', { ...waiting('From the lead', []), from: 'lead' });
    deliveries.queueAfterTurn('a', { ...waiting('[agent-board] Your message to b was not delivered', []), about: 'b' });
    a.ended_at = '2026-10-22T10:00:01Z';
    deliveries.ended('a');
    await land('a');
    expect(undelivered).toEqual(['a A message: From the lead (its session ended before its turn did) from lead']);
  });

  it('hands back, with the agent that sent it, a message that woke a paused agent and was never typed', async () => {
    const a = row('a');
    const { deliveries, wakes, shown, undelivered, land } = setup([a]);
    shown.state = 'hibernated';
    expect(await deliveries.answer('a', 'Morning report', false, undefined, 'lead')).toEqual({ queued: false, woken: true });
    expect(wakes.map(({ prompt }) => prompt)).toEqual(['Morning report']);
    // Its new session ends as it comes up: its first prompt is never typed.
    a.ended_at = '2026-10-22T10:00:01Z';
    deliveries.firstPrompt('a', 'Morning report', Promise.resolve(true));
    await land('a');
    expect(undelivered).toEqual(['a Its first prompt: Morning report (its session has ended) from lead']);
  });

  it('drops the board notices about one agent, counting the messages they told of, but not one being typed, nor messages', async () => {
    const store = memoryStore();
    const { deliveries, writes } = setup([row('lead')], 'it is at work', store);
    const notice = (about: string) => ({ ...waiting(`[agent-board] Your message to ${about} was not delivered`, []), about });
    deliveries.queueAfterTurn('lead', notice('b'));
    deliveries.queueAfterTurn('lead', waiting('A message about b', []));
    deliveries.queueAfterTurn('lead', notice('c'));
    deliveries.queueAfterTurn('lead', { ...notice('b'), lost: 2 });
    expect(store.rows.at(-1)).toMatchObject({ about: 'b', lost: 2 });
    // One notice, then one that told of two more: three lost.
    expect(deliveries.dropNotices('lead', 'b')).toBe(3);
    expect(store.rows.map(({ text }) => text)).toEqual(['A message about b', '[agent-board] Your message to c was not delivered']);
    expect(deliveries.waitingAfterTurn('lead')).toBe(2);

    const typing = setup([row('lead')], undefined, memoryStore());
    typing.deliveries.queueAfterTurn('lead', notice('b'));
    typing.deliveries.deliverAfterTurn('lead');
    expect(typing.deliveries.dropNotices('lead', 'b')).toBe(0);
    await typing.land('lead');
    expect(typing.writes.map(([, data]) => data)).toContain('[agent-board] Your message to b was not delivered');
    expect(writes).toEqual([]);
  });

  it('hands back one that could not be typed, saying so plainly, and goes on to the next', async () => {
    const { deliveries, undelivered, failing, land, writes } = setup([row('a')]);
    const heard: string[] = [];
    deliveries.queueAfterTurn('a', waiting('First', heard));
    deliveries.queueAfterTurn('a', waiting('Second', heard));
    failing.write = new Error('write EIO');
    deliveries.deliverAfterTurn('a');
    await land('a');
    expect(undelivered).toEqual(['a A message: First (it could not be typed)']);
    expect(heard).toEqual(['First: typing', 'First: not started']);
    expect(deliveries.waitingAfterTurn('a')).toBe(1);

    failing.write = undefined;
    deliveries.deliverAfterTurn('a');
    await land('a');
    expect(writes).toEqual([
      ['a', 'Second'],
      ['a', '\r'],
    ]);
  });
});

describe('continuing on credits', () => {
  const ESC = '\x1b';
  const menu = (order: 'stop-first' | 'credits-first') => drawRateLimitMenu(rateLimitMenuRows(order)).map((line) => line.replace(/[\u2500-\u257f]/g, ' ').trim());

  /** A rate-limited agent `a` whose screen reads as each of `screens` in turn, the last one for good. */
  function limited(...screens: string[][]) {
    const set = setup([row('a')]);
    set.prompt.now = 'moved-on';
    set.shown.state = 'rate-limited';
    const screen = () => Promise.resolve(screens.length > 1 ? screens.shift()! : screens[0]!);
    return { ...set, screen, data: () => set.writes.map(([, data]) => data) };
  }

  it("closes Claude's menu with Escape, picking no row, types continue at the prompt and confirms its turn started", async () => {
    const { deliveries, data, screen, advance } = limited(menu('credits-first'), ['API Error: 429', '>']);
    const continued = deliveries.continueOnCredits('a', screen);
    await advance(2_000);
    await advance(2_000);
    deliveries.turnSeen('a');
    await continued;
    expect(data()).toEqual([ESC, 'continue', '\r']);
  });

  it('presses Enter on the continue Claude put at its prompt itself, typing nothing', async () => {
    const { deliveries, data, screen, advance } = limited(["You've hit your limit · resets 3pm", '> continue']);
    const continued = deliveries.continueOnCredits('a', screen);
    await advance(10);
    deliveries.turnSeen('a');
    await continued;
    expect(data()).toEqual(['\r']);
  });

  it('presses Escape again while the menu stays up, as it takes no keys just after it opens', async () => {
    // Still up after the first Escape, and as the second is due.
    const { deliveries, data, screen, advance } = limited(menu('stop-first'), menu('stop-first'), menu('stop-first'), ['> continue']);
    const continued = deliveries.continueOnCredits('a', screen);
    await advance(2_000);
    await advance(1_000);
    await advance(2_000);
    deliveries.turnSeen('a');
    await continued;
    expect(data()).toEqual([ESC, ESC, '\r']);
  });

  it('gives up, saying so, on a menu that never closes, never pressing Enter on it', async () => {
    const { deliveries, data, screen, advance } = limited(menu('stop-first'));
    const refused = expect(deliveries.continueOnCredits('a', screen)).rejects.toMatchObject({ message: "a's rate-limit menu did not close: answer it in its terminal" });
    await advance(10_000);
    await refused;
    expect(data()).toEqual([ESC, ESC, ESC]);
  });

  it('presses Escape no more once a turn started meanwhile, which Escape would interrupt', async () => {
    const { deliveries, data, screen, advance, shown } = limited(menu('stop-first'));
    const refused = expect(deliveries.continueOnCredits('a', screen)).rejects.toMatchObject({ message: 'a is not rate-limited: only a turn its usage limit stopped continues on credits' });
    await advance(2_100);
    // The user carried on in its terminal before the next Escape.
    shown.state = 'thinking';
    await advance(10_000);
    await refused;
    expect(data()).toEqual([ESC]);
  });

  it('presses Escape no more once the menu closed meanwhile, and goes on at the prompt', async () => {
    const { deliveries, data, screen, advance } = limited(menu('stop-first'), menu('stop-first'), ['> continue']);
    const continued = deliveries.continueOnCredits('a', screen);
    await advance(2_000);
    await advance(1_000);
    deliveries.turnSeen('a');
    await continued;
    expect(data()).toEqual([ESC, '\r']);
  });

  it('never takes a menu whose title is off screen for a prompt, so Enter never lands on its usage-credits row', async () => {
    // A short terminal: the box's top and its title scrolled off; the pointer's row looks like a prompt.
    const cutOff = menu('credits-first').filter((line) => !line.includes('What do you want to do?'));
    const { deliveries, data, screen, advance } = limited(cutOff);
    const refused = expect(deliveries.continueOnCredits('a', screen)).rejects.toMatchObject({ message: "a's rate-limit menu did not close: answer it in its terminal" });
    await advance(10_000);
    await refused;
    expect(data()).not.toContain('\r');
    expect(data()).not.toContain('continue');
  });

  it('types nothing at a screen showing neither its menu nor its prompt, and says what it shows', async () => {
    const { deliveries, data, screen } = limited(['Opening your options…']);
    await expect(deliveries.continueOnCredits('a', screen)).rejects.toMatchObject({
      message: 'a shows neither its rate-limit menu nor its prompt (Opening your options…): answer it in its terminal',
    });
    expect(data()).toEqual([]);
  });

  it('types nothing onto other text at its prompt, which continue would run on from', async () => {
    const { deliveries, data, screen } = limited(['> and the tests']);
    await expect(deliveries.continueOnCredits('a', screen)).rejects.toMatchObject({ message: "a's prompt holds other text (and the tests): answer it in its terminal" });
    expect(data()).toEqual([]);
  });

  it('presses Enter again while no turn starts, then says none did', async () => {
    const { deliveries, data, screen, advance } = limited(['> continue']);
    const refused = expect(deliveries.continueOnCredits('a', screen)).rejects.toMatchObject({ message: "no turn started at a's prompt on continue: see its terminal" });
    await advance(7_000);
    await refused;
    expect(data()).toEqual(['\r', '\r', '\r']);
  });

  it('refuses a second ask queued behind the first once its turn has started, typing nothing more', async () => {
    const { deliveries, data, screen, advance, shown } = limited(['> continue'], ['>']);
    const first = deliveries.continueOnCredits('a', screen);
    const second = deliveries.continueOnCredits('a', screen);
    const refused = expect(second).rejects.toMatchObject({ message: 'a is not rate-limited: only a turn its usage limit stopped continues on credits' });
    await advance(10);
    shown.state = 'thinking';
    deliveries.turnSeen('a');
    await first;
    await refused;
    await advance(5_000);
    expect(data()).toEqual(['\r']);
  });

  it('is refused to an agent its usage limit did not stop, or the user is typing at', async () => {
    const { deliveries, screen, shown, prompt, data } = limited(['> continue']);
    prompt.now = 'typing';
    await expect(deliveries.continueOnCredits('a', screen)).rejects.toMatchObject({ message: "you are typing in a's terminal" });
    shown.state = 'idle';
    await expect(deliveries.continueOnCredits('a', screen)).rejects.toMatchObject({ message: 'a is not rate-limited: only a turn its usage limit stopped continues on credits' });
    expect(data()).toEqual([]);
  });
});

describe("answering a prompt on an agent's screen", () => {
  /** Asks for the key `screen.key` names, null until the prompt is drawn, while `screen.asked`. */
  const answering = () => {
    const run = setup([row('a')]);
    const screen: { key: string | null; asked: boolean } = { key: null, asked: true };
    const answered = run.deliveries.answerOnScreen('a', () => true, async () => screen.key, () => screen.asked);
    return { ...run, screen, answered };
  };

  it('types its key once the prompt is drawn, and nothing before', async () => {
    const { writes, screen, answered, advance } = answering();
    await advance(1_000);
    expect(writes).toEqual([]);
    screen.key = 'a';
    await advance(100);
    expect(await answered).toBe('typed');
    expect(writes).toEqual([['a', 'a']]);
  });

  it('types nothing at a prompt never drawn, nor at one drawn after it gave up', async () => {
    const { writes, screen, answered, advance } = answering();
    await advance(10_000);
    expect(await answered).toBe('unseen');
    screen.key = 'a';
    await advance(1_000);
    expect(writes).toEqual([]);
  });

  it('types nothing once the prompt is no longer asked, or the daemon closes, though the screen still shows it', async () => {
    const over = answering();
    await over.advance(200);
    Object.assign(over.screen, { key: 'a', asked: false });
    await over.advance(100);
    expect(await over.answered).toBe('gone');
    expect(over.writes).toEqual([]);

    let shown: (key: string) => void = () => {};
    const { deliveries, writes, closeDaemon } = setup([row('a')]);
    const answered = deliveries.answerOnScreen('a', () => true, () => new Promise((resolve) => (shown = resolve)), () => true);
    await flush();
    closeDaemon();
    shown('a');
    expect(await answered).toBe('gone');
    expect(writes).toEqual([]);
  });

  it('types nothing where the user pressed a key lately, or any since, Enter too', async () => {
    const lately = setup([row('a')]);
    lately.deliveries.typed('a', '\x1b[B');
    expect(await lately.deliveries.answerOnScreen('a', () => true, async () => 'a', () => true)).toBe('taken');
    expect(lately.writes).toEqual([]);

    const since = answering();
    since.deliveries.typed('a', '\r');
    since.screen.key = 'a';
    await since.advance(100);
    expect(await since.answered).toBe('taken');
    expect(since.writes).toEqual([]);
  });
});

describe('the user typing in an agent terminal', () => {
  it('holds a crew flag while the user pressed a key in the last few seconds, and types it once they stop', async () => {
    const { deliveries, writes, advance, land } = setup([row('a')]);
    deliveries.typed('a', 'h');
    expect(await deliveries.tell('a', 'A crew flag')).toEqual({ started: false, reason: 'you were typing in its terminal', busy: true });
    await advance(USER_IDLE_MS - 1);
    expect((await deliveries.tell('a', 'A crew flag')).started).toBe(false);
    await advance(1);
    const told = deliveries.tell('a', 'A crew flag');
    await land('a');
    expect(await told).toEqual({ started: true });
    expect(writes).toEqual([
      ['a', 'A crew flag'],
      ['a', '\r'],
    ]);
  });

  it('counts only keys: a focus or mouse report from the terminal is no typing', async () => {
    const { deliveries } = setup([row('a')]);
    deliveries.typed('a', '\x1b[I');
    deliveries.typed('a', '\x1b[<0;10;5M');
    expect(deliveries.userTyping('a')).toBe(false);
    deliveries.typed('a', '\x7f');
    expect(deliveries.userTyping('a')).toBe(true);
  });

  it('waits for nothing after Enter, which sent what the user typed, yet tells clients once they are idle', async () => {
    const { deliveries, announced, advance } = setup([row('a')]);
    deliveries.queueAfterTurn('a', { text: 'Waiting', typing: () => {}, settled: () => {} });
    deliveries.typed('a', 'Say hi');
    deliveries.typed('a', '\r');
    expect(deliveries.userTyping('a')).toBe(false);
    const before = announced.length;
    await advance(USER_IDLE_MS);
    expect(announced.slice(before)).toEqual([{ sessionId: 'a', handingOff: false }]);
  });

  it('says the user is typing while their draft is at the prompt, however long ago they typed it', async () => {
    const { deliveries, prompt, advance } = setup([row('a')]);
    expect(deliveries.userTyping('a')).toBe(false);
    deliveries.typed('a', 'half a');
    await advance(USER_IDLE_MS);
    expect(deliveries.userTyping('a')).toBe(false);
    prompt.now = 'typing';
    expect(deliveries.userTyping('a')).toBe(true);
  });

  it('keeps a waiting message until the user stops typing, then tells clients the agent changed, so it is typed', async () => {
    const { deliveries, writes, announced, advance, land } = setup([row('a')]);
    const heard: string[] = [];
    deliveries.queueAfterTurn('a', { text: 'Waiting', typing: () => void heard.push('typing'), settled: (started) => void heard.push(`${started}`) });
    deliveries.typed('a', 'x');
    deliveries.deliverAfterTurn('a');
    await advance(USER_IDLE_MS - 1);
    expect(writes).toEqual([]);
    const before = announced.length;

    await advance(1);
    expect(announced.slice(before)).toEqual([{ sessionId: 'a', handingOff: false }]);
    deliveries.deliverAfterTurn('a');
    await land('a');
    expect(writes).toEqual([
      ['a', 'Waiting'],
      ['a', '\r'],
    ]);
    expect(heard).toEqual(['typing', 'true']);
  });

  it('counts the user at the prompt while a line they sent mid-turn waits to be taken up, keys or none', () => {
    const queued = { now: true };
    const { deliveries } = setup([row('a')], undefined, undefined, undefined, () => queued.now);
    expect(deliveries.userTyping('a')).toBe(true);
    queued.now = false;
    expect(deliveries.userTyping('a')).toBe(false);
  });

  it('holds what others send at a draft only as long as it is held, then tells clients again, so what waits is typed', async () => {
    const holdMs = 60_000;
    const draft: { until: number | undefined } = { until: undefined };
    const { deliveries, writes, announced, ready, advance, land, clock } = setup([row('a')], undefined, undefined, () =>
      draft.until === undefined ? undefined : Math.max(0, draft.until - clock.now()),
    );
    deliveries.typed('a', 'half a');
    draft.until = clock.now() + holdMs;
    const before = announced.length;
    await advance(USER_IDLE_MS);
    expect(announced.slice(before)).toHaveLength(1);
    expect(deliveries.userTyping('a')).toBe(true);
    clock.advance(holdMs - USER_IDLE_MS - 1);
    await flush();
    expect(deliveries.userTyping('a')).toBe(true);
    expect(announced.slice(before)).toHaveLength(1);
    await advance(1);
    expect(deliveries.userTyping('a')).toBe(false);
    expect(announced.slice(before)).toEqual([
      { sessionId: 'a', handingOff: false },
      { sessionId: 'a', handingOff: false },
    ]);
    // The draft is still there for a run, but a message waiting goes.
    ready.lapsedDraft = 'you were typing in its terminal';
    expect(deliveries.runScheduled('a', 'Sweep')).toEqual({ started: false, reason: 'you were typing in its terminal' });
    deliveries.queueAfterTurn('a', { text: 'Waiting', typing: () => {}, settled: () => {} });
    deliveries.deliverAfterTurn('a');
    await land('a');
    expect(writes).toEqual([
      ['a', 'Waiting'],
      ['a', '\r'],
    ]);
  });

  it("types no agent's message while the user is typing there, saying so; the user's own goes", async () => {
    const { deliveries, writes, land } = setup([row('a')]);
    deliveries.typed('a', 'x');
    expect(await deliveries.answer('a', 'From the lead', false, undefined, 'lead')).toEqual({ userTyping: true });
    expect(writes).toEqual([]);

    const mine = deliveries.answer('a', 'Mine');
    await land('a');
    expect(await mine).toEqual({ queued: false });
    expect(writes).toEqual([
      ['a', 'Mine'],
      ['a', '\r'],
    ]);
  });

  it("tells clients once the user is idle, nothing waiting, so a crew's flag held meanwhile is typed then", async () => {
    const { deliveries, writes, announced, advance, land, clock } = setup([row('a')]);
    const lead = { sessionId: 'a', name: 'lead', state: 'idle', endedAt: null, spawnedBy: null, huddle: null, flag: null } as unknown as Agent;
    const crew = {
      sessionId: 'c',
      name: 'crew',
      state: 'idle',
      endedAt: null,
      spawnedBy: 'a',
      huddle: null,
      flag: { id: 1, reason: 'Blocked on the schema', at: '2026-10-22T10:00:00.000Z', via: null, to: 'orchestrator' },
    } as unknown as Agent;
    const flags = createCrewFlags({
      agent: (sessionId) => (sessionId === 'a' ? lead : crew),
      crewOf: (sessionId) => (sessionId === 'a' ? [crew] : []),
      tell: deliveries.tell,
      clock,
      log: () => {},
    });
    // A key that leaves nothing typed: no draft, only the last few seconds hold the flag.
    deliveries.typed('a', '\x15');
    flags.observe(crew);
    await advance(CREW_FLAG_GATHER_MS + 10);
    expect(writes).toEqual([]);
    const before = announced.length;
    await advance(USER_IDLE_MS);
    // The daemon hands each announced change to the crew's flags, as it does every agent.updated.
    for (const { sessionId } of announced.slice(before)) if (sessionId === 'a') flags.observe(lead);
    await land('a');
    expect(writes[0]?.[1]).toContain('Blocked on the schema');
    flags.close();
  });

  it('holds a scheduled run while the user pressed a key there lately, and types it once they stop', async () => {
    const { deliveries, writes, advance, land } = setup([row('a')]);
    const notTyped: string[] = [];
    deliveries.typed('a', '\x1b[A\x15');
    expect(deliveries.runScheduled('a', 'Sweep', (reason) => notTyped.push(reason))).toEqual({ started: true });
    // One run waits at a time: a second fire meanwhile is skipped, saying why.
    expect(deliveries.runScheduled('a', 'Again')).toEqual({ started: false, reason: 'a run waits for the user to stop typing' });
    await advance(USER_IDLE_MS - 1);
    expect(writes).toEqual([]);
    await advance(1);
    await land('a');
    expect(writes).toEqual([
      ['a', 'Sweep'],
      ['a', '\r'],
    ]);
    expect(notTyped).toEqual([]);
  });

  it('holds a fresh run while the user pressed a key there lately, and starts it fresh once they stop', async () => {
    const { deliveries, writes, freshStarts, advance } = setup([row('a')]);
    const notTyped: string[] = [];
    deliveries.typed('a', '\x1b[A\x15');
    expect(deliveries.runScheduled('a', 'Sweep', (reason) => notTyped.push(reason), 'A scheduled run', true)).toEqual({ started: true });
    expect(deliveries.runScheduled('a', 'Again', undefined, 'A scheduled run', true)).toEqual({ started: false, reason: 'a run waits for the user to stop typing' });
    await advance(USER_IDLE_MS - 1);
    expect(freshStarts).toEqual([]);
    await advance(1);
    expect(freshStarts).toEqual([{ sessionId: 'a', prompt: 'Sweep', why: 'for its scheduled run' }]);
    expect(writes).toEqual([]);
    expect(notTyped).toEqual([]);
  });

  it("keeps a fresh run refused for the user's shell as not delivered, for them to resend", async () => {
    const a = { ...row('a'), ended_at: '2026-10-22T09:00:00Z', hibernated_at: '2026-10-22T09:00:00Z' };
    const { deliveries, fresh, undelivered, freshStarts } = setup([a]);
    fresh.answer = async () => ({ started: false, reason: 'its shell is running something', askUser: true });
    const notTyped: string[] = [];
    expect(deliveries.runScheduled('a', 'Sweep', (reason) => notTyped.push(reason), 'A scheduled run', true)).toEqual({ started: true });
    await flush();
    expect(freshStarts).toHaveLength(1);
    expect(notTyped).toEqual(['its shell is running something']);
    expect(undelivered).toEqual([expect.stringContaining('Sweep (its shell is running something)')]);
  });

  it('neither wakes nor types at an agent being started fresh, on any path: its sender keeps the message', async () => {
    const ended = { ...row('a'), ended_at: '2026-10-22T09:00:00Z' };
    for (const each of [row('a'), ended]) {
      const { deliveries, fresh, writes, wakes, freshStarts } = setup([each]);
      fresh.starting = true;
      expect(deliveries.runScheduled('a', 'Sweep')).toEqual({ started: false, reason: 'it is being started fresh' });
      expect(deliveries.runScheduled('a', 'Sweep', undefined, 'A scheduled run', true)).toEqual({ started: false, reason: 'it is being started fresh' });
      expect(await deliveries.tell('a', 'A crew flag')).toMatchObject({ started: false, reason: 'it is being started fresh' });
      expect(await deliveries.deliver('lead', 'a', 'Lead', 'The hand-off')).toMatchObject({ started: false, reason: 'it is being started fresh' });
      await expect(deliveries.answer('a', 'Hello')).rejects.toThrow('a is being started fresh');
      await flush();
      expect({ writes, wakes, freshStarts }).toEqual({ writes: [], wakes: [], freshStarts: [] });
    }
  });

  it('types nothing already waiting at an agent once it is being started fresh', async () => {
    const { deliveries, writes, fresh, advance } = setup([row('a')]);
    const notTyped: string[] = [];
    deliveries.typed('a', '\x15');
    expect(deliveries.runScheduled('a', 'Sweep', (reason) => notTyped.push(reason))).toEqual({ started: true });
    fresh.starting = true;
    await advance(USER_IDLE_MS);
    expect(writes).toEqual([]);
    expect(notTyped).toEqual(['it is being started fresh']);
  });

  it('gives up on a held run when the user presses Enter first, as a turn of theirs may start, or its session ends', async () => {
    const a = row('a');
    const { deliveries, writes, advance } = setup([a]);
    const notTyped: string[] = [];
    deliveries.typed('a', '\x15');
    deliveries.runScheduled('a', 'Sweep', (reason) => notTyped.push(`Sweep: ${reason}`));
    deliveries.typed('a', 'go\r');
    expect(notTyped).toEqual(['Sweep: the user sent a message of their own there first']);

    deliveries.typed('a', '\x15');
    deliveries.runScheduled('a', 'Lint', (reason) => notTyped.push(`Lint: ${reason}`));
    a.ended_at = '2026-10-22T10:00:01Z';
    deliveries.ended('a');
    await advance(USER_IDLE_MS);
    expect(writes).toEqual([]);
    expect(notTyped).toEqual(['Sweep: the user sent a message of their own there first', 'Lint: its session has ended']);
  });

  it("keeps another agent's message queued until the session was up when the user is typing there by then", async () => {
    const { deliveries, writes, advance, land } = setup([row('a')]);
    const { promise: up, resolve: comeUp } = Promise.withResolvers<boolean>();
    deliveries.firstPrompt('a', undefined, up);
    expect(await deliveries.answer('a', 'From the lead', false, undefined, 'lead')).toEqual({ queued: true });
    deliveries.typed('a', 'x');
    comeUp(true);
    await advance(10);
    expect(writes).toEqual([]);
    expect(deliveries.waitingAfterTurn('a')).toBe(1);

    deliveries.typed('a', '\x15');
    await advance(USER_IDLE_MS);
    deliveries.deliverAfterTurn('a');
    await land('a');
    expect(writes).toEqual([
      ['a', 'From the lead'],
      ['a', '\r'],
    ]);
  });

  it('forgets the keys of an agent whose session ended', async () => {
    const a = row('a');
    const { deliveries } = setup([a]);
    deliveries.typed('a', 'x');
    a.ended_at = '2026-10-22T10:00:01Z';
    deliveries.ended('a');
    expect(deliveries.userTyping('a')).toBe(false);
  });
});

describe('the outbox carrying every message', () => {
  const PAUSED = { ended_at: '2026-10-22T09:00:00Z', harness_session_id: 'conv', hibernated_at: '2026-10-22T09:00:00Z' };

  it('keeps a message that wakes a paused agent until its first prompt is typed and taken up', async () => {
    const store = memoryStore();
    const a = row('a', PAUSED);
    const { deliveries, wakes, writes, land, shown } = setup([a], undefined, store);
    shown.state = 'hibernated';
    expect(await deliveries.answer('a', 'Wake up', false, undefined, 'lead', 'wake-1')).toEqual({ queued: false, woken: true });
    expect(wakes.map(({ prompt }) => prompt)).toEqual(['Wake up']);
    expect(store.all()).toMatchObject([{ key: 'wake-1', text: 'Wake up', from: 'lead', wakes: true }]);
    expect(deliveries.waitingAfterTurn('a')).toBe(1);

    // Its session comes up, and its first prompt is the message.
    Object.assign(a, { ended_at: null, hibernated_at: null });
    deliveries.firstPrompt('a', 'Wake up', Promise.resolve(true));
    await land('a');
    expect(writes.map(([, data]) => submittedText(data))).toEqual(['Wake up', '\r']);
    expect(store.all()).toEqual([]);
    expect(deliveries.waitingAfterTurn('a')).toBe(0);
    shown.state = 'hibernated';
    // Sent again under its key: it stands, and wakes nothing.
    a.ended_at = PAUSED.ended_at;
    expect(await deliveries.answer('a', 'Wake up', false, undefined, 'lead', 'wake-1')).toEqual({ queued: false, duplicate: 'delivered' });
  });

  it('keeps a message whose agent, woken with it, ends before its turn starts, for its next session, waking it no more', async () => {
    const store = memoryStore();
    const a = row('a', PAUSED);
    const { deliveries, wakes, writes, land, shown, prompt, advance } = setup([a], undefined, store);
    shown.state = 'hibernated';
    await deliveries.answer('a', 'Wake up', false, undefined, undefined, 'wake-1');
    Object.assign(a, { ended_at: null, hibernated_at: null });
    shown.state = 'idle';
    deliveries.firstPrompt('a', 'Wake up', Promise.resolve(true));
    await flush();
    expect(writes.map(([, data]) => submittedText(data))).toEqual(['Wake up']);
    a.ended_at = '2026-10-22T10:00:01Z';
    deliveries.ended('a');
    prompt.now = 'at-prompt';
    deliveries.outputSeen('a');
    await advance(120_000);
    expect(store.all().map(({ key, typed }) => ({ key, typed }))).toEqual([{ key: 'wake-1', typed: undefined }]);
    expect(deliveries.waitingWhy('a')).toBe('it waits for its next session');
    expect(wakes).toHaveLength(1);

    a.ended_at = null;
    shown.state = 'idle';
    writes.length = 0;
    deliveries.deliverAfterTurn('a');
    await land('a');
    expect(writes.map(([, data]) => submittedText(data))).toEqual(['Wake up', '\r']);
    expect(store.all()).toEqual([]);
  });

  describe('one wake for one message, each change of the agent trying what waits for it', () => {
    /** A paused agent whose wake, once it starts, has started it: another is refused. */
    const paused = (kept: { text: string }[] = []) => {
      const store = memoryStore();
      for (const { text } of kept) store.add('a', { text, wakes: true });
      const a = row('a', PAUSED);
      const run = setup([a], undefined, store);
      run.daemon.triesOnChange = true;
      run.shown.state = 'hibernated';
      const started = (): RunStart => {
        if (a.ended_at === null) return { started: false, reason: 'it was started meanwhile', busy: true };
        Object.assign(a, { ended_at: null, hibernated_at: null });
        run.shown.state = 'idle';
        run.deliveries.firstPrompt('a', run.wakes.at(-1)!.prompt, Promise.resolve(true));
        return { started: true };
      };
      run.waking.answer = started;
      const trail: string[] = [];
      const typed = () => run.writes.map(([, data]) => submittedText(data));
      return { ...run, a, store, started, trail, typed, typing: () => trail.filter((line) => line.startsWith('typing at')).length };
    };

    it('wakes it, and types the message, once', async () => {
      const { deliveries, wakes, land, advance, store, logged, trail, typed, typing } = paused();
      expect(await deliveries.answer('a', 'Wake up', false, (line) => void trail.push(line))).toEqual({ queued: false, woken: true });
      await land('a');
      await advance(RETRY_FIRST_MS * 2);
      expect(wakes.map(({ prompt }) => prompt)).toEqual(['Wake up']);
      expect(typed()).toEqual(['Wake up', '\r']);
      expect(typing()).toBe(1);
      expect(logged.filter((line) => line.includes('could not wake'))).toEqual([]);
      expect(store.all()).toEqual([]);
    });

    it('wakes it once more after a wake refused for now, and types the message once', async () => {
      const { deliveries, wakes, waking, started, land, advance, store, logged, trail, typed, typing } = paused();
      waking.answer = () => ({ started: false, reason: 'its shell is running something', askUser: true });
      expect(await deliveries.answer('a', 'Wake up', false, (line) => void trail.push(line))).toEqual({ queued: true });
      await flush();
      expect(wakes).toHaveLength(1);
      waking.answer = started;
      await advance(RETRY_FIRST_MS);
      await land('a');
      await advance(RETRY_FIRST_MS * 2);
      expect(wakes).toHaveLength(2);
      expect(typed()).toEqual(['Wake up', '\r']);
      expect(typing()).toBe(1);
      expect(logged.filter((line) => line.includes('could not wake'))).toHaveLength(1);
      expect(store.all()).toEqual([]);
    });

    it('wakes it once each time a kept message is tried and refused for now again', async () => {
      const { deliveries, wakes, waking, advance } = paused();
      let tries = 0;
      waking.answer = () => ({ started: false, reason: `its shell is running something (${(tries += 1)})`, askUser: true });
      expect(await deliveries.answer('a', 'Wake up')).toEqual({ queued: true });
      await advance(RETRY_FIRST_MS);
      expect(wakes).toHaveLength(2);
    });

    it('says the message waits as it is being woken, not why an earlier wake was refused', async () => {
      const { deliveries, waking, a } = paused();
      waking.answer = () => ({ started: false, reason: 'its shell is running something', askUser: true });
      expect(await deliveries.answer('a', 'First')).toEqual({ queued: true });
      expect(deliveries.waitingWhy('a')).toBe("it can't be woken: its shell is running something");
      waking.answer = () => {
        // Started, its session not up yet.
        Object.assign(a, { ended_at: null, hibernated_at: null });
        deliveries.firstPrompt('a', 'First', new Promise<boolean>(() => {}));
        return { started: true };
      };
      expect(await deliveries.answer('a', 'Second')).toEqual({ queued: true });
      await flush();
      expect(deliveries.waitingWhy('a')).toBe('it is being woken for it');
    });

    it('wakes it once for a message sent while a wake refused for good was under way, itself refused for now', async () => {
      const { deliveries, wakes, waking, advance } = paused();
      const { promise: looked, resolve: look } = Promise.withResolvers<void>();
      waking.answer = () =>
        wakes.length > 1 ? { started: false, reason: 'its shell is running something', askUser: true } : looked.then(() => ({ started: false, reason: 'its worktree is gone' }));
      const first = deliveries.answer('a', 'First');
      expect(await deliveries.answer('a', 'Second')).toEqual({ queued: true });
      look();
      await expect(first).rejects.toThrow("a can't be woken: its worktree is gone");
      // Tried in its time, once, and once more after twice as long.
      await advance(RETRY_FIRST_MS);
      expect(wakes.map(({ prompt }) => prompt)).toEqual(['First', 'Second']);
      await advance(RETRY_FIRST_MS * 2);
      expect(wakes.map(({ prompt }) => prompt)).toEqual(['First', 'Second', 'Second']);
    });

    it('tries a new message at once, not when the last refused wake is due to be tried again', async () => {
      const { deliveries, wakes, waking, started, land, advance, store, typed } = paused();
      const message = (text: string) => ({ text, key: text, wakes: true as const, typing: () => {}, settled: () => {} });
      waking.answer = () => ({ started: false, reason: 'its shell is running something', askUser: true });
      deliveries.queueAfterTurn('a', message('First'));
      deliveries.deliverNow('a');
      await advance(RETRY_FIRST_MS * 3);
      const tries = wakes.length;
      waking.answer = started;
      deliveries.queueAfterTurn('a', message('Second'));
      await flush();
      // Kept, it alone wakes nothing before its time.
      expect(wakes).toHaveLength(tries);
      deliveries.deliverNow('a');
      await flush();
      expect(wakes).toHaveLength(tries + 1);
      await land('a');
      await advance(RETRY_FIRST_MS * 2);
      await land('a');
      await advance(RETRY_FIRST_MS * 2);
      expect(typed()).toEqual(['First', '\r', 'Second', '\r']);
      expect(store.all()).toEqual([]);
    });

    it('comes up with nothing typed when the message it is being woken with is taken back', async () => {
      const { deliveries, wakes, waking, a, shown, land, advance, store, typed } = paused();
      const settled: unknown[] = [];
      waking.answer = () => ({ started: true });
      deliveries.queueAfterTurn('a', { text: 'Mine', key: 'mine', wakes: true, typing: () => {}, settled: (...how) => void settled.push(how) });
      deliveries.deliverNow('a');
      await flush();
      expect(wakes).toHaveLength(1);
      expect(deliveries.withdraw('a', 'mine')).toBe(true);
      expect(store.all()).toEqual([]);
      Object.assign(a, { ended_at: null, hibernated_at: null });
      shown.state = 'idle';
      deliveries.firstPrompt('a', 'Mine', Promise.resolve(true));
      await land('a');
      await advance(RETRY_FIRST_MS * 2);
      expect(typed()).toEqual([]);
      expect(settled).toEqual([[false, 'it was withdrawn']]);
      expect(deliveries.waitingAfterTurn('a')).toBe(0);
      // And it takes the next.
      deliveries.queueAfterTurn('a', { text: 'Next', key: 'next', wakes: true, typing: () => {}, settled: () => {} });
      deliveries.deliverNow('a');
      await land('a');
      expect(typed()).toEqual(['Next', '\r']);
    });

    it('wakes it with the first of two messages sent at once, and types the second after it, each once', async () => {
      const { deliveries, wakes, waking, started, land, advance, store, typed } = paused();
      // Its shell is looked at first: the second comes while the wake is under way.
      const { promise: looked, resolve: look } = Promise.withResolvers<void>();
      waking.answer = () => (wakes.length > 1 ? { started: false, reason: 'it is being started', busy: true } : looked.then(started));
      const first = deliveries.answer('a', 'First');
      const second = deliveries.answer('a', 'Second');
      await flush();
      look();
      expect(await first).toEqual({ queued: false, woken: true });
      expect(await second).toEqual({ queued: true });
      await land('a');
      await advance(RETRY_FIRST_MS * 2);
      await land('a');
      await advance(RETRY_FIRST_MS * 2);
      expect(wakes.map(({ prompt }) => prompt)).toEqual(['First']);
      expect(typed().filter((line) => line !== '\r')).toEqual(['First', 'Second']);
      expect(store.all()).toEqual([]);
    });

    describe('a try that fails again', () => {
      const BUSY: RunStart = { started: false, reason: 'its shell is running something', askUser: true };
      const message = (text: string) => ({ text, wakes: true as const, typing: () => {}, settled: () => {} });
      /** When each try comes, in ms from the first: twice as long after the one before, up to 30 seconds. */
      const PACE = [0, 2_000, 6_000, 14_000, 30_000, 60_000, 90_000, 120_000];

      /** As `paused`, its wakes failing with `fail`: `tries` is when each came, and `run` lets each message typed start its turn. */
      const failingWakes = (fail: () => RunStart) => {
        const setUp = paused();
        const tries: number[] = [];
        const failNow = () => {
          tries.push(setUp.clock.now());
          return fail();
        };
        setUp.waking.answer = failNow;
        const run = async (ms: number) => {
          for (let gone = 0; gone < ms; gone += 500) {
            await setUp.advance(500);
            setUp.deliveries.turnSeen('a');
          }
        };
        return { ...setUp, run, failNow, tries: () => tries.map((at) => at - tries[0]!), forget: () => void tries.splice(0) };
      };

      it.each<[string, () => RunStart]>([
        ['is refused for now', () => BUSY],
        ['throws', () => {
          throw new Error('ps timed out');
        }],
      ])('waits twice as long each time, up to 30 seconds, when the wake %s', async (_how, fail) => {
        const { deliveries, run, tries } = failingWakes(fail);
        deliveries.queueAfterTurn('a', message('First'));
        await run(130_000);
        expect(tries()).toEqual(PACE);
      });

      it('wakes the agent at once for a new message, and waits as long after it as it would have', async () => {
        const { deliveries, run, tries } = failingWakes(() => BUSY);
        deliveries.queueAfterTurn('a', message('First'));
        await run(20_000);
        expect(await deliveries.answer('a', 'Second')).toEqual({ queued: true });
        await run(33_000);
        expect(tries()).toEqual([0, 2_000, 6_000, 14_000, 20_000, 36_000]);
      });

      it('waits as at first once a message got through', async () => {
        const { deliveries, waking, started, failNow, a, shown, store, run, tries, forget } = failingWakes(() => BUSY);
        deliveries.queueAfterTurn('a', message('First'));
        await run(20_000);
        waking.answer = started;
        await run(30_000);
        expect(store.all()).toEqual([]);
        Object.assign(a, PAUSED);
        shown.state = 'hibernated';
        waking.answer = failNow;
        forget();
        deliveries.queueAfterTurn('a', message('Second'));
        await run(10_000);
        expect(tries()).toEqual([0, 2_000, 6_000]);
      });

      it('types the next message soon after the first got through, however long the wait had grown', async () => {
        const { deliveries, waking, started, clock, run, store } = failingWakes(() => BUSY);
        deliveries.queueAfterTurn('a', message('First'));
        deliveries.queueAfterTurn('a', message('Second'));
        await run(65_000);
        waking.answer = started;
        const waitFor = async (left: number) => {
          for (let gone = 0; store.all().length > left && gone < 60_000; gone += 500) await run(500);
          return clock.now();
        };
        const first = await waitFor(1);
        expect((await waitFor(0)) - first).toBeLessThanOrEqual(RETRY_FIRST_MS * 2);
      });

      describe('once its session is up, after 32 seconds of wakes refused', () => {
        /** How long, in ms, until something is typed at the agent. */
        const untilTyped = async ({ run, typed }: Pick<ReturnType<typeof failingWakes>, 'run' | 'typed'>) => {
          let gone = 0;
          for (; typed().length === 0 && gone < 60_000; gone += 500) await run(500);
          return gone;
        };

        it.each([['no first prompt', undefined], ['a first prompt of its own', 'Carry on']])('types what waits soon after the user started it, with %s', async (_what, prompt) => {
          const setUp = failingWakes(() => BUSY);
          const { deliveries, a, shown, store, run, typed } = setUp;
          deliveries.queueAfterTurn('a', message('First'));
          await run(32_000);
          Object.assign(a, { ended_at: null, hibernated_at: null });
          shown.state = 'idle';
          deliveries.firstPrompt('a', prompt, Promise.resolve(true));
          expect(await untilTyped(setUp)).toBeLessThanOrEqual(RETRY_FIRST_MS + 500);
          await run(RETRY_FIRST_MS * 2);
          expect(typed().filter((line) => line !== '\r')).toEqual(prompt === undefined ? ['First'] : [prompt, 'First']);
          expect(store.all()).toEqual([]);
        });

        it('types the message soon again when its first typing failed', async () => {
          const setUp = failingWakes(() => BUSY);
          const { deliveries, waking, started, failing, logged, run } = setUp;
          deliveries.queueAfterTurn('a', message('First'));
          await run(32_000);
          failing.write = new Error('write EIO');
          waking.answer = started;
          for (let gone = 0; !logged.some((line) => line.includes("first prompt failed")) && gone < 60_000; gone += 500) await run(500);
          failing.write = undefined;
          expect(await untilTyped(setUp)).toBeLessThanOrEqual(RETRY_FIRST_MS + 500);
        });
      });

      it('tries the next message at a live agent soon after one was typed, however long that one had waited', async () => {
        const store = memoryStore();
        const { daemon, deliveries, ready, writes, advance } = setup([row('a')], 'it is at work', store);
        daemon.triesOnChange = true;
        // At work on it once its turn starts, and no hook tells of that turn's end.
        deliveries.queueAfterTurn('a', { ...message('First'), settled: () => void (ready.why = 'it is at work') });
        deliveries.queueAfterTurn('a', message('Second'));
        /** Runs until `done`, letting each message typed start its turn, and says for how long, in ms. */
        const until = async (done: () => boolean) => {
          let gone = 0;
          for (; !done() && gone < 60_000; gone += 500) {
            await advance(500);
            deliveries.turnSeen('a');
            await flush();
          }
          return gone;
        };
        for (let gone = 0; gone < 65_000; gone += 500) await advance(500);
        ready.why = undefined;
        await until(() => store.all().length === 1);
        ready.why = undefined;
        expect(await until(() => writes.some(([, data]) => submittedText(data) === 'Second'))).toBeLessThanOrEqual(RETRY_FIRST_MS + 500);
      });

      it('makes the wait no longer for a try that comes while a slow wake is under way', async () => {
        const { deliveries, waking, clock, run } = failingWakes(() => BUSY);
        const tries: number[] = [];
        waking.answer = () => {
          tries.push(clock.now());
          return new Promise<RunStart>((resolve) => void clock.setTimer(() => resolve(BUSY), 9_000));
        };
        deliveries.queueAfterTurn('a', message('First'));
        await run(25_000);
        expect(tries.map((at) => at - tries[0]!)).toEqual([0, 10_000, 22_000]);
      });

      it('waits longer each time a message could not be typed, too', async () => {
        const { daemon, deliveries, failing, logged, advance } = setup([row('a')], undefined, memoryStore());
        daemon.triesOnChange = true;
        failing.write = new Error('write EIO');
        deliveries.queueAfterTurn('a', message('First'));
        deliveries.deliverAfterTurn('a');
        for (let gone = 0; gone < 130_000; gone += 500) await advance(500);
        const tries = logged.filter((line) => line.startsWith('could not type a waiting message')).length;
        expect(tries).toBeGreaterThanOrEqual(PACE.length - 1);
        expect(tries).toBeLessThanOrEqual(PACE.length);
      });
    });

    describe('in the order they were sent', () => {
      const BUSY: RunStart = { started: false, reason: 'its shell is running something', askUser: true };
      const quiet = { typing: () => {}, settled: () => {} };

      /** As `paused`: `run` lets each message typed start its turn, for `ms`, and `order` is what was typed, Enters aside. */
      const inOrder = (...given: Parameters<typeof paused>) => {
        const setUp = paused(...given);
        const run = async (ms: number) => {
          for (let gone = 0; gone < ms; gone += 100) {
            await setUp.advance(100);
            setUp.deliveries.turnSeen('a');
          }
        };
        return { ...setUp, run, order: () => setUp.typed().filter((line) => line !== '\r') };
      };

      it('types those a refused wake kept before one sent once it can be woken', async () => {
        const { deliveries, waking, started, run, order, store } = inOrder();
        waking.answer = () => BUSY;
        expect(await deliveries.answer('a', 'First')).toEqual({ queued: true });
        expect(await deliveries.answer('a', 'Second')).toEqual({ queued: true });
        waking.answer = started;
        expect(await deliveries.answer('a', 'Third')).toEqual({ queued: true });
        await run(20_000);
        expect(order()).toEqual(['First', 'Second', 'Third']);
        expect(store.all()).toEqual([]);
      });

      it('types those whose session ended before it was up before one sent after', async () => {
        const { deliveries, waking, wakes, started, run, order, a, shown } = inOrder();
        const { promise: up, resolve: comeUp } = Promise.withResolvers<boolean>();
        waking.answer = () => {
          Object.assign(a, { ended_at: null, hibernated_at: null });
          shown.state = 'idle';
          deliveries.firstPrompt('a', wakes.at(-1)!.prompt, up);
          return { started: true };
        };
        expect(await deliveries.answer('a', 'First')).toEqual({ queued: false, woken: true });
        expect(await deliveries.answer('a', 'Second')).toEqual({ queued: true });
        waking.answer = () => BUSY;
        Object.assign(a, PAUSED);
        shown.state = 'hibernated';
        comeUp(false);
        await flush();
        waking.answer = started;
        expect(await deliveries.answer('a', 'Third')).toEqual({ queued: true });
        await run(20_000);
        expect(order()).toEqual(['First', 'Second', 'Third']);
      });

      it('types one that waited as the agent was paused, and wakes nothing, before the one that wakes it', async () => {
        const { deliveries, wakes, run, order } = inOrder();
        deliveries.queueAfterTurn('a', { text: 'Earlier', ...quiet });
        await flush();
        expect(wakes).toEqual([]);
        expect(await deliveries.answer('a', 'Later')).toEqual({ queued: true });
        await run(15_000);
        expect(order()).toEqual(['Earlier', 'Later']);
      });

      it('types those a daemon before it kept before one sent as it starts', async () => {
        const { deliveries, run, order } = inOrder([{ text: 'First' }, { text: 'Second' }]);
        expect(await deliveries.answer('a', 'Third')).toEqual({ queued: true });
        await run(20_000);
        expect(order()).toEqual(['First', 'Second', 'Third']);
      });

      it('types one sent as the agent starts behind those that wait for it to be up', async () => {
        const { deliveries, waking, wakes, run, order, a, shown } = inOrder([{ text: 'First' }, { text: 'Second' }]);
        const { promise: up, resolve: comeUp } = Promise.withResolvers<boolean>();
        waking.answer = () => {
          Object.assign(a, { ended_at: null, hibernated_at: null });
          shown.state = 'idle';
          deliveries.firstPrompt('a', wakes.at(-1)!.prompt, up);
          return { started: true };
        };
        await run(RETRY_FIRST_MS);
        expect(await deliveries.answer('a', 'Third')).toEqual({ queued: true });
        comeUp(true);
        await run(20_000);
        expect(order()).toEqual(['First', 'Second', 'Third']);
      });

      it('refuses the one just sent for a wake refused for good, and hands the older one back to its own sender', async () => {
        const { deliveries, waking, undelivered, store, run } = inOrder();
        waking.answer = () => BUSY;
        await deliveries.answer('a', 'First', false, undefined, 'lead');
        waking.answer = () => ({ started: false, reason: 'its worktree is gone' });
        await expect(deliveries.answer('a', 'Second', false, undefined, 'other')).rejects.toThrow("a can't be woken: its worktree is gone");
        await run(RETRY_FIRST_MS);
        expect(undelivered).toEqual(["a A message: First (it can't be woken: its worktree is gone) from lead"]);
        expect(store.all()).toEqual([]);
      });

      it.each([4_000, 15_500, 31_000])('keeps the order, and says why they wait, when every wake throws for %i ms', async (ms) => {
        const { deliveries, waking, wakes, started, run, order, undelivered } = inOrder([{ text: 'First' }, { text: 'Second' }, { text: 'Third' }]);
        waking.answer = () => {
          throw new Error('ps timed out');
        };
        await run(ms);
        expect(new Set(wakes.map(({ prompt }) => prompt))).toEqual(new Set(['First']));
        expect(deliveries.waitingWhy('a')).toBe("it can't be woken: ps timed out");
        waking.answer = started;
        await run(RETRY_MOST_MS + 25_000);
        expect(order()).toEqual(['First', 'Second', 'Third']);
        expect(undelivered).toEqual([]);
      });

      it('tries one whose typing failed again in its time, not on each change of the agent, before the one behind it', async () => {
        const store = memoryStore();
        const { daemon, deliveries, failing, logged, writes, advance } = setup([row('a')], undefined, store);
        const tries = () => logged.filter((line) => line.startsWith('could not type a waiting message')).length;
        daemon.triesOnChange = true;
        deliveries.queueAfterTurn('a', { text: 'First', ...quiet });
        deliveries.queueAfterTurn('a', { text: 'Second', ...quiet });
        failing.write = new Error('write EIO');
        deliveries.deliverAfterTurn('a');
        await advance(RETRY_FIRST_MS / 2);
        deliveries.deliverAfterTurn('a');
        await flush();
        expect(tries()).toBe(1);
        await advance(RETRY_FIRST_MS);
        expect(tries()).toBe(2);
        failing.write = undefined;
        for (let gone = 0; gone < 20_000; gone += 100) {
          await advance(100);
          deliveries.turnSeen('a');
        }
        expect(writes.map(([, data]) => submittedText(data)).filter((line) => line !== '\r')).toEqual(['First', 'Second']);
        expect(store.all()).toEqual([]);
      });

      it.each(['its session ends before it is up', 'the user is typing as it comes up'])('keeps one sent as the agent starts before a later one, a hand-off between them, when %s', async (how) => {
        const { deliveries, a, shown, run, order } = inOrder();
        Object.assign(a, { ended_at: null, hibernated_at: null });
        shown.state = 'idle';
        const { promise: up, resolve: comeUp } = Promise.withResolvers<boolean>();
        deliveries.firstPrompt('a', undefined, up);
        expect(await deliveries.answer('a', 'First', false, undefined, 'lead')).toEqual({ queued: true });
        deliveries.queueAfterTurn('a', { text: 'Hand-off', from: 'impl', wakes: true, ...quiet });
        expect(await deliveries.answer('a', 'Second', false, undefined, 'lead')).toEqual({ queued: true });
        if (how.startsWith('its session')) {
          Object.assign(a, PAUSED);
          shown.state = 'hibernated';
          comeUp(false);
        } else {
          deliveries.typed('a', 'x');
          comeUp(true);
        }
        await run(30_000);
        expect(order()).toEqual(['First', 'Hand-off', 'Second']);
      });

      it('never drops a notice the agent is being woken with, which is typed', async () => {
        const { deliveries, waking, a, shown, store } = inOrder();
        deliveries.queueAfterTurn('a', { text: 'Your message to b was not delivered', about: 'b', lost: 1, ...quiet });
        waking.answer = () => {
          Object.assign(a, { ended_at: null, hibernated_at: null });
          shown.state = 'idle';
          deliveries.firstPrompt('a', 'Your message to b was not delivered', new Promise<boolean>(() => {}));
          return { started: true };
        };
        await deliveries.answer('a', 'Later');
        expect(deliveries.dropNotices('a', 'b')).toBe(0);
        expect(store.all()).toHaveLength(2);
      });

    });
  });

  it("keeps an agent's first prompt its session ended before taking, for its next session, rather than handing it back", async () => {
    const store = memoryStore();
    const a = row('a');
    const { deliveries, land, undelivered, writes } = setup([a], undefined, store);
    deliveries.firstPrompt('a', 'Fix the tests', Promise.resolve(true));
    a.ended_at = '2026-10-22T10:00:00Z';
    await land('a');
    expect(writes).toEqual([]);
    expect(undelivered).toEqual([]);
    expect(store.all()).toMatchObject([{ text: 'Fix the tests', what: 'Its first prompt' }]);
    expect(deliveries.waitingWhy('a')).toBe('it waits for its next session');
  });

  it('keeps a message that could not be typed first in line, and types it once it can', async () => {
    const store = memoryStore();
    const { deliveries, undelivered, failing, land, writes, advance } = setup([row('a')], undefined, store);
    deliveries.queueAfterTurn('a', { text: 'First', typing: () => {}, settled: () => {} });
    failing.write = new Error('write EIO');
    deliveries.deliverAfterTurn('a');
    await land('a');
    expect(undelivered).toEqual([]);
    expect(deliveries.waitingWhy('a')).toBe('it could not be typed');
    failing.write = undefined;
    await advance(2_000);
    await land('a');
    expect(writes.map(([, data]) => submittedText(data))).toContain('First');
  });

  it('keeps nothing for a wake refused, which its caller hears of', async () => {
    const store = memoryStore();
    const { deliveries, waking, wakes, shown } = setup([row('a', PAUSED)], undefined, store);
    shown.state = 'hibernated';
    waking.answer = () => ({ started: false, reason: 'its worktree is gone' });
    await expect(deliveries.answer('a', 'Wake up', false, undefined, 'lead', 'wake-1')).rejects.toThrow("a can't be woken: its worktree is gone");
    expect(wakes).toHaveLength(1);
    expect(store.rows).toEqual([]);
    expect(deliveries.waitingAfterTurn('a')).toBe(0);
  });

  it('wakes a paused agent again with a message kept as the daemon stopped mid-wake', async () => {
    const store = memoryStore();
    store.add('a', { text: 'Hand-off', what: 'Hand-off from impl', wakes: true });
    const a = row('a', PAUSED);
    const { deliveries, wakes, writes, advance, land } = setup([a], undefined, store);
    await advance(RETRY_FIRST_MS);
    expect(wakes.map(({ prompt, codexSessionId }) => ({ prompt, codexSessionId }))).toEqual([{ prompt: 'Hand-off', codexSessionId: 'conv' }]);
    // Woken once, though tried again meanwhile.
    await advance(RETRY_FIRST_MS * 4);
    expect(wakes).toHaveLength(1);
    Object.assign(a, { ended_at: null, hibernated_at: null });
    deliveries.firstPrompt('a', 'Hand-off', Promise.resolve(true));
    await land('a');
    expect(writes.map(([, data]) => submittedText(data))).toEqual(['Hand-off', '\r']);
    expect(store.all()).toEqual([]);
  });

  it.each([
    ['never went in', [], ['a', 'Hand-off']],
    ['went in before the daemon stopped', ['Hand-off'], []],
  ] as const)('leaves a message the daemon stopped as it woke an agent for the session the restart brings back, typed once if it %s', async (_how, taken, typed) => {
    const store = memoryStore();
    const kept = store.add('a', { text: 'Hand-off', wakes: true });
    store.typed(kept.id, { path: '/transcript.jsonl', at: 0 });
    // As the restart leaves it: its relaunch cleared its pause, and the restart ended its session.
    const a = row('a', { ended_at: '2026-10-22T10:00:05Z', hibernated_at: null });
    const { deliveries, wakes, writes, transcript, advance, land } = setup([a], undefined, store);
    await advance(RETRY_FIRST_MS);
    expect(wakes).toEqual([]);
    expect(deliveries.waitingWhy('a')).toBe('it waits for its next session');
    // Brought back in its conversation after the restart, typing nothing.
    transcript.push(...taken);
    a.ended_at = null;
    deliveries.deliverAfterTurn('a');
    await land('a');
    expect(writes.flat().slice(0, 2)).toEqual(typed);
    expect(store.all()).toEqual([]);
  });

  it('wakes a paused agent with no message typed twice: one its transcript shows taken up before a restart is delivered', async () => {
    const store = memoryStore();
    const kept = store.add('a', { text: 'Hand-off', wakes: true });
    store.typed(kept.id, { path: '/transcript.jsonl', at: 0 });
    const { deliveries, wakes, transcript, advance } = setup([row('a', PAUSED)], undefined, store);
    transcript.push('Hand-off');
    await advance(RETRY_FIRST_MS);
    expect(wakes).toEqual([]);
    expect(store.all()).toEqual([]);
    expect(deliveries.waitingAfterTurn('a')).toBe(0);
  });

  it('takes back a message that waits, and neither one whose text has gone in nor one it does not know', async () => {
    const store = memoryStore();
    const { deliveries, writes, shown, land } = setup([row('a')], undefined, store);
    const message = (text: string) => ({ text, key: text, typing: () => {}, settled: () => {} });
    for (const text of ['First', 'Second', 'Third']) deliveries.queueAfterTurn('a', message(text));
    deliveries.deliverNow('a');
    await flush();
    expect(writes.map(([, data]) => submittedText(data))).toEqual(['First']);
    expect(deliveries.withdraw('a', 'First')).toBe(false);
    expect(deliveries.withdraw('a', 'Second')).toBe(true);
    expect(deliveries.withdraw('a', 'Second')).toBe(false);
    expect(deliveries.withdraw('b', 'Third')).toBe(false);
    await land('a');
    shown.state = 'idle';
    deliveries.deliverNow('a');
    await land('a');
    expect(writes.map(([, data]) => submittedText(data))).toEqual(['First', '\r', 'Third', '\r']);
    expect(store.all()).toEqual([]);
  });

  it.each(['typed after a turn', 'its first prompt'])('drops a message withdrawn once its text went in, if the session ends before its turn: %s', async (way) => {
    const store = memoryStore();
    const first = way === 'its first prompt';
    const a = row('a', first ? PAUSED : {});
    const { deliveries, writes, shown, prompt, advance } = setup([a], undefined, store);
    if (first) shown.state = 'hibernated';
    deliveries.queueAfterTurn('a', { text: 'Mine', key: 'mine', wakes: true, typing: () => {}, settled: () => {} });
    deliveries.deliverNow('a');
    if (first) {
      Object.assign(a, { ended_at: null, hibernated_at: null });
      shown.state = 'idle';
      deliveries.firstPrompt('a', 'Mine', Promise.resolve(true));
    }
    await flush();
    expect(writes.map(([, data]) => submittedText(data))).toEqual(['Mine']);
    expect(deliveries.withdraw('a', 'mine')).toBe(false);
    a.ended_at = '2026-10-22T10:00:01Z';
    deliveries.ended('a');
    prompt.now = 'at-prompt';
    deliveries.outputSeen('a');
    await advance(120_000);
    expect(store.all()).toEqual([]);
    expect(deliveries.waitingAfterTurn('a')).toBe(0);
  });

  it("never types a withdrawn message again once Claude's resume menu lost its text", async () => {
    const store = memoryStore();
    const a = row('a', PAUSED);
    const { deliveries, writes, shown, menu, advance } = setup([a], undefined, store);
    shown.state = 'hibernated';
    deliveries.queueAfterTurn('a', { text: 'Mine', key: 'mine', wakes: true, typing: () => {}, settled: () => {} });
    deliveries.deliverNow('a');
    Object.assign(a, { ended_at: null, hibernated_at: null });
    shown.state = 'idle';
    deliveries.firstPrompt('a', 'Mine', Promise.resolve(true));
    await advance(2_000);
    expect(deliveries.withdraw('a', 'mine')).toBe(false);
    menu.compactions += 1;
    await advance(4_000);
    expect(writes.filter(([, data]) => data.includes('Mine'))).toHaveLength(1);
    expect(store.all()).toEqual([]);
    expect(deliveries.waitingAfterTurn('a')).toBe(0);
  });

  it.each(['not taken up', 'taken up'])('after a restart, never types again a message withdrawn as its text went in: %s', async (how) => {
    const store = memoryStore();
    const before = setup([row('a')], undefined, store);
    for (const text of ['Mine', 'Next']) before.deliveries.queueAfterTurn('a', { text, key: text, typing: () => {}, settled: () => {} });
    before.deliveries.deliverNow('a');
    await flush();
    expect(before.deliveries.withdraw('a', 'Mine')).toBe(false);
    before.deliveries.close();

    const { deliveries, writes, transcript, land } = setup([row('a')], undefined, store);
    if (how === 'taken up') transcript.push('Mine');
    deliveries.deliverAfterTurn('a');
    await land('a');
    expect(writes.map(([, data]) => submittedText(data))).toEqual(['Next', '\r']);
    expect(store.state('Mine')).toBe(how === 'taken up' ? 'delivered' : undefined);
  });

  it('drops a withdrawn message found not taken up by a daemon that stopped before it dropped it', () => {
    const store = memoryStore();
    store.withdrawn(store.add('a', { text: 'Mine' }, 'mine').id);
    const { deliveries } = setup([row('a')], undefined, store);
    expect(store.all()).toEqual([]);
    expect(deliveries.waitingAfterTurn('a')).toBe(0);
  });

  it('takes back no message its transcript shows taken up before a restart: it was delivered', () => {
    const store = memoryStore();
    const kept = store.add('a', { text: 'Mine' }, 'mine');
    store.typed(kept.id, { path: '/transcript.jsonl', at: 0 });
    const { deliveries, transcript } = setup([row('a')], undefined, store);
    transcript.push('Mine');
    expect(deliveries.withdraw('a', 'mine')).toBe(false);
    expect(store.state('mine')).toBe('delivered');
  });

  it('tells its store when a message was left at the prompt unsent, not taken up', async () => {
    const store = memoryStore();
    const told: (boolean | undefined)[] = [];
    const { deliveries, land, advance } = setup([row('a')], undefined, { ...store, delivered: (id, sent) => (told.push(sent), store.delivered(id)) });
    const message = (text: string) => ({ text, key: text, typing: () => {}, settled: () => {} });
    deliveries.queueAfterTurn('a', message('Taken up'));
    deliveries.deliverAfterTurn('a');
    await land('a');
    deliveries.queueAfterTurn('a', message('Left there'));
    deliveries.deliverAfterTurn('a');
    await flush();
    deliveries.outputSeen('a');
    await advance(150);
    await advance(8_000);
    expect(told).toEqual([true, false]);
    expect(deliveries.unsent('a')).toBe('A message');
  });

  it('tries a refused wake again later, the message kept, saying why on its tile', async () => {
    const store = memoryStore();
    store.add('a', { text: 'Hand-off', wakes: true });
    const { deliveries, waking, wakes, advance } = setup([row('a', PAUSED)], undefined, store);
    waking.answer = () => ({ started: false, reason: 'its shell is busy', askUser: true });
    await advance(RETRY_FIRST_MS);
    expect(wakes).toHaveLength(1);
    expect(deliveries.waitingWhy('a')).toBe("it can't be woken: its shell is busy");
    waking.answer = () => ({ started: true });
    await advance(RETRY_FIRST_MS * 2);
    expect(wakes).toHaveLength(2);
    expect(store.all()).toHaveLength(1);
  });

  it('never wakes a paused agent for what the board tells it: that waits for its next session', async () => {
    const store = memoryStore();
    const { deliveries, wakes, advance } = setup([row('a', PAUSED)], undefined, store);
    deliveries.queueAfterTurn('a', { text: 'Your crew needs you', typing: () => {}, settled: () => {} });
    deliveries.deliverAfterTurn('a');
    await advance(RETRY_FIRST_MS * 2);
    expect(wakes).toEqual([]);
    expect(deliveries.waitingWhy('a')).toBe('it is paused');
  });

  it('keeps a message for an agent not up yet in the outbox, for the next daemon, never handing it back', async () => {
    const store = memoryStore();
    const a = row('a');
    const { deliveries, undelivered } = setup([a], undefined, store);
    deliveries.firstPrompt('a', 'Fix the tests', new Promise<boolean>(() => {}));
    expect(await deliveries.answer('a', 'Also lint', false, undefined, 'lead', 'lint-1')).toEqual({ queued: true });
    expect(await deliveries.answer('a', 'Also lint', false, undefined, 'lead', 'lint-1')).toEqual({ queued: false, duplicate: 'waiting' });
    deliveries.handBackQueued();
    expect(undelivered).toEqual([]);
    expect(store.all()).toMatchObject([{ key: 'lint-1', text: 'Also lint', from: 'lead' }]);

    const next = setup([row('a')], undefined, store);
    await next.advance(RETRY_FIRST_MS);
    await next.land('a');
    expect(next.writes).toEqual([
      ['a', 'Also lint'],
      ['a', '\r'],
    ]);
    expect(store.all()).toEqual([]);
  });

  it('marks a message for an agent not up yet delivered once typed there', async () => {
    const store = memoryStore();
    const { deliveries, writes, land } = setup([row('a')], undefined, store);
    const { promise: up, resolve: comeUp } = Promise.withResolvers<boolean>();
    deliveries.firstPrompt('a', 'Fix the tests', up);
    expect(await deliveries.answer('a', 'Also lint')).toEqual({ queued: true });
    expect(store.all()).toHaveLength(1);
    comeUp(true);
    await land('a');
    await land('a');
    expect(writes.map(([, data]) => submittedText(data))).toEqual(['Fix the tests', '\r', 'Also lint', '\r']);
    expect(store.all()).toEqual([]);
  });

  it('keeps a message for an agent whose session ended before it was up for its next session, handed back to no one', async () => {
    const store = memoryStore();
    const a = row('a');
    const { deliveries, undelivered, land } = setup([a], undefined, store);
    const { promise: up, resolve: comeUp } = Promise.withResolvers<boolean>();
    deliveries.firstPrompt('a', 'Fix the tests', up);
    await deliveries.answer('a', 'Also lint');
    a.ended_at = '2026-10-22T10:00:01Z';
    comeUp(false);
    await land('a');
    expect(undelivered).toEqual([]);
    expect(deliveries.waitingAfterTurn('a')).toBe(1);
    expect(store.all().map(({ text }) => text)).toEqual(['Also lint']);
  });

  it('keeps a message typed into a turn whose session ended before taking it up, to be typed again', async () => {
    const store = memoryStore();
    const a = row('a');
    const { deliveries, prompt, advance, undelivered } = setup([a], undefined, store);
    prompt.now = 'working';
    const answered = deliveries.answer('a', 'and the tests', false, undefined, 'lead');
    await advance(2_000);
    expect(await answered).toEqual({ queued: false, inTurn: true });
    a.ended_at = '2026-10-22T10:00:05Z';
    deliveries.ended('a');
    expect(undelivered).toEqual([]);
    expect(store.all()).toMatchObject([{ text: 'and the tests', from: 'lead' }]);
    expect(deliveries.waitingAfterTurn('a')).toBe(1);
  });

  it('keeps a message held in a turn as typed, with what it was, so the next daemon sees it taken in the last moments', async () => {
    const store = memoryStore();
    const a = row('a');
    const first = setup([a], undefined, store);
    first.transcript.push('Run the tests');
    first.prompt.now = 'working';
    const answered = first.deliveries.answer('a', 'and the tests', false, undefined, 'lead');
    await first.advance(2_000);
    expect(await answered).toEqual({ queued: false, inTurn: true });
    first.deliveries.handBackQueued();
    first.closeDaemon();
    expect(store.all()).toMatchObject([{ text: 'and the tests', from: 'lead', typed: { path: '/transcript.jsonl', at: 1 } }]);
    expect(store.all()[0]!.what).toBeDefined();

    const again = setup([row('a')], undefined, store);
    again.transcript.push('Run the tests', 'and the tests');
    again.deliveries.deliverAfterTurn('a');
    await again.advance(RETRY_FIRST_MS);
    expect(again.writes).toEqual([]);
    expect(store.all()).toEqual([]);
  });

  it('marks a message refused as something came up before it was typed as one to keep, but not one for an ended agent', async () => {
    const a = row('a');
    const { deliveries, prompt, advance } = setup([a], undefined, memoryStore());
    // A dialog of its own came up at its prompt.
    prompt.now = 'moved-on';
    const answered = deliveries.answer('a', 'Next', false, undefined, 'lead', 'next-1').catch((error: Error) => error);
    await advance(5_000);
    const refused = await answered;
    expect(refused).toBeInstanceOf(Error);
    expect(refusedForNow.has(refused as Error)).toBe(true);
    a.ended_at = '2026-10-22T10:00:01Z';
    const endedAnswer = deliveries.answer('a', 'Next', false, undefined, 'lead', 'next-2').catch((error: Error) => error);
    await advance(5_000);
    const ended = await endedAnswer;
    expect(refusedForNow.has(ended as Error)).toBe(false);
  });

  it('says how long the oldest message has waited and why it is not typed yet', async () => {
    const store = memoryStore();
    const { deliveries, advance } = setup([row('a')], 'it needs permission first', store);
    deliveries.queueAfterTurn('a', { text: 'Later', typing: () => {}, settled: () => {} });
    deliveries.deliverAfterTurn('a');
    const since = deliveries.waitingSince('a');
    expect(since).toBe(Date.parse('2026-10-22T10:00:00Z'));
    await advance(10);
    expect(deliveries.waitingWhy('a')).toBe('it needs permission first');
    expect(setup([row('b')]).deliveries.waitingSince('b')).toBeUndefined();
  });
});

describe('what the board tells an agent, kept', () => {
  const PAUSED = { ended_at: '2026-10-22T09:00:00Z', harness_session_id: 'conv', hibernated_at: '2026-10-22T09:00:00Z' };

  it('gathers what the board tells a busy agent at once into one message, a turn for them all', async () => {
    const store = memoryStore();
    const { deliveries, ready, writes, advance, land } = setup([row('impl')], 'it is at work', store);
    const board = 'A message from the board';
    expect(await deliveries.tell('impl', 'Step 1 answered', board, true)).toEqual({ started: true, queued: true });
    expect(await deliveries.tell('impl', 'Step 2 answered', board, true)).toEqual({ started: true, queued: true });
    // Another kind of message goes between: what comes after it is a message of its own.
    expect(await deliveries.tell('impl', 'Your crew needs you', 'A crew flag', true)).toEqual({ started: true, queued: true });
    expect(await deliveries.tell('impl', 'A comment on the plan', board, true)).toEqual({ started: true, queued: true });
    expect(store.all().map(({ text }) => text)).toEqual(['Step 1 answered\n\nStep 2 answered', 'Your crew needs you', 'A comment on the plan']);
    expect(deliveries.waitingAfterTurn('impl')).toBe(3);
    ready.why = undefined;
    await advance(RETRY_FIRST_MS);
    await land('impl');
    expect(writes[0]?.[1]).toContain('Step 1 answered');
    expect(writes[0]?.[1]).toContain('Step 2 answered');
    expect(writes[1]).toEqual(['impl', '\r']);
    expect(store.all().map(({ text }) => text)).toEqual(['Your crew needs you', 'A comment on the plan']);
  });

  it('never gathers a notice into one being typed, or typed before a restart', async () => {
    const store = memoryStore();
    const kept = store.add('impl', { text: 'Step 1 answered', what: 'A message from the board' });
    store.typed(kept.id, { path: '/transcript.jsonl', at: 0 });
    const { deliveries } = setup([row('impl')], 'it is at work', store);
    await deliveries.tell('impl', 'Step 2 answered', 'A message from the board', true);
    expect(store.all().map(({ text }) => text)).toEqual(['Step 1 answered', 'Step 2 answered']);
  });

  it('keeps a tell refused busy in the outbox, and types it once the agent is ready', async () => {
    const store = memoryStore();
    const { deliveries, ready, writes, advance, land } = setup([row('lead')], 'it is at work', store);
    expect(await deliveries.tell('lead', 'Your crew needs you', 'A crew flag', true)).toEqual({ started: true, queued: true });
    expect(store.all()).toMatchObject([{ text: 'Your crew needs you', what: 'A crew flag' }]);
    expect(store.all()[0]).not.toHaveProperty('wakes');
    ready.why = undefined;
    await advance(RETRY_FIRST_MS);
    await land('lead');
    expect(writes).toEqual([
      ['lead', 'Your crew needs you'],
      ['lead', '\r'],
    ]);
    expect(store.all()).toEqual([]);
  });

  it('keeps a tell for a paused agent for its next session, waking nothing', async () => {
    const store = memoryStore();
    const { deliveries, wakes, advance } = setup([row('lead', PAUSED)], undefined, store);
    expect(await deliveries.tell('lead', 'Your crew needs you', 'A crew flag', true)).toEqual({ started: true, queued: true });
    await advance(RETRY_FIRST_MS * 2);
    expect(wakes).toEqual([]);
    expect(deliveries.waitingAfterTurn('lead')).toBe(1);
  });

  it('types a kept tell behind what was kept for the agent before it', async () => {
    const store = memoryStore();
    const { deliveries, ready, writes, advance, land } = setup([row('lead')], 'it is at work', store);
    await deliveries.tell('lead', 'First', 'A crew flag', true);
    ready.why = undefined;
    expect(await deliveries.tell('lead', 'Second', 'A message from the board', true)).toEqual({ started: true, queued: true });
    await advance(RETRY_FIRST_MS);
    await land('lead');
    // Its turn on the first ends.
    deliveries.deliverAfterTurn('lead');
    await land('lead');
    expect(writes.map(([, data]) => data)).toEqual(['First', '\r', 'Second', '\r']);
  });

  it("keeps a tell for an ended agent for its next session, and still refuses one not kept", async () => {
    const store = memoryStore();
    const ended = setup([row('a', { ended_at: '2026-10-15T10:00:00Z' })], undefined, store);
    expect(await ended.deliveries.tell('a', 'Your crew needs you', 'A crew flag', true)).toEqual({ started: true, queued: true });
    expect(ended.deliveries.waitingWhy('a')).toBe('it waits for its next session');
    store.rows.length = 0;
    const busy = setup([row('a')], 'it is at work', store);
    expect(await busy.deliveries.tell('a', 'Your crew needs you')).toEqual({ started: false, reason: 'it is at work', busy: true });
    expect(store.rows).toEqual([]);
  });

  it('keeps a hand-off refused busy, typed once the agent is ready', async () => {
    const store = memoryStore();
    const { deliveries, ready, writes, advance, land } = setup([row('from', { name: 'impl' }), row('to')], 'it is at work', store);
    expect(await deliveries.deliver('from', 'to', 'plan', 'the plan', true)).toEqual({ started: true, queued: true });
    expect(store.all()).toMatchObject([{ what: 'Hand-off from impl', from: 'from', wakes: true }]);
    ready.why = undefined;
    await advance(RETRY_FIRST_MS);
    await land('to');
    expect(writes.map(([, data]) => data)).toEqual([expect.stringContaining('the plan'), '\r']);
    expect(store.all()).toEqual([]);
  });

  it('keeps a hand-off that wakes a paused agent until its first prompt is typed, and nothing for a refused wake', async () => {
    const store = memoryStore();
    const { deliveries, wakes, waking } = setup([row('from', { name: 'impl' }), row('to', PAUSED)], undefined, store);
    expect(await deliveries.deliver('from', 'to', 'plan', 'the plan', true)).toEqual({ started: true });
    expect(wakes).toHaveLength(1);
    expect(store.all()).toMatchObject([{ what: 'Hand-off from impl', wakes: true }]);

    const refused = memoryStore();
    const other = setup([row('from', { name: 'impl' }), row('to', PAUSED)], undefined, refused);
    other.waking.answer = () => ({ started: false, reason: 'it is a reviewer whose round is over' });
    expect(await other.deliveries.deliver('from', 'to', 'plan', 'the plan', true)).toEqual({
      started: false,
      reason: "to can't be woken: it is a reviewer whose round is over",
    });
    expect(refused.rows).toEqual([]);
    void waking;
  });

  it.each([
    ['another wake is under way', { started: false, reason: 'it is being started', busy: true }],
    ['its shell is busy, for the user to clear', { started: false, reason: 'its shell is running something', askUser: true }],
  ] as const)('keeps a hand-off whose wake is refused for now (%s), and wakes it once when it can be', async (_why, refusal) => {
    const store = memoryStore();
    const { deliveries, wakes, waking, advance } = setup([row('from', { name: 'impl' }), row('to', PAUSED)], undefined, store);
    waking.answer = () => refusal;
    expect(await deliveries.deliver('from', 'to', 'plan', 'the plan', true)).toEqual({ started: true, queued: true });
    expect(store.all()).toMatchObject([{ what: 'Hand-off from impl', wakes: true }]);
    expect(deliveries.waitingWhy('to')).toBe(`it can't be woken: ${refusal.reason}`);
    waking.answer = () => ({ started: true });
    await advance(RETRY_FIRST_MS);
    expect(wakes).toHaveLength(2);
    await advance(RETRY_MOST_MS * 2);
    expect(wakes).toHaveLength(2);
    expect(store.all()).toHaveLength(1);
  });

  it('hands back a kept message whose wake is refused for good, never trying it again', async () => {
    const store = memoryStore();
    store.add('a', { text: 'Hand-off', wakes: true, what: 'Hand-off from impl', from: 'impl' });
    const { deliveries, waking, wakes, advance, undelivered } = setup([row('a', PAUSED)], undefined, store);
    waking.answer = () => ({ started: false, reason: 'it is a reviewer whose round is over' });
    await advance(RETRY_FIRST_MS);
    expect(wakes).toHaveLength(1);
    expect(undelivered).toEqual(["a Hand-off from impl: Hand-off (it can't be woken: it is a reviewer whose round is over) from impl"]);
    expect(store.all()).toEqual([]);
    expect(deliveries.waitingWhy('a')).toBeUndefined();
    await advance(RETRY_MOST_MS * 2);
    expect(wakes).toHaveLength(1);
  });
});

describe('clock runs and first prompts, kept in the outbox', () => {
  const ENDED = { ended_at: '2026-10-22T09:00:00Z', harness_session_id: 'conv' };

  it('keeps a scheduled run for an agent not up yet as the daemon stops, and types it for the next daemon, never handing it back', async () => {
    const store = memoryStore();
    const { deliveries, undelivered } = setup([row('a')], undefined, store);
    deliveries.firstPrompt('a', 'Fix the tests', new Promise<boolean>(() => {}));
    const notTyped = vi.fn();
    expect(deliveries.runScheduled('a', 'Check Slack', notTyped)).toEqual({ started: true, queued: true });
    deliveries.handBackQueued();
    expect(undelivered).toEqual([]);
    expect(notTyped).not.toHaveBeenCalled();
    expect(store.all()).toMatchObject([{ text: 'Check Slack', what: 'A scheduled run' }]);

    const next = setup([row('a')], undefined, store);
    await next.advance(RETRY_FIRST_MS);
    await next.land('a');
    expect(next.writes).toEqual([
      ['a', 'Check Slack'],
      ['a', '\r'],
    ]);
    expect(store.all()).toEqual([]);
  });

  it.each([
    ['as it is woken', () => ({ started: false, reason: 'claude is running in its shell: exit it first', askUser: true }) as const],
    ['once its shell is looked at', async () => ({ started: false, reason: 'claude is running in its shell: exit it first', askUser: true }) as const],
  ])('keeps a scheduled run whose wake is turned away for a busy shell (%s), and wakes its ended agent with it once it can, after a restart too', async (_when, refusal) => {
    const store = memoryStore();
    const { deliveries, waking, wakes, undelivered, advance } = setup([row('a', ENDED)], undefined, store);
    waking.answer = refusal;
    const notTyped = vi.fn();
    expect(deliveries.runScheduled('a', 'Check Slack', notTyped)).toMatchObject({ started: true });
    await flush();
    expect(notTyped).not.toHaveBeenCalled();
    expect(undelivered).toEqual([]);
    expect(store.all()).toMatchObject([{ text: 'Check Slack', what: 'A scheduled run', wakes: true, wakesEnded: true }]);
    expect(deliveries.waitingWhy('a')).toBe("it can't be woken: claude is running in its shell: exit it first");
    waking.answer = () => ({ started: true });
    await advance(RETRY_FIRST_MS);
    // An ended agent starts a new conversation for its run, as its clock would have started it.
    expect(wakes.map(({ prompt, codexSessionId }) => ({ prompt, codexSessionId }))).toEqual([
      { prompt: 'Check Slack', codexSessionId: undefined },
      { prompt: 'Check Slack', codexSessionId: undefined },
    ]);

    // The daemon stopped before it came up: the next one wakes it with the run again.
    const next = setup([row('a', ENDED)], undefined, store);
    await next.advance(RETRY_FIRST_MS);
    expect(next.wakes.map(({ prompt }) => prompt)).toEqual(['Check Slack']);
  });

  it('keeps a scheduled run under the key its clock gives it, whether its agent is not up yet or its wake is turned away', async () => {
    const store = memoryStore();
    const { deliveries, waking } = setup([row('a'), row('b', ENDED)], undefined, store);
    deliveries.firstPrompt('a', 'Fix the tests', new Promise<boolean>(() => {}));
    deliveries.runScheduled('a', 'Check Slack', undefined, 'A scheduled run', false, 'clock:c1:k1');
    waking.answer = () => ({ started: false, reason: 'its shell is running something', askUser: true });
    deliveries.runScheduled('b', 'Check Slack', undefined, 'A scheduled run', false, 'clock:c1:k2');
    expect(store.all().map(({ sessionId, key }) => ({ sessionId, key }))).toEqual([
      { sessionId: 'a', key: 'clock:c1:k1' },
      { sessionId: 'b', key: 'clock:c1:k2' },
    ]);
  });

  it('holds a kept run that would start its ended agent while it is held (its board paused), and drops one that should go', async () => {
    const store = memoryStore();
    const { deliveries, waking, wakes, held, undelivered, advance } = setup([row('a', ENDED)], undefined, store);
    waking.answer = () => ({ started: false, reason: 'its shell is running something', askUser: true });
    deliveries.runScheduled('a', 'Check Slack', undefined, 'A scheduled run', false, 'clock:c1:k1');
    held.answer = () => ({ hold: 'board paused' });
    waking.answer = () => ({ started: true });
    await advance(RETRY_MOST_MS * 2);
    expect(wakes).toHaveLength(1);
    expect(deliveries.waitingWhy('a')).toBe("it can't be woken: board paused");
    expect(store.all()).toHaveLength(1);

    // Its clock goes meanwhile: the run goes with it, handed back to no one, and nothing starts the agent.
    held.answer = (_sessionId, key) => (key === 'clock:c1:k1' ? { drop: 'its clock was deleted' } : undefined);
    await advance(RETRY_MOST_MS * 2);
    expect(wakes).toHaveLength(1);
    expect(store.all()).toEqual([]);
    expect(deliveries.waitingWhy('a')).toBeUndefined();
    expect(undelivered).toEqual([]);
  });

  it('tries a held run again at once when what held it may be over, not at the retry its wait has pushed back', async () => {
    const store = memoryStore();
    const { deliveries, waking, wakes, held, advance } = setup([row('a', ENDED)], undefined, store);
    waking.answer = () => ({ started: false, reason: 'its shell is running something', askUser: true });
    deliveries.runScheduled('a', 'Check Slack', undefined, 'A scheduled run', false, 'clock:c1:k1');
    held.answer = () => ({ hold: 'board paused' });
    waking.answer = () => ({ started: true });
    // Held long enough that its next retry is a minute off.
    await advance(RETRY_MOST_MS * 2);
    expect(wakes).toHaveLength(1);

    held.answer = () => undefined;
    deliveries.retryHeld();
    expect(deliveries.waitingWhy('a')).toBe('it is being woken for it');
    await advance(0);
    expect(wakes).toHaveLength(2);
    expect(wakes[1]).toMatchObject({ sessionId: 'a' });

    // An agent held for nothing is left to its own retry.
    deliveries.retryHeld();
    await advance(0);
    expect(wakes).toHaveLength(2);
  });

  it('keeps a message for an ended agent for its next session, never starting it for it, and says so', async () => {
    const store = memoryStore();
    const a = row('a', ENDED);
    const { deliveries, wakes, writes, advance, land } = setup([a], undefined, store);
    deliveries.queueAfterTurn('a', { text: 'Also lint', typing: () => {}, settled: () => {} });
    deliveries.deliverAfterTurn('a');
    await advance(RETRY_MOST_MS * 2);
    expect(wakes).toEqual([]);
    expect(deliveries.waitingWhy('a')).toBe('it waits for its next session');
    // Its next session comes up, started by the user.
    a.ended_at = null;
    deliveries.firstPrompt('a', undefined, Promise.resolve(true));
    await advance(RETRY_FIRST_MS);
    await land('a');
    expect(writes.map(([, data]) => submittedText(data))).toEqual(['Also lint', '\r']);
    expect(store.all()).toEqual([]);
  });

  it('keeps a first prompt whose typing throws, and types it once it can; with no outbox, hands it back', async () => {
    const store = memoryStore();
    const { deliveries, undelivered, failing, writes, advance, land } = setup([row('a')], undefined, store);
    failing.write = new Error('write EIO');
    deliveries.firstPrompt('a', 'Fix the tests', Promise.resolve(true));
    await land('a');
    expect(undelivered).toEqual([]);
    expect(store.all()).toMatchObject([{ text: 'Fix the tests', what: 'Its first prompt' }]);
    expect(deliveries.waitingWhy('a')).toBe('it could not be typed');
    failing.write = undefined;
    await advance(RETRY_FIRST_MS);
    await land('a');
    expect(writes.map(([, data]) => submittedText(data))).toEqual(['Fix the tests', '\r']);
    expect(store.all()).toEqual([]);

    const bare = setup([row('a')]);
    bare.failing.write = new Error('write EIO');
    bare.deliveries.firstPrompt('a', 'Fix the tests', Promise.resolve(true));
    await bare.land('a');
    expect(bare.undelivered).toEqual(['a Its first prompt: Fix the tests (it could not be typed)']);
  });
});
