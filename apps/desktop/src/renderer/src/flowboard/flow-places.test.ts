import { describe, expect, it } from 'vitest';
import type { IntakeFlow, IntakeGraph } from '@agent-board/daemon/protocol';
import { addLoose, addStep, type LooseSteps } from './flow-board-edit';
import { flowBoardLayout, LOOSE_FLOW } from './flow-board-layout';
import { drawnPlaces, FlowPlaces, withMove, type Places } from './flow-places';

const EMPTY: IntakeGraph = { sources: [], nodes: [] };
const NONE: LooseSteps = { graph: EMPTY, places: {} };
const AT = { x: 500, y: 40 };

const flowAt = (id: string, graph: IntakeGraph, places: Places = {}) => ({ id, name: id, color: null, paused: false, version: 1, graph, places }) as unknown as IntakeFlow;

/** Two flows with no places saved, one above the other, and the loose steps `loose`. */
function board(loose: LooseSteps | null = NONE) {
  const flows = ['f1', 'f2'].map((id) => flowAt(id, addStep(EMPTY, 'rule').graph));
  const saved = { loose, flows: new Map<string, Places>(flows.map((flow) => [flow.id, {}])) };
  let broken: string | null = null;
  const places = new FlowPlaces({
    // What the board lists never catches up here: the edits must go by what was saved.
    listed: (id) => (id === 'f1' || id === 'f2' ? {} : undefined),
    arrange: async (id, after) => {
      if (broken === 'arrange') throw new Error('no flow');
      saved.flows.set(id, after);
      return { places: after };
    },
    setLoose: async (after) => {
      if (broken === 'setLoose') throw new Error('no board');
      saved.loose = after;
      return after;
    },
  });
  if (loose !== null) places.heardLoose(loose);
  const layout = flowBoardLayout(flows, '#4c6ef5', loose ?? NONE);
  return { places, saved, flows, layout, drawn: drawnPlaces(layout), break: (what: string | null) => (broken = what) };
}

const nodesOf = (at: ReturnType<typeof board>, flowId: string) => at.layout.lanes.find((lane) => lane.flowId === flowId)!.nodes;
const ids = (loose: LooseSteps | null) => [...loose!.graph.sources, ...loose!.graph.nodes].map((step) => step.id);
const looseAt = (id: string, at = { x: 0, y: 0 }) => ({ flowId: LOOSE_FLOW, id, ...at });

describe('moving a step', () => {
  it('leaves every other step of every flow where it was drawn, and undo puts only it back', async () => {
    const at = board();
    const step = nodesOf(at, 'f1').find((node) => node.id === 'rule')!;
    const far = { x: step.x, y: step.y + 900 };
    const move = at.places.move(step, far, at.drawn);
    await move.redo();
    expect(at.saved.flows.get('f1')).toEqual({ ...at.drawn.get('f1'), rule: far });
    expect(at.saved.flows.get('f2')).toEqual(at.drawn.get('f2'));
    const after = flowBoardLayout(at.flows.map((flow) => ({ ...flow, places: at.saved.flows.get(flow.id)! })), '#4c6ef5', NONE);
    expect(drawnPlaces(after).get('f2')).toEqual(at.drawn.get('f2'));
    await move.undo();
    expect(at.saved.flows.get('f1')).toEqual(at.drawn.get('f1'));
  });

  it('draws the board while it is dragged as its save leaves it', () => {
    const at = board();
    const step = nodesOf(at, 'f1')[0]!;
    const moved = withMove(at.flows, NONE, at.drawn, step, AT);
    const drawn = drawnPlaces(flowBoardLayout(moved.flows, '#4c6ef5', moved.loose));
    expect(drawn.get('f1')).toEqual({ ...at.drawn.get('f1'), [step.id]: AT });
    expect(drawn.get('f2')).toEqual(at.drawn.get('f2'));
  });

  it('keeps a move made from the same drawing just before it', async () => {
    const at = board();
    const [first, second] = nodesOf(at, 'f1');
    const moves = [at.places.move(first!, AT, at.drawn), at.places.move(second!, { x: 9, y: 9 }, at.drawn)];
    for (const move of moves) await move.redo();
    expect(at.saved.flows.get('f1')).toMatchObject({ [first!.id]: AT, [second!.id]: { x: 9, y: 9 } });
    await moves[1]!.undo();
    expect(at.saved.flows.get('f1')).toMatchObject({ [first!.id]: AT, [second!.id]: at.drawn.get('f1')![second!.id] });
  });
});

describe('loose steps', () => {
  it('refuses to change them before they are read, so none saved are lost', async () => {
    const at = board(null);
    await expect(at.places.add('rule', AT).redo()).rejects.toThrow("aren't read yet");
    expect(at.saved.loose).toBeNull();
    const there = addLoose(NONE, 'router', AT).loose;
    at.places.heardLoose(there);
    await at.places.add('rule', AT).redo();
    expect(ids(at.saved.loose)).toEqual(['router', 'rule']);
  });

  it('keeps each of several quick adds, and undo takes back one, whatever came since', async () => {
    const at = board();
    const adds = [at.places.add('rule', AT), at.places.add('rule', { x: 1, y: 2 })];
    for (const add of adds) await add.redo();
    const [one, two] = ids(at.saved.loose);
    await adds[0]!.undo();
    expect(ids(at.saved.loose)).toEqual([two]);
    await adds[0]!.redo();
    expect(ids(at.saved.loose)).toEqual([two, one]);
    expect(at.saved.loose!.places[one!]).toEqual(AT);
  });

  it('redoes nothing when its undo took nothing back, as the step had gone into a flow', async () => {
    const at = board();
    const add = at.places.add('queue', AT);
    await add.redo();
    const id = ids(at.saved.loose)[0]!;
    const rule = nodesOf(at, 'f1').find((node) => node.id === 'rule')!;
    await at.places.join(at.flows[0]!.graph, [rule, looseAt(id, AT)], null, at.drawn)!.aside('f1').redo();
    await add.undo();
    await add.redo();
    expect(at.saved.loose).toEqual(NONE);
  });

  it('redoes nothing when the step it added again has gone since', async () => {
    const at = board();
    const add = at.places.add('queue', AT);
    await add.redo();
    await add.undo();
    await add.redo();
    await at.places.remove(looseAt(ids(at.saved.loose)[0]!)).redo();
    await add.undo();
    await add.redo();
    expect(at.saved.loose).toEqual(NONE);
  });

  it('moves one and back, and leaves one gone since gone', async () => {
    const at = board(addLoose(NONE, 'rule', AT).loose);
    const move = at.places.move(looseAt('rule', AT), { x: 7, y: 8 }, at.drawn);
    await move.redo();
    expect(at.saved.loose!.places).toEqual({ rule: { x: 7, y: 8 } });
    await move.undo();
    expect(at.saved.loose!.places).toEqual({ rule: AT });
    await at.places.remove(looseAt('rule')).redo();
    await move.redo();
    expect(at.saved.loose).toEqual(NONE);
  });

  it('deletes one and puts it back at its place', async () => {
    const there = addLoose(NONE, 'rule', AT).loose;
    const at = board(there);
    const remove = at.places.remove(looseAt('rule'));
    await remove.redo();
    expect(at.saved.loose).toEqual(NONE);
    await remove.undo();
    expect(at.saved.loose).toEqual(there);
  });
});

describe('joining', () => {
  it("puts a loose step in the other's flow at its place, out of the loose ones, and back", async () => {
    const there = addLoose(NONE, 'queue', AT).loose;
    const at = board(there);
    const rule = nodesOf(at, 'f1').find((node) => node.id === 'rule')!;
    const id = ids(there)[0]!;
    const joined = at.places.join(at.flows[0]!.graph, [rule, looseAt(id, AT)], null, at.drawn)!;
    const aside = joined.aside('f1');
    await aside.redo();
    expect(joined.graph.nodes).toHaveLength(at.flows[0]!.graph.nodes.length + 1);
    expect(at.saved.loose).toEqual(NONE);
    expect(at.saved.flows.get('f1')).toEqual({ ...at.drawn.get('f1'), [id]: AT });
    expect(at.saved.flows.get('f2')).toEqual(at.drawn.get('f2'));
    await aside.undo();
    expect(at.saved.loose).toEqual(there);
  });

  it('makes one graph of two loose steps', async () => {
    const there = addLoose(addLoose(NONE, 'rule', AT).loose, 'queue', { x: 900, y: 40 }).loose;
    const at = board(there);
    const [from, to] = ids(there);
    const joined = at.places.join(EMPTY, [looseAt(from!), looseAt(to!)], null, at.drawn)!;
    expect(joined.graph.nodes.map((node) => node.kind).sort()).toEqual(['outcome', 'outcome', 'rule']);
    await joined.aside('f9').redo();
    expect(at.saved.flows.get('f9')).toEqual({ [from!]: AT, [to!]: { x: 900, y: 40 } });
    expect(at.saved.loose).toEqual(NONE);
  });

  it('leaves the step loose when its place in the flow fails to save', async () => {
    const there = addLoose(NONE, 'queue', AT).loose;
    const at = board(there);
    const rule = nodesOf(at, 'f1').find((node) => node.id === 'rule')!;
    at.break('arrange');
    await expect(at.places.join(at.flows[0]!.graph, [rule, looseAt(ids(there)[0]!, AT)], null, at.drawn)!.aside('f1').redo()).rejects.toThrow('no flow');
    expect(at.saved.loose).toEqual(there);
  });

  it('is none when the line can\'t be drawn', () => {
    const there = addLoose(NONE, 'queue', AT).loose;
    const at = board(there);
    const rule = nodesOf(at, 'f1').find((node) => node.id === 'rule')!;
    expect(at.places.join(at.flows[0]!.graph, [looseAt(ids(there)[0]!), rule], null, at.drawn)).toBeNull();
  });
});
