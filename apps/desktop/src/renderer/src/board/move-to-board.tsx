// Move to board: the ▸ row the menus of a zone, a tile and a selection share, the confirmation a move asks for when it
// takes more than was picked or leaves lines behind, and what its toast says.
import type { Agent, Board, MoveToBoardResult } from '@agent-board/daemon/protocol';
import { Plus, SquareArrowRight } from 'lucide-react';
import type { UndoMoveOutcome } from '../../../preload/api';
import { BoardDot } from '../chrome/BoardDot';
import type { ToastOptions } from '../ui';
import { ITEM_KIND_LABELS } from './items/kind-labels';
import { isItemNode } from './items/items';
import type { ModelEntry } from './menu-model';
import { isZone, type BoardNode } from './tiles';

/** What a move takes, by kind: the ids `boards.moveItems` takes. */
export interface MoveAsk {
  zones?: string[];
  agents?: string[];
  shells?: string[];
  items?: string[];
}

/** What to move, and its name when it is one thing, for the confirmation's title. */
export interface MoveRequest extends MoveAsk {
  name?: string;
}

/** What a move of an agent's tile takes; undefined for a helper its huddle holds, which goes where its huddle goes. */
export function agentMoveRequest(agent: Pick<Agent, 'sessionId' | 'name' | 'huddle'>): MoveRequest | undefined {
  return agent.huddle !== null && agent.huddle !== agent.sessionId ? undefined : { agents: [agent.sessionId], name: agent.name };
}

/**
 * What a move of the nodes picked takes: their zones (with what is in them), agents, shells and items, and the name of
 * the one thing taken. Not a session started outside the app, an agent still starting, or a helper its huddle holds,
 * which goes where its huddle goes. Undefined when none can move.
 */
export function moveRequestOf(nodes: readonly BoardNode[]): MoveRequest | undefined {
  const asked: Required<MoveAsk> = { zones: [], agents: [], shells: [], items: [] };
  const names: string[] = [];
  for (const node of nodes) {
    if (isZone(node)) {
      asked.zones.push(node.data.zone.id);
      names.push(node.data.zone.name);
    } else if (isItemNode(node)) {
      asked.items.push(node.data.item.id);
      names.push(ITEM_KIND_LABELS[node.data.item.kind] ?? node.data.item.kind);
    } else if (node.data.agent !== undefined && node.data.start === undefined) {
      const request = agentMoveRequest(node.data.agent);
      if (request === undefined) continue;
      asked.agents.push(node.data.agent.sessionId);
      names.push(node.data.agent.name);
    } else if (node.data.shell !== undefined) {
      asked.shells.push(node.data.shell.id);
      names.push(node.data.shell.name);
    }
  }
  if (names.length === 0) return undefined;
  const taken = Object.fromEntries(Object.entries(asked).filter(([, ids]) => ids.length > 0)) as MoveAsk;
  return names.length === 1 ? { ...taken, name: names[0] } : taken;
}

/**
 * Move to board ▸: every board but the one shown, each with its dot and name (Paused at the end of a paused one), then
 * New board…. `pick` is given the board, or `new` for one to make first.
 */
export function moveToBoardRow(boards: readonly Board[], shown: string | undefined, pick: (to: Board | 'new') => void): ModelEntry {
  const others = boards.filter((board) => board.id !== shown);
  return {
    id: 'move-to-board',
    label: 'Move to board',
    icon: <SquareArrowRight />,
    entries: [
      ...others.map(
        (board): ModelEntry => ({
          id: board.id,
          label: board.name,
          icon: <BoardDot board={board} />,
          ...(board.pausedAt === null ? {} : { detail: 'Paused' }),
          onSelect: () => pick(board),
        }),
      ),
      ...(others.length > 0 ? ['separator' as const] : []),
      { id: 'new-board', label: 'New board…', icon: <Plus />, onSelect: () => pick('new') },
    ],
  };
}

export interface MoveConfirmation {
  title: string;
  lines: string[];
  confirm: string;
}

/**
 * What to ask before a move, from its dry run: undefined when it takes only what was picked and removes no line, which
 * then moves at once (its toast can undo it). `name` is the one thing picked, or undefined for several; `agents` is how
 * many agents move, the crew's among them; `crewNames` names the crew.
 */
export function moveConfirmation({
  name,
  to,
  agents,
  crewNames = [],
  dry,
}: {
  name: string | undefined;
  to: string;
  agents: number;
  crewNames?: readonly string[];
  dry: MoveToBoardResult;
}): MoveConfirmation | undefined {
  const lines = dry.pruned.connectors.length + dry.pruned.edges.length;
  if (dry.crew.length === 0 && lines === 0) return undefined;
  const one = name !== undefined;
  const running = agents === 0 ? '' : one && agents === 1 ? 'It keeps running, with the same worktree, branch and chat.' : 'Their agents keep running, with the same worktrees, branches and chats.';
  const crew = dry.crew.length === 0 ? '' : `Its crew goes with it${crewNames.length > 0 ? `: ${crewNames.join(', ')}` : ''}.`;
  return {
    title: one ? `Move "${name}" to ${to}?` : `Move ${dry.moved} to ${to}?`,
    lines: [
      [running, crew].filter((part) => part !== '').join(' '),
      lines === 0 ? '' : lines === 1 ? 'One connection to a tile staying here will be removed.' : `${lines} connections to tiles staying here will be removed.`,
    ].filter((line) => line !== ''),
    confirm: dry.crew.length > 0 ? 'Move with its crew' : 'Move',
  };
}

/** The toast after a move. */
export function movedMessage(moved: number, to: string): string {
  return `Moved ${moved} to ${to}`;
}

/** What an Undo of a move came to: the daemon's answer, or the message of a refusal a later try may get past. */
export type UndoOutcome = UndoMoveOutcome | { status: 'failed'; message: string };

/**
 * The toast an Undo of a move leaves: put back, or why not. `retry` (Undo again) stays on a failure a later try may get
 * past, as a line drawn since, and goes once the undo is too old or was already used, as another try fails the same way.
 */
export function undoToast(outcome: UndoOutcome, retry: NonNullable<ToastOptions['action']>): ToastOptions {
  if (outcome.status === 'restored') return { tone: 'success', message: 'Put back' };
  const failed: ToastOptions = { tone: 'error', message: `Could not put it back: ${outcome.message}` };
  return outcome.status === 'gone' ? failed : { ...failed, action: retry };
}
