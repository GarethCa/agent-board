import { BANNERS_CHANNEL, NOTIFICATION_DEFAULTS, type Agent, type AgentNotification, type AnyNotification, type Board, type NotificationSettings } from '@agent-board/daemon/protocol';
import { createDecider } from '@agent-board/daemon/notice-decide';
import { routesFromSwitches } from '@agent-board/daemon/notice-routes';
import { appStateOf, type AppStatus } from './app-state';

export type { AgentNotification };

export interface AgentAlertsOptions {
  /** Raises the OS notification. */
  notify(notification: AnyNotification): void;
  /** Shows the app's state, and how many agents wait, on the dock icon, its badge and the menu bar. */
  showState(state: AppStatus): void;
  /** Whether one of the app's windows is in front, so the user sees the board change: no notification then, unless asked. */
  inFront?(): boolean;
}

/**
 * Follows every agent's state, as the daemon reports it, for the app's state (needs, working or quiet) with the needs-you
 * inbox's size, on the dock and menu bar; and raises the OS notifications the daemon decides on (`show`), unless the app
 * is in front. A daemon too old to decide leaves it to the app, which then goes by the same rules (`createDecider`).
 */
export interface AgentAlerts {
  /**
   * Takes a full listing of the agents, and the settings as they are. Agents heard of before are compared with what
   * they were, as for `updated`; agents new to it are taken as they are, without a notification. `daemonDecides` is
   * whether this daemon says what to notify of: left out, it is as it was, and at first it doesn't.
   */
  reset(agents: readonly Agent[], settings?: NotificationSettings, boards?: readonly Board[], boardShown?: string, daemonDecides?: boolean): void;
  /**
   * Raises a notification the daemon decided on. One of an agent's or a flow's isn't while the app is in front, unless the
   * user asked for those too; one of a notification channel always is, as no board shows that a channel was added.
   */
  show(notification: AnyNotification): void;
  /** Takes the agent as it is now. If the app decides, notifies of its new request, unless it is muted. */
  updated(agent: Agent): void;
  /** Forgets a deleted agent. */
  removed(sessionId: string): void;
  /** Takes the settings as they are now. */
  settingsChanged(settings: NotificationSettings): void;
  /** Takes every board as it is now: a muted or paused one notifies nothing and leaves the badge. */
  boardsChanged(boards: readonly Board[]): void;
  /** Takes the board the app shows now (`boards.summary`'s `open`): a notification from another leads with its name. */
  boardShownChanged(boardId: string): void;
}

export function createAgentAlerts(options: AgentAlertsOptions): AgentAlerts {
  const agents = new Map<string, Agent>();
  // Until the daemon's are read: its defaults.
  let settings: NotificationSettings = NOTIFICATION_DEFAULTS;
  // Until the daemon's are read: none, so nothing is muted.
  let boards: readonly Board[] = [];
  // The board the app shows, as the daemon says (`boards.summary`): until it is read, the first.
  let boardShown: string | undefined;
  let daemonDecides = false;
  let shown: AppStatus | undefined;
  // Hears every agent even while the daemon decides, so an older daemon taking over tells of nothing twice.
  const decider = createDecider({ needsYouShows: () => settings.needsYouShows, boards: () => boards, boardShown: () => boardShown });

  const showState = () => {
    const next = appStateOf([...agents.values()], settings.needsYouShows, boards);
    if (next.state !== shown?.state || next.waiting !== shown.waiting) options.showState(next);
    shown = next;
  };

  const show = (notification: AnyNotification) => {
    const ofChannel = !('sessionId' in notification) && !('flowId' in notification);
    if (ofChannel || settings.notifyInFront || options.inFront?.() !== true) options.notify(notification);
  };

  const track = (agent: Agent) => {
    agents.set(agent.sessionId, agent);
    const news = decider.observe(agent);
    if (daemonDecides) return;
    const routes = routesFromSwitches({ notifications: settings.notifications, alertBanners: settings.alertBanners });
    for (const { event, notification } of news) if (routes[event].includes(BANNERS_CHANNEL)) show(notification);
  };

  return {
    reset(listed, next, listedBoards, listedShown, decides) {
      if (next !== undefined) settings = next;
      if (listedBoards !== undefined) boards = listedBoards;
      if (listedShown !== undefined) boardShown = listedShown;
      if (decides !== undefined) daemonDecides = decides;
      const gone = new Set(agents.keys());
      for (const agent of listed) {
        gone.delete(agent.sessionId);
        track(agent);
      }
      for (const sessionId of gone) {
        agents.delete(sessionId);
        decider.forget(sessionId);
      }
      showState();
    },
    show,
    updated(agent) {
      track(agent);
      showState();
    },
    removed(sessionId) {
      agents.delete(sessionId);
      decider.forget(sessionId);
      showState();
    },
    settingsChanged(next) {
      const relisted = next.needsYouShows !== settings.needsYouShows;
      settings = next;
      // What the change lists now was there before it: no news.
      if (relisted) decider.relist(agents.values());
      showState();
    },
    boardShownChanged(boardId) {
      boardShown = boardId;
    },
    boardsChanged(next) {
      boards = next;
      showState();
    },
  };
}
