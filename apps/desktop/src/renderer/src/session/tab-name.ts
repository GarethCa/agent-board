// What Rename on a tab changes (TabRename.tsx draws its menu and field). Pure, so the rules are unit-tested.
import type { Agent } from '@agent-board/daemon/protocol';
import { webTabLabel } from '@agent-board/daemon/web-url';
import type { RenameTarget } from '../board/rename';
import type { WindowSurface } from './tabs';

/** A tab's name as its field edits it. */
export interface TabName {
  /** What the field says it is, to assistive tech. */
  field: string;
  /** The name it has now, which the field starts with. */
  value: string;
  /** The name a blank one goes back to; without one, a blank name changes nothing. */
  automatic?: string;
  /** What the name is saved on: a web page's is its tab's own, in the window's layout. */
  target: RenameTarget | { kind: 'web'; id: string };
}

/** What renaming `surface`'s tab changes, in the window of `own` if that is an agent's: undefined for a tab that keeps its name. */
export function tabName(surface: WindowSurface, own: Pick<Agent, 'sessionId' | 'name'> | undefined): TabName | undefined {
  if (surface.kind === 'agent') return agentTabName(surface.agent);
  if (surface.kind === 'tile') return { field: 'Shell name', value: surface.shell.name, target: { kind: 'shell', shellId: surface.shell.id } };
  if (surface.kind === 'web') return { field: 'Tab name', value: surface.label, automatic: webTabLabel(surface.surface.url), target: { kind: 'web', id: surface.surface.id } };
  // A half of the agent's own session, as its own tab is.
  if (surface.kind === 'own-view') return own && agentTabName(own);
  if (surface.kind !== 'tab') return undefined;
  const { shell, layout } = surface.tab;
  // The window's own tab is its agent's, or its shell tile's, whose name the tile shows.
  if (surface.surface.kind === 'own' && own !== undefined) return agentTabName(own);
  if (shell === undefined) return undefined;
  if (surface.surface.kind === 'own' || layout.type !== 'pane') return { field: 'Shell name', value: shell.name, target: { kind: 'shell', shellId: shell.id } };
  return { field: 'Shell name', value: surface.label, automatic: shell.name, target: { kind: 'pane', shellId: shell.id, sessionId: layout.sessionId } };
}

/** An agent's name, as its tab's field edits it. */
export const agentTabName = ({ sessionId, name }: Pick<Agent, 'sessionId' | 'name'>): TabName => ({ field: 'Agent name', value: name, target: { kind: 'agent', sessionId } });

/** The names a shell has until it is given one: the program it runs, with a number where another has it. */
const SHELL_PROGRAMS = /^((ba|z|fi|da|k|tc|c)?sh|nu)( \d+)?$/;

/** Whether a shell's tab was given a name, which then shows where it would be called just "Shell". */
export const hasOwnName = ({ value, automatic }: TabName): boolean => (automatic === undefined ? !SHELL_PROGRAMS.test(value) : value !== automatic);
