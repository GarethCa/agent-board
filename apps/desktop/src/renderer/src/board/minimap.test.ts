import { describe, expect, it } from 'vitest';
import type { Agent, BoardItem } from '@agent-board/daemon/protocol';
import { galleryAgent } from './TileGallery';
import type { MemberNode } from './HuddleBoard';
import { helperIcon, huddleFace } from './huddle';
import { itemNode } from './items/items';
import { minimapLook } from './minimap';
import type { BoardNode } from './tiles';

const agent = (state: Agent['state'], facts: Partial<Agent> = {}): Agent => ({ ...galleryAgent(state), pullRequests: [], flag: null, ask: null, endedAt: null, permissions: [], plan: null, seen: false, ledBy: null, ...facts });
const tile = (data: object): BoardNode => ({ id: 'tile', type: 'tile', position: { x: 0, y: 0 }, data: { label: '', harness: 'claude', ...data } }) as unknown as BoardNode;
/** An agent on its huddle's own board, as that board draws it. */
const member = (of: Agent): MemberNode => ({
  id: 'member',
  type: 'member',
  position: { x: 0, y: 0 },
  data: of.huddleChat ? { agent: of, kind: 'chat', face: huddleFace(of, [], 'turns'), team: [of] } : { agent: of, kind: 'helper', helper: helperIcon(of, 'turns') },
});
const zone = { id: 'zone', type: 'zone', position: { x: 0, y: 0 }, data: { zone: { color: '#12b886' } } } as unknown as BoardNode;
const note = itemNode({ id: 'note', kind: 'sticky', data: { text: '' }, x: 0, y: 0, width: 100, height: 100 } as unknown as BoardItem);

describe('what the minimap draws', () => {
  const look = minimapLook('turns');

  it('draws a zone as a wash of its own colour with a firmer edge, so what is in it shows', () => {
    expect(look.fill(zone)).toBe('color-mix(in srgb, #12b886 var(--minimap-zone-fill), transparent)');
    expect(look.edge(zone)).toBe('color-mix(in srgb, #12b886 var(--minimap-zone-edge), transparent)');
  });

  it('draws a tile as a quiet mark, orange while its agent needs you', () => {
    expect(look.fill(tile({ agent: agent('running') }))).toBe('var(--minimap-tile)');
    expect(look.fill(tile({ agent: agent('needs-permission') }))).toBe('var(--state-waiting)');
    expect(look.fill(tile({ shell: { id: 's' } }))).toBe('var(--minimap-tile)');
  });

  it('draws a huddle orange while a helper it holds needs you', () => {
    const chat = agent('running', { huddleChat: true });
    expect(look.fill(tile({ agent: chat, helpers: [agent('running')] }))).toBe('var(--minimap-tile)');
    expect(look.fill(tile({ agent: chat, helpers: [agent('running'), agent('needs-permission')] }))).toBe('var(--state-waiting)');
  });

  it("draws a huddle's chat and its helpers the same way on the huddle's own board, quiet once you have looked", () => {
    for (const huddleChat of [true, false]) {
      expect(look.fill(member(agent('running', { huddleChat })))).toBe('var(--minimap-tile)');
      expect(look.fill(member(agent('needs-permission', { huddleChat })))).toBe('var(--state-waiting)');
      expect(look.fill(member(agent('needs-permission', { huddleChat, seen: true })))).toBe('var(--minimap-tile)');
    }
  });

  it('keeps a note its own colour', () => {
    expect(look.fill(note)).toBe('var(--sticky-yellow)');
  });

  it('draws an item of a kind it does not know as a raised mark', () => {
    expect(look.fill(itemNode({ id: 'mod', kind: 'mod', data: {}, x: 0, y: 0, width: 100, height: 100 } as unknown as BoardItem))).toBe('var(--raised)');
  });

  it('marks a huddle, and no other tile, as having a board of its own', () => {
    expect(look.marked(tile({ agent: agent('running', { huddleChat: true }) }))).toBe(true);
    expect(look.marked(tile({ agent: agent('running') }))).toBe(false);
    expect(look.marked(zone)).toBe(false);
    expect(look.marked(member(agent('running', { huddleChat: true })))).toBe(false);
  });
});
