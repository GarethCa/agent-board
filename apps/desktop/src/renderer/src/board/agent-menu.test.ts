import { describe, expect, it } from 'vitest';
import type { Agent, PullRequest } from '@agent-board/daemon/protocol';
import { agentMenuEntries, type AgentMenuPlace } from './agent-menu';
import type { AgentMenuInput, ModelEntry, TileBoardActions } from './menu-model';
import type { TileActions } from './tile';
import { galleryAgent } from './TileGallery';

/** Handlers that do nothing, for any action a menu asks for. */
const actions = new Proxy({}, { get: (_target, name) => (name === 'cleanUpUndoable' ? () => false : () => {}) }) as TileActions;
const board: TileBoardActions = { askClaude: () => {}, restack: () => {}, show: () => {} };
const pr: PullRequest = { number: 7, title: 'Fix it', url: 'https://github.com/o/r/pull/7', state: 'open', checks: 'passing' };
const agent: Agent = { ...galleryAgent('running'), name: 'Builder', worktree: '/w/builder', pullRequests: [pr] };
const input: AgentMenuInput = { nodeId: 'n1', agent, clickOpens: 'popup', gate: undefined, rounds: [], review: undefined, shows: 'explicit', board, rename: () => {}, copy: () => {}, actions };

/** A menu as one line a row: its id, `—` for a separator, `#` and its words for a heading, a submenu's rows indented, but not one of `shut`. */
function rows(entries: readonly ModelEntry[], shut: readonly string[] = [], indent = ''): string[] {
  return entries.flatMap((entry) => {
    if (entry === 'separator') return [`${indent}—`];
    if ('heading' in entry) return [`${indent}# ${String(entry.heading)}`];
    if ('aside' in entry && entry.aside?.id !== undefined) return [`${indent}${entry.id}`, `${indent}  + ${entry.aside.id}`];
    return 'entries' in entry && !shut.includes(entry.id) ? [`${indent}${entry.id}`, ...rows(entry.entries, shut, `${indent}  `)] : [`${indent}${entry.id}`];
  });
}

const huddleActions = { openBoard: () => {}, openWatches: () => {}, openPullRequest: () => {}, setChatKind: () => {}, setNewAgentsOn: () => {}, closeHuddle: () => {} };

describe("a member's ⋯ on its huddle's board", () => {
  it('has Open in its window, then Pop out, after what it needs now, as Expand is the button beside it; no Rename or Fold, which are the main board\'s', () => {
    const shown = agentMenuEntries({ place: 'huddle-board', input });
    expect(rows(shown).slice(0, 5)).toEqual(['interrupt', '—', 'open-window', 'pop-out', '—']);
    expect(shown[2]).toMatchObject({ label: 'Open in its window' });
    expect(rows(shown)).not.toContain('watch');
    expect(rows(shown)).not.toContain('expand');
    expect(rows(shown)).not.toContain('rename');
    expect(rows(shown)).not.toContain('fold');
    expect(rows(shown).at(-1)).toBe('delete');
  });
});

/** Every place that builds an agent's own rows. */
const places = ['tile', 'pop-up', 'huddle-pop-up', 'huddle-board'] as const;
const at = (place: (typeof places)[number], given: AgentMenuInput): ModelEntry[] => agentMenuEntries({ place, input: given } as AgentMenuPlace);

describe("an agent's ⋯ menu has one shape in every place", () => {
  /** The rows in the order every place keeps, whichever of them it has. */
  const ORDER = ['open', 'open-window', 'pop-out', 'open-beside', 'close-side', 'rename', 'run', 'agent', 'board', 'ask', 'delete'];
  /** The ids of its top level that ORDER names: all but its first rows, which go by its state. */
  const body = (entries: readonly ModelEntry[]) => rows(entries).filter((id) => ORDER.includes(id));
  const states: [string, Agent][] = (['running', 'idle', 'scheduled', 'rate-limited'] as const).map((state) => [state, { ...agent, ...galleryAgent(state), pullRequests: [pr] }]);

  it.each(states)('orders its top level the same way when %s, Delete last and red', (_state, each) => {
    for (const place of places) {
      const entries = at(place, { ...input, agent: each });
      // An idle tile's Open leads as one of its first rows, with the same words.
      const ids = body(entries);
      expect(ids, place).toEqual(ORDER.filter((id) => ids.includes(id)));
      for (const id of ['pop-out', 'run', 'agent', 'delete']) expect(ids, `${place} ${id}`).toContain(id);
      expect(entries.at(-1), place).toMatchObject({ id: 'delete', label: 'Delete agent', danger: true });
    }
  });

  it.each(states)('has the same Run, and the same Agent but for how it lists pull requests, when %s', (_state, each) => {
    const group = (place: (typeof places)[number], id: string) => {
      const entries = at(place, { ...input, agent: each });
      const found = entries.find((entry) => typeof entry === 'object' && 'id' in entry && entry.id === id) as { entries: ModelEntry[] };
      return rows(found.entries).filter((row) => row !== 'open-pr' && row !== 'pr-7');
    };
    for (const place of places) {
      expect(group(place, 'run'), place).toEqual(group('tile', 'run'));
      expect(group(place, 'agent'), place).toEqual(group('tile', 'agent'));
    }
  });

  it('has Rename at the top level everywhere but on a huddle\'s board, whose tile is not the one renamed', () => {
    expect(places.filter((place) => rows(at(place, input)).includes('rename'))).toEqual(['tile', 'pop-up', 'huddle-pop-up']);
  });
});

/** The submenus every place lists alike: the tile's snapshot prints their rows, the others only their names. */
const SHUT = ['reasoning', 'role'];

// What each place's ⋯ has today: a change to a place's rows or their order shows here first.
describe("an agent's ⋯ menu, by place", () => {
  it('on its tile', () => {
    expect(rows(at('tile', input))).toMatchInlineSnapshot(`
      [
        "watch",
        "interrupt",
        "—",
        "open",
        "pop-out",
        "rename",
        "—",
        "run",
        "  run-gate",
        "  —",
        "  pause",
        "  restart",
        "    + restart-with",
        "  —",
        "  stop",
        "agent",
        "  # Settings",
        "  schedule",
        "  link-issue",
        "  mute",
        "  reasoning",
        "    # Typed at its prompt between turns",
        "    default",
        "    low",
        "    medium",
        "    high",
        "    xhigh",
        "    max",
        "  role",
        "    # Only its role changes; it carries on",
        "    none",
        "    orchestrator",
        "    implementer",
        "    reviewer",
        "    follow-up-reviewer",
        "    —",
        "    with-template",
        "      # Gives the role and sends the role's template as a message",
        "      send-orchestrator",
        "      send-implementer",
        "      send-reviewer",
        "      send-follow-up-reviewer",
        "  —",
        "  # Review",
        "  open-pr",
        "  start-review",
        "  —",
        "  # Copy",
        "  branch",
        "  worktree",
        "  session-id",
        "  save-prefab",
        "board",
        "  front",
        "  forward",
        "  backward",
        "  back",
        "  align",
        "  —",
        "  pin-expanded",
        "—",
        "ask",
        "—",
        "delete",
      ]
    `);
  });

  it('open, in its pop-up, its window or its expanded tile, with its tile on the board', () => {
    expect(rows(agentMenuEntries({ place: 'pop-up', input: { ...input, openBeside: [{ id: 'b2', label: 'Reviewer', onSelect: () => {} }] } }), SHUT)).toMatchInlineSnapshot(`
      [
        "# Builder",
        "interrupt",
        "—",
        "pop-out",
        "open-beside",
        "  beside-b2",
        "rename",
        "—",
        "run",
        "  run-gate",
        "  —",
        "  pause",
        "  restart",
        "    + restart-with",
        "  —",
        "  stop",
        "agent",
        "  # Settings",
        "  schedule",
        "  link-issue",
        "  mute",
        "  reasoning",
        "  role",
        "  —",
        "  # Review",
        "  pr-7",
        "  start-review",
        "  —",
        "  # Copy",
        "  branch",
        "  worktree",
        "  session-id",
        "  save-prefab",
        "board",
        "  front",
        "  forward",
        "  backward",
        "  back",
        "  align",
        "—",
        "delete",
      ]
    `);
  });

  it('open in a window of its own, with no board there: no Board', () => {
    const inWindow = rows(at('pop-up', { ...input, board: undefined }));
    expect(inWindow).not.toContain('board');
    expect(inWindow.filter((id) => !id.startsWith(' '))).toEqual(['# Builder', 'interrupt', '—', 'pop-out', 'rename', '—', 'run', 'agent', '—', 'delete']);
  });

  it("in a huddle's pop-up: the open agent's rows without its name, which the huddle's menu gives when it needs to", () => {
    expect(rows(at('huddle-pop-up', input))).toEqual(rows(at('pop-up', input)).slice(1));
  });

  it("on a huddle's chat: the huddle's rows around the chat's own; a plain agent's own rows as they are", () => {
    const own = agentMenuEntries({ place: 'tile', input });
    const chat: Agent = { ...agent, huddleChat: true, chatKind: 'implementer' };
    expect(rows(agentMenuEntries({ place: 'huddle', input: { chat, helpers: [], views: [], own, actions: huddleActions } }), SHUT)).toMatchInlineSnapshot(`
      [
        "huddle-board",
        "huddle-pr",
        "huddle-chat",
        "  huddle-chat-lead",
        "  huddle-chat-implementer",
        "huddle-new-agents-on",
        "  huddle-new-agents-on-huddle",
        "  huddle-new-agents-on-board",
        "—",
        "watch",
        "interrupt",
        "—",
        "open",
        "pop-out",
        "rename",
        "—",
        "run",
        "  run-gate",
        "  —",
        "  pause",
        "  restart",
        "    + restart-with",
        "agent",
        "  # Settings",
        "  schedule",
        "  link-issue",
        "  mute",
        "  reasoning",
        "  role",
        "  —",
        "  # Review",
        "  open-pr",
        "  start-review",
        "  —",
        "  # Copy",
        "  branch",
        "  worktree",
        "  session-id",
        "  save-prefab",
        "board",
        "  front",
        "  forward",
        "  backward",
        "  back",
        "  align",
        "  —",
        "  pin-expanded",
        "—",
        "ask",
        "—",
        "close-huddle",
      ]
    `);
    expect(agentMenuEntries({ place: 'huddle', input: { chat: agent, helpers: undefined, views: [], own, actions: huddleActions } })).toBe(own);
  });
});

describe('the ⋯ menu of an agent a flow started', () => {
  const origin = { flowId: 'f1', name: 'Implementers', boardId: 'brd_flows', itemId: 'itm_1', version: 12 };
  const lead = ['# Started by Implementers v12', 'flow-trail', 'flow-board', '—'];
  const asked: unknown[] = [];
  const started = { origin, show: (ask: unknown) => void asked.push(ask) };

  it('leads with the flow, its trail and the flow board, wherever the menu is', () => {
    for (const place of places) expect(rows(at(place, { ...input, started }))).toEqual([...lead, ...rows(at(place, input))]);
  });

  it("leads a huddle's menu with it too, over the huddle's own rows, and says it once", () => {
    const own = agentMenuEntries({ place: 'tile', input: { ...input, started } });
    const shown = rows(agentMenuEntries({ place: 'huddle', input: { chat: { ...agent, huddleChat: true }, helpers: [], views: [], own, actions: huddleActions } }));
    expect(shown.slice(0, 5)).toEqual([...lead, 'huddle-board']);
    expect(shown.filter((row) => row === 'flow-trail')).toHaveLength(1);
  });

  it("asks for its item's trail, or the whole flow board with it lit, and says no version it doesn't know", () => {
    const [heading, trail, whole] = agentMenuEntries({ place: 'tile', input: { ...input, started: { ...started, origin: { ...origin, version: null } } } });
    expect(heading).toEqual({ heading: 'Started by Implementers' });
    for (const entry of [trail, whole]) if (typeof entry === 'object' && 'onSelect' in entry) (entry.onSelect as () => void)();
    const item = { boardId: 'brd_flows', flowId: 'f1', itemId: 'itm_1' };
    expect(asked).toEqual([item, { ...item, whole: true }]);
  });
});
