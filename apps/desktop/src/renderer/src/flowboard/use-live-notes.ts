// Which steps of a flow board show something under them live, read from what the board already keeps: the stuck steps
// with their way out, and the items held for your OK.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { IntakeFlow, IntakeLimitState } from '@agent-board/daemon/protocol';
import { useMinute } from '../inbox/use-minute';
import type { HeldItems } from './flow-board-data';
import type { FlowWorld } from './flow-board-destinations';
import { goneRows, heldRow, heldRows, heldRowsHeight, HELD_WIDTH, holdsMoreThanListed, stuckNote, stuckNoteHeight } from './flow-board-live';
import { NOTE_WIDTH, stepName, type StepNote } from './flow-board-layout';
import type { StepLive } from './LiveNotes';
import { sameJson } from './sheets/sheet-edits';
import type { SheetReads } from './sheets/sheet-parts';
import type { LiveBoard } from './use-flow-live';

/** What one step shows live, and the room it takes. */
export interface LiveNote extends StepNote, StepLive {}

interface Seen {
  live: LiveBoard;
  flows: readonly IntakeFlow[];
  held: HeldItems;
  world: FlowWorld;
  reads: SheetReads;
  canEdit: boolean;
  canConnect: boolean;
  /** The gallery's time, so "Stuck 40 min" stays the same in every shot. */
  now: number | undefined;
}

/** The most held items whose step is read, in each flow that needs it: more than its steps show rows for. */
const MOST_READ = 20;

/** Each step's live note, by `flowId:stepId`; the same map until one changes, so the board isn't laid out again for nothing. */
export function useLiveNotes({ live, flows, held, world, reads, canEdit, canConnect, now: fixed }: Seen): ReadonlyMap<string, LiveNote> {
  const minute = useMinute().getTime();
  const now = fixed ?? minute;
  const limits = useFullLimits(live, reads);
  const stopped = useStopped(flows, held, reads);
  const notes = useMemo(() => {
    const found = new Map<string, LiveNote>();
    for (const { id: flowId, graph, paused } of flows) {
      const rows = heldRows(graph.nodes.map((node) => ({ id: node.id, kind: node.kind === 'outcome' ? node.outcome : node.kind })), held.get(flowId) ?? [], stopped);
      const stuck = new Map((live.flows.get(flowId)?.stuck ?? []).map((step) => [step.nodeId, step]));
      const items = live.flows.get(flowId)?.items ?? [];
      const tooMany = holdsMoreThanListed(live.flows.get(flowId));
      const places = new Map(items.map((item) => [item.itemId, item]));
      const names = new Map([...graph.sources, ...graph.nodes].map((step) => [step.id, stepName(step.name)]));
      const gone = goneRows(items, new Map([...stuck].map(([id, { why }]) => [id, why])));
      for (const stepId of new Set([...rows.keys(), ...stuck.keys()])) {
        const step = stuck.get(stepId);
        const waiting = (rows.get(stepId) ?? []).map((item) => heldRow(item, places.get(item.id), (id) => names.get(id) ?? id, { tooMany, paused }));
        const nowhere = step?.kind === 'destinationGone' ? (gone.get(stepId) ?? []) : [];
        const note = step === undefined ? null : stuckNote(step, { limit: limits.get(flowId)?.find((limit) => limit.nodeId === stepId), world, canEdit, canConnect, now, waiting: nowhere.length });
        const height = (note === null ? 0 : stuckNoteHeight(note)) + heldRowsHeight(nowhere) + heldRowsHeight(waiting);
        found.set(`${flowId}:${stepId}`, { flowId, stepId, stuck: note, held: waiting, gone: nowhere, height, width: waiting.length + nowhere.length > 0 ? HELD_WIDTH : NOTE_WIDTH });
      }
    }
    return found;
  }, [flows, held, stopped, live.flows, limits, world, canEdit, canConnect, now]);
  const kept = useRef(notes);
  if (!sameJson([...kept.current], [...notes])) kept.current = notes;
  return kept.current;
}

/** The limits of each flow with one stuck full, read again as its live state changes. */
function useFullLimits(live: LiveBoard, reads: SheetReads): ReadonlyMap<string, IntakeLimitState[]> {
  const [limits, setLimits] = useState<ReadonlyMap<string, IntakeLimitState[]>>(new Map());
  useEffect(() => {
    let current = true;
    const full = [...live.flows.values()].filter(({ stuck }) => stuck.some(({ kind }) => kind === 'limitFull'));
    // One that can't be read leaves its callout with the daemon's own words.
    void Promise.all(full.map(async ({ flowId }) => [flowId, await reads.limits(flowId).catch(() => [])] as const)).then((read) => {
      if (current) setLimits((was) => (was.size === 0 && read.length === 0 ? was : new Map(read)));
    });
    return () => {
      current = false;
    };
  }, [live.flows, reads]);
  return limits;
}

/** The step each held item stopped at, by item id, but in the flows with one Your OK, which lists them all. */
function useStopped(flows: readonly IntakeFlow[], held: HeldItems, reads: SheetReads): ReadonlyMap<string, string | null> {
  const [stopped, setStopped] = useState<ReadonlyMap<string, string | null>>(new Map());
  // An item let go on may be held again elsewhere, for another reason.
  const wanted = flows
    .filter(({ graph }) => graph.nodes.filter((node) => node.kind === 'outcome' && node.outcome === 'hold').length !== 1)
    .flatMap(({ id }) => (held.get(id) ?? []).slice(-MOST_READ).map((item) => [item.id, item.reason]));
  const key = JSON.stringify(wanted);
  useEffect(() => {
    let current = true;
    const ids = (JSON.parse(key) as [string, string | null][]).map(([id]) => id);
    void Promise.all(ids.map(async (id) => [id, await reads.stoppedAt(id).catch(() => null)] as const)).then((read) => {
      if (current) setStopped((was) => (was.size === 0 && read.length === 0 ? was : new Map(read)));
    });
    return () => {
      current = false;
    };
  }, [key, reads]);
  return stopped;
}
