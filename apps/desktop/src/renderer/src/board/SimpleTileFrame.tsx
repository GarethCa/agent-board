import { useContext, type CSSProperties, type ReactNode, type RefCallback } from 'react';
import { Expand } from 'lucide-react';
import { needsYouNow, shortIssueId, TRACKER_PROVIDERS, waitsForYou, type Agent, type Harness, type NeedsYouShows, type PullRequest, type Whiteboard } from '@agent-board/daemon/protocol';
import type { HumanStatus, ImplementerFacts } from '@agent-board/daemon/human-status';
import { lookShown, type CharacterLook } from '@agent-board/daemon/character';
import { Button, Chip, EditableName, HoverCard, Spinner, usePendingAction } from '../ui';
import { useNeedsYouShows } from '../needs-you-setting';
import { dropKey, dropOver as dropOverValue } from '../session/shell-moves';
import type { CalmAction } from './calm-tile';
import { TileRobot } from './CommandFigure';
import { HandoffsContext } from './flow-edges';
import { helperIcon, huddleHead, huddleAsk, namedAsIssue, type HuddleButton, type HuddleAsk } from './huddle';
import { OneButton as HuddleOneButton } from './huddle-parts';
import { useHuddleWhiteboards, WhiteboardChip } from '../whiteboard/whiteboards';
import { SimulatorOnBoardChip } from './items/SimulatorOnBoardChip';
import { useSimulatorsOnBoard, type SimulatorOnBoard } from './items/simulators-on-board';
import { badgeLine, GLANCE_FOLD_RANK, isStarting } from './tile-footer';
import { useFooterFold } from './use-footer-fold';
import { useHuddleTileMenu } from './use-huddle-chat-menu';
import { JobTicket, useHeldJobs } from './items/taken-jobs';
import { useFlowOrigin } from '../flowboard/flow-links';
import { FlowOriginChip } from '../flowboard/FlowLinkChips';
import { useJobDropOver } from './items/queue-board';
import { useBoardCommands } from './commands';
import { useAgentTileMenu } from './agent-tile-menu';
import { useNowForSince, useNowToward } from '../inbox/use-now';
import { calmTimes, QUIET_TILE, tileProgress, type TileTimes } from './tile-shows';
import { ReviewerMark } from './ReviewerMark';
import { poseOfStatus } from './tile-pose';
import { PullRequestChip } from './PullRequestChip';
import { ReviewVerdictChip, useTileReview, type TileReview } from './ReviewVerdictChip';
import { PlusChip, type PlusItem } from './PlusChip';
import { SubagentPerch } from './SubagentPerch';
import { ClickOpensContext, TileActionsContext, type TileActions, type TileData } from './tile';
import { agentTileTip, answerHuddle } from './click-opens';
import { CaptainBadge, lastMessageCard, MutedBell, nameClass, stopPropagation, TileButton, TileHead, TileMenu, TrustRow, UndeliveredRow, UnsentRow, UntypedRow } from './tile-parts';
import { splitReviewerName } from './tile-name';
import { useTileRename } from './use-tile-rename';
import { useFittedLines } from './use-fitted-lines';
import { quickAskOf, tileDialogOf } from './quick-ask';
import { TileQuickAsk } from './TileQuickAsk';
import { TileDialogAsk } from './DialogQuickAsk';
import { HandPlacedMark } from './HandPlacedMark';
import { FrostMark } from './FrostMark';
import { frostedClasses } from './paused';

export type SimpleTileProps = { id: string; selected: boolean; agent: Agent } & Pick<TileData, 'repo' | 'from' | 'crew' | 'crewFlags' | 'implementer' | 'helpers'>;

/** The tile designs this frame draws: Simplified's calm tile, and the two glance designs. */
export type SimpleTileDesign = 'calm' | 'porthole' | 'shelf';

/** What a design reads an agent as: at least its status, its line, and its one button. */
export interface SimpleFace {
  status: HumanStatus;
  /** Its word, when it has one of its own. */
  word?: string;
  line: string | null;
  action: CalmAction | null;
}

/** How a design reads an agent: on its own, and as its huddle's own ask (Ready to merge, New review, merged) changes that. */
export interface SimpleFaceReader<F extends SimpleFace> {
  face(agent: Agent, shows: NeedsYouShows, implementer?: ImplementerFacts | null): F;
  huddle(face: F, own: HuddleAsk): F;
  /** The design's own data on the tile's root, read from its face. */
  root?(face: F): Record<`data-${string}`, string | number | undefined>;
}

/** What a design draws, each part wired already, so a design only lays them out. */
export interface SimpleTileParts<F extends SimpleFace> {
  agent: Agent;
  face: F;
  /** Its status in the six the app names everywhere, for its glyph. */
  status: HumanStatus;
  /** A huddle's own ask that stands up in its own colour on its word: green to merge, blue for a new review. */
  ask: 'merge' | 'new' | undefined;
  /** Its character's look, as its status and its own pose say. */
  look: CharacterLook & { harness: Harness };
  /**
   * Its head row: its name (a reviewer's without its round), which a slow click renames, with its starting spinner and
   * its marks (frost, muted bell, hand-placed; on Porthole and Shelf a reviewer's mark first), then Expand and
   * ⋯, shown on hover.
   */
  head: ReactNode;
  /**
   * A reviewer's mark, with the round it reviews, for Calm's foot: nothing for an agent that reviews nothing. Porthole and
   * Shelf carry it in their head instead, after the name, since their tile has no reviewer's outline to tell it from its
   * builder, whose name it shares.
   */
  reviewer: ReactNode;
  /** What waits on the user's click to reach the agent, with its own buttons, drawn in its line's place; null for none. */
  prompt: ReactNode;
  /** Its one action: its ask's chip, else its button; null for none. */
  action: ReactNode;
  /** How long it has been in its state, and its next run, in words. */
  times: TileTimes | undefined;
  /** Its repo, when it works outside every zone of it. */
  repo: ReactNode;
  /** Its issue, its review's verdict and its pull request (the open one, else the latest), each a chip that opens it. */
  tags: ReactNode;
  /** Its review's verdict alone, for Calm, which gives it a line of its own above its foot. */
  verdict: ReactNode;
  /** For the element that holds its line, so the line takes the room left and no more. */
  fitted: ReturnType<typeof useFittedLines>;
  /** Its crew's flags and the jobs it holds. */
  extras: ReactNode;
  /** Whether it is handing work on along an edge now. */
  sending: boolean;
  /**
   * For the element that holds its state, chips and age: when they don't fit, a huddle's issue and pull request chips fold,
   * and any tile's fold round a review's verdict, so the row stays inside the card.
   */
  band: RefCallback<HTMLElement>;
}

/** Each design's own class names: its root's, and the prefix its repo, crew flags and more-jobs count take. */
const DESIGN_CLASSES: Record<SimpleTileDesign, { root: string; part: string }> = {
  calm: { root: 'calm-tile', part: 'calm-tile' },
  porthole: { root: 'glance-tile porthole-tile', part: 'glance-tile' },
  shelf: { root: 'glance-tile shelf-tile', part: 'glance-tile' },
};

/**
 * The board's side of an agent's tile under Simplified and the glance designs, one frame for all three: the root the
 * board finds, drops onto and measures (the same data as Classic's tile), its hover card of its last message, the Captain's
 * badge, double-click to open (a huddle shown as a board opens that board), rename, its menu (with a huddle's view rows),
 * its crew, its progress and its perched subagents. The design reads the agent with `reader` and draws the rest from `parts`.
 */
export function SimpleTileFrame<F extends SimpleFace>({
  id,
  selected,
  agent,
  repo,
  from,
  crew,
  crewFlags,
  implementer,
  helpers,
  design,
  reader,
  children,
}: SimpleTileProps & {
  design: SimpleTileDesign;
  reader: SimpleFaceReader<F>;
  children(parts: SimpleTileParts<F>): ReactNode;
}) {
  const shows = useNeedsYouShows();
  const tileActions = useContext(TileActionsContext);
  const { expand, rename, sendUnsent, clearUnsent, typeFirstPrompt, trustFolder, resendUndelivered, clearUndelivered, openReviewPage } = tileActions;
  const clickOpens = useContext(ClickOpensContext);
  const dropOver = dropOverValue.use();
  const jobDrop = useJobDropOver() === agent.sessionId;
  const handoffs = useContext(HandoffsContext);
  const { renaming, clicks } = useTileRename(id, agent.name, (name) => rename({ kind: 'agent', sessionId: agent.sessionId }, name), selected);
  const menu = useAgentTileMenu(id, agent, { from, implementer }, renaming.startSoon);
  // A huddle's chat: the huddle's own items lead its ⋯ menu, with the views it can switch to, and Close huddle… ends it,
  // as on every tile design.
  const huddle = useHuddleTileMenu(id, agent, helpers, menu.entries, huddleHead(agent).id ?? agent.name, selected);
  const fitted = useFittedLines();
  const held = useHeldJobs(agent.sessionId);
  const origin = useFlowOrigin(agent.sessionId);
  const commands = useBoardCommands();
  // A huddle's chat speaks for a helper it holds that needs the user, as the helper has no tile: its state, who asks and
  // what, and its action, which answers the helper.
  const rolled = helpers === undefined ? undefined : huddleAsk(agent, helpers, shows);
  const asker = rolled?.dot === true ? rolled.asker : agent;
  const asked = reader.face(asker, shows, asker === agent ? implementer : undefined);
  // Or for the huddle itself, as Classic's tile does: Ready to merge with Merge, New review with Read, and a merged Done.
  const own = rolled?.dot === false ? rolled : undefined;
  // A helper's ask takes its huddle's word, which says who asks: "Reviewer needs you".
  const face = own !== undefined ? reader.huddle(asked, own) : asker === agent ? asked : { ...asked, word: rolled?.word ?? asked.word, line: rolled?.line ?? asked.line };
  const { status } = face;
  // Its robot is the member it speaks for: who asks, else who of its crew started working last.
  const speaker = rolled?.speaker ?? agent;
  // It frosts for its chat's sleep only while none of its helpers is live or asks.
  const frosts = rolled?.awake !== true;
  // Its times are re-read as each would read differently: once a minute, never by the second.
  const sinceNow = useNowForSince(agent.stateSince);
  const towardNow = useNowToward(agent.schedule?.enabled === true ? agent.schedule.nextRunAt : null);
  const times = calmTimes(agent, Math.max(sinceNow, towardNow), QUIET_TILE);
  const progress = tileProgress(agent, QUIET_TILE);
  const quick = quickAskOf(asker);
  // Claude's own question dialog, answered from the same chip.
  const dialog = quick === undefined ? tileDialogOf(asker) : undefined;
  const sending = handoffs.sending.has(agent.sessionId) && status !== 'needs-you';
  const card = lastMessageCard(agent);
  const { startup } = agent;
  const drop = dropKey({ kind: 'agent', id: agent.sessionId });
  const classes = DESIGN_CLASSES[design];
  // A reviewer's name leaves off its round, as Classic's does: its mark says the round.
  const shown = splitReviewerName(agent.name).name;
  const mark = startup !== null && !startup.failed && <Spinner />;
  const name = (
    <EditableName className={design === 'calm' ? nameClass(shown) : 'hybrid-tile-name glance-tile-name'} value={agent.name} title={agent.name} shown={shown} renaming={renaming} clicks={clicks} label="Agent name" />
  );
  const reviewer = <ReviewerMark agent={agent} implementer={implementer} />;
  const marks = (
    <>
      {design !== 'calm' && reviewer}
      {frosts && <FrostMark agent={agent} />}
      {agent.muted && <MutedBell />}
      <HandPlacedMark nodeId={id} />
    </>
  );
  const menuButton = (
    <>
      <TileMenu entries={huddle.entries} onOpen={menu.reread} />
      {huddle.watches}
    </>
  );
  // Its ask opens from its chip, beside the tile, in the button's place.
  const action =
    quick !== undefined ? (
      <TileQuickAsk sessionId={asker.sessionId} name={asker.name} ask={quick} />
    ) : dialog !== undefined ? (
      <TileDialogAsk sessionId={asker.sessionId} name={asker.name} prompt={dialog} onOpen={() => answerHuddle(clickOpens, tileActions, id, agent, asker)} />
    ) : face.action !== null ? (
      // The chat's own ask (its Answer) comes before the huddle's button, which shows while the chat asks nothing.
      <CalmButton
        action={face.action}
        agent={asker}
        actions={tileActions}
        open={() => answerHuddle(clickOpens, tileActions, id, agent, asker)}
        className={`${classes.part}-action`}
      />
    ) : own?.button !== undefined ? (
      <HuddleAskButton nodeId={id} chat={agent} own={own} button={own.button} actions={tileActions} className={`${classes.part}-action`} />
    ) : null;
  const pr = shownPullRequest(agent);
  const review = useTileReview(agent, helpers);
  // A huddle's Porthole or Shelf band folds its chips when they don't fit. Calm's foot wraps instead.
  const folds = helpers !== undefined && design !== 'calm';
  // Any agent's folds its issue and pull request round a review's verdict, which stays.
  const yields = review !== undefined && design !== 'calm';
  // Its name is its ticket: a Porthole or Shelf foot leaves the ticket out, as it would say it again.
  const named = agent.issue !== null && namedAsIssue(shown, agent.issue);
  // Selected, its action shows in the corner at its whole width, and the band folds again round it.
  const actionShown = selected && action !== null;
  const whiteboards = useHuddleWhiteboards(helpers === undefined ? undefined : agent.sessionId);
  const simulatorsOut = useSimulatorsOnBoard(agent.sessionId);
  const band = useFooterFold({
    key: JSON.stringify([face.word, times?.text, action !== null, actionShown, named, agent.issue?.id, pr?.number, pr?.state, pr?.checks, review?.face, helpers?.map((each) => `${each.sessionId} ${helperIcon(each, shows).state}`), whiteboards.map((each) => each.title), simulatorsOut.length]),
    badges: 0,
    ranking: [],
    plusShown: false,
    plusFrom: GLANCE_FOLD_RANK.pr,
  });
  const parts: SimpleTileParts<F> = {
    agent,
    face,
    status,
    ask: askColour(own),
    look: { harness: speaker.harness, ...(sending ? { pose: 'handing-off' } : lookShown(poseOfStatus(status, speaker), speaker)) },
    head: (
      <TileHead
        look={design}
        mark={mark}
        name={name}
        // The same buttons on every tile: Expand and ⋯, which holds the rest (Pop out, Fold, Rename, Stop and the like).
        controls={
          <>
            <TileButton icon={<Expand />} aria-label="Expand" title="Expand it here, with its terminal" onClick={() => expand(id)} />
            {menuButton}
          </>
        }
      >
        {marks}
      </TileHead>
    ),
    reviewer: design === 'calm' ? reviewer : null,
    prompt:
      agent.undelivered.length > 0 ? (
        <UndeliveredRow fitted={fitted} items={agent.undelivered} onResend={() => resendUndelivered(agent.sessionId)} onClear={() => clearUndelivered(agent.sessionId)} />
      ) : agent.trustFolder !== null ? (
        <TrustRow fitted={fitted} folder={agent.trustFolder} onTrust={() => trustFolder(agent.sessionId)} />
      ) : agent.untypedPrompt !== null ? (
        <UntypedRow fitted={fitted} prompt={agent.untypedPrompt} onSend={() => typeFirstPrompt(agent.sessionId)} />
      ) : agent.unsent !== null ? (
        <UnsentRow fitted={fitted} what={agent.unsent} asked={agent.ask?.question} onSend={() => sendUnsent(agent.sessionId)} onClear={() => clearUnsent(agent.sessionId)} />
      ) : null,
    action,
    times,
    tags: <SimpleTileTags agent={agent} whiteboards={whiteboards} simulatorsOut={simulatorsOut} pr={pr} review={review} folds={folds} yields={yields} folded={band.folded} named={named} />,
    verdict: review !== undefined && <ReviewVerdictChip face={review.face} open={() => openReviewPage(review.author, review.page)} />,
    // On every tile, so what folded round a review's verdict shows again when it goes.
    band: band.ref,
    fitted,
    repo: repo !== undefined && (
      // Outside every zone of its repo, the tile says which repo it works in.
      <span className={`${classes.part}-repo`} data-testid="tile-repo" title={`Works in ${agent.repoRoot}`}>
        {repo}
      </span>
    ),
    extras: (
      <>
        {crewFlags !== undefined && (
          <span
            className={`${classes.part}-crew-flags`}
            data-testid="crew-flags"
            role="img"
            aria-label={`${crewFlags} crew flag${crewFlags === 1 ? '' : 's'}`}
            title="Crew members waiting for its answer: sending each a message clears its flag"
          >
            ⚑ {crewFlags}
          </span>
        )}
        {origin !== undefined && !isStarting(agent) && <FlowOriginChip origin={origin} wholeOnly={design !== 'calm'} />}
        {held[0] !== undefined && <JobTicket taken={held[0]} onOpen={commands.showItem} />}
        {held.length > 1 && (
          <span className={`${classes.part}-more`} title={held.slice(1).map((taken) => `Its job from “${taken.queueTitle}”: ${taken.job.text}`).join('\n')}>
            +{held.length - 1}
          </span>
        )}
      </>
    ),
    sending,
  };
  return (
    <HoverCard label={card?.label ?? 'Last message'} content={card?.text}>
      <div
        className={frosts ? frostedClasses(`hybrid-tile hybrid-tile-agent ${classes.root}`, agent, shows) : `hybrid-tile hybrid-tile-agent ${classes.root}`}
        data-testid="agent-tile"
        data-representation="hybrid"
        data-tile-design={design === 'calm' ? undefined : design}
        data-corner="hover"
        data-harness={agent.harness}
        data-state={agent.state}
        data-status={status}
        {...reader.root?.(face)}
        data-start={startup === null ? undefined : startup.failed ? 'failed' : 'starting'}
        data-session-id={agent.sessionId}
        data-zone={agent.zoneId ?? ''}
        data-tab-drop={drop}
        data-drop-over={dropOver === drop || undefined}
        data-job-drop={jobDrop || undefined}
        data-muted={agent.muted}
        data-seen={(agent.seen && waitsForYou(agent, shows)) || undefined}
        data-needs-you={needsYouNow(agent, shows) || rolled?.needsYouNow || undefined}
        data-huddle={helpers === undefined ? undefined : ''}
        data-handoff={sending ? 'sending' : handoffs.receiving.has(agent.sessionId) ? 'receiving' : undefined}
        data-reviewer={agent.reviewOf !== null || undefined}
        data-orchestrator={crew !== undefined || undefined}
        data-master={agent.master || undefined}
        title={card !== undefined ? undefined : agentTileTip(clickOpens)}
        onDoubleClick={huddle.onDoubleClick}
      >
        <CaptainBadge agent={agent} />
        {children(parts)}
        {crew !== undefined && (
          <span className="hybrid-tile-crew-count" data-testid="crew-count" title={`It started ${crew} agent${crew === 1 ? '' : 's'} on the board`}>
            {crew}
          </span>
        )}
        {progress !== undefined && (
          <span className="hybrid-tile-progress" data-testid="tile-progress" role="progressbar" aria-label="Its progress" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100} style={{ '--progress': `${progress}%` } as CSSProperties} />
        )}
        <SubagentPerch harness={agent.harness} subagents={agent.subagents} crew={helpers === undefined ? undefined : { chat: agent, helpers, shows }} />
        <TileRobot agent={agent} sending={sending} />
      </div>
    </HoverCard>
  );
}

/** The pull request a tile shows: its open one, else its latest. */
function shownPullRequest(agent: Agent): PullRequest | undefined {
  return agent.pullRequests.find((each) => each.state === 'open') ?? agent.pullRequests.at(-1);
}

/**
 * Its issue, whiteboard, simulator, verdict and pull request chips; on a huddle's Porthole or Shelf tile (`folds`) and on any with a review
 * (`yields`), they fold round its verdict, in `GLANCE_FOLD_RANK`'s order, when its band is full. A tile named as its issue (`named`) has no issue chip. The issue folds
 * quietly, and so do the whiteboards (its pop-up's tabs); the simulator, an icon, stays, as nothing else would say it is out; a pull request folded leaves a "+N" that lists and opens it, which gives way too before the verdict's word would be cut.
 */
function SimpleTileTags({ agent, whiteboards, simulatorsOut, pr, review, folds, yields, folded, named }: { agent: Agent; whiteboards: readonly Whiteboard[]; simulatorsOut: readonly SimulatorOnBoard[]; pr: PullRequest | undefined; review: TileReview | undefined; folds: boolean; yields: boolean; folded: number; named: boolean }) {
  const { openLink, openPullRequest, openReviewPage, openWhiteboard, showItem } = useContext(TileActionsContext);
  const { issue } = agent;
  // What its "+N" can hold: the issue and the whiteboards fold before it, quietly.
  const listed: PlusItem[] = pr === undefined ? [] : [{ line: badgeLine({ kind: 'pr', pr }, 0), open: () => openPullRequest(agent, pr) }];
  const quiet = (issue !== null && !named ? 1 : 0) + (whiteboards.length > 0 ? 1 : 0);
  return (
    <>
      {issue !== null && !named && (
        <Chip
          tone="accent"
          mono
          className="glance-tile-ticket nodrag"
          data-testid="tile-issue"
          data-fold-rank={folds || yields ? GLANCE_FOLD_RANK.issue : undefined}
          title={`${issue.title}\nOpen ${issue.id} in ${TRACKER_PROVIDERS[issue.provider].name}`}
          onClick={() => openLink(issue.url)}
          onDoubleClick={stopPropagation}
        >
          <span className="hybrid-tile-badge-text">{shortIssueId(issue)}</span>
        </Chip>
      )}
      {whiteboards.length > 0 && <WhiteboardChip list={whiteboards} open={(id) => openWhiteboard(agent, id)} foldRank={folds ? GLANCE_FOLD_RANK.whiteboards : undefined} compact={folds} />}
      <SimulatorOnBoardChip list={simulatorsOut} show={showItem} compact={folds} />
      {review !== undefined && <ReviewVerdictChip face={review.face} open={() => openReviewPage(review.author, review.page)} detailFolds />}
      {pr !== undefined && <PullRequestChip pr={pr} open={() => openPullRequest(agent, pr)} foldRank={folds || yields ? GLANCE_FOLD_RANK.pr : undefined} />}
      {listed.length > 0 && (folds || yields) && <PlusChip items={listed.slice(0, Math.max(1, folded - quiet))} name={agent.name} folds={yields} />}
    </>
  );
}

/** Which of a huddle's own asks stand up in their own colour: green to merge, blue for a new review. */
function askColour(own: HuddleAsk | undefined): 'merge' | 'new' | undefined {
  return own?.wordKind === 'merge' || own?.wordKind === 'new' ? own.wordKind : undefined;
}

/**
 * A huddle's own one button on a Simplified, Porthole or Shelf tile, as Classic's: Merge opens its pull request, Read marks
 * its watches' news read, Wake wakes its chat.
 */
function HuddleAskButton({ nodeId, chat, own, button, actions, className }: { nodeId: string; chat: Agent; own: HuddleAsk; button: HuddleButton; actions: TileActions; className: string }) {
  const clickOpens = useContext(ClickOpensContext);
  return (
    <HuddleOneButton
      button={button}
      className={className}
      onOpen={() => answerHuddle(clickOpens, actions, nodeId, chat, own.asker)}
      onMerge={() => own.pullRequest !== undefined && actions.openPullRequest(own.pullRequest.owner, own.pullRequest.pr)}
      onWake={() => actions.resumeAgent(own.asker.sessionId)}
      onRead={() => actions.readWatches(own.asker.sessionId)}
    />
  );
}

/** A tile's one button, doing what its kind says; disabled while what it started is under way. */
function CalmButton({ action, agent, actions, open, className }: { action: CalmAction; agent: Agent; actions: TileActions; open(): void; className: string }) {
  const { pending, run } = usePendingAction();
  const press = () => {
    switch (action.kind) {
      case 'open':
        return open();
      case 'plan':
        return actions.openPlan(agent);
      case 'pull-request': {
        const pr = agent.pullRequests.find((each) => each.state === 'open');
        return pr === undefined ? open() : actions.openPullRequest(agent, pr);
      }
      case 'retry':
        return actions.retryAgentStart(agent.sessionId);
      case 'wake':
        return void run(() => actions.wakeAgent(agent));
      case 'credits':
        return void run(() => actions.continueOnCredits(agent.sessionId));
    }
  };
  return (
    <Button
      size="xs"
      variant={action.prominent ? 'primary' : 'secondary'}
      className={`${className} nodrag`}
      data-testid="tile-action"
      data-prominent={action.prominent || undefined}
      data-on-hover={action.onHover}
      disabled={pending}
      onClick={press}
      onDoubleClick={stopPropagation}
    >
      {action.label}
    </Button>
  );
}
