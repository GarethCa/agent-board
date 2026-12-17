import type { BoardItem, LibraryPrefab, RecentFolder, Zone } from '@agent-board/daemon/protocol';
import { queueData } from '../board/items/queue-card';

/** A box in a start dialog that can hold Start back. */
export type StartBox = 'zone' | 'repo' | 'queue' | 'work' | 'helpers';

/** Why Start is greyed: the box that is missing or wrong, and what to say next to it. */
export interface StartBlock {
  box: StartBox;
  reason: string;
}

/** A zone that needs a repo named for the crew: a group with no default of its own. */
export const needsRepo = (zone: Zone | undefined): boolean => zone !== undefined && zone.repoRoot === null && zone.defaultRepo === null;

/** A repo to work in, and the branch checked out there, if known. */
type PickedRepo = Pick<RecentFolder, 'path' | 'branch'>;

interface PlacePicks {
  /** The last repo used. */
  recent: PickedRepo | undefined;
  /** The one the user picked. */
  picked: PickedRepo | undefined;
  /** The base branch as typed, undefined until it is. */
  base: string | undefined;
  /** The new branch as typed, '' for one made from its first agent's name. */
  branch: string;
  /** Whether its first agent works on a branch of its own: a reviewer doesn't. */
  takesBranch: boolean;
}

/**
 * Where a crew started in `zone` works. A repo zone gives it. In a group it is the repo picked, else the group's default,
 * else the last one used, and its branch is cut from the one typed, else the one checked out there. `start` is what the
 * start is given.
 */
export function crewPlace(zone: Zone | undefined, picks: PlacePicks): { repo: string | undefined; base: string; start: { repo?: string; baseBranch?: string; branch?: string } } {
  if (zone === undefined || zone.repoRoot !== null) return { repo: undefined, base: '', start: {} };
  const repo = picks.picked ?? (zone.defaultRepo === null ? picks.recent : { path: zone.defaultRepo, branch: null });
  if (repo === undefined) return { repo: undefined, base: '', start: {} };
  if (!picks.takesBranch) return { repo: repo.path, base: '', start: { repo: repo.path } };
  const base = picks.base ?? repo.branch ?? '';
  const baseBranch = base.trim();
  const branch = picks.branch.trim();
  return {
    repo: repo.path,
    base,
    start: { repo: repo.path, ...(baseBranch === '' ? {} : { baseBranch }), ...(branch === '' ? {} : { branch }) },
  };
}

/** A prefab whose graph takes a ticket as its work, as a drafted one can. (One that starts inside a huddle opens New huddle instead.) */
export const takesTicket = (prefab: Pick<LibraryPrefab, 'inputs'>): boolean => (prefab.inputs ?? []).some((input) => input.kind === 'ticket');

/** A prefab whose graph takes jobs from a queue: the prompt box asks which. */
export const takesQueue = (prefab: Pick<LibraryPrefab, 'inputs'>): boolean => (prefab.inputs ?? []).some((input) => input.kind === 'queue');

/** A prefab with a clock or a queue: its end ends a run, not the crew, and its work comes from them, so no prompt is needed. */
export const runsAgain = (prefab: Pick<LibraryPrefab, 'inputs'>): boolean => (prefab.inputs ?? []).some((input) => input.kind === 'queue' || input.kind === 'clock');

/** The queues a crew in `zoneId` can take jobs from: its zone's queues for agents that agents may take from. */
export const crewQueues = (items: readonly Pick<BoardItem, 'id' | 'kind' | 'zoneId' | 'data'>[], zoneId: string | undefined): { id: string; title: string }[] =>
  items
    .filter((item) => item.kind === 'queue' && zoneId !== undefined && item.zoneId === zoneId)
    .map((item) => ({ id: item.id, data: queueData(item.data) }))
    .filter(({ data }) => data.audience === 'agents' && !data.noAgents)
    .map(({ id, data }) => ({ id, title: data.title }));

/**
 * Said under a typed ticket when no zone on the board reads issues. A tracker connected with no zone bound may still read
 * it; if none can, the start goes ahead with the ticket as typed, and its agent looks it up with its own tools.
 */
export const ticketLookupHint = (zones: readonly Zone[], ticket: string): string | undefined =>
  ticket.trim() !== '' && zones.every((zone) => zone.tracker === null)
    ? 'If no linked tracker can read it, the agent gets the ticket as typed and looks it up itself.'
    : undefined;

interface StartFields {
  zones: readonly Zone[];
  zone: Zone | undefined;
  repo: string | undefined;
  prompt: string;
  /** The ticket box, or undefined when the dialog shows none: shown, the crew needs it. */
  ticket: string | undefined;
  /** The queue picked, null when its zone has none to pick, or undefined when the dialog shows no queue box. */
  queue?: string | null;
  /** Its prefab has a clock or a queue, whose ticks and jobs are its work: the prompt may be left empty. */
  runsAgain?: boolean;
}

const placeBlock = ({ zones, zone, repo }: StartFields, starts: string): StartBlock | undefined => {
  if (zones.length === 0) return { box: 'zone', reason: `${starts} starts in a zone: add one first.` };
  if (zone === undefined) return { box: 'zone', reason: 'Pick its zone.' };
  if (needsRepo(zone) && repo === undefined) return { box: 'repo', reason: `${zone.name} has no repo: choose the one it works in.` };
  return undefined;
};

/** Why the crew prompt's Start is greyed, or undefined when it can start. */
export function crewStartBlock(fields: StartFields): StartBlock | undefined {
  const place = placeBlock(fields, 'A crew');
  if (place !== undefined) return place;
  if (fields.queue === null) return { box: 'queue', reason: `${fields.zone!.name} has no queue for agents: add one first.` };
  // A ticket box is shown for a prefab that reads a ticket, which it can't start without.
  if (fields.ticket !== undefined) return fields.ticket.trim() === '' ? { box: 'work', reason: 'Give it its ticket.' } : undefined;
  if (fields.runsAgain === true || fields.prompt.trim() !== '') return undefined;
  return { box: 'work', reason: 'Say what it should do.' };
}

/** Why the New huddle sheet's Start huddle is greyed, or undefined when it can start. */
export function huddleStartBlock(fields: StartFields & { preset: boolean }): StartBlock | undefined {
  const place = placeBlock(fields, 'A huddle');
  if (place !== undefined) return place;
  if (!fields.preset) return { box: 'helpers', reason: 'Pick its helpers.' };
  if (fields.prompt.trim() !== '' || (fields.ticket ?? '').trim() !== '') return undefined;
  return { box: 'work', reason: 'Give it its ticket, or say what it should do.' };
}
