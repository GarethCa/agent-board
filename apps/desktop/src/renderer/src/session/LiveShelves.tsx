import type { Agent, PullRequest } from '@agent-board/daemon/protocol';
import type { Surface } from '@agent-board/daemon/window-layout';
import { useGateRun } from '../gate/GatesProvider';
import { gated } from '../gate/gate-view';
import { useNow } from '../inbox/use-now';
import { useNeedsYouShows } from '../needs-you-setting';
import { useTechnicalDetails } from '../technical';
import { errorMessage } from '../../../shared/errors';
import { AgentShelves, type ShelfViews } from './AgentShelves';
import { useDetailsWidth } from './DetailsHandle';
import { useLiveFolder } from './live-folder';
import { useRecordDeletes } from './RecordList';
import { useHomeDir } from './SessionDetails';
import { requestTab } from './tab-request';
import { gateSurfaceOf } from './tabs';
import { useShelvesAgents } from './use-live-board';

const NO_AGENTS: readonly Agent[] = [];

interface LiveShelvesProps {
  agent: Agent;
  /** Collapsed to the rail (⌘I), and how to change that. */
  collapsed: boolean;
  onCollapsed(collapsed: boolean): void;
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
 * An agent's sidebar in its window, at its leading edge, under both designs.
 * Its shelves (AgentShelves.tsx), kept current from the board: its crew (and who started it, read through
 * `useShelvesAgents`, so it renders for no other agent's change), its folder now, its gate and its clock.
 */
export function LiveShelves({ agent, collapsed, onCollapsed, onProblem, onOpenLink, onOpenPullRequest, onOpenSurface, onOpenWeb, views }: LiveShelvesProps) {
  const agents = useShelvesAgents(agent) ?? NO_AGENTS;
  const shows = useNeedsYouShows();
  const technical = useTechnicalDetails();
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
      technical={technical}
      folder={folder}
      home={home}
      gate={hasGate ? gateRun : null}
      now={new Date(now)}
      records={records}
      width={width}
      collapsed={collapsed}
      onCollapsed={onCollapsed}
      views={views}
      actions={{
        openLink: onOpenLink,
        openPullRequest: onOpenPullRequest,
        openSurface: onOpenSurface,
        openWeb: onOpenWeb,
        revealFile: (path) => void window.agentBoard.sessions.revealFile(path).catch(failed('show the file')),
        copyFolder: (path) => void navigator.clipboard.writeText(path).catch(failed('copy')),
        revealFolder: (path) => void window.agentBoard.sessions.revealFolder(path).catch(failed('reveal the folder')),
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

