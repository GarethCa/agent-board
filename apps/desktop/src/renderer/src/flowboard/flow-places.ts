// Where a flow board's steps sit and which are in no flow, without React: each edit as an aside (`flow-board-edit.ts`)
// that reads what is saved when it runs, not when it was asked for, and whose undo takes back that one edit. Quick
// edits queued behind a slow save, and undos past someone else's, then keep every other step as it is.
import type { IntakeFlow, IntakeGraph, IntakeNode, IntakePlace, IntakeSource } from '@agent-board/daemon/protocol';
import { addLoose, insertLoose, joinLoose, joinSteps, takeLoose, type AddKind, type Aside, type LooseSteps } from './flow-board-edit';
import { LOOSE_FLOW, type FlowBoardLayout, type FlowBoardNode } from './flow-board-layout';

export type Places = Readonly<Record<string, IntakePlace>>;
/** Where every step of each flow is drawn, by flow. */
export type DrawnPlaces = ReadonlyMap<string, Places>;
/** A step as a join or a move names it: its flow (`LOOSE_FLOW` for none), its id, and where it is drawn. */
export type StepAt = Pick<FlowBoardNode, 'flowId' | 'id' | 'x' | 'y'>;

export const drawnPlaces = (layout: FlowBoardLayout): DrawnPlaces =>
  new Map(layout.lanes.map((lane) => [lane.flowId, Object.fromEntries(lane.nodes.map((node) => [node.id, { x: node.x, y: node.y }]))]));

/** The board with `step` at `at`, as a drag draws it and its save leaves it: every other step stays where it is drawn. */
export function withMove(flows: readonly IntakeFlow[], loose: LooseSteps, drawn: DrawnPlaces, step: Pick<StepAt, 'flowId' | 'id'>, at: IntakePlace): { flows: IntakeFlow[]; loose: LooseSteps } {
  return {
    flows: flows.map((flow) => ({ ...flow, places: { ...drawn.get(flow.id), ...flow.places, ...(flow.id === step.flowId ? { [step.id]: at } : {}) } })),
    loose: step.flowId === LOOSE_FLOW ? { ...loose, places: { ...loose.places, [step.id]: at } } : loose,
  };
}

export interface FlowPlacesPorts {
  /** Flow `flowId`'s places as the board lists them; undefined once it is deleted. */
  listed(flowId: string): Places | undefined;
  arrange(flowId: string, places: Places): Promise<{ places: Places }>;
  setLoose(loose: LooseSteps): Promise<LooseSteps>;
}

export class FlowPlaces {
  /** The loose steps as last saved or heard; null until they are read, when none can be changed. */
  private loose: LooseSteps | null = null;
  // Each flow's places as last saved or heard: newer than the list, which waits to be drawn.
  private readonly heard = new Map<string, Places>();
  private readonly ports: FlowPlacesPorts;

  constructor(ports: FlowPlacesPorts) {
    this.ports = ports;
  }

  heardLoose(loose: LooseSteps): void {
    this.loose = loose;
  }

  heardFlow(flowId: string, places: Places | null): void {
    if (places === null) this.heard.delete(flowId);
    else this.heard.set(flowId, places);
  }

  /** Moves flow step `step` to `at`. Steps with no place yet, in any flow, keep where they are drawn: none shifts. */
  move(step: StepAt, at: IntakePlace, drawn: DrawnPlaces): Aside {
    if (step.flowId === LOOSE_FLOW) return this.moveLoose(step, at);
    let from: IntakePlace = { x: step.x, y: step.y };
    return {
      redo: async () => {
        await this.pin(drawn, step.flowId);
        const places = { ...drawn.get(step.flowId), ...this.places(step.flowId) };
        from = places[step.id] ?? from;
        await this.arrange(step.flowId, { ...places, [step.id]: at });
      },
      undo: () => this.arrange(step.flowId, { ...this.places(step.flowId), [step.id]: from }),
    };
  }

  /** Adds a step of `kind` in no flow, at `at`. An undo that finds it gone, joined into a flow or deleted, leaves redo nothing to add. */
  add(kind: AddKind, at: IntakePlace): Aside {
    let id: string | null = null;
    let taken: Taken | null = null;
    return {
      redo: async () => {
        if (id !== null) {
          if (taken !== null) id = await this.putBack(taken);
          return;
        }
        const added = addLoose(this.mustLoose(), kind, at);
        await this.setLoose(added.loose);
        id = added.id;
      },
      undo: async () => {
        taken = await this.take(id!);
      },
    };
  }

  /** Deletes loose step `step`. */
  remove(step: StepAt): Aside {
    let { id } = step;
    let taken: Taken | null = null;
    return {
      redo: async () => {
        taken = await this.take(id, step);
      },
      undo: async () => {
        if (taken !== null) id = await this.putBack(taken);
      },
    };
  }

  /**
   * `graph` with the loose ones of `ends` joined into it and a line drawn from the first to the second, as `answer`'s
   * when it is one; and, for the flow it is saved as, what puts them at their places there and out of the loose steps.
   * Null when the line can't be drawn.
   */
  join(graph: IntakeGraph, ends: readonly [StepAt, StepAt], answer: string | null, drawn: DrawnPlaces): { graph: IntakeGraph; aside(flowId: string): Aside } | null {
    const loose = this.mustLoose();
    let joined = graph;
    const moved: (Taken & { id: string; joinedId: string })[] = [];
    const ids: string[] = [];
    for (const end of ends) {
      if (end.flowId !== LOOSE_FLOW) {
        ids.push(end.id);
        continue;
      }
      const { step } = takeLoose(loose, end.id);
      if (step === undefined) return null;
      const into = joinLoose(joined, step);
      joined = into.graph;
      ids.push(into.id);
      moved.push({ step, place: loose.places[end.id] ?? { x: end.x, y: end.y }, id: end.id, joinedId: into.id });
    }
    const lined = joinSteps(joined, ids[0]!, ids[1]!, answer);
    if (lined === null) return null;
    return {
      graph: lined,
      aside: (flowId) => ({
        // Out of the loose steps last: a failure before it leaves them loose, never in neither.
        redo: async () => {
          await this.pin(drawn, flowId);
          await this.arrange(flowId, { ...drawn.get(flowId), ...this.places(flowId), ...Object.fromEntries(moved.map((each) => [each.joinedId, each.place])) });
          const taken = new Set(moved.map((each) => each.id));
          await this.setLoose([...taken].reduce((left, id) => takeLoose(left, id).loose, this.mustLoose()));
        },
        undo: async () => {
          let back = this.mustLoose();
          const ids = moved.map((each) => {
            const put = insertLoose(back, each.step, each.place);
            back = put.loose;
            return put.id;
          });
          await this.setLoose(back);
          moved.forEach((each, index) => (each.id = ids[index]!));
        },
      }),
    };
  }

  private moveLoose(step: StepAt, at: IntakePlace): Aside {
    let from: IntakePlace = { x: step.x, y: step.y };
    const put = async (place: IntakePlace) => {
      const loose = this.mustLoose();
      // Gone since: deleted, or joined into a flow.
      if (takeLoose(loose, step.id).step === undefined) return;
      await this.setLoose({ ...loose, places: { ...loose.places, [step.id]: place } });
    };
    return {
      redo: async () => {
        from = this.mustLoose().places[step.id] ?? from;
        await put(at);
      },
      undo: () => put(from),
    };
  }

  /** Saves where each flow but `flowId` is drawn for its steps with no place yet: laid out, they shift with other lanes. */
  private async pin(drawn: DrawnPlaces, flowId: string) {
    for (const [id, places] of drawn) {
      const saved = this.places(id);
      if (id === flowId || saved === undefined || Object.keys(places).every((step) => saved[step] !== undefined)) continue;
      await this.arrange(id, { ...places, ...saved });
    }
  }

  private places(flowId: string): Places | undefined {
    return this.heard.get(flowId) ?? this.ports.listed(flowId);
  }

  private async arrange(flowId: string, places: Places) {
    this.heard.set(flowId, (await this.ports.arrange(flowId, places)).places);
  }

  private mustLoose(): LooseSteps {
    if (this.loose === null) throw new Error("the steps in no flow aren't read yet");
    return this.loose;
  }

  private async setLoose(loose: LooseSteps) {
    this.loose = await this.ports.setLoose(loose);
  }

  /** Takes loose step `id` out, and what puts it back; null when it isn't there. */
  private async take(id: string, at: IntakePlace = { x: 0, y: 0 }): Promise<Taken | null> {
    const loose = this.mustLoose();
    const { loose: left, step } = takeLoose(loose, id);
    if (step === undefined) return null;
    await this.setLoose(left);
    return { step, place: loose.places[id] ?? { x: at.x, y: at.y } };
  }

  private async putBack({ step, place }: Taken): Promise<string> {
    const { loose, id } = insertLoose(this.mustLoose(), step, place);
    await this.setLoose(loose);
    return id;
  }
}

interface Taken {
  step: IntakeSource | IntakeNode;
  place: IntakePlace;
}
