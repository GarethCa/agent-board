import { DaemonRpcError, type DaemonLink } from '@agent-board/daemon/client';
import { RPC_ERROR, type BoardSummary } from '@agent-board/daemon/protocol';
import type { AgentAlerts } from './alerts';
import type { ChannelWatch } from './channel-watch';

/** What following the agents needs of the daemon link. */
export type FollowedLink = Pick<DaemonLink, 'call' | 'onEvent' | 'onConnected' | 'onDisconnected'>;

/** The board the app shows, as the renderer reads it (`lastBoard`, else the first): the one `boards.summary` marks open. */
const openBoard = (summary: readonly BoardSummary[]): string | undefined => summary.find((board) => board.open)?.id;

/** How long to wait before each retry after a drop or a failed listing; the last is repeated. */
const RETRY_DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 30_000];

/**
 * Keeps `alerts` on the daemon's agents, settings and boards: every `agent.*`, `settings.updated` and `boards.changed`
 * event (with the board shown, read from `boards.summary`, as a switch or a delete changes it), and a full listing
 * (with the settings, the boards and the board shown) on every new connection, since
 * events pushed while disconnected are lost. After a drop, or a listing that failed, it lists again after a delay,
 * which reconnects the link (starting the daemon if it is gone), so the badge recovers without anything else calling.
 * Each connection also asks for the daemon's banners (`notices.get`), which it then sends as `notice.show`; a daemon that
 * doesn't know the method is too old to decide on them, and `alerts` does. `channels` takes the notification channels in
 * its answer, and in each `notices.updated`. Returns the function that stops it.
 */
export function followAgents(link: FollowedLink, alerts: AgentAlerts, retryDelaysMs = RETRY_DELAYS_MS, channels?: ChannelWatch): () => void {
  let stopped = false;
  let listing = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;

  const later = () => {
    if (stopped || retry !== undefined) return;
    const delay = retryDelaysMs[Math.min(failures, retryDelaysMs.length - 1)]!;
    failures++;
    retry = setTimeout(() => {
      retry = undefined;
      list();
    }, delay);
  };

  /** How many times the daemon said what the channels are now. */
  let updates = 0;

  /** Asks for the daemon's banners on this connection, and what channels there are. False from a daemon too old to have them. */
  const askForBanners = (): Promise<boolean> => {
    const before = updates;
    return link.call('notices.get', { banners: 'by-switch' }).then(
      (notices) => {
        // An update heard since asking is as new as this answer, or newer.
        if (!stopped && updates === before) channels?.seen(notices.channels);
        return true;
      },
      (error: unknown) => {
        if (error instanceof DaemonRpcError && error.code === RPC_ERROR.methodNotFound) return false;
        throw error;
      },
    );
  };

  /** Lists the agents, unless a listing is in flight: one sent on a new connection covers every event since. */
  const list = () => {
    if (stopped || listing) return;
    clearTimeout(retry);
    retry = undefined;
    listing = true;
    Promise.all([link.call('agent.list'), link.call('settings.get'), link.call('boards.list'), link.call('boards.summary'), askForBanners()]).then(
      ([agents, settings, boards, summary, daemonDecides]) => {
        listing = false;
        failures = 0;
        if (!stopped) alerts.reset(agents, settings, boards, openBoard(summary), daemonDecides);
      },
      () => {
        listing = false;
        later();
      },
    );
  };

  const unsubscribe = [
    link.onEvent((event) => {
      if (event.type === 'agent.updated') alerts.updated(event.agent);
      else if (event.type === 'notice.show') alerts.show(event.notification);
      else if (event.type === 'notices.updated') {
        updates++;
        channels?.seen(event.notices.channels);
      } else if (event.type === 'agent.removed') alerts.removed(event.sessionId);
      else if (event.type === 'settings.updated') alerts.settingsChanged(event.settings);
      else if (event.type === 'boards.changed') {
        // The boards at once; then the board shown as the daemon says, alone, so a late answer never brings older
        // boards back. A failed read leaves it as it was.
        alerts.boardsChanged(event.boards);
        link.call('boards.summary').then(
          (summary) => {
            const open = openBoard(summary);
            if (!stopped && open !== undefined) alerts.boardShownChanged(open);
          },
          () => {},
        );
      }
    }),
    link.onConnected(list),
    link.onDisconnected(later),
  ];
  list();

  return () => {
    stopped = true;
    clearTimeout(retry);
    for (const off of unsubscribe) off();
  };
}
