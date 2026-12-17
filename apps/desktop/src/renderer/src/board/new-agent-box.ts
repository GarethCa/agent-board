import type { IssueCardData, Zone } from '@agent-board/daemon/protocol';
import type { PickedIssue } from './IssuePicker';

/** What a New agent box is opened for. */
export interface NewAgentFor {
  zone?: Zone;
  issue?: PickedIssue;
  issueZoneId?: string;
  card?: IssueCardData;
  name?: string;
  position?: { x: number; y: number };
}

/**
 * A New agent box on the board. It can be cancelled during its start, and another opened before the answer comes: its
 * id keeps a late answer to the box that asked.
 */
export type NewAgentBox = NewAgentFor & { id: number };

type Change = (shown: NewAgentBox | undefined) => NewAgentBox | undefined;

let opened = 0;

export const openBox = (what: NewAgentFor): NewAgentBox => ({ ...what, id: ++opened });

/** Opens a box, unless one is open already: it may hold a typed task, or be mid-start, which another window's request mustn't throw away. */
export const openIfNone = (what: NewAgentFor): Change => {
  const box = openBox(what);
  return (shown) => shown ?? box;
};

/** Closes the box `id`, if it is the one shown. */
export const closeBox = (id: number): Change => (shown) => (shown?.id === id ? undefined : shown);

/** Gives the box `id` its zone as saved, if it is the one shown. */
export const zoneChanged = (id: number, zone: Zone): Change => (shown) => (shown?.id === id ? { ...shown, zone } : shown);
