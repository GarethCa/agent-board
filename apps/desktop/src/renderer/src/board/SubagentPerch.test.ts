import { describe, expect, it } from 'vitest';
import type { Agent, Subagent } from '@agent-board/daemon/protocol';
import { galleryAgent } from './TileGallery';
import { MAX_PERCHED, perch } from './perch';
import { crewPlaces } from './SubagentPerch';

const chat: Agent = { ...galleryAgent('running'), sessionId: 'chat', huddleChat: true };
const helpers = (count: number): Agent[] => Array.from({ length: count }, (_, i) => ({ ...galleryAgent('running'), sessionId: `h${i}`, name: `Helper ${i}` }));
const places = (count: number, liveSubagents = 0) => crewPlaces({ chat, helpers: helpers(count), shows: 'explicit' }, liveSubagents);
const subagent = (id: string, state: Subagent['state']): Subagent => ({ id, type: 'Explore', state, startedAt: '2026-01-01T00:00:00.000Z', endedAt: null, result: null });

describe("a huddle's helpers on its card's top edge", () => {
  it('leaves every place to the subagents on a tile that is no huddle, or a huddle with no helpers', () => {
    expect(crewPlaces(undefined, 0)).toEqual({ row: undefined, room: MAX_PERCHED });
    expect(places(0)).toEqual({ row: undefined, room: MAX_PERCHED });
  });

  it('perches its helpers first, and leaves the places they don’t take to its subagents', () => {
    const { row, room } = places(2);
    expect(row?.shown.map((each) => each.sessionId)).toEqual(['h0', 'h1']);
    expect(room).toBe(MAX_PERCHED - 2);
  });

  it('fills the edge with helpers and a "+N" past the room, leaving none to its subagents', () => {
    const { row, room } = places(MAX_PERCHED + 2);
    expect(row?.shown).toHaveLength(MAX_PERCHED - 1);
    expect(row?.folded).toHaveLength(3);
    expect(room).toBe(0);
    expect(places(MAX_PERCHED)).toMatchObject({ room: 0, row: { folded: [] } });
  });

  it('leaves one place to its subagents while one is live, so one that needs you perches beside a full crew', () => {
    const { row, room } = places(MAX_PERCHED + 1, 2);
    expect(row?.shown).toHaveLength(MAX_PERCHED - 2);
    expect(row?.folded).toHaveLength(3);
    expect(room).toBe(1);
    const shown = perch([subagent('busy', 'running'), subagent('asks', 'needs-permission')], Date.now(), room);
    expect(shown.perched.map((each) => each.id)).toEqual(['asks']);
    expect(shown.overflow).toBe(1);
    // Its helpers' "+N" and its subagents' are two chips, each named for what it folds.
    expect(places(MAX_PERCHED - 1, 1)).toMatchObject({ room: 1, row: { folded: [] } });
  });
});
