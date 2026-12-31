// The tabs inside a session window: an agent's own tab or a shell tile's own panes first, then its
// shell tabs, each a pane tree that can be split. Pure, so the rules are unit-tested; SessionBody and the agent tile's
// shells chip draw them.
import { paneIds, type PaneLayout } from '@agent-board/daemon/pane-layout';
import { inTabOrder, isOwnedBy, isOwnTab, pullRequestOfUrl, type Agent, type DocumentSummary, type PullRequest, type Shell, type ShellOwner, type SimulatorDevice, type SimulatorsState, type WindowOwner } from '@agent-board/daemon/protocol';
import { OWN_SURFACE, surfaceKey, type DocSurface, type DocumentSurface, type GateSurface, type PlanSurface, type PullRequestSurface, type ReviewPageSurface, type ReviewSurface, type SimulatorSurface, type Surface, type TodoSurface, type WebSurface } from '@agent-board/daemon/window-layout';
import type { PullRequestRef } from '@agent-board/tracker/pull-request-ref';
import { webTabLabel } from '@agent-board/daemon/web-url';
import { paneLabel } from '../board/rename';
import { halfLabel, otherView } from './own-halves';
import type { SessionView } from './session-view';

/** The id of a window's first tab: the agent's own, whether or not the daemon has a row for it yet, or the shell tile's own panes. */
export const OWN_TAB = OWN_SURFACE;

/**
 * Whose window the tabs are in: an agent's, or a shell tile's, whose own row is its first tab; or a tab window
 * (slice 4), which is no session's, and holds no shell.
 */
export type TabOwner = { kind: 'agent'; agent: Pick<Agent, 'sessionId' | 'harness'> } | { kind: 'shell'; shell: Shell } | { kind: 'tabs'; id: string };

/** The owner of the window as the daemon names it. */
export const windowOwner = (owner: TabOwner): WindowOwner =>
  owner.kind === 'agent' ? { kind: 'agent', id: owner.agent.sessionId } : owner.kind === 'shell' ? { kind: 'shell', id: owner.shell.id } : owner;

/** The owner as the daemon names one of shells: undefined for a tab window, which has none. */
export const shellOwner = (owner: TabOwner): ShellOwner | undefined => {
  const named = windowOwner(owner);
  return named.kind === 'tabs' ? undefined : named;
};

export interface WindowTab {
  /** `OWN_TAB`, or the shell tab's shell id. */
  id: string;
  /** The daemon's row for it: undefined for the agent's own tab until it is first split; the tile itself for a shell tile's first. */
  shell: Shell | undefined;
  layout: PaneLayout;
  label: string;
}

/** What the tab strip calls the agent's own pane: the command it runs. */
export const HARNESS_COMMANDS: Record<Agent['harness'], string> = { claude: 'claude', codex: 'codex' };

/** A shell pane's name: the label the user gave it, else its shell's. */
const shellPaneLabel = (shell: Shell, sessionId: string) => paneLabel(shell, sessionId) ?? shell.name;

/** A shell tab's name: its pane's while it has only the one, else the shell's. */
const shellTabLabel = (shell: Shell) => (shell.layout.type === 'pane' ? shellPaneLabel(shell, shell.layout.sessionId) : shell.name);

/**
 * The window's tabs: first an agent's own (one pane, the agent, until it is split; then named after all its panes) or
 * a shell tile's own panes (named after the tile), then its shell tabs in their order: as they were made, or moved in.
 */
export function windowTabs(owner: TabOwner, shells: readonly Shell[]): WindowTab[] {
  if (owner.kind === 'tabs') return [];
  const named = shellOwner(owner)!;
  const owned = inTabOrder(shells.filter((shell) => isOwnedBy(shell, named)));
  const first = owner.kind === 'agent' ? agentOwnTab(owner.agent, owned.find(isOwnTab)) : { id: OWN_TAB, shell: owner.shell, layout: owner.shell.layout, label: owner.shell.name };
  return [first, ...owned.filter((shell) => shell !== first.shell).map((shell) => ({ id: shell.id, shell, layout: shell.layout, label: shellTabLabel(shell) }))];
}

/** What a tab's name puts between the panes it holds. */
const PANE_JOIN = ' │ ';

/** The names of the shell panes split beside the agent's own, in layout order. */
const otherPaneLabels = (layout: PaneLayout, own: Shell | undefined, agentSession: string): string[] => paneIds(layout).filter((id) => id !== agentSession).map((id) => shellPaneLabel(own!, id));

/** The agent's own tab: named after its command, then any shell panes split beside it. */
function agentOwnTab(agent: Pick<Agent, 'sessionId' | 'harness'>, own: Shell | undefined): WindowTab {
  const layout: PaneLayout = own?.layout ?? { type: 'pane', sessionId: agent.sessionId };
  const label = [HARNESS_COMMANDS[agent.harness], ...otherPaneLabels(layout, own, agent.sessionId)].join(PANE_JOIN);
  return { id: OWN_TAB, shell: own, layout, label };
}

/** The agent whose pane sits in the window's first tab, if it is an agent's. */
const agentPaneOf = (owner: TabOwner): string | undefined => (owner.kind === 'agent' ? owner.agent.sessionId : undefined);

/** How a shell is doing, for its dot: running a command, at its prompt (or ended cleanly), or failed: its last command, or the shell itself. */
export type ShellState = 'running' | 'idle' | 'failed';

export interface WindowShell {
  /** The tab it is in. */
  tab: string;
  sessionId: string;
  label: string;
  state: ShellState;
  /** How it ended: an exit code, or null for a signal. Absent while it runs, and for one a restart stopped. */
  exitCode?: number | null;
  /** The exit status of its last command, while it runs and that failed. */
  failedCommand?: number;
  /** The ports its running command listens on, while it has some. */
  ports?: number[];
}

/** Every shell pane in the window's tabs, never an agent's own, in tab order: what an agent tile's shells chip lists. */
export function windowShells(owner: TabOwner, shells: readonly Shell[]): WindowShell[] {
  return windowTabs(owner, shells).flatMap(({ id: tab, shell }) => {
    if (shell === undefined) return [];
    return paneIds(shell.layout)
      .filter((sessionId) => sessionId !== agentPaneOf(owner))
      .map((sessionId): WindowShell => {
        const label = shellPaneLabel(shell, sessionId);
        // A restart stopped it: not a failure, and it can be resumed.
        if (shell.stoppedPanes.includes(sessionId)) return { tab, sessionId, label, state: 'idle' };
        if (shell.endedPanes.includes(sessionId)) {
          const exitCode = shell.exitCodes[sessionId] ?? null;
          return { tab, sessionId, label, state: exitCode === 0 ? 'idle' : 'failed', exitCode };
        }
        if (shell.busyPanes.includes(sessionId)) {
          const ports = shell.panePorts[sessionId];
          return { tab, sessionId, label, state: 'running', ...(ports === undefined ? {} : { ports }) };
        }
        const failedCommand = shell.failedCommands[sessionId];
        return failedCommand === undefined ? { tab, sessionId, label, state: 'idle' } : { tab, sessionId, label, state: 'failed', failedCommand };
      });
  });
}

/** The ids of the blank web tabs the user has just opened (+ › Web…), until the tab takes the keyboard: unlike one restored with its window, it asks for it. */
export const newWebTabs = new Set<string>();

/** A dev server on this machine a blank web tab offers: where it is, and the shell that runs it. */
export interface LocalServer {
  port: number;
  url: string;
  /** The label of the shell pane listening on it. */
  shell: string;
}

/** The ports the shells listen on, once each, as `http://localhost:<port>/`, in the order the shells are in. */
export function localServersOf(shells: readonly WindowShell[]): LocalServer[] {
  const seen = new Set<number>();
  return shells.flatMap((shell) =>
    (shell.ports ?? []).filter((port) => !seen.has(port) && seen.add(port)).map((port) => ({ port, url: `http://localhost:${port}/`, shell: shell.label })),
  );
}

/** Which of several shells' states a dot shows: a failure first, then one running; undefined for none. */
export function worstState(states: readonly ShellState[]): ShellState | undefined {
  return (['failed', 'running', 'idle'] as const).find((state) => states.includes(state));
}

/** How many of the shells in the window's tabs are still running: what deleting the agent or shell tile ends with it. */
export function liveShellCount(owner: TabOwner, shells: readonly Shell[]): number {
  return windowTabs(owner, shells).reduce((count, tab) => count + tabLiveShells(tab, agentPaneOf(owner)), 0);
}

/** How many of a tab's shells are still running, never the agent's pane: what closing the tab ends, and asks about. */
export function tabLiveShells({ shell }: WindowTab, agentPane?: string): number {
  return shell === undefined ? 0 : paneIds(shell.layout).filter((id) => id !== agentPane && !shell.endedPanes.includes(id)).length;
}

/** The tab ⌘1–⌘8 picks by its place, ⌘9 the last, as in a browser; undefined past the end. */
export function tabAtDigit<T>(tabs: readonly T[], digit: number): T | undefined {
  return digit === 9 ? tabs.at(-1) : tabs[digit - 1];
}

/** The surface of a tab of `windowTabs`: the window's own, or a shell tab's. */
export const tabSurface = (tabId: string): Surface => (tabId === OWN_TAB ? { kind: 'own' } : { kind: 'shell', shellId: tabId });

/** The layout's key for a tab of `windowTabs`. */
export const tabKey = (tabId: string): string => surfaceKey(tabSurface(tabId));

/** The other sessions a window may show as tabs: every agent, and every shell tile on the board. */
export interface SessionTargets {
  agents: readonly Agent[];
  /** Shells, of which those that are tiles (no owner) count. */
  tiles: readonly Shell[];
  /** Xcode's simulators; null or undefined until they are listed. */
  simulators?: SimulatorsState | null;
  /** The devices this window's agent has on the board: their tabs stay, on or off. */
  onBoard?: readonly string[];
  /** What the row calls each of its views, by its surface's key. */
  viewLabels?: ReadonlyMap<string, string>;
}

/**
 * What one of a window's tabs shows, named as its tab is: one of `windowTabs` (its own, or a shell
 * tab), the other half of its own while an agent's chat and terminal are in two sides, another agent's session, a shell tile's panes, a pull request, a web page, an agent's gate
 * or its plans, one of its hand-off docs, its to-do list, its review rounds or its review page of a pull request.
 */
export type WindowSurface = { key: string; label: string } & (
  | { kind: 'tab'; surface: Surface; tab: WindowTab }
  | { kind: 'own-view'; surface: Surface; view: SessionView; sessionId: string }
  | { kind: 'agent'; surface: Surface; agent: Agent }
  | { kind: 'tile'; surface: Surface; shell: Shell }
  | { kind: 'pr'; surface: PullRequestSurface }
  | { kind: 'web'; surface: WebSurface }
  | { kind: 'gate'; surface: GateSurface; agent: Agent }
  | { kind: 'plan'; surface: PlanSurface; agent: Agent }
  | { kind: 'todo'; surface: TodoSurface; agent: Agent }
  | { kind: 'review'; surface: ReviewSurface; agent: Agent }
  | { kind: 'review-page'; surface: ReviewPageSurface; agent: Agent }
  | { kind: 'doc'; surface: DocSurface; agent: Agent }
  | { kind: 'document'; surface: DocumentSurface; agent: Agent; document: DocumentSummary }
  | { kind: 'view'; surface: ViewSurface }
  | { kind: 'simulator'; surface: SimulatorSurface; device: SimulatorDevice | undefined; /** It is on the board, its tab dimmed until it is brought back. */ away: boolean }
);

/** The surfaces that are views of an agent's screen, from the row of tabs over its panes. */
export type ViewSurface = Extract<Surface, { kind: 'board' | 'activity' | 'whiteboard' }>;

export const isViewSurface = (surface: Surface): surface is ViewSurface => surface.kind === 'board' || surface.kind === 'activity' || surface.kind === 'whiteboard';

const VIEW_LABELS: Record<ViewSurface['kind'], string> = { board: 'Board', activity: 'Activity', whiteboard: 'Whiteboard' };

/** The surface of an agent's gate. */
export const gateSurfaceOf = (sessionId: string): GateSurface => ({ kind: 'gate', sessionId });

/** The surface of an agent's plans. */
export const planSurfaceOf = (sessionId: string): PlanSurface => ({ kind: 'plan', sessionId });

/** The surface of an implementer's review rounds. */
export const reviewSurfaceOf = (sessionId: string): ReviewSurface => ({ kind: 'review', sessionId });

/** The surface of an agent's review page of a pull request. */
export const reviewPageSurfaceOf = (sessionId: string, pr: PullRequestRef): ReviewPageSurface => ({ kind: 'review-page', sessionId, repo: pr.repo, number: pr.number });

/** What a review page's tab is called, after its pull request's "PR #n". */
const reviewPageLabel = (page: Pick<ReviewPageSurface, 'number'>): string => `Review #${page.number}`;

/** The surface of an agent's own to-do list. */
export const todoSurfaceOf = (sessionId: string): TodoSurface => ({ kind: 'todo', sessionId });

/** The surface of a document an agent showed. */
export const documentSurfaceOf = (document: Pick<DocumentSummary, 'sessionId' | 'id'>): DocumentSurface => ({ kind: 'document', sessionId: document.sessionId, documentId: document.id });

/**
 * A document's surface, named as its tab is: by its file's name, after its agent outside the agent's own window.
 * Undefined once its agent, or the document, has gone.
 */
function documentSurface(owner: TabOwner, surface: Surface, agents: readonly Agent[]): WindowSurface | undefined {
  if (surface.kind !== 'document') return undefined;
  const agent = agents.find((each) => each.sessionId === surface.sessionId);
  const document = agent?.docs.find((each) => each.id === surface.documentId);
  if (agent === undefined || document === undefined) return undefined;
  const own = owner.kind === 'agent' && owner.agent.sessionId === agent.sessionId;
  const name = docName(document.path);
  return { key: surfaceKey(surface), surface, label: own ? name : `${name} · ${agent.name}`, kind: 'document', agent, document };
}

/** The surface of one of an agent's hand-off docs. */
export const docSurfaceOf = (sessionId: string, path: string): DocSurface => ({ kind: 'doc', sessionId, path });

/** A doc's or a document's file name, as its tab is called. */
export const docName = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/** What the tab of an agent's gate, plans, to-do list, review rounds, review page or doc is called; undefined for any other surface. */
function toolName(surface: Surface): string | undefined {
  switch (surface.kind) {
    case 'gate':
      return 'Gate';
    case 'plan':
      return 'Plan';
    case 'todo':
      return 'To do';
    case 'review':
      return 'Review';
    case 'review-page':
      return reviewPageLabel(surface);
    case 'doc':
      return docName(surface.path);
  }
  return undefined;
}

/**
 * An agent's gate's, plans', to-do list's, review rounds', review page's or doc's surface, named as its tab is: Gate,
 * Plan, To do, Review, Review #n or the doc's file name, in its own window; else after its agent. Undefined once its agent has gone.
 */
function agentToolSurface(owner: TabOwner, surface: Surface, agents: readonly Agent[]): WindowSurface | undefined {
  if (surface.kind !== 'gate' && surface.kind !== 'plan' && surface.kind !== 'todo' && surface.kind !== 'review' && surface.kind !== 'review-page' && surface.kind !== 'doc') return undefined;
  const agent = agents.find((each) => each.sessionId === surface.sessionId);
  if (agent === undefined) return undefined;
  const own = owner.kind === 'agent' && owner.agent.sessionId === agent.sessionId;
  const name = toolName(surface);
  // Each is of its surface's own kind.
  return { key: surfaceKey(surface), surface, label: own ? name : `${name} · ${agent.name}`, kind: surface.kind, agent } as WindowSurface;
}

/** A pull request's surface, named as its tab is. */
const pullRequestSurface = (surface: PullRequestSurface): WindowSurface => ({
  key: surfaceKey(surface),
  surface,
  label: `PR #${surface.number}`,
  kind: 'pr',
});

/** A web page's tab's name: the one it was given, else the page's host. */
const webLabel = (surface: WebSurface) => surface.name ?? webTabLabel(surface.url);

/** A web page's surface, named as its tab is. */
const webSurface = (surface: WebSurface): WindowSurface => ({ key: surfaceKey(surface), surface, label: webLabel(surface), kind: 'web' });

/** The simulator's surface, named after its device, while that is on, or on the board (`away`); until the simulators are listed it is taken to be on. */
function simulatorSurface(surface: SimulatorSurface, open: readonly Surface[], { simulators, onBoard = [] }: SessionTargets): WindowSurface | undefined {
  const device = simulators?.devices.find((each) => each.udid === surface.udid);
  const away = onBoard.includes(surface.udid);
  if (simulators != null && !isDeviceOn(device) && !away) return undefined;
  return { key: surfaceKey(surface), surface, label: simulatorLabel(device, open, simulators), kind: 'simulator', device, away };
}

/** What a simulator's tab says: its device's name, with its iOS version where another of the `open` tabs' devices has that name. */
export function simulatorLabel(device: SimulatorDevice | undefined, open: readonly Surface[], simulators: SimulatorsState | null | undefined): string {
  if (device === undefined) return 'Simulator';
  const namesake = simulators?.devices.some((each) => each.udid !== device.udid && each.name === device.name && isDeviceOn(each) && open.some((surface) => surface.kind === 'simulator' && surface.udid === each.udid));
  return namesake === true ? `${device.name} · ${device.runtime}` : device.name;
}

/** Whether the surface `key` is in a pane beside the one that holds the window's own (the chat): not so for a tab over the chat, whatever else is split. */
export function isBesideOwn(panes: readonly { surfaces: readonly { key: string }[] }[], key: string): boolean {
  const paneOf = (wanted: string) => panes.find((pane) => pane.surfaces.some((surface) => surface.key === wanted));
  const own = paneOf(OWN_SURFACE);
  return own !== undefined && paneOf(key) !== own;
}

/** Whether a simulator is booted or booting: one that isn't has no tab. */
export const isDeviceOn = (device: SimulatorDevice | undefined): boolean => device?.state === 'booted' || device?.state === 'booting';

/** The session `surface` shows, if it is another session's and that is still there to show, never the window's own. */
function sessionSurface(owner: TabOwner, surface: Surface, targets: SessionTargets): WindowSurface | undefined {
  if (surface.kind !== 'session') return undefined;
  const { target } = surface;
  const key = surfaceKey(surface);
  const named = windowOwner(owner);
  if (target.kind === named.kind && target.id === named.id) return undefined;
  if (target.kind === 'agent') {
    const agent = targets.agents.find((each) => each.sessionId === target.id);
    return agent === undefined ? undefined : { key, surface, label: agent.name, kind: 'agent', agent };
  }
  const tile = targets.tiles.find((each) => each.id === target.id && each.owner === null);
  return tile === undefined ? undefined : { key, surface, label: tile.name, kind: 'tile', shell: tile };
}

/**
 * Every surface the window has: its own and its shell tabs (`windowTabs`), then those of `shown` (its layout's) that
 * show another session still there, then its pull requests and web pages, which are there for as long as their tabs
 * are, then what its agents show, and the simulators that are on. A tile that became a tab is no longer one to show.
 */
export function windowSurfaces(owner: TabOwner, shells: readonly Shell[], shown: readonly Surface[], targets: SessionTargets): WindowSurface[] {
  const half = owner.kind === 'agent' ? shown.find((surface) => surface.kind === 'own-view') : undefined;
  const name = owner.kind === 'agent' ? (targets.agents.find((agent) => agent.sessionId === owner.agent.sessionId)?.name ?? '') : '';
  const labelOf = (view: SessionView) => halfLabel(view, name, shown.some((surface) => surface.kind === 'session' && surface.target.kind === 'agent'));
  const tabs = windowTabs(owner, shells).map((tab): WindowSurface => {
    const surface = tabSurface(tab.id);
    const label = half !== undefined && tab.id === OWN_TAB ? labelOf(otherView(half.view)) : tab.label;
    return { key: surfaceKey(surface), surface, label, kind: 'tab', tab };
  });
  return [
    ...tabs,
    ...(half === undefined || owner.kind !== 'agent' ? [] : [{ key: surfaceKey(half), surface: half, label: labelOf(half.view), kind: 'own-view' as const, view: half.view, sessionId: owner.agent.sessionId }]),
    ...shown.flatMap((surface) => sessionSurface(owner, surface, targets) ?? []),
    ...shown.flatMap((surface) => (surface.kind === 'pr' ? [pullRequestSurface(surface)] : surface.kind === 'web' ? [webSurface(surface)] : [])),
    ...shown.flatMap((surface) => agentToolSurface(owner, surface, targets.agents) ?? []),
    ...shown.flatMap((surface) => documentSurface(owner, surface, targets.agents) ?? []),
    ...shown.flatMap((surface) => (surface.kind === 'simulator' ? (simulatorSurface(surface, shown, targets) ?? []) : [])),
    ...shown.flatMap((surface) => {
      if (!isViewSurface(surface)) return [];
      const key = surfaceKey(surface);
      return [{ key, surface, label: targets.viewLabels?.get(key) ?? VIEW_LABELS[surface.kind], kind: 'view' as const }];
    }),
  ];
}

/** What a tab window popped out with `surface` is called (slice 4): the pull request, or the web page's tab's name. */
export function tabWindowTitle(surface: Surface): string {
  if (surface.kind === 'pr') return `${surface.repo}#${surface.number}`;
  if (surface.kind === 'web') return webLabel(surface);
  if (surface.kind === 'document') return 'Document';
  if (surface.kind === 'simulator') return 'Simulator';
  return toolName(surface) ?? 'Tabs';
}

/** The pull requests the window's + menu offers to open as a tab: its agent's on GitHub, newest first, not shown yet. */
export function pullRequestChoices(pullRequests: readonly PullRequest[], shown: readonly Surface[]): { label: string; surface: Surface }[] {
  const showing = new Set(shown.map(surfaceKey));
  return pullRequests.flatMap((pr) => {
    const surface = pullRequestSurfaceOf(pr);
    return surface === undefined || showing.has(surfaceKey(surface)) ? [] : [{ label: `#${pr.number} ${pr.title}`, surface }];
  });
}

/** The agent's to-do list the window's + menu offers to open as a tab: only in an agent's window, and not once it is shown. */
export function todoChoice(owner: TabOwner | undefined, shown: readonly Surface[]): TodoSurface | undefined {
  if (owner?.kind !== 'agent') return undefined;
  const surface = todoSurfaceOf(owner.agent.sessionId);
  return shown.some((each) => surfaceKey(each) === surfaceKey(surface)) ? undefined : surface;
}

/** The PR tab's surface for one of an agent's pull requests: undefined for one whose URL names no GitHub pull request. */
export function pullRequestSurfaceOf(pr: Pick<PullRequest, 'url'>): PullRequestSurface | undefined {
  const ref = pullRequestOfUrl(pr.url);
  return ref === undefined ? undefined : { kind: 'pr', ...ref };
}

/** The agents a window renders every change of: its own, and those its tabs show (the sorted session ids). */
export function surfaceAgentIds(owner: TabOwner | undefined, shown: readonly Surface[]): string[] {
  const ids = new Set<string>(owner?.kind === 'agent' ? [owner.agent.sessionId] : []);
  for (const surface of shown) {
    if (surface.kind === 'session' && surface.target.kind === 'agent') ids.add(surface.target.id);
    else if (surface.kind === 'gate' || surface.kind === 'plan' || surface.kind === 'todo' || surface.kind === 'review' || surface.kind === 'review-page' || surface.kind === 'doc' || surface.kind === 'document') ids.add(surface.sessionId);
  }
  return [...ids].sort();
}

/** The sessions the window's + menu offers to show as a tab: every other agent, then every shell tile, not shown yet. */
export function sessionChoices(owner: TabOwner, shown: readonly Surface[], targets: SessionTargets): WindowSurface[] {
  const showing = new Set(shown.map(surfaceKey));
  const candidates: Surface[] = [
    ...targets.agents.map((agent): Surface => ({ kind: 'session', target: { kind: 'agent', id: agent.sessionId } })),
    ...targets.tiles.map((tile): Surface => ({ kind: 'session', target: { kind: 'shell', id: tile.id } })),
  ];
  return candidates.flatMap((surface) => (showing.has(surfaceKey(surface)) ? [] : (sessionSurface(owner, surface, targets) ?? [])));
}
