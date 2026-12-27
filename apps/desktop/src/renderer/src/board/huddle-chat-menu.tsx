import { DEFAULT_HUDDLE_CHAT_KIND, DEFAULT_NEW_AGENTS_ON, type Agent, type NewAgentsOn, type PullRequest, type HuddleChatKind, type HuddleWatch, type SimulatorDevice, type SimulatorsState } from '@agent-board/daemon/protocol';
import { CircleX, Eye, GitMerge, GitPullRequest, LayoutDashboard, Network, Smartphone, Users } from 'lucide-react';
import { simulatorEntries, withoutRows, type ModelEntry } from './menu-model';
import { huddlePr } from './huddle';
import { restartsInPlace } from './paused';

const KINDS: readonly { kind: HuddleChatKind; label: string }[] = [
  { kind: 'lead', label: 'Its own lead' },
  { kind: 'implementer', label: 'The implementer' },
];

const NEW_AGENTS_ON_ROWS: readonly { on: NewAgentsOn; label: string }[] = [
  { on: 'huddle', label: 'This huddle' },
  { on: 'board', label: 'The board' },
];

/** What a switch to `kind` waits for: the builder's hand-off to become the implementer, the chat's own to become its lead. */
const WAITS_FOR: Record<HuddleChatKind, string> = { implementer: 'after the builder hands off', lead: 'after the chat hands off' };

/** What a huddle's chat ⋯ menu does that an agent's own menu doesn't. */
export interface HuddleChatMenuActions {
  /** Zooms into the huddle's own board: its helpers as tiles, beside its notes and docs. */
  openBoard(): void;
  /** Opens its Watches sheet; absent where the tile has nowhere to show it. */
  openWatches?(): void;
  openPullRequest(owner: Agent, pr: PullRequest): void;
  setChatKind(kind: HuddleChatKind): void;
  /** Where the agents it and its helpers start go: inside it, or on the main board. */
  setNewAgentsOn(on: NewAgentsOn): void;
  /** Shows a simulator as a tab beside its chat; absent where there is no window to show it in. */
  addSimulator?(device: SimulatorDevice): void;
  /** Asks first, then ends the chat and its helpers; their branches stay. */
  closeHuddle(): void;
}

export interface HuddleChatMenuInput {
  chat: Agent;
  /** Its helpers; undefined for an agent that is no huddle's chat. */
  helpers: readonly Agent[] | undefined;
  /** The rows that switch how its tile shows (Card, Terminal). */
  views: readonly ModelEntry[];
  /** The agent's own menu, as any agent's tile has it. */
  own: ModelEntry[];
  actions: HuddleChatMenuActions;
  /** Xcode's simulators, for Add simulator ▸; null until they are listed. */
  simulators?: SimulatorsState | null;
  /** A heading over its own rows: its chat's name, where a helper's tab is shown and those rows still act on the chat. */
  ownHeading?: string | undefined;
}

/** An agent tile's ⋯ menu: a huddle's chat's (`huddleChatMenu`), or for a plain agent its own menu as it is. */
export function tileMenuEntries(input: HuddleChatMenuInput): ModelEntry[] {
  return input.helpers === undefined ? input.own : huddleChatMenu({ ...input, helpers: input.helpers });
}

/**
 * A huddle's chat ⋯ menu, in order: the huddle's own items (its board, Watches…, its pull request and its checks, Add simulator ▸, what
 * kind of chat it is, where its new agents go), then the rows that switch its view, then every agent's rows, and last Close huddle…, which is the
 * only place a huddle closes.
 */
export function huddleChatMenu({ chat, helpers = [], views, own, actions, simulators = null, ownHeading }: HuddleChatMenuInput): ModelEntry[] {
  const kind = huddleChatRow(chat, actions.setChatKind);
  const huddle: ModelEntry[] = [
    { id: 'huddle-board', label: "Open the huddle's board", icon: <LayoutDashboard />, onSelect: actions.openBoard },
    ...(chat.watch === undefined || actions.openWatches === undefined ? [] : [{ id: 'huddle-watches', label: 'Watches…', icon: <Eye />, onSelect: actions.openWatches }]),
    ...prRow([chat, ...helpers], chat.watch, actions.openPullRequest),
    ...(actions.addSimulator === undefined ? [] : [{ id: 'huddle-simulator', label: 'Add simulator', icon: <Smartphone />, entries: simulatorEntries(simulators, actions.addSimulator) }]),
    ...(kind === undefined ? [] : [kind]),
    newAgentsOnRow(chat, actions.setNewAgentsOn),
  ];
  // Its own rows have no End session, and no Delete agent while any of the huddle is live or paused: either would end
  // the chat alone and leave its helpers running. Once Close huddle… has ended them all, Delete removes its tile.
  const open = [chat, ...helpers].some(closable);
  const mine = withoutRows(own, open ? ['stop', 'delete'] : ['stop']);
  return [...huddle, 'separator', ...(views.length === 0 ? [] : [...views, 'separator' as const]), ...(ownHeading === undefined ? [] : [{ heading: ownHeading }]), ...mine, 'separator', closeRow(chat, helpers, actions.closeHuddle)];
}

/** Whether an agent still has a session to end: live, or paused. */
const closable = (agent: Agent): boolean => agent.endedAt === null || agent.state === 'hibernated';

function closeRow(chat: Agent, helpers: readonly Agent[], close: () => void): ModelEntry {
  const open = [chat, ...helpers].some(closable);
  return { id: 'close-huddle', label: 'Close huddle…', icon: <CircleX />, disabled: !open, hint: open ? undefined : 'Its chat and helpers have ended', onSelect: close };
}

/** Close huddle?'s words: who ends, and what stays. Wake is named only if each one that ends has it: a reviewer doesn't. */
export function closeHuddleLines(chat: Agent, helpers: readonly Agent[]): string[] {
  const ending = helpers.filter(closable);
  const live = ending.length;
  const wakes = [...ending, ...(closable(chat) ? [chat] : [])].every(restartsInPlace);
  const one = `Its worktree, branch and conversation stay${wakes ? ', and Wake carries it on' : ''}.`;
  const each = `Their worktrees, branches and conversations stay${wakes ? ', and Wake carries each on' : ''}.`;
  if (!closable(chat)) return [`Its ${live} helper${live === 1 ? ' ends' : 's end'}. ${live === 1 ? one : each}`];
  if (live === 0) return [`${chat.name} ends. ${one}`];
  return [`${chat.name} and its ${live} helper${live === 1 ? '' : 's'} end. ${each}`];
}

/**
 * Who Close huddle… ends, as the board is now: its helpers that are live or paused, then its chat if it is, so none is
 * left working for a chat that has gone. Read at the confirm, not at the click, as one may end or start meanwhile.
 */
export function closeHuddleTeam(agents: readonly Agent[], chatSessionId: string): Agent[] {
  const chat = agents.find((agent) => agent.sessionId === chatSessionId);
  if (chat === undefined) return [];
  const helpers = agents.filter((agent) => agent.huddle === chatSessionId && closable(agent));
  return closable(chat) ? [...helpers, chat] : helpers;
}

/**
 * Stops each of the team in turn, going on past one that fails (it may have ended since), so that one never leaves the
 * rest running. Resolves with those that failed, and why.
 */
export async function stopTeam(team: readonly Agent[], stop: (sessionId: string) => Promise<unknown>): Promise<{ agent: Agent; error: unknown }[]> {
  const failed: { agent: Agent; error: unknown }[] = [];
  for (const agent of team) {
    try {
      await stop(agent.sessionId);
    } catch (error) {
      failed.push({ agent, error });
    }
  }
  return failed;
}

/** The huddle's pull request, as the tile shows it, with its checks and the merge icon once merged: the one row that opens it. */
function prRow(team: readonly Agent[], watch: HuddleWatch | undefined, open: (owner: Agent, pr: PullRequest) => void): ModelEntry[] {
  const pr = huddlePr(team);
  const owner = pr === undefined ? undefined : team.find((agent) => agent.pullRequests.includes(pr));
  if (pr === undefined || owner === undefined) return [];
  return [{ id: 'huddle-pr', label: prLabel(pr, watch), icon: pr.state === 'merged' ? <GitMerge /> : <GitPullRequest />, hint: pr.title, onSelect: () => open(owner, pr) }];
}

/** "PR #725 · checks 3 of 7": its checks counted from what its watches last read of it, else in a word. */
export function prLabel(pr: PullRequest, watch: HuddleWatch | undefined): string {
  const head = `PR #${pr.number}`;
  if (pr.state === 'merged' || pr.state === 'closed') return `${head} · ${pr.state}`;
  const counted = watch?.pullRequest?.number === pr.number ? watch.seen?.checks : undefined;
  if (counted !== undefined && counted.total > 0 && pr.checks !== 'failing') return `${head} · checks ${counted.passing} of ${counted.total}`;
  return pr.checks === 'none' ? head : `${head} · checks ${pr.checks}`;
}

/**
 * Chat kind ▸: who builds the huddle, its chat as the implementer or its own lead with a builder helper. A pick switches
 * at a hand-off, never mid-edit; while one waits, its row says what for. None for an agent that is no huddle's chat,
 * works outside git (no branch to hand over) or has ended.
 */
export function huddleChatRow(chat: Agent, set: (kind: HuddleChatKind) => void): ModelEntry | undefined {
  if (!chat.huddleChat || chat.plainFolder || chat.endedAt !== null) return undefined;
  const now = chat.chatKind ?? DEFAULT_HUDDLE_CHAT_KIND;
  const label = KINDS.find((each) => each.kind === now)!.label;
  return {
    id: 'huddle-chat',
    label: `Chat kind: ${label.charAt(0).toLowerCase()}${label.slice(1)}`,
    icon: <Users />,
    entries: KINDS.map(({ kind, label }) => ({
      id: `huddle-chat-${kind}`,
      label,
      checked: kind === now,
      hint: chat.chatSwitch === kind ? WAITS_FOR[kind] : undefined,
      onSelect: () => set(kind),
    })),
  };
}

/**
 * New agents go on ▸: where the agents the huddle's chat and its helpers start go, inside it (onto its own board, each a
 * helper) or on the main board (each a huddle of its own, as an orchestrator's are). Set for each start after the pick.
 */
export function newAgentsOnRow(chat: Agent, set: (on: NewAgentsOn) => void): ModelEntry {
  const now = chat.newAgentsOn ?? DEFAULT_NEW_AGENTS_ON;
  const label = NEW_AGENTS_ON_ROWS.find((each) => each.on === now)!.label;
  return {
    id: 'huddle-new-agents-on',
    label: `New agents go on: ${label.charAt(0).toLowerCase()}${label.slice(1)}`,
    icon: <Network />,
    entries: NEW_AGENTS_ON_ROWS.map(({ on, label }) => ({ id: `huddle-new-agents-on-${on}`, label, checked: on === now, onSelect: () => set(on) })),
  };
}
