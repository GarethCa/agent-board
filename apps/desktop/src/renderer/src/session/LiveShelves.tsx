import type { Agent, PullRequest } from '@agent-board/daemon/protocol';
import type { ReactNode } from 'react';
import type { Surface } from '@agent-board/daemon/window-layout';
import { useGateRun } from '../gate/GatesProvider';
import { gated } from '../gate/gate-view';
import { useNow } from '../inbox/use-now';
import { useNeedsYouShows } from '../needs-you-setting';
import { errorMessage } from '../../../shared/errors';
import { AgentShelves, type ShelfViews } from './AgentShelves';
import { useDetailsWidth } from './DetailsHandle';
import { folderActions } from './folder-actions';
import { useLiveFolder } from './live-folder';
import { useRecordDeletes } from './RecordList';
import { useHomeDir } from './use-home-dir';
import type { ShelfId } from './shelves';
import { requestTab } from './tab-request';
import { gateSurfaceOf } from './tabs';
import { useShelvesAgents } from './use-live-board';

const NO_AGENTS: readonly Agent[] = [];

interface LiveShelvesProps {
  agent: Agent;
  /** Collapsed to the rail (⌘I), and how to change that. */
  collapsed: boolean;
  onCollapsed(collapsed: boolean): void;
  /** The shelf it is on, or opens on from the rail. */
  shelf: ShelfId;
  /** Must be stable. */
  onShelf(shelf: ShelfId): void;
  /** The Background card, where it is open in the sidebar. */
  shells: ReactNode;
  /** Says why something it did failed. Must be stable. */
  onProblem(problem: string | undefined): void;
  onOpenLink(url: string): void;
  onOpenPullRequest(pr: Pick<PullRequest, 'url'>): void;
  onOpenSurface?(surface: Surface): void;
  onOpenWeb(url: string): void;
  /** A pop-up's views, listed first in its sidebar. */
  views?: ShelfViews | undefined;
}

/**
 * An agent's sidebar in its window, at its leading edge.
 * Its shelves (AgentShelves.tsx), kept current from the board: its crew (and who started it, read through
 * `useShelvesAgents`, so it renders for no other agent's change), its folder now, its gate and its clock.
 */
export function LiveShelves({ agent, collapsed, onCollapsed, shelf, onShelf, shells, onProblem, onOpenLink, onOpenPullRequest, onOpenSurface, onOpenWeb, views }: LiveShelvesProps) {
  const agents = useShelvesAgents(agent) ?? NO_AGENTS;
  const shows = useNeedsYouShows();
  const folder = useLiveFolder(agent.shellSessionId ?? agent.sessionId) ?? agent.cwd;
  const home = useHomeDir();
  const gateRun = useGateRun(agent.sessionId);
  const now = useNow(agent.schedule !== null);
  const records = useRecordDeletes(agent.sessionId, onProblem);
  const width = useDetailsWidth();
  const failed = (what: string) => (error: unknown) => onProblem(`could not ${what}: ${errorMessage(error)}`);
  const hasGate = gated(agent);
  return (
    <AgentShelves
      agent={agent}
      agents={agents}
      shows={shows}
      folder={folder}
      home={home}
      gate={hasGate ? gateRun : null}
      now={new Date(now)}
      records={records}
      width={width}
      collapsed={collapsed}
      onCollapsed={onCollapsed}
      shelf={shelf}
      onShelf={onShelf}
      shells={shells}
      views={views}
      actions={{
        openLink: onOpenLink,
        openPullRequest: onOpenPullRequest,
        openSurface: onOpenSurface,
        openWeb: onOpenWeb,
        ...folderActions(failed),
        runGate: hasGate
          ? () => {
              requestTab(agent.sessionId, gateSurfaceOf(agent.sessionId));
              void window.agentBoard.gates.run(agent.sessionId).catch(failed('run the gate'));
            }
          : undefined,
      }}
    />
  );
}

