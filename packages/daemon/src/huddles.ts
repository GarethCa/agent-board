// Huddles: one agent, the huddle's chat (`Agent.huddleChat`), and its helpers (`Agent.huddle`), the agents that chat
// starts, and theirs. The chat runs the huddle's loop; a helper's questions and flags go to it, whoever started the helper.
// Pure, for the app's window too.
import { isOrchestratorRole, REVIEWER_ROLES, HUDDLE_CHAT_KINDS, type Agent, type BoxRect, type CrewPrefab, type PrefabMember, type HuddleChatKind } from './protocol.ts';
import { graphOf } from './prefab-graph.ts';

/** Whether `agent` is a helper of a huddle. */
export const isHelper = (agent: Pick<Agent, 'huddle'>): boolean => typeof agent.huddle === 'string';

/**
 * Whether `agent` is a helper its huddle holds where it is: its chat in the same zone. An arrange or a stage board
 * leaves those to the huddle, and lays out a helper elsewhere, away from its chat, as any agent.
 */
export const heldByHuddle = (agent: Pick<Agent, 'huddle' | 'zoneId'>, agents: readonly Pick<Agent, 'sessionId' | 'zoneId'>[]): boolean =>
  isHelper(agent) && agents.some((chat) => chat.sessionId === agent.huddle && chat.zoneId === agent.zoneId);

/**
 * The huddle whose own board `agent`'s notes, clocks and cards go on when it names no place: its huddle's, for a helper
 * its huddle holds; none (the main board) for any other agent, among them a huddle's chat, whose tile is the huddle on
 * the main board, and a helper away from its chat, whose tile is on the main board too.
 */
export const ownHuddleBoard = (agent: Pick<Agent, 'huddle' | 'zoneId'>, agents: readonly Pick<Agent, 'sessionId' | 'zoneId'>[]): string | null =>
  heldByHuddle(agent, agents) ? agent.huddle : null;

/** The helpers of the huddle whose chat is `chatId`, in the order given. */
export const helpersOf = <A extends Pick<Agent, 'huddle'>>(agents: readonly A[], chatId: string): A[] =>
  agents.filter((agent) => agent.huddle === chatId);

/**
 * Who `agent`'s flags and questions go to before the user: its huddle's chat, else the agent that started it, else none.
 * A helper started from outside its huddle (`reportsToStarter`, a reviewer started on a huddle agent's branch) reports to
 * whoever started it, never to the chat whose work it may review: the agent that started it, which relays its findings,
 * or none (the user) for the user's own start. Once that agent is gone, `ledBy` is none and its flags go to the user.
 */
export const flagLeadOf = (agent: Pick<Agent, 'huddle' | 'spawnedBy' | 'reportsToStarter'>): string | null =>
  agent.reportsToStarter === true ? (agent.spawnedBy ?? null) : (agent.huddle ?? agent.spawnedBy);

/** Whether `value` names a kind of huddle chat. */
export const isHuddleChatKind = (value: unknown): value is HuddleChatKind => HUDDLE_CHAT_KINDS.includes(value as never);

/** Whether `agent` is a huddle's chat that writes the huddle's code itself: the implementer (its tile's "builds" mark). */
export const chatBuilds = (agent: Pick<Agent, 'huddleChat' | 'chatKind'>): boolean => agent.huddleChat && agent.chatKind !== 'lead';

/**
 * The builder of the huddle whose chat is `chat`: the helper that works on the chat's branch, in its worktree, which it
 * does not own. A lead's builder; none while the chat is the implementer, or before its builder starts.
 */
export const builderOf = <A extends Pick<Agent, 'sessionId' | 'huddle' | 'worktree' | 'ownsWorktree'>>(
  agents: readonly A[],
  chat: Pick<Agent, 'sessionId' | 'worktree'>,
): A | undefined => agents.find((agent) => agent.huddle === chat.sessionId && agent.sessionId !== chat.sessionId && !agent.ownsWorktree && agent.worktree === chat.worktree);

/**
 * `prefab`, a huddle's, with a chat of `kind`. The implementer builds: the first builder member the chat would start goes, and
 * a chat set to lead builds instead. A lead leaves the code to a builder: its chat leads, and starts one if it has none.
 */
export function withHuddleChat(prefab: CrewPrefab, kind: HuddleChatKind): CrewPrefab {
  if (prefab.onBoard !== 'huddle') return prefab;
  const chat = prefab.members.find((each) => each.starts === 'prompt')!;
  const builds = (each: PrefabMember) => each.starts === 'lead' && each.role === 'implementer';
  if (kind === 'implementer') {
    const asChat = isOrchestratorRole(chat.role) ? { ...chat, role: 'implementer' } : chat;
    // The chat takes its first builder's place; any other builder stays a helper.
    const first = prefab.members.find(builds);
    return withGraph({ ...prefab, huddleChat: kind, members: prefab.members.filter((each) => each !== first).map((each) => (each === chat ? asChat : each)) });
  }
  const asLead = chat.role === 'implementer' || chat.role === null ? { ...chat, role: 'orchestrator' } : chat;
  const members = prefab.members.map((each) => (each === chat ? asLead : each));
  if (!members.some(builds)) {
    const at = members.findIndex((each) => REVIEWER_ROLES.includes(each.role as never));
    const builder: PrefabMember = { id: 'build', role: 'implementer', name: 'builder', harness: chat.harness, model: chat.model, effort: chat.effort, template: null, subagents: [], starts: 'lead' };
    members.splice(at === -1 ? members.length : at, 0, builder);
  }
  return withGraph({ ...prefab, huddleChat: kind, members });
}

/** `prefab` with its graph made again from when its members start, when changing those left its lines stale. */
const withGraph = (prefab: CrewPrefab): CrewPrefab => ({ ...prefab, ...graphOf(prefab) });

/** The tiles' sizes on a huddle's own board, the gap between them, and the wider gap they keep from its notes and cards. */
export const HUDDLE_MEMBER_SIZE = {
  chat: { width: 280, height: 176 },
  helper: { width: 240, height: 64 },
  apart: 24,
  fromItems: 48,
} as const;

/**
 * Where a tile goes in a huddle's block, from the chat's place (`origin`): the chat there, and its nth helper (`row`) in
 * the column on its right, a row of its own each. The arrange lays the whole block out this way, and the board draws a
 * helper with no place of its own at its row of the same column.
 */
export function huddleBlockSlot(origin: { x: number; y: number }, row: number | 'chat'): { x: number; y: number } {
  const { chat, helper, apart } = HUDDLE_MEMBER_SIZE;
  return row === 'chat' ? { ...origin } : { x: origin.x + chat.width + apart, y: origin.y + row * (helper.height + apart) };
}

/**
 * Where an arrange of a huddle's own board puts its chat and helpers (`members`, the chat first), by session id: the
 * chat, with its helpers in a column on its right in the order given (`huddleBlockSlot`), the whole block a gap to the
 * left of the notes and cards on the board (`items`), its top level with theirs; at the board's origin with none. The
 * items stay put, and nothing on the main board moves. The same board arranges the same way.
 */
export function arrangeHuddleBoard(members: readonly Pick<Agent, 'sessionId' | 'huddleChat'>[], items: readonly BoxRect[]): Map<string, { x: number; y: number }> {
  const { chat, helper, apart, fromItems } = HUDDLE_MEMBER_SIZE;
  const hasHelpers = members.some((member) => !member.huddleChat);
  const width = hasHelpers ? chat.width + apart + helper.width : chat.width;
  const origin = items.length === 0 ? { x: 0, y: 0 } : { x: Math.min(...items.map((item) => item.x)) - fromItems - width, y: Math.min(...items.map((item) => item.y)) };
  const places = new Map<string, { x: number; y: number }>();
  let row = 0;
  for (const member of members) places.set(member.sessionId, huddleBlockSlot(origin, member.huddleChat ? 'chat' : row++));
  return places;
}
