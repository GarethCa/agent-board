import { describe, expect, it } from 'vitest';
import type { Agent, PullRequest } from '@agent-board/daemon/protocol';
import { agentMenuEntries } from './agent-menu';
import type { ModelEntry, TileBoardActions } from './menu-model';
import type { TileActions } from './tile';
import { galleryAgent } from './TileGallery';

/** Handlers that do nothing, for any action a menu asks for. */
const actions = new Proxy({}, { get: (_target, name) => (name === 'cleanUpUndoable' ? () => false : () => {}) }) as TileActions;
const board: TileBoardActions = { askClaude: () => {}, restack: () => {}, copy: () => {}, show: () => {} };
const pr: PullRequest = { number: 7, title: 'Fix it', url: 'https://github.com/o/r/pull/7', state: 'open', checks: 'passing' };
const agent: Agent = { ...galleryAgent('running'), name: 'Builder', worktree: '/w/builder', pullRequests: [pr] };
const input = { nodeId: 'n1', agent, clickOpens: 'popup' as const, gate: undefined, rounds: [], rename: () => {}, actions };
const tile = { ...input, board, related: [], review: undefined, shows: 'explicit' as const };

/** A menu as one line a row: its id, `—` for a separator, `#` and its words for a heading, a submenu's rows indented. */
function rows(entries: readonly ModelEntry[], indent = ''): string[] {
  return entries.flatMap((entry) => {
    if (entry === 'separator') return [`${indent}—`];
    if ('heading' in entry) return [`${indent}# ${String(entry.heading)}`];
    return 'entries' in entry ? [`${indent}${entry.id}`, ...rows(entry.entries, `${indent}  `)] : [`${indent}${entry.id}`];
  });
}

// What each place's ⋯ has today: a change to a place's rows or their order shows here first.
describe("a member's ⋯ on its huddle's board", () => {
  it('opens with Open in its window, then Pop out, as Expand is the button beside it; no Rename or Fold, which are the main board\'s', () => {
    const shown = agentMenuEntries({ place: 'huddle-board', input });
    expect(rows(shown).slice(0, 2)).toEqual(['open-window', 'pop-out']);
    expect(shown[0]).toMatchObject({ label: 'Open in its window' });
    expect(rows(shown)).not.toContain('expand');
    expect(rows(shown)).not.toContain('rename');
    expect(rows(shown)).not.toContain('fold');
    expect(rows(shown).at(-1)).toBe('delete');
  });
});

describe("an agent's ⋯ menu, by place", () => {
  it("in its pop-up tab's ⋯: its name, its run, its session, the rest, and Delete last", () => {
    expect(rows(agentMenuEntries({ place: 'pop-up-tab', input }))).toMatchInlineSnapshot(`
      [
        "# Builder",
        "pause",
        "run-gate",
        "pop-out",
        "—",
        "interrupt",
        "rename",
        "restart",
        "restart-with",
        "stop",
        "—",
        "schedule",
        "link-issue",
        "mute",
        "reasoning",
        "  # Typed at its prompt between turns",
        "  default",
        "  low",
        "  medium",
        "  high",
        "  xhigh",
        "  max",
        "role",
        "  # Only its role changes; it carries on",
        "  none",
        "  orchestrator",
        "  implementer",
        "  reviewer",
        "  follow-up-reviewer",
        "  —",
        "  with-template",
        "    # Gives the role and sends the role's template as a message",
        "    send-orchestrator",
        "    send-implementer",
        "    send-reviewer",
        "    send-follow-up-reviewer",
        "start-review",
        "—",
        "delete",
      ]
    `);
  });

  it("in a lone agent's pop-up header ⋯: its pull requests, then its tab's rows", () => {
    const tab = rows(agentMenuEntries({ place: 'pop-up-tab', input }));
    expect(rows(agentMenuEntries({ place: 'pop-up-header', input }))).toEqual(['pr-7', '—', ...tab]);
    const none = { ...input, agent: { ...agent, pullRequests: [] } };
    expect(rows(agentMenuEntries({ place: 'pop-up-header', input: none }))).toEqual(rows(agentMenuEntries({ place: 'pop-up-tab', input: none })));
  });

  it("in a huddle's pop-up: the agent's rows less Open, Pop out and Rename", () => {
    expect(rows(agentMenuEntries({ place: 'huddle-pop-up', input }))).toMatchInlineSnapshot(`
      [
        "pause",
        "—",
        "schedule",
        "link-issue",
        "mute",
        "reasoning",
        "  # Typed at its prompt between turns",
        "  default",
        "  low",
        "  medium",
        "  high",
        "  xhigh",
        "  max",
        "role",
        "  # Only its role changes; it carries on",
        "  none",
        "  orchestrator",
        "  implementer",
        "  reviewer",
        "  follow-up-reviewer",
        "  —",
        "  with-template",
        "    # Gives the role and sends the role's template as a message",
        "    send-orchestrator",
        "    send-implementer",
        "    send-reviewer",
        "    send-follow-up-reviewer",
        "restart-with",
        "—",
        "start-review",
        "run-gate",
        "—",
        "delete",
      ]
    `);
  });

  it("on its tile, under Classic", () => {
    expect(rows(agentMenuEntries({ place: 'tile', simplified: false, input: tile }))).toMatchInlineSnapshot(`
      [
        "watch",
        "interrupt",
        "—",
        "open",
        "pop-out",
        "—",
        "run",
        "  pause",
        "  —",
        "  stop",
        "agent",
        "  # Settings",
        "  rename",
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
        "  restart-with",
        "  —",
        "  # Review & gate",
        "  open-pr",
        "  start-review",
        "  —",
        "  run-gate",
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

  it("on its tile, under Simplified", () => {
    expect(rows(agentMenuEntries({ place: 'tile', simplified: true, input: tile }))).toMatchInlineSnapshot(`
      [
        "open",
        "pop-out",
        "—",
        "run",
        "  interrupt",
        "  pause",
        "  —",
        "  stop",
        "settings",
        "  rename",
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
        "  restart-with",
        "review",
        "  open-pr",
        "  start-review",
        "  —",
        "  run-gate",
        "arrange",
        "  front",
        "  forward",
        "  backward",
        "  back",
        "  align",
        "  —",
        "  pin-expanded",
        "—",
        "ask",
        "copy",
        "  branch",
        "  worktree",
        "  session-id",
        "  —",
        "  save-prefab",
        "—",
        "delete",
      ]
    `);
  });

  it("on a huddle's chat: the huddle's rows around the chat's own; a plain agent's own rows as they are", () => {
    const own = agentMenuEntries({ place: 'tile', simplified: false, input: tile });
    const chat: Agent = { ...agent, huddleChat: true, chatKind: 'implementer' };
    const huddleActions = { openBoard: () => {}, openWatches: () => {}, openPullRequest: () => {}, setChatKind: () => {}, setNewAgentsOn: () => {}, closeHuddle: () => {} };
    expect(rows(agentMenuEntries({ place: 'huddle', input: { chat, helpers: [], views: [], own, actions: huddleActions } }))).toMatchInlineSnapshot(`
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
        "—",
        "run",
        "  pause",
        "agent",
        "  # Settings",
        "  rename",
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
        "  restart-with",
        "  —",
        "  # Review & gate",
        "  open-pr",
        "  start-review",
        "  —",
        "  run-gate",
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
    for (const at of [
      { place: 'tile', simplified: true, input: { ...tile, started } },
      { place: 'tile', simplified: false, input: { ...tile, started } },
      { place: 'pop-up-tab', input: { ...input, started } },
      { place: 'pop-up-header', input: { ...input, started } },
      { place: 'huddle-pop-up', input: { ...input, started } },
      { place: 'huddle-board', input: { ...input, started } },
    ] as const) {
      const without = agentMenuEntries({ ...at, input: { ...at.input, started: undefined } } as unknown as typeof at);
      expect(rows(agentMenuEntries(at))).toEqual([...lead, ...rows(without)]);
    }
  });

  it("leads a huddle's menu with it too, over the huddle's own rows, and says it once", () => {
    const huddleActions = { openBoard: () => {}, openWatches: () => {}, openPullRequest: () => {}, setChatKind: () => {}, setNewAgentsOn: () => {}, closeHuddle: () => {} };
    const own = agentMenuEntries({ place: 'tile', simplified: false, input: { ...tile, started } });
    const shown = rows(agentMenuEntries({ place: 'huddle', input: { chat: { ...agent, huddleChat: true }, helpers: [], views: [], own, actions: huddleActions } }));
    expect(shown.slice(0, 5)).toEqual([...lead, 'huddle-board']);
    expect(shown.filter((row) => row === 'flow-trail')).toHaveLength(1);
  });

  it("asks for its item's trail, or the whole flow board with it lit, and says no version it doesn't know", () => {
    const [heading, trail, whole] = agentMenuEntries({ place: 'tile', simplified: false, input: { ...tile, started: { ...started, origin: { ...origin, version: null } } } });
    expect(heading).toEqual({ heading: 'Started by Implementers' });
    for (const entry of [trail, whole]) if (typeof entry === 'object' && 'onSelect' in entry) (entry.onSelect as () => void)();
    const item = { boardId: 'brd_flows', flowId: 'f1', itemId: 'itm_1' };
    expect(asked).toEqual([item, { ...item, whole: true }]);
  });
});
