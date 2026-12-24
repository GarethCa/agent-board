// The links back to a flow board from what its flows made: a zone's chip for the flows that land in it, and a tile's for
// the flow that started it. Each opens the flow board on what it names; none is drawn where no flow is.
import { memo, useContext } from 'react';
import { Workflow } from 'lucide-react';
import { Chip, Menu } from '../ui';
import { FlowLinksContext, flowWords, landingsLine, landingsParts, type FlowLanding, type FlowOrigin } from './flow-links';
import { useIconWhenCut } from './use-icon-when-cut';

const UP = <span className="flow-link-go" aria-hidden="true">↗</span>;

/** On a zone, the flows that land in it and how many of their agents run there: a click opens the flow board on the step that lands here, or lists them when there are several. */
export const ZoneFlowChip = memo(function ZoneFlowChip({ landings }: { landings: readonly FlowLanding[] }) {
  const { show } = useContext(FlowLinksContext);
  const { who, running } = landingsParts(landings);
  const words = useIconWhenCut(who);
  const [first] = landings;
  if (first === undefined) return null;
  const open = ({ boardId, flowId, stepId }: FlowLanding) => show({ boardId, flowId, stepId });
  const line = landingsLine(landings);
  const several = landings.length > 1;
  const chip = (
    <Chip
      className="flow-link-chip zone-flow-chip nodrag"
      data-testid="zone-flow-chip"
      icon={<Workflow aria-hidden />}
      aria-label={several ? `${line}: list them` : `${line}: show it on the flow board`}
      title={`${line}\n${several ? 'List them' : 'Show it on the flow board'}`}
      onClick={several ? undefined : () => open(first)}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <span className="flow-link-text" ref={words}>
        {who}
      </span>
      {running !== undefined && <span className="flow-link-count">{running}</span>}
      {UP}
    </Chip>
  );
  if (!several) return chip;
  return <Menu entries={landings.map((landing) => ({ id: landing.flowId, icon: <Workflow aria-hidden />, label: landingsLine([landing]), onSelect: () => open(landing) }))}>{chip}</Menu>;
});

/** The flows that land in a zone. */
export const useLandings = (zoneId: string): readonly FlowLanding[] => useContext(FlowLinksContext).landings.get(zoneId) ?? NOWHERE;
const NOWHERE: readonly FlowLanding[] = [];

/** On an agent's tile, the flow that started it: a click shows its trail. With `wholeOnly` its words show only where all of them fit. */
export const FlowOriginChip = memo(function FlowOriginChip({ origin, foldRank, wholeOnly }: { origin: FlowOrigin; foldRank?: number; wholeOnly?: boolean }) {
  const { show } = useContext(FlowLinksContext);
  const words = useIconWhenCut(`from ${origin.name}`, { lead: 'from ', wholeOnly });
  return (
    <Chip
      className="flow-link-chip tile-flow-chip nodrag"
      data-testid="tile-flow"
      data-fold-rank={foldRank}
      icon={<Workflow aria-hidden />}
      aria-label={`Started by ${flowWords(origin.name)}: show its trail`}
      title={`Started by ${flowWords(origin.name)}\nShow its trail`}
      onClick={() => show(trailOf(origin))}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <span className="flow-link-text" ref={words}>
        from {origin.name}
      </span>
    </Chip>
  );
});

/** What to ask for to show the trail of what `origin` made. */
export const trailOf = ({ boardId, flowId, itemId }: FlowOrigin) => ({ boardId, flowId, itemId });

/** Under a folded queue's name, the flow that adds its jobs: a click opens the flow board on the last one's trail. */
export function QueueFedBy({ origins }: { origins: readonly FlowOrigin[] }) {
  const { show } = useContext(FlowLinksContext);
  const last = origins.at(-1);
  if (last === undefined) return null;
  const flows = new Set(origins.map((origin) => origin.flowId)).size;
  const line = `Fed by ${flows === 1 ? flowWords(last.name) : `${flows} flows`}`;
  return (
    <button type="button" className="listcard-icon-sub flow-link queue-fed-by nodrag" data-testid="queue-fed-by" aria-label={`${line}: show its latest job's trail`} title={`${line}\nShow its latest job's trail`} onClick={() => show(trailOf(last))} onDoubleClick={(event) => event.stopPropagation()}>
      <Workflow aria-hidden />
      <span className="flow-link-text">{flows === 1 ? last.name : `${flows} flows`}</span>
      {UP}
    </button>
  );
}
