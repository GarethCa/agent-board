import { describe, expect, it } from 'vitest';
import type { IntakeFlow, IntakeGraph } from '@agent-board/daemon/protocol';
import { addStep } from './flow-board-edit';
import { FlowEdits } from './flow-edits';

const EMPTY: IntakeGraph = { sources: [], nodes: [] };

/** A daemon's flows as far as saving goes: a save made to an older version is refused in the daemon's words. */
function fakeDaemon() {
  const flows = new Map<string, IntakeFlow>([['f1', flowAt('f1', 1, EMPTY)], ['f2', flowAt('f2', 1, EMPTY)]]);
  const saves: { id: string; baseVersion: number; graph: IntakeGraph }[] = [];
  const failures: string[] = [];
  // Saves wait here while held, so a test can press keys while one is in flight.
  let held: (() => void)[] | null = null;
  let refusal: string | null = null;
  // Flows saved that the board doesn't list yet.
  const unlisted = new Set<string>();
  const edits = new FlowEdits({
    save: async (change) => {
      if (held !== null) await new Promise<void>((resolve) => held!.push(resolve));
      saves.push(change);
      const flow = flows.get(change.id)!;
      if (flow.version !== change.baseVersion) throw new Error(`intake flow ${change.id} is at version ${flow.version}, not ${change.baseVersion}: read it again and make the change there`);
      if (refusal !== null) throw new Error(refusal);
      const after = flowAt(change.id, flow.version + 1, change.graph);
      flows.set(change.id, after);
      return after;
    },
    create: async (graph, name) => {
      if (refusal !== null) throw new Error(refusal);
      const made = { ...flowAt('f9', 1, graph), ...(name === undefined ? {} : { name }) };
      flows.set('f9', made);
      unlisted.add('f9');
      return made;
    },
    listed: (flowId) => (unlisted.has(flowId) ? undefined : flows.get(flowId)),
    fail: (message) => failures.push(message),
    changed: () => {},
  });
  return {
    edits,
    flows,
    saves,
    failures,
    unlisted,
    /** Someone else saves flow `id`. */
    theirs(id: string, graph: IntakeGraph) {
      flows.set(id, flowAt(id, flows.get(id)!.version + 1, graph));
    },
    refuse(message: string | null) {
      refusal = message;
    },
    hold() {
      held = [];
    },
    release() {
      const waiting = held ?? [];
      held = null;
      for (const resolve of waiting) resolve();
    },
  };
}

function flowAt(id: string, version: number, graph: IntakeGraph): IntakeFlow {
  return { id, name: id === 'f1' ? 'Issues' : 'Support', version, graph } as IntakeFlow;
}

const withRule = (graph: IntakeGraph) => addStep(graph, 'rule').graph;
const withLimit = (graph: IntakeGraph) => addStep(graph, 'limit').graph;

describe('FlowEdits', () => {
  it('saves each change to the version shown, and undoes and redoes them as new versions', async () => {
    const daemon = fakeDaemon();
    await daemon.edits.change('f1', withRule);
    const ruled = daemon.flows.get('f1')!.graph;
    expect(daemon.saves.at(-1)).toMatchObject({ id: 'f1', baseVersion: 1 });
    await daemon.edits.undo();
    expect(daemon.flows.get('f1')).toMatchObject({ version: 3, graph: EMPTY });
    await daemon.edits.redo();
    expect(daemon.flows.get('f1')).toMatchObject({ version: 4, graph: ruled });
    expect(daemon.saves.map((save) => save.baseVersion)).toEqual([1, 2, 3]);
    expect(daemon.failures).toEqual([]);
  });

  it("refuses to undo over someone else's newer save, tells you, and forgets that flow's changes", async () => {
    const daemon = fakeDaemon();
    await daemon.edits.change('f1', withRule);
    const theirs = withLimit(EMPTY);
    daemon.theirs('f1', theirs);
    await daemon.edits.undo();
    expect(daemon.flows.get('f1')).toMatchObject({ version: 3, graph: theirs });
    expect(daemon.failures).toEqual(['Issues: Someone else saved this flow first. It shows their version now, and your change was not saved.']);
    expect(daemon.edits.history).toEqual({ undo: [], redo: [] });
  });

  it("refuses to redo over someone else's newer save", async () => {
    const daemon = fakeDaemon();
    await daemon.edits.change('f1', withRule);
    await daemon.edits.undo();
    daemon.theirs('f1', withLimit(EMPTY));
    await daemon.edits.redo();
    expect(daemon.flows.get('f1')!.version).toBe(4);
    expect(daemon.failures).toHaveLength(1);
    expect(daemon.edits.history.redo).toEqual([]);
  });

  it('undoes one change for each press, however quick, and keeps each to redo', async () => {
    const daemon = fakeDaemon();
    await daemon.edits.change('f1', withRule);
    await daemon.edits.change('f1', withLimit);
    void daemon.edits.undo();
    await daemon.edits.undo();
    expect(daemon.flows.get('f1')).toMatchObject({ version: 5, graph: EMPTY });
    expect(daemon.edits.history.undo).toEqual([]);
    expect(daemon.edits.history.redo).toHaveLength(2);
    expect(daemon.saves.map((save) => save.baseVersion)).toEqual([1, 2, 3, 4]);
  });

  it('undoes the change still saving when pressed during its save, and keeps the one before it', async () => {
    const daemon = fakeDaemon();
    await daemon.edits.change('f1', withRule);
    const ruled = daemon.flows.get('f1')!.graph;
    daemon.hold();
    void daemon.edits.change('f1', withLimit);
    const undone = daemon.edits.undo();
    daemon.release();
    await undone;
    expect(daemon.flows.get('f1')).toMatchObject({ version: 4, graph: ruled });
    expect(daemon.edits.history.undo).toHaveLength(1);
    expect(daemon.edits.history.redo).toHaveLength(1);
  });

  it('keeps a refused change shown with why, and makes the next change on top of it to the version it was made to', async () => {
    const daemon = fakeDaemon();
    daemon.refuse('step limit needs a line out');
    await daemon.edits.change('f1', withLimit);
    expect(daemon.edits.unsaved.get('f1')).toMatchObject({ baseVersion: 1, problem: { stepId: 'limit' } });
    daemon.refuse(null);
    await daemon.edits.change('f1', withRule);
    expect(daemon.saves.at(-1)!.baseVersion).toBe(1);
    expect(daemon.edits.unsaved.size).toBe(0);
    expect(daemon.flows.get('f1')!.graph.nodes.map((node) => node.kind)).toEqual(['outcome', 'limit', 'rule']);
  });

  it("drops a refused change once someone else saves its flow, rather than saving it over theirs", async () => {
    const daemon = fakeDaemon();
    daemon.refuse('step limit needs a line out');
    await daemon.edits.change('f1', withLimit);
    daemon.refuse(null);
    daemon.theirs('f1', EMPTY);
    daemon.edits.dropStale();
    expect(daemon.edits.unsaved.size).toBe(0);
    expect(daemon.failures).toEqual(["Issues was saved by someone else while your change to it wasn't saved: it shows theirs now."]);
  });

  it('refuses a change on top of a refused one once the version moved, even before the list says so', async () => {
    const daemon = fakeDaemon();
    daemon.refuse('step limit needs a line out');
    await daemon.edits.change('f1', withLimit);
    daemon.refuse(null);
    daemon.theirs('f1', EMPTY);
    await daemon.edits.change('f1', withRule);
    expect(daemon.flows.get('f1')).toMatchObject({ version: 2, graph: EMPTY });
    expect(daemon.edits.unsaved.size).toBe(0);
    expect(daemon.failures).toHaveLength(1);
  });

  it('takes back only the newest refused change on undo', async () => {
    const daemon = fakeDaemon();
    daemon.refuse('step limit needs a line out');
    await daemon.edits.change('f1', withLimit);
    await daemon.edits.change('f2', withLimit);
    await daemon.edits.undo();
    expect([...daemon.edits.unsaved.keys()]).toEqual(['f1']);
  });

  it('undoes a saved change made after a refused one before the refused one', async () => {
    const daemon = fakeDaemon();
    daemon.refuse('step limit needs a line out');
    await daemon.edits.change('f2', withLimit);
    daemon.refuse(null);
    await daemon.edits.change('f1', withRule);
    await daemon.edits.undo();
    expect(daemon.flows.get('f1')).toMatchObject({ version: 3, graph: EMPTY });
    expect([...daemon.edits.unsaved.keys()]).toEqual(['f2']);
    await daemon.edits.undo();
    expect(daemon.edits.unsaved.size).toBe(0);
    expect(daemon.flows.get('f1')!.version).toBe(3);
  });

  it('leaves nothing to redo once a change is made, even one refused, so redo never saves over it', async () => {
    const daemon = fakeDaemon();
    await daemon.edits.change('f1', withRule);
    await daemon.edits.undo();
    daemon.refuse('step limit needs a line out');
    await daemon.edits.change('f1', withLimit);
    daemon.refuse(null);
    await daemon.edits.redo();
    expect(daemon.edits.history.redo).toEqual([]);
    expect(daemon.flows.get('f1')!.version).toBe(3);
    expect(daemon.edits.unsaved.get('f1')!.problem.stepId).toBe('limit');
  });

  it('undoes and redoes a move as the newest change, with the saves before it, and a failed one is told, not kept', async () => {
    const daemon = fakeDaemon();
    const done: string[] = [];
    const aside = (name: string) => ({ undo: async () => done.push(`undo ${name}`), redo: async () => done.push(`redo ${name}`) });
    await daemon.edits.change('f1', withRule);
    await daemon.edits.aside('f1', aside('move'));
    expect(done).toEqual(['redo move']);
    await daemon.edits.undo();
    expect(done).toEqual(['redo move', 'undo move']);
    expect(daemon.flows.get('f1')!.version).toBe(2);
    await daemon.edits.undo();
    expect(daemon.flows.get('f1')).toMatchObject({ version: 3, graph: EMPTY });
    await daemon.edits.redo();
    await daemon.edits.redo();
    expect(done.at(-1)).toBe('redo move');
    await daemon.edits.aside(null, { undo: async () => undefined, redo: async () => Promise.reject(new Error('no board')) });
    expect(daemon.failures).toEqual(["The change wasn't saved. Try it again."]);
    expect(daemon.edits.history.undo).toHaveLength(2);
  });

  it('does what a change did besides its graph once the graph is saved, and takes both back together', async () => {
    const daemon = fakeDaemon();
    const done: string[] = [];
    await daemon.edits.change('f1', (graph) => ({ graph: withRule(graph), aside: { undo: async () => done.push('undo'), redo: async () => done.push('redo') } }));
    expect(done).toEqual(['redo']);
    await daemon.edits.undo();
    expect(done).toEqual(['redo', 'undo']);
    expect(daemon.flows.get('f1')!.graph).toEqual(EMPTY);
    // Refused, the rest isn't done, and the graph isn't kept for a later change to save without it.
    daemon.refuse('step rule needs a name');
    await daemon.edits.change('f1', (graph) => ({ graph: withRule(graph), aside: { undo: async () => done.push('undo'), redo: async () => done.push('redo') } }));
    expect(done).toEqual(['redo', 'undo']);
    expect(daemon.edits.unsaved.size).toBe(0);
    daemon.refuse(null);
    await daemon.edits.change('f1', withLimit);
    expect(daemon.flows.get('f1')!.graph.nodes.map((node) => node.kind)).toEqual(['outcome', 'limit']);
  });

  it('takes the graph back when the rest of a change fails, and records nothing', async () => {
    const daemon = fakeDaemon();
    await daemon.edits.change('f1', (graph) => ({ graph: withRule(graph), aside: { undo: async () => undefined, redo: async () => Promise.reject(new Error('no board')) } }));
    expect(daemon.flows.get('f1')).toMatchObject({ version: 3, graph: EMPTY });
    expect(daemon.edits.history.undo).toEqual([]);
    expect(daemon.failures).toEqual(["The change wasn't saved. Try it again."]);
  });

  it('leaves a change as it was when the rest of its undo or redo fails', async () => {
    const daemon = fakeDaemon();
    let broken = false;
    const step = async () => {
      if (broken) throw new Error('no board');
    };
    await daemon.edits.change('f1', (graph) => ({ graph: withRule(graph), aside: { undo: step, redo: step } }));
    const ruled = daemon.flows.get('f1')!.graph;
    broken = true;
    await daemon.edits.undo();
    expect(daemon.flows.get('f1')).toMatchObject({ version: 2, graph: ruled });
    expect(daemon.edits.history.undo).toHaveLength(1);
    broken = false;
    await daemon.edits.undo();
    broken = true;
    await daemon.edits.redo();
    expect(daemon.flows.get('f1')!.graph).toEqual(EMPTY);
    expect(daemon.edits.history.redo).toHaveLength(1);
  });

  it("goes past a deleted flow's moves to the change before them", async () => {
    const daemon = fakeDaemon();
    await daemon.edits.change('f2', withRule);
    await daemon.edits.aside('f1', { undo: async () => Promise.reject(new Error('no intake flow f1')), redo: async () => undefined });
    daemon.flows.delete('f1');
    await daemon.edits.undo();
    expect(daemon.flows.get('f2')!.graph).toEqual(EMPTY);
    expect(daemon.failures).toEqual([]);
  });

  it('makes a flow of a graph in one save, and none when it is refused', async () => {
    const daemon = fakeDaemon();
    const done: string[] = [];
    const make = () => ({ graph: withRule(EMPTY), aside: (id: string) => ({ undo: async () => done.push(`undo ${id}`), redo: async () => done.push(`redo ${id}`) }) });
    daemon.refuse('step rule must go to an outcome');
    expect(await daemon.edits.create(make)).toBeUndefined();
    expect(daemon.flows.size).toBe(2);
    expect(done).toEqual([]);
    daemon.refuse(null);
    expect((await daemon.edits.create(make))?.id).toBe('f9');
    await daemon.edits.undo();
    expect(daemon.flows.get('f9')!.graph).toEqual(EMPTY);
    expect(done).toEqual(['redo f9', 'undo f9']);
  });

  it('empties a flow it made when the steps fail to leave the loose ones, and says what was saved', async () => {
    const daemon = fakeDaemon();
    const make = () => ({ graph: withRule(EMPTY), aside: () => ({ undo: async () => undefined, redo: async () => Promise.reject(new Error('no board')) }) });
    expect((await daemon.edits.create(make))?.id).toBe('f9');
    expect(daemon.flows.get('f9')!.graph).toEqual(EMPTY);
    expect(daemon.edits.history.undo).toEqual([]);
    expect(daemon.failures.at(-1)).toBe("The steps weren't joined, and are still in no flow. Try it again. The new flow, Support, was made empty.");
  });

  it('says a flow it made holds the steps too when it fails to empty it, and undo empties it', async () => {
    const daemon = fakeDaemon();
    const fails = async () => {
      daemon.refuse('no daemon');
      throw new Error('no board');
    };
    await daemon.edits.create(() => ({ graph: withRule(EMPTY), aside: () => ({ undo: async () => undefined, redo: fails }) }));
    expect(daemon.failures.at(-1)).toBe("The steps weren't joined, and are still in no flow. Try it again. The new flow, Support, holds a copy of each: undo empties it.");
    daemon.refuse(null);
    await daemon.edits.undo();
    expect(daemon.flows.get('f9')!.graph).toEqual(EMPTY);
  });

  it('leaves nothing to undo, and says so, when someone else changed the flow before it could be emptied', async () => {
    const daemon = fakeDaemon();
    const fails = async () => {
      daemon.theirs('f9', withLimit(EMPTY));
      throw new Error('no board');
    };
    await daemon.edits.create(() => ({ graph: withRule(EMPTY), aside: () => ({ undo: async () => undefined, redo: fails }) }));
    expect(daemon.edits.history.undo).toEqual([]);
    expect(daemon.failures.at(-1)).toBe("The steps weren't joined, and are still in no flow. Try it again. The new flow, Support, holds a copy of each, and someone else has changed it since.");
    await daemon.edits.undo();
    expect(daemon.flows.get('f9')!.graph).toEqual(withLimit(EMPTY));
  });

  it('makes a named flow of a whole graph, which undo empties and redo brings back', async () => {
    const daemon = fakeDaemon();
    const graph = withRule(EMPTY);
    expect(await daemon.edits.add(graph, 'Incidents')).toMatchObject({ id: 'f9', name: 'Incidents' });
    await daemon.edits.undo();
    expect(daemon.flows.get('f9')!.graph).toEqual(EMPTY);
    await daemon.edits.redo();
    expect(daemon.flows.get('f9')!.graph).toEqual(graph);
  });

  it('leaves nothing to undo for a flow made empty, or one that was refused, which it tells', async () => {
    const daemon = fakeDaemon();
    await daemon.edits.add(EMPTY);
    expect(daemon.edits.history.undo).toEqual([]);
    daemon.refuse('no daemon');
    expect(await daemon.edits.add(withRule(EMPTY))).toBeUndefined();
    expect(daemon.edits.history.undo).toEqual([]);
    expect(daemon.failures.at(-1)).toContain("The flow wasn't made");
  });

  it('changes a flow it made before the list has it', async () => {
    const daemon = fakeDaemon();
    const made = flowAt('f3', 1, EMPTY);
    daemon.flows.set('f3', made);
    daemon.unlisted.add('f3');
    await daemon.edits.change('f3', withRule);
    expect(daemon.saves).toEqual([]);
    daemon.edits.made(made);
    await daemon.edits.change('f3', withRule);
    expect(daemon.saves.at(-1)).toMatchObject({ id: 'f3', baseVersion: 1 });
  });
});
