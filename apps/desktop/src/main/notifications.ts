import { BrowserWindow, Notification } from 'electron';
import type { DaemonLink } from '@agent-board/daemon/client';
import { withoutDirectionMarks } from '@agent-board/daemon/text-words';
import { createAgentAlerts } from './alerts';
import { createAppIcon } from './app-icon';
import { inBackgroundMode } from './background';
import { createChannelWatch } from './channel-watch';
import { followAgents } from './follow-agents';
import type { AppNotification } from './notifications-types';

export type { AppNotification };

/**
 * Raises a notification and calls `onClick` when the user clicks it. `onShown` is called once the OS showed it: never
 * where it has no notifications, or they are off for the app.
 */
export type Notifier = (notification: AppNotification, onClick: () => void, onShown?: () => void) => void;

/** A notification the fake notifier raised, as e2e tests read it from the main process. */
export interface FakeNotification extends AppNotification {
  click(): void;
}

declare global {
  /** What the fake notifier raised, oldest first. */
  var agentBoardNotifications: FakeNotification[] | undefined;
}

/**
 * Raises OS notifications. Electron drops a notification's click handler if the object is garbage collected while
 * it shows, so each is kept until it is clicked or closed.
 */
function osNotifier(): Notifier {
  const showing = new Set<Notification>();
  return ({ title, body }, onClick, onShown) => {
    if (!Notification.isSupported()) return;
    const notification = new Notification({ title, body });
    showing.add(notification);
    notification.on('click', () => {
      showing.delete(notification);
      onClick();
    });
    notification.on('show', () => onShown?.());
    notification.on('close', () => showing.delete(notification));
    notification.show();
  };
}

/** Keeps notifications on `globalThis.agentBoardNotifications` instead, for tests: they never reach the OS. */
function fakeNotifier(): Notifier {
  const raised: FakeNotification[] = (globalThis.agentBoardNotifications = []);
  return (notification, onClick, onShown) => {
    raised.push({ ...notification, click: onClick });
    onShown?.();
  };
}

/**
 * The OS's notifications, or with `AGENT_BOARD_FAKE_NOTIFICATIONS` set, as tests do, ones that are only recorded. That
 * variable counts only when the run honours test overrides (`testOverrides`, from `honoursTestOverrides`). Either way a
 * notification's words, many of them an agent's, lose their direction marks.
 */
export function createNotifier(testOverrides: boolean): Notifier {
  const raise = isFake(testOverrides) ? fakeNotifier() : osNotifier();
  return (notification, onClick, onShown) =>
    raise({ ...notification, title: withoutDirectionMarks(notification.title), body: withoutDirectionMarks(notification.body) }, onClick, onShown);
}

/** Whether notifications go to the fake notifier rather than the OS. */
export function isFake(testOverrides: boolean): boolean {
  return testOverrides && Boolean(process.env.AGENT_BOARD_FAKE_NOTIFICATIONS);
}

/**
 * Notifies the user through `notify` of what the daemon decides to tell them (`createAgentAlerts`), and shows the app's
 * state on the dock icon, its badge and the menu bar (`createAppIcon`). Clicking a notification calls `openAgent`, and
 * clicking the menu-bar icon `openBoard`, as does clicking one about a flow, with its board shown; clicking news of a notification channel calls `openChannel`. Also tells of each
 * notification channel added or changed (`createChannelWatch`, with its record in `dataDir`). Returns the function that stops it.
 */
export function registerNotifications(
  daemon: DaemonLink,
  notify: Notifier,
  openAgent: (sessionId: string) => void,
  openBoard: () => void,
  openChannel: (channelId: string | undefined) => void,
  dataDir: string,
): () => void {
  // Not in e2e runs (background mode): a test's app would leave an icon in the developer's menu bar.
  const appIcon = createAppIcon({ menuBar: !inBackgroundMode(), onClick: openBoard });
  const alerts = createAgentAlerts({
    notify: (notification) => {
      if ('flowId' in notification) {
        const { boardId } = notification;
        // A board removed since leaves the one shown.
        return notify(notification, () => void daemon.call('boards.open', { id: boardId }).catch(() => {}).then(openBoard));
      }
      // News of a notification channel is no agent's: a click opens its form in Settings.
      if (!('sessionId' in notification)) return notify(notification, () => openChannel(notification.channelId));
      notify(
        notification,
        () => {
          // A click on a Done banner reads its alert, wherever the agent is already shown.
          if (notification.kind === 'done') void daemon.call('agent.markSeen', { sessionId: notification.sessionId, opened: true }).catch(() => {});
          openAgent(notification.sessionId);
        },
      );
    },
    showState: (status) => appIcon.show(status),
    // A focused window that isn't drawn (an e2e run's, headless) is no board in front of the user.
    inFront: () => BrowserWindow.getFocusedWindow()?.isVisible() === true,
  });
  const channels = createChannelWatch({ dataDir, show: (news, onShown) => notify(news, () => openChannel(news.channelId), onShown) });
  const stopFollowing = followAgents(daemon, alerts, undefined, channels);
  return () => {
    stopFollowing();
    appIcon.stop();
  };
}
