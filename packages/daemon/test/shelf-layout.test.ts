import { describe, expect, it } from 'vitest';
import { tileSizeKey } from '../src/board-layout.ts';
import type { Agent } from '../src/protocol.ts';
import { CARD_GAP, cardHeight, doingColumns, layoutShelves, MIN_SHELF_WIDTHS, needsUser, SHELF_GAP, shelfRows, stageOf, WAITING_ROW_HEIGHT } from '../src/shelf-layout.ts';
import { agent, at, closed, crew, input, pr } from './shelf-fixtures.ts';

describe('stageOf', () => {
  it('puts work that runs, needs the user or failed on Doing', () => {
    expect(stageOf([agent('a', { state: 'running' })], 'explicit')).toBe('doing');
    expect(stageOf([agent('a', { state: 'rate-limited' })], 'explicit')).toBe('doing');
    expect(stageOf([agent('a', { state: 'needs-permission' })], 'explicit')).toBe('doing');
    expect(stageOf([agent('a', { ask: { question: 'Redis?' } as Agent['ask'] })], 'explicit')).toBe('doing');
    expect(stageOf([agent('a', { state: 'failed', endedAt: at(5), exitCode: 1 })], 'explicit')).toBe('doing');
    expect(stageOf([agent('a', { state: 'stopped-by-restart', endedAt: at(5), finishedAt: at(3) })], 'explicit')).toBe('doing');
    // Even with its pull request open: a needs-you never waits on a shelf.
    expect(stageOf([agent('a', { state: 'needs-permission', pullRequests: [pr('open')] })], 'explicit')).toBe('doing');
  });

  it('counts what needs the user as the Needs-you pill does: not a question asked in words at the prompt', () => {
    const asking = agent('a', { state: 'waiting', finishedAt: at(3), lastMessage: 'Redis or in-memory: which do you want?' });
    expect(needsUser(asking, 'explicit')).toBe(false);
    expect(needsUser(asking, 'turns')).toBe(true);
    expect(needsUser(agent('b', { state: 'needs-permission' }), 'explicit')).toBe(true);
    // A restart that stopped it asks nothing of the user: it waits to be woken.
    expect(needsUser(agent('c', { state: 'stopped-by-restart', endedAt: at(5) }), 'explicit')).toBe(false);
  });

  it('counts a turn ended at the prompt as needing the user only when the inbox shows turns', () => {
    const done = agent('a', { state: 'waiting', finishedAt: at(3) });
    expect(stageOf([done], 'turns')).toBe('doing');
    // Started, so not To do, and nothing open: still Doing, quietly.
    expect(stageOf([done], 'explicit')).toBe('doing');
  });

  it('puts work whose pull request is open on Waiting: someone else has it', () => {
    expect(stageOf([agent('a', { finishedAt: at(3), pullRequests: [pr('open')] })], 'explicit')).toBe('waiting');
    expect(stageOf([agent('a', { pullRequests: [pr('draft')] }), agent('b')], 'explicit')).toBe('waiting');
    // Closed before its pull request merged, it still waits on review: never folded into Done.
    expect(stageOf([agent('a', { ...closed, pullRequests: [pr('open')] }), agent('b', closed)], 'explicit')).toBe('waiting');
  });

  it('puts work merged, or with every agent closed, on Done', () => {
    expect(stageOf([agent('a', { pullRequests: [pr('merged')] })], 'explicit')).toBe('done');
    expect(stageOf([agent('a', closed), agent('b', closed)], 'explicit')).toBe('done');
    // Stopped by the user, its harness exiting on the signal: done, as its tile says, not a failure.
    expect(stageOf([agent('a', { endedAt: at(30), exitCode: 143, state: 'done' })], 'explicit')).toBe('done');
    // A failure merged past is done with.
    expect(stageOf([agent('a', { state: 'failed', endedAt: at(5), exitCode: 1, pullRequests: [pr('merged')] })], 'explicit')).toBe('done');
    // One still at work pulls it back.
    expect(stageOf([agent('a', closed), agent('b', { state: 'running' })], 'explicit')).toBe('doing');
  });

  it('keeps merged work on Doing while one of its open agents waits on someone, its orchestrator too', () => {
    const toOrchestrator = { id: 1, reason: 'Part merged: what next?', at: at(4), to: 'orchestrator' as const, via: null };
    const waiting = agent('a', { state: 'waiting', finishedAt: at(3), ledBy: 'lead', flag: toOrchestrator, pullRequests: [pr('merged')] });
    expect(stageOf([waiting], 'explicit')).toBe('doing');
    expect(stageOf([waiting], 'turns')).toBe('doing');
    // Idle and finished, nobody asked: its work is over.
    expect(stageOf([agent('a', { state: 'waiting', finishedAt: at(3), ledBy: 'lead', pullRequests: [pr('merged')] })], 'explicit')).toBe('done');
    // A flag left on an agent that has closed holds nothing open.
    expect(stageOf([agent('a', { ...closed, flag: toOrchestrator, pullRequests: [pr('merged')] })], 'explicit')).toBe('done');
  });

  it('keeps merged work on Doing while one of its open agents is stopped mid-turn: at a permission prompt, or on a question', () => {
    const merged = { finishedAt: at(3), pullRequests: [pr('merged')] };
    expect(stageOf([agent('a', { ...merged, state: 'needs-permission' })], 'explicit')).toBe('doing');
    expect(stageOf([agent('a', { ...merged, state: 'waiting', askingMidTurn: true })], 'explicit')).toBe('doing');
    expect(stageOf([agent('a', { ...closed, ...merged }), agent('b', { state: 'waiting', askingMidTurn: true })], 'explicit')).toBe('doing');
    // At its prompt, its turn over: its work is over.
    expect(stageOf([agent('a', { ...merged, state: 'waiting' })], 'explicit')).toBe('done');
  });

  it('keeps work with one pull request merged and another still open on Waiting, not Done', () => {
    const idle = { state: 'waiting' as const, finishedAt: at(3) };
    expect(stageOf([agent('a', { ...idle, pullRequests: [pr('merged'), pr('open')] })], 'explicit')).toBe('waiting');
    expect(stageOf([agent('a', { ...idle, pullRequests: [pr('merged')] }), agent('b', { ...idle, pullRequests: [pr('draft')] })], 'explicit')).toBe('waiting');
    expect(stageOf([agent('a', { ...closed, pullRequests: [pr('merged'), pr('open')] })], 'explicit')).toBe('waiting');
    // A merged pull request alone, its agents idle and finished: its work is over.
    expect(stageOf([agent('a', { ...idle, pullRequests: [pr('merged')] })], 'explicit')).toBe('done');
  });

  it('keeps a failure on Doing while its real pull request is still open, though a part merged', () => {
    const crashed = { endedAt: at(30), exitCode: 1, state: 'failed' as const, finishedAt: at(3) };
    expect(stageOf([agent('a', { ...crashed, pullRequests: [pr('merged'), pr('open')] })], 'explicit')).toBe('doing');
    expect(stageOf([agent('a', { ...crashed, pullRequests: [pr('merged')] })], 'explicit')).toBe('done');
  });

  it('waits, as with an open pull request alone, while a part merged and its open agent waits on its orchestrator', () => {
    const toOrchestrator = { id: 1, reason: 'Part merged: what next?', at: at(4), to: 'orchestrator' as const, via: null };
    const builder = { state: 'waiting' as const, finishedAt: at(3), ledBy: 'lead', flag: toOrchestrator };
    expect(stageOf([agent('a', { ...builder, pullRequests: [pr('merged'), pr('open')] })], 'explicit')).toBe('waiting');
    expect(stageOf([agent('a', { ...builder, pullRequests: [pr('open')] })], 'explicit')).toBe('waiting');
  });

  it('puts work not started and waiting on no one on To do', () => {
    expect(stageOf([agent('a')], 'explicit')).toBe('todo');
    expect(stageOf([agent('a', { state: 'scheduled' })], 'explicit')).toBe('todo');
    expect(stageOf([agent('a', { state: 'hibernated', hibernated: { at: at(1), by: null, byId: null } })], 'explicit')).toBe('todo');
    // Paused after a turn has ended, its work has started: quiet on Doing.
    expect(stageOf([agent('a', { state: 'hibernated', hibernated: { at: at(9), by: null, byId: null }, finishedAt: at(5) })], 'explicit')).toBe('doing');
    // A pull request closed unmerged leaves it where its agents put it.
    expect(stageOf([agent('a', { pullRequests: [pr('closed')] })], 'explicit')).toBe('todo');
  });
});

/** A shelved zone's input over `agents`, every tile the default size and no card with a footer. */
describe('layoutShelves', () => {
  it('stacks each unit of work once, a reviewer with what it reviews, on the shelf its agents put it on', () => {
    const layout = layoutShelves(input(crew(), { pinned: new Set(['lead']) }));
    expect(layout.stacks.map(({ key, ticket, title, stage, members }) => ({ key, ticket, title, stage, members }))).toEqual([
      { key: 'agent:impl-4', ticket: null, title: 'impl-4', stage: 'todo', members: ['impl-4'] },
      // What needs the user goes first on its shelf, whenever its work started.
      { key: 'issue:ACME-2', ticket: 'ACME-2', title: 'Export CSV', stage: 'doing', members: ['impl-2'] },
      { key: 'issue:ACME-1', ticket: 'ACME-1', title: 'Login redirect', stage: 'doing', members: ['impl-1', 'rev-1'] },
      { key: 'agent:impl-3', ticket: null, title: 'impl-3', stage: 'waiting', members: ['impl-3'] },
      { key: 'agent:closed-5', ticket: null, title: 'closed-5', stage: 'done', members: ['closed-5'] },
    ]);
    expect(layout.stacks.find((stack) => stack.key === 'issue:ACME-2')?.needsYou).toBe(true);
    expect(layout.shelves.map((shelf) => [shelf.stage, shelf.count])).toEqual([
      ['todo', 1],
      ['doing', 2],
      ['waiting', 1],
      ['done', 1],
    ]);
  });

  it('stacks the agents an implementer started with it, but never a lead\'s crew with the lead', () => {
    const agents = [
      ...crew().map((each) => (each.role === 'implementer' && each.sessionId !== 'impl-4' ? { ...each, spawnedBy: 'lead' } : each)),
      agent('helper-4', { role: 'implementer', spawnedBy: 'impl-4', state: 'running', createdAt: at(7) }),
      agent('rev-4', { role: 'reviewer', spawnedBy: 'impl-4', createdAt: at(8) }),
    ];
    const members = (pinned: Set<string>) => layoutShelves(input(agents, { pinned })).stacks.map((stack) => stack.members);
    expect(members(new Set(['lead']))).toContainEqual(['impl-4', 'helper-4', 'rev-4']);
    // Freed from the head row, the lead is a stack of its own: its crew stays in theirs.
    expect(members(new Set())).toContainEqual(['lead']);
    expect(members(new Set())).toContainEqual(['impl-1', 'rev-1']);
  });

  it('pins the zone\'s leads top-left in the head row, then its shells; a lead freed is a stack like any other', () => {
    const pinned = layoutShelves(input(crew(), { pinned: new Set(['lead']), heads: ['shell:s1'] }));
    expect(pinned.head).toEqual([
      { key: 'agent:lead', x: 20, y: 44 },
      { key: 'shell:s1', x: 20 + 256 + 16, y: 44 },
    ]);
    expect(pinned.stacks.some((stack) => stack.members.includes('lead'))).toBe(false);
    // The shelves start below the head row.
    expect(pinned.shelves[0]!.y).toBe(44 + 136 + 40);

    const freed = layoutShelves(input(crew()));
    expect(freed.head).toEqual([]);
    expect(freed.stacks.find((stack) => stack.members.includes('lead'))?.stage).toBe('doing');
    expect(freed.shelves[0]!.y).toBe(20);
  });

  it('lays the shelves out left to right across the zone, Doing twice as wide, Waiting as rows, Done as one line until shown', () => {
    const layout = layoutShelves(input(crew(), { pinned: new Set(['lead']) }));
    const [todo, doing, waiting, done] = layout.shelves;
    const widths = shelfRows(1600, 20)[0]!.map((shelf) => shelf.width);
    expect(layout.shelves.map((shelf) => shelf.width)).toEqual(widths);
    expect(Math.abs(doing!.width - 2 * todo!.width)).toBeLessThanOrEqual(1);
    expect([todo!.x, doing!.x, waiting!.x, done!.x]).toEqual([20, 20 + widths[0]! + SHELF_GAP, doing!.x + widths[1]! + SHELF_GAP, waiting!.x + widths[2]! + SHELF_GAP]);
    expect(done!.x + done!.width + 20).toBeLessThanOrEqual(1600);
    const { columns, card } = doingColumns(doing!.width);
    expect(columns).toBeGreaterThanOrEqual(2);
    const [needs, redirect] = layout.stacks.filter((stack) => stack.stage === 'doing');
    expect(needs).toMatchObject({ x: doing!.x, width: card, placed: true });
    expect(redirect).toMatchObject({ x: doing!.x + card + CARD_GAP, y: needs!.y });
    // A row is as tall as its tallest card: two members.
    expect(needs!.height).toBe(cardHeight(2, false));
    expect(layout.stacks.find((stack) => stack.stage === 'waiting')).toMatchObject({ x: waiting!.x, width: waiting!.width, height: WAITING_ROW_HEIGHT });
    expect(layout.doneLine).toMatchObject({ x: done!.x, count: 1, shown: false });
    expect(layout.stacks.find((stack) => stack.stage === 'done')?.placed).toBe(false);

    const shown = layoutShelves(input(crew(), { pinned: new Set(['lead']), doneShown: true }));
    expect(shown.stacks.find((stack) => stack.stage === 'done')).toMatchObject({ x: done!.x, y: shown.doneLine!.y + shown.doneLine!.height + 12, width: done!.width, placed: true });
    expect(shown.size.height).toBeGreaterThanOrEqual(layout.size.height);
  });

  it('never lays its shelves out wider than the zone, at any width it can be resized to: from the least they fit in', () => {
    const least = layoutShelves(input([], { width: 0 })).size.width;
    for (let width = least; width <= 2400; width += 1) {
      expect(layoutShelves(input([], { width })).size.width, `at ${width}`).toBeLessThanOrEqual(width);
      for (const row of shelfRows(width, 20)) for (const shelf of row) expect(shelf.width).toBeGreaterThanOrEqual(MIN_SHELF_WIDTHS[shelf.stage]);
    }
  });

  it('keeps to a narrower zone: To do and Doing above Waiting and Done in two columns, the zone no wider', () => {
    const layout = layoutShelves(input(crew(), { pinned: new Set(['lead']), width: 840 }));
    const [todo, doing, waiting, done] = layout.shelves;
    expect(waiting!.x).toBe(todo!.x);
    expect(done!.x).toBe(doing!.x);
    expect(waiting!.y).toBeGreaterThan(Math.max(todo!.y + todo!.height, doing!.y + doing!.height));
    expect(doingColumns(doing!.width).columns).toBe(2);
    // Within the zone, but for rounding a pixel or two.
    expect(layout.size.width).toBeLessThanOrEqual(840);
    expect(layout.size.width).toBeGreaterThan(836);
    // Narrower still, each shelf at its least width: the zone is drawn as wide as that, never narrower.
    const narrow = layoutShelves(input(crew(), { width: 300 }));
    expect(narrow.size.width).toBe(20 + MIN_SHELF_WIDTHS.waiting + SHELF_GAP + MIN_SHELF_WIDTHS.doing + 20);
    expect(doingColumns(MIN_SHELF_WIDTHS.doing)).toEqual({ columns: 1, card: MIN_SHELF_WIDTHS.doing });
  });

  it('fans an open stack\'s tiles out below the shelves, over no card, moving nothing else', () => {
    const shut = layoutShelves(input(crew(), { pinned: new Set(['lead']) }));
    const open = layoutShelves(input(crew(), { pinned: new Set(['lead']), open: 'issue:ACME-1' }));
    const card = open.stacks.find((stack) => stack.key === 'issue:ACME-1')!;
    // Below every shelf, in the free space there: over no card.
    const below = Math.max(...open.shelves.map((shelf) => shelf.y + shelf.height)) + 12 + 24;
    expect(open.fanTop).toBe(below);
    expect(open.fan).toEqual([
      { key: tileSizeKey('agent', 'impl-1'), x: card.x, y: below },
      { key: tileSizeKey('agent', 'rev-1'), x: card.x + 256 + 16, y: below },
    ]);
    for (const stack of open.stacks.filter((each) => each.placed)) expect(stack.y + stack.height).toBeLessThan(below);
    expect(open.stacks).toEqual(shut.stacks);
    expect(open.size).toEqual(shut.size);
    // A stack folded away (Done, not shown) opens nothing.
    expect(layoutShelves(input(crew(), { open: 'agent:closed-5' })).fan).toEqual([]);
  });

  it('sizes the zone to hold its shelves and head row, with its padding', () => {
    const layout = layoutShelves(input(crew(), { pinned: new Set(['lead']) }));
    const done = layout.shelves.at(-1)!;
    expect(layout.size.width).toBe(done.x + done.width + 20);
    expect(layout.size.width).toBeLessThanOrEqual(1600);
    expect(layout.size.height).toBe(Math.max(...layout.shelves.map((shelf) => shelf.y + shelf.height)) + 20);
  });

  it('lays out the same board the same way, whatever order it is listed in', () => {
    const agents = crew();
    const once = layoutShelves(input(agents, { pinned: new Set(['lead']) }));
    expect(layoutShelves(input(agents.toReversed(), { pinned: new Set(['lead']) }))).toEqual(once);
    expect(layoutShelves(input([agents[3]!, ...agents.slice(0, 3), ...agents.slice(4)], { pinned: new Set(['lead']) }))).toEqual(once);
  });

  it('adds a new unit of work last on its shelf, leaving every card before it where it was', () => {
    const before = layoutShelves(input(crew(), { pinned: new Set(['lead']) }));
    const after = layoutShelves(input([...crew(), agent('impl-9', { state: 'running', createdAt: at(20) })], { pinned: new Set(['lead']) }));
    for (const stack of before.stacks) expect(after.stacks.find((each) => each.key === stack.key)).toEqual(stack);
    const added = after.stacks.find((stack) => stack.key === 'agent:impl-9')!;
    expect(added.stage).toBe('doing');
    // Last on Doing: after every card before it, in reading order.
    const doing = after.stacks.filter((stack) => stack.stage === 'doing');
    expect(doing.at(-1)).toEqual(added);
    for (const stack of doing.slice(0, -1)) expect(stack.y < added.y || (stack.y === added.y && stack.x < added.x)).toBe(true);
  });

  it('lists a card past four members as four lines and "+N more"', () => {
    expect(cardHeight(6, false)).toBe(cardHeight(4, false) + 22);
    expect(cardHeight(1, true)).toBe(cardHeight(1, false) + 20);
  });
});

describe("shelves under the zone's top row", () => {
  // A zone's clocks, queues and to-do lists: a row 96 px tall from its padding (20 at normal spacing), ending at 116.
  const rowBottom = 116;
  const tilesTop = rowBottom + 40;

  it('starts the head row under it, its tiles\' perch clear of it, and the shelves under that', () => {
    const layout = layoutShelves(input(crew(), { pinned: new Set(['lead']), heads: ['shell:s1'], rowBottom }));
    expect(layout.head).toEqual([
      { key: 'agent:lead', x: 20, y: tilesTop },
      { key: 'shell:s1', x: 20 + 256 + 16, y: tilesTop },
    ]);
    expect(layout.shelves[0]!.y).toBe(tilesTop + 136 + 40);
    expect(layout.size.height).toBeGreaterThan(tilesTop + 136 + 40);
  });

  it('starts the shelves under it, a lane gap clear, with no head row', () => {
    const layout = layoutShelves(input(crew(), { rowBottom }));
    expect(layout.shelves[0]!.y).toBe(rowBottom + 40);
  });

  it('draws as before with no row', () => {
    expect(layoutShelves(input(crew(), { rowBottom: null }))).toEqual(layoutShelves(input(crew())));
  });
});
