// The user's edits to a flow board's flows, without React: each saved as a new version of its flow, made to the
// version it was made to (an undo or redo, to the version this window last saved); a save someone else beat is refused
// and theirs shown; a refused one stays with why. One save at a time, and undo and redo read the history only once the
// saves before them are done.
import type { IntakeFlow, IntakeGraph } from '@agent-board/daemon/protocol';
import { forgetFlow, historyMoved, historyStep, NO_HISTORY, recorded, saveProblem, type EditHistory, type FlowChange, type SaveProblem } from './flow-board-edit';

/** A change to a flow that wasn't saved: the graph it would have, why it was refused, and the version it was made to. */
export interface UnsavedEdit {
  graph: IntakeGraph;
  problem: SaveProblem;
  baseVersion: number;
}

/** What the edits reach outside: the daemon's save, the flows as listed, and the user. */
export interface FlowEditsPorts {
  save(change: { id: string; baseVersion: number; name: string; graph: IntakeGraph }): Promise<IntakeFlow>;
  /** Flow `flowId` as the board lists it; undefined once it is deleted. */
  listed(flowId: string): IntakeFlow | undefined;
  fail(message: string): void;
  /** The unsaved edits or the history changed. */
  changed(): void;
}

export class FlowEdits {
  /** Each flow's change that wasn't saved, the newest last. Replaced, never changed in place. */
  unsaved: ReadonlyMap<string, UnsavedEdit> = new Map();
  history: EditHistory = NO_HISTORY;
  // A flow as this window last saved it: newer than the list until the daemon's event for it comes.
  private readonly saved = new Map<string, IntakeFlow>();
  private queue: Promise<void> = Promise.resolve();
  // When each saved change and each unsaved edit was made, so undo takes back whichever is newest.
  private clock = 0;
  private readonly changedAt = new WeakMap<FlowChange, number>();
  private readonly unsavedAt = new Map<string, number>();
  private readonly ports: FlowEditsPorts;

  constructor(ports: FlowEditsPorts) {
    this.ports = ports;
  }

  /** Makes a change to flow `flowId`'s graph (its unsaved one, if it has one) and saves it; `make` returns null for none. */
  change(flowId: string, make: (graph: IntakeGraph) => IntakeGraph | null): Promise<void> {
    return this.queued(async () => {
      const flow = this.current(flowId);
      if (flow === undefined) return;
      const pending = this.unsaved.get(flowId);
      const graph = make(pending?.graph ?? flow.graph);
      if (graph === null) return;
      // A new change, saved or not, leaves nothing to redo: redo would save over it.
      if (this.history.redo.length > 0) this.setHistory({ undo: this.history.undo, redo: [] });
      const after = await this.write(flow, graph, pending?.baseVersion ?? flow.version);
      if (after === undefined) return;
      const change = { flowId, before: flow.graph, after: graph };
      this.changedAt.set(change, ++this.clock);
      this.setHistory(recorded(this.history, change));
    });
  }

  /** Takes back the newest change: a change that wasn't saved is dropped, a saved one is undone as a new version. */
  undo(): Promise<void> {
    return this.queued(async () => {
      const unsaved = [...this.unsaved.keys()].at(-1);
      const saved = this.history.undo.at(-1);
      const unsavedNewer = unsaved !== undefined && (saved === undefined || (this.unsavedAt.get(unsaved) ?? 0) > (this.changedAt.get(saved) ?? 0));
      if (unsavedNewer) this.setUnsaved(unsaved, null);
      else await this.move('undo');
    });
  }

  redo(): Promise<void> {
    return this.queued(() => this.move('redo'));
  }

  /** Drops each unsaved edit made to a version older than its flow's now: it would take back what came since. */
  dropStale(): void {
    for (const [flowId, edit] of this.unsaved) {
      const flow = this.current(flowId);
      if (flow !== undefined && flow.version === edit.baseVersion) continue;
      this.setUnsaved(flowId, null);
      if (flow !== undefined) this.ports.fail(`${flow.name} was saved by someone else while your change to it wasn't saved: it shows theirs now.`);
    }
  }

  private queued(task: () => Promise<void>): Promise<void> {
    this.queue = this.queue.then(task, task);
    return this.queue;
  }

  private current(flowId: string): IntakeFlow | undefined {
    const listed = this.ports.listed(flowId);
    const mine = this.saved.get(flowId);
    if (listed === undefined) return undefined;
    return mine !== undefined && mine.version > listed.version ? mine : listed;
  }

  private async move(way: 'undo' | 'redo') {
    const step = historyStep(this.history, way);
    if (step === undefined) return;
    const flow = this.current(step.flowId);
    // Made to the version this window last saved: a flow saved by anyone since is refused, not overwritten.
    const mine = this.saved.get(step.flowId);
    if (flow === undefined || mine === undefined) {
      this.setHistory(forgetFlow(this.history, step.flowId));
      return;
    }
    const after = await this.write(flow, step.graph, mine.version);
    if (after === undefined) return;
    // A change redone is made again now.
    const redone = way === 'redo' ? this.history.redo.at(-1) : undefined;
    if (redone !== undefined) this.changedAt.set(redone, ++this.clock);
    this.setHistory(historyMoved(this.history, way));
  }

  /** Saves `graph` as `flow`'s next version, made to `baseVersion`; the flow saved, or undefined when it was refused. */
  private async write(flow: IntakeFlow, graph: IntakeGraph, baseVersion: number): Promise<IntakeFlow | undefined> {
    try {
      const after = await this.ports.save({ id: flow.id, baseVersion, name: flow.name, graph });
      this.saved.set(flow.id, after);
      this.setUnsaved(flow.id, null);
      return after;
    } catch (error) {
      const problem = saveProblem(error instanceof Error ? error.message : String(error), graph);
      if (problem.conflict) {
        // Theirs is shown as it comes; undo would take back their change, not this window's.
        this.saved.delete(flow.id);
        this.setUnsaved(flow.id, null);
        this.setHistory(forgetFlow(this.history, flow.id));
        this.ports.fail(`${flow.name}: ${problem.text}`);
        return undefined;
      }
      this.setUnsaved(flow.id, { graph, problem, baseVersion });
      if (problem.stepId === null) this.ports.fail(`${flow.name} wasn't saved: ${problem.text}`);
      return undefined;
    }
  }

  private setUnsaved(flowId: string, edit: UnsavedEdit | null) {
    if (edit === null && !this.unsaved.has(flowId)) return;
    const after = new Map(this.unsaved);
    // Set again, not in place: the newest is last.
    after.delete(flowId);
    this.unsavedAt.delete(flowId);
    if (edit !== null) {
      after.set(flowId, edit);
      this.unsavedAt.set(flowId, ++this.clock);
    }
    this.unsaved = after;
    this.ports.changed();
  }

  private setHistory(history: EditHistory) {
    this.history = history;
    this.ports.changed();
  }
}
