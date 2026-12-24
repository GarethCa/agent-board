// What a huddle's + does with whiteboards, and which one its tile's chip opens. No React here, so it is unit-tested.
import type { Agent, Whiteboard } from '@agent-board/daemon/protocol';
import type { WhiteboardsApi } from '../../../preload/api';

/** The section a new whiteboard starts with. */
const FIRST_SECTION = { op: 'add', kind: 'section', x: 0, y: 0, width: 1200, height: 760, data: { title: 'Sketch', color: null } } as const;

/** A new whiteboard's title: "Whiteboard", then the first "Whiteboard n" that is free. */
export function nextTitle(all: Iterable<Pick<Whiteboard, 'title'>>): string {
  const taken = new Set([...all].map((each) => each.title));
  for (let n = 1; ; n += 1) {
    const title = n === 1 ? 'Whiteboard' : `Whiteboard ${n}`;
    if (!taken.has(title)) return title;
  }
}

/** Makes a whiteboard, a tab of `huddle` or in no huddle for the board, and answers its id. Made but left without its section, it says why in `sectionError`. */
export async function makeWhiteboard(api: Pick<WhiteboardsApi, 'create' | 'change'>, huddle: string | undefined, all: Iterable<Whiteboard>): Promise<{ id: string; sectionError?: unknown }> {
  const { id } = await api.create({ title: nextTitle(all), ...(huddle !== undefined && { huddle }) });
  try {
    await api.change(id, [FIRST_SECTION]);
    return { id };
  } catch (sectionError) {
    return { id, sectionError };
  }
}

const latestFirst = (list: Iterable<Whiteboard>) => [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

/** The whiteboards `huddle` could open: every other, with the name of the huddle it would leave (`from`), if it is in one. */
export const othersToOpen = (all: Iterable<Whiteboard>, huddle: string, agents: readonly Pick<Agent, 'sessionId' | 'name'>[]) =>
  latestFirst(all)
    .filter((each) => each.huddle !== huddle)
    .map(({ id, title, huddle: from }) => ({ id, title, from: agents.find((agent) => agent.sessionId === from)?.name }));

/** The one a tile's chip opens when it stands for several. */
export const chipOpens = (list: readonly Whiteboard[], writing: (id: string) => boolean): Whiteboard | undefined => list.find((each) => writing(each.id)) ?? latestFirst(list)[0];
