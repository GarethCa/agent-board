// What a board's cards and tiles read of the rest of it: an agent's name now, its plan, a clock's next run, who is in a
// folded zone. Worked out here from the board's records, so every view of a board gives its cards the same.
import { useMemo, type ReactNode } from 'react';
import type { Agent, BoardItem, ClockStatus, DocumentSummary, ExternalSession, NeedsYouShows, PullRequest } from '@agent-board/daemon/protocol';
import { cardHasAgent } from './brief-edges';
import { CrewViewContext, type CrewView } from './crew-chip';
import type { CrewFrame } from './crews';
import { withFoldedExternals } from './fold-zone';
import { HandPlacedContext } from './HandPlacedMark';
import { ClockBoardContext, type ClockBoard } from './items/ClockNode';
import { CrewCardBoardContext, type CrewCardBoard } from './items/CrewCardNode';
import { DocumentCardsContext, type DocumentCards } from './items/DocumentNode';
import { IssueCardContext, type IssueCardActions } from './items/IssueNode';
import { PlanCardsContext, type PlanCards } from './items/PlanNode';
import { StepsLookupContext } from './items/StepsNode';
import type { StepsLookup } from './items/steps-view';
import { TodoLookupContext } from './items/todo-lookup';
import type { TodoLookup } from './items/todo-view';
import { ProjectSummaryContext, projectSummaries, type ProjectSummary } from './project-summary';
import { isZone, type BoardNode } from './tiles';

/** What the cards' buttons do. Each kept the same between renders, or the cards that read it are drawn again. */
export interface CardActions {
  openDocument(agent: Agent, document: DocumentSummary): void;
  openPlan(agent: Agent): void;
  openAgent(agent: Agent): void;
  openPullRequest(agent: Agent, pr: PullRequest): void;
  editClock(clockId: string): void;
  stopCrew(card: BoardItem): void;
  whyNoStart: IssueCardActions['whyNoStart'];
  startFromIssue: IssueCardActions['start'];
}

const nothing = () => {};
/** For a board that is only looked at. */
const NO_CARD_ACTIONS: CardActions = {
  openDocument: nothing, openPlan: nothing, openAgent: nothing, openPullRequest: nothing, editClock: nothing, stopCrew: nothing, whyNoStart: () => undefined, startFromIssue: nothing,
};

/** Finds an agent on the board by its session. */
type FindAgent = (sessionId: string) => Agent | undefined;
const agentFinder = (agents: readonly Agent[]): FindAgent => (sessionId) => agents.find((each) => each.sessionId === sessionId);

const documentCardsOf = (find: FindAgent, open: DocumentCards['open']): DocumentCards => ({
  find(sessionId, documentId) {
    const agent = find(sessionId);
    const document = agent?.docs.find((each) => each.id === documentId);
    return agent === undefined || document === undefined ? undefined : { agent, document };
  },
  open,
});

/** A steps card names agents: who does a step, who waits on it, and who answers it while it is live. */
const stepsLookupOf = (find: FindAgent): StepsLookup => ({ live: (sessionId) => find(sessionId)?.endedAt === null, name: (sessionId) => find(sessionId)?.name });

/** A to-do list names the agents that wrote its lines, by their names and harnesses now. */
const todoLookupOf = (find: FindAgent): TodoLookup => ({ name: (sessionId) => find(sessionId)?.name, harness: (sessionId) => find(sessionId)?.harness });

/** What each folded zone's chip says of its agents, by zone id: how many need you, and the rest by status, the external sessions it hides counted too. */
const summariesOf = (agents: readonly Agent[], externals: readonly ExternalSession[], folded: readonly string[], shows: NeedsYouShows): ReadonlyMap<string, ProjectSummary> =>
  withFoldedExternals(projectSummaries(agents, shows), folded, externals);

const lines = (text: string) => (text === '' ? [] : text.split('\n'));

export interface CardReads {
  documents: DocumentCards;
  plans: PlanCards;
  steps: StepsLookup;
  todos: TodoLookup;
  clocks: ClockBoard;
  crews: CrewCardBoard;
  issues: IssueCardActions;
  summaries: ReadonlyMap<string, ProjectSummary>;
  handPlaced: ReadonlySet<string>;
  crewView: CrewView;
}

/** What the cards read, each part the same until what it is worked out from changes. */
export function useCardReads(
  board: {
    agents: readonly Agent[];
    externals: readonly ExternalSession[];
    /** The nodes where they are saved. */
    nodes: readonly BoardNode[];
    /** The crew frames of those (`crewFrames`). */
    frames: readonly CrewFrame[];
    clocks: ReadonlyMap<string, ClockStatus>;
    shows: NeedsYouShows;
  },
  actions: CardActions = NO_CARD_ACTIONS,
): CardReads {
  const { agents, externals, nodes, frames, clocks, shows } = board;
  const { openDocument, openPlan, openAgent, openPullRequest, editClock, stopCrew, whyNoStart, startFromIssue } = actions;
  const find = useMemo(() => agentFinder(agents), [agents]);
  const documents = useMemo(() => documentCardsOf(find, openDocument), [find, openDocument]);
  const plans = useMemo<PlanCards>(() => ({ find, open: openPlan }), [find, openPlan]);
  const steps = useMemo(() => stepsLookupOf(find), [find]);
  const todos = useMemo(() => todoLookupOf(find), [find]);
  const clockBoard = useMemo<ClockBoard>(() => ({ statuses: clocks, agentName: (sessionId) => find(sessionId)?.name, edit: editClock }), [clocks, find, editClock]);
  const crews = useMemo<CrewCardBoard>(() => {
    const withAgent = (sessionId: string, open: (agent: Agent) => void) => {
      const agent = find(sessionId);
      if (agent !== undefined) open(agent);
    };
    return { agents, openAgent: (sessionId) => withAgent(sessionId, openAgent), openPullRequest: (sessionId, pr) => withAgent(sessionId, (agent) => openPullRequest(agent, pr)), stop: stopCrew };
  }, [agents, find, openAgent, openPullRequest, stopCrew]);
  const issues = useMemo<IssueCardActions>(() => ({ whyNoStart, hasAgent: (card) => cardHasAgent(card, agents), start: startFromIssue }), [agents, whyNoStart, startFromIssue]);
  const folded = nodes.flatMap((node) => (isZone(node) && node.data.zone.folded ? [node.id] : [])).join('\n');
  const counted = useMemo(() => summariesOf(agents, externals, lines(folded), shows), [agents, externals, folded, shows]);
  // The same map until a count changes: every well reads it, and agents change on every bit of activity.
  const countedKey = JSON.stringify([...counted]);
  const summaries = useMemo(() => counted, [countedKey]);
  // The tiles placed by hand in a zone with a layout rule, for their pin mark: one set while the marks stay the same, so
  // the tiles draw again only when one changes.
  const placed = nodes.flatMap((node) => (isZone(node) ? node.data.zone.handPlaced : [])).join('\n');
  const handPlaced = useMemo<ReadonlySet<string>>(() => new Set(lines(placed)), [placed]);
  const framed = frames.flatMap((frame) => frame.members).join('\n');
  const crewView = useMemo<CrewView>(() => ({ framed: new Set(lines(framed)) }), [framed]);
  return { documents, plans, steps, todos, clocks: clockBoard, crews, issues, summaries, handPlaced, crewView };
}

/** Gives the cards within what they read. */
export const CardReadsProvider = ({ reads, children }: { reads: CardReads; children: ReactNode }) => (
  <IssueCardContext value={reads.issues}>
    <HandPlacedContext value={reads.handPlaced}>
      <CrewViewContext value={reads.crewView}>
        <ProjectSummaryContext value={reads.summaries}>
          <DocumentCardsContext value={reads.documents}>
            <PlanCardsContext value={reads.plans}>
              <StepsLookupContext value={reads.steps}>
                <TodoLookupContext value={reads.todos}>
                  <ClockBoardContext value={reads.clocks}>
                    <CrewCardBoardContext value={reads.crews}>{children}</CrewCardBoardContext>
                  </ClockBoardContext>
                </TodoLookupContext>
              </StepsLookupContext>
            </PlanCardsContext>
          </DocumentCardsContext>
        </ProjectSummaryContext>
      </CrewViewContext>
    </HandPlacedContext>
  </IssueCardContext>
);
