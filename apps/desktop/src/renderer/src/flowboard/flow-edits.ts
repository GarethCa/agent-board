// The user's edits to a flow board's flows, without React: each saved as a new version of its flow, made to the
// version it was made to (an undo or redo, to the version this window last saved); a save someone else beat is refused
// and theirs shown; a refused one stays with why. One save at a time, and undo and redo read the history only once the
// saves before them are done.
import type { IntakeFlow, IntakeGraph } from '@agent-board/daemon/protocol';
import { forgetFlow, historyMoved, historyStep, NO_HISTORY, recorded, type Aside, type EditHistory, type HistoryEntry } from './flow-board-edit';
import { asideLine, problemLine, saveProblem, type SaveProblem } from './flow-board-problems';

/** A change to a flow that wasn't saved: the graph it would have, why it was refused, and the version it was made to. */
export interface UnsavedEdit {
  graph: IntakeGraph;
  problem: SaveProblem;
  baseVersion: number;
}

/** What the edits reach outside: the daemon's save, the flows as listed, and the user. */
export interface FlowEditsPorts {
  save(change: { id: string; baseVersion: number; name: string; graph: IntakeGraph }): Promise<IntakeFlow>;
  /** Makes a new flow of `graph`, called `name` or by a name of its own. */
  create(graph: IntakeGraph, name?: string): Promise<IntakeFlow>;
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
  private readonly changedAt = new WeakMap<HistoryEntry, number>();
  // Flows this window made that the list may not have yet.
  private readonly mine = new Set<string>();
  private readonly unsavedAt = new Map<string, number>();
  private readonly ports: FlowEditsPorts;

  constructor(ports: FlowEditsPorts) {
    this.ports = ports;
  }

  /**
   * Makes a change to flow `flowId`'s graph (its unsaved one, if it has one) and saves it; `make` returns null for none.
   * A change that does more than its graph returns that too, as an aside, done once the graph is saved. Such a change is
   * made whole or not at all: refused, it isn't kept unsaved, and an aside that fails takes the graph back.
   */
  change(flowId: string, make: (graph: IntakeGraph) => IntakeGraph | { graph: IntakeGraph; aside: Aside } | null): Promise<void> {
    return this.queued(async () => {
      const flow = this.current(flowId);
      if (flow === undefined) return;
      const pending = this.unsaved.get(flowId);
      const made = make(pending?.graph ?? flow.graph);
      if (made === null) return;
      const { graph, aside } = 'aside' in made ? made : { graph: made, aside: undefined };
      // A new change, saved or not, leaves nothing to redo: redo would save over it.
      if (this.history.redo.length > 0) this.setHistory({ undo: this.history.undo, redo: [] });
      const after = await this.write(flow, graph, pending?.baseVersion ?? flow.version, aside === undefined);
      if (after === undefined) return;
      const whole = aside !== undefined && (await this.done(aside.redo));
      if (aside !== undefined && !whole) {
        const back = await this.write(after, flow.graph, after.version, false);
        if (back !== undefined) {
          // The refused change it was made on top of is shown again, as it was.
          if (pending !== undefined) this.setUnsaved(flowId, { ...pending, baseVersion: back.version });
          return;
        }
      }
      this.record({ flowId, before: flow.graph, after: graph, ...(whole ? { aside } : {}) });
    });
  }

  /**
   * Makes a new flow of steps in no flow, with the aside that takes them out of there; the flow, or undefined when it
   * wasn't made. Undo empties it. No flow can be deleted, so where the aside fails it is emptied, and the user told.
   */
  async create(make: () => { graph: IntakeGraph; aside(flowId: string): Aside } | null): Promise<IntakeFlow | undefined> {
    let flow: IntakeFlow | undefined;
    await this.queued(async () => {
      const made = make();
      if (made === null) return;
      flow = await this.make(made.graph);
      if (flow === undefined) return;
      const aside = made.aside(flow.id);
      const empty: IntakeGraph = { sources: [], nodes: [] };
      try {
        await aside.redo();
        this.record({ flowId: flow.id, before: empty, after: flow.graph, aside });
      } catch (error) {
        const emptied = (await this.write(flow, empty, flow.version, false)) !== undefined;
        // Refused because someone else changed it first, it is theirs now, and no longer `saved`: undo would do nothing.
        const theirs = !emptied && !this.saved.has(flow.id);
        if (!emptied && !theirs) this.record({ flowId: flow.id, before: empty, after: flow.graph });
        const left = emptied ? 'was made empty' : theirs ? 'holds a copy of each, and someone else has changed it since' : 'holds a copy of each: undo empties it';
        // Told last, over what the emptying said: the one toast shows the newest.
        this.ports.fail(`The steps weren't joined, and are still in no flow. ${asideLine(error instanceof Error ? error.message : String(error))} The new flow, ${flow.name}, ${left}.`);
      }
    });
    return flow;
  }

  /** Makes a new flow of `graph`, called `name` if given, kept to undo, which empties it; one that fails is told. */
  async add(graph: IntakeGraph, name?: string): Promise<IntakeFlow | undefined> {
    let flow: IntakeFlow | undefined;
    await this.queued(async () => {
      flow = await this.make(graph, name);
      // One made empty is as undo would leave it.
      if (flow !== undefined && graph.sources.length + graph.nodes.length > 0) this.record({ flowId: flow.id, before: { sources: [], nodes: [] }, after: flow.graph });
    });
    return flow;
  }

  private async make(graph: IntakeGraph, name?: string): Promise<IntakeFlow | undefined> {
    try {
      const flow = await this.ports.create(graph, name);
      this.made(flow);
      return flow;
    } catch (error) {
      this.ports.fail(`The flow wasn't made: ${problemLine(saveProblem(error instanceof Error ? error.message : String(error), graph))}`);
      return undefined;
    }
  }

  /** Does a change to no graph, where steps sit or the loose steps, and keeps it to undo; whether it went. One that fails is told. */
  async aside(flowId: string | null, aside: Aside): Promise<boolean> {
    let went = false;
    await this.queued(async () => {
      if (this.history.redo.length > 0) this.setHistory({ undo: this.history.undo, redo: [] });
      went = await this.done(aside.redo);
      if (went) this.record({ flowId, aside });
    });
    return went;
  }

  /** A flow this window just made: changed before the list has it. */
  made(flow: IntakeFlow): void {
    this.mine.add(flow.id);
    this.saved.set(flow.id, flow);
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

  private record(change: HistoryEntry) {
    this.changedAt.set(change, ++this.clock);
    this.setHistory(recorded(this.history, change));
  }

  /** Runs `step`; whether it went, telling the user why not when it didn't. */
  private async done(step: () => Promise<unknown>): Promise<boolean> {
    try {
      await step();
      return true;
    } catch (error) {
      this.ports.fail(`The change wasn't saved. ${asideLine(error instanceof Error ? error.message : String(error))}`);
      return false;
    }
  }

  private current(flowId: string): IntakeFlow | undefined {
    const listed = this.ports.listed(flowId);
    const mine = this.saved.get(flowId);
    if (listed === undefined) return this.mine.has(flowId) ? mine : undefined;
    this.mine.delete(flowId);
    return mine !== undefined && mine.version > listed.version ? mine : listed;
  }

  private async move(way: 'undo' | 'redo'): Promise<void> {
    const step = historyStep(this.history, way);
    if (step === undefined) return;
    if (step.flowId !== null && this.current(step.flowId) === undefined) {
      // Its flow was deleted: the next change is what is left to take that way.
      this.setHistory(forgetFlow(this.history, step.flowId));
      return this.move(way);
    }
    if (step.graph === null || step.flowId === null) {
      if (step.aside !== null && !(await this.done(step.aside[way]))) return;
      this.moved(way);
      return;
    }
    const flow = this.current(step.flowId);
    // Made to the version this window last saved: a flow saved by anyone since is refused, not overwritten.
    const mine = this.saved.get(step.flowId);
    if (flow === undefined || mine === undefined) {
      this.setHistory(forgetFlow(this.history, step.flowId));
      return;
    }
    const { aside } = step;
    if (aside === null) {
      if ((await this.write(flow, step.graph, mine.version)) !== undefined) this.moved(way);
      return;
    }
    // Both halves or neither, and a joined step in both its flow and the loose steps between them, never in neither.
    if (way === 'undo') {
      if (!(await this.done(aside.undo))) return;
      if ((await this.write(flow, step.graph, mine.version, false)) === undefined) {
        await this.done(aside.redo);
        return;
      }
    } else {
      const after = await this.write(flow, step.graph, mine.version, false);
      if (after === undefined) return;
      if (!(await this.done(aside.redo))) {
        await this.write(after, flow.graph, after.version, false);
        return;
      }
    }
    this.moved(way);
  }

  private moved(way: 'undo' | 'redo') {
    // A change redone is made again now.
    const redone = way === 'redo' ? this.history.redo.at(-1) : undefined;
    if (redone !== undefined) this.changedAt.set(redone, ++this.clock);
    this.setHistory(historyMoved(this.history, way));
  }

  /**
   * Saves `graph` as `flow`'s next version, made to `baseVersion`; the flow saved, or undefined when it was refused. A
   * refused one stays shown with why, unless not to `keep` it: then it is only told.
   */
  private async write(flow: IntakeFlow, graph: IntakeGraph, baseVersion: number, keep = true): Promise<IntakeFlow | undefined> {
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
        this.ports.fail(`${flow.name}: ${problemLine(problem)}`);
        return undefined;
      }
      if (keep) this.setUnsaved(flow.id, { graph, problem, baseVersion });
      if (problem.stepId === null || !keep) this.ports.fail(`${flow.name} wasn't saved: ${problemLine(problem)}`);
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
