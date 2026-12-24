import { useBoardCommands } from './commands';
import { Fragment, memo, useContext, type CSSProperties, type ReactNode } from 'react';
import {
  shortIssueId,
  statusLine,
  TRACKER_PROVIDERS,
  needsYouNow,
  waitsForYou,
  type Agent,
  isOrchestratorRole,
  continuesOnCredits,
  type AgentRole,
  type AgentSchedule,
  planPending,
  type ExternalSession,
  type Shell,
  type Whiteboard,
} from '@agent-board/daemon/protocol';
import { paneIds } from '@agent-board/daemon/pane-layout';
import { gateBadge, inRepoCheckout, shortCommit } from '@agent-board/daemon/gate-rules';
import { planBadge, planStamp } from '../plan/plan-view';
import { latestShown } from '../doc/doc-view';
import { useGateRun } from '../gate/GatesProvider';
import { HarnessMark } from './HarnessMark';
import { agentStartLines, StartFailedActions, StartOutput, StartSteps, StartTile } from './StartTile';
import { useCheckoutWarning } from './checkout-warning';
import { agentSetupLine, branchLine, EFFORT_LABELS, effortText, modelLabel, roleText } from './AgentSetup';
import { useNow, useNowForSince } from '../inbox/use-now';
import { messagesWaitingChip } from './message-wait';
import { clockBadge } from './schedule';
import { commandLine } from './command-row';
import { Brain, Check, ClipboardList, Clock, Coins, Expand, FileCheck, FileText, Folder, GitBranch, Hammer, Network, Pause, PenLine, Play, RefreshCw, Search, ShieldCheck, Timer, TriangleAlert } from 'lucide-react';
import { Button, Chip, EditableName, FlowPill, HoverCard, RenameButton, Spinner, StatusPill, Tag, usePendingAction } from '../ui';
import { useCharacterStyle } from './characters';
import { TileCharacter } from './TileCharacter';
import { PortholeTile } from './PortholeTile';
import { PullRequestChip } from './PullRequestChip';
import { ReviewVerdictChip, useTileReview } from './ReviewVerdictChip';
import { useTileDesign } from './tile-design';
import { lookShown } from '@agent-board/daemon/character';
import { poseOfPill } from './tile-pose';
import { TileRobot } from './CommandFigure';
import { JobTicket, useHeldJobs } from './items/taken-jobs';
import { FlowLinksContext, flowWords, useFlowOrigin } from '../flowboard/flow-links';
import { FlowOriginChip, trailOf } from '../flowboard/FlowLinkChips';
import { useJobDropOver } from './items/queue-board';
import { HandoffsContext } from './flow-edges';
import { PlusChip, type PlusItem } from './PlusChip';
import { chipOpens } from '../whiteboard/whiteboard-adds';
import { onBoardLine, SimulatorOnBoardChip } from './items/SimulatorOnBoardChip';
import { useSimulatorsOnBoard } from './items/simulators-on-board';
import { useHuddleWhiteboards, WhiteboardChip, WhiteboardStoreContext } from '../whiteboard/whiteboards';
import { badgeLine, EXTRA_FOLD_RANK, foldRanking, isStarting, setupText, tileFooter } from './tile-footer';
import { useFooterFold } from './use-footer-fold';
import { STATE_LABELS, TILE_STATE_LABELS } from '../states';
import { useNeedsYouShows } from '../needs-you-setting';
import { SubagentPerch } from './SubagentPerch';
import { HandPlacedMark } from './HandPlacedMark';
import { ShellsChip } from './ShellsChip';
import { windowShells } from '../session/tabs';
import { CrewViewContext } from './crew-chip';
import { useFittedLines } from './use-fitted-lines';
import { splitReviewerName } from './tile-name';
import { ClickOpensContext, TileActionsContext, type TileData, type TileProps } from './tile';
import { agentTileTip, answerHuddle, openAgentTile } from './click-opens';
import { panesLabel } from '../session/panes';
import { canRestartLive, endedShellLabel } from '../session/RestartAgent';
import { useReviews } from '../review/ReviewsProvider';
import { roundsOf } from '../review/reviews';
import { MoveToBoardContext } from './use-move-to-board';
import { dropKey, dropOver as dropOverValue } from '../session/shell-moves';
import { frostedClasses, pausedLine, shellWakeLabel, WAKE_ENDED_HINT, WAKE_HINT, WAKE_NOW_HINT, wakeAct } from './paused';
import { FrostMark } from './FrostMark';
import { externalMenu, shellMenu } from './menu-model';
import { useAgentTileMenu } from './agent-tile-menu';
import { CalmShellTile } from './CalmShellTile';
import { CalmTile } from './CalmTile';
import { ShelfTile } from './ShelfTile';
import { huddleHead, huddleAsk } from './huddle';
import { useHuddleTileMenu } from './use-huddle-chat-menu';
import { OneButton as HuddleOneButton } from './huddle-parts';
import { WakeButton } from './WakeButton';
import { ShellFolderChip } from './shell-parts';
import { useSimplified } from '../design';
import { quickAskOf, tileDialogOf } from './quick-ask';
import { TileQuickAsk } from './TileQuickAsk';
import { TileDialogAsk } from './DialogQuickAsk';
import { pillShowsAge, sinceLabel, stateAge, tileDetails, tileHistory, tileProgress, timeToGo, type TileShows } from './tile-shows';
import { useTileShows } from './view-settings';
import { FLAT_STATES, reviewablePr, tileAbout, tileMark, footerFoldKey, tileNow, tileSince, tileTime, tileWord, type TileButton as OneButton } from './tile-headline';
import { askOf, CaptainBadge, HooksSilentRow, lastMessageCard, MutedBell, nameClass, stopPropagation, TileButton, TileHead, TileMenu, TrustRow, UndeliveredRow, UnsentRow, UntypedRow } from './tile-parts';
import { useTileRename } from './use-tile-rename';

/** How tall an agent's character stands at the leading edge of its tile's body, in px. */
const TILE_CHARACTER_HEIGHT = 34;

/** How tall its character stands in its bottom row, beside its state's word (tile B), in px. */
const MARK_CHARACTER_HEIGHT = 24;

/**
 * Hybrid (v1): a calm white tile with a soft shadow, sitting straight. An agent's tile shows its name, harness,
 * branch and the pull requests made from it, linked issue, task and state, with an orange outline while it waits for
 * you, and a clock badge with its next run while it has a schedule. Its subagents perch on its top edge as
 * characters.
 */
export const HybridTile = memo(function HybridTile({ id, tile, selected = false }: TileProps) {
  const harness = tile.harness ?? 'shell';
  const simplified = useSimplified();
  const design = useTileDesign();
  if (tile.start !== undefined) return <StartTile id={id} start={tile.start} />;
  // A glance design, chosen in Settings, draws every agent's tile, under either look.
  if (tile.agent !== undefined && design === 'porthole') {
    return <PortholeTile id={id} selected={selected} agent={tile.agent} repo={tile.repo} from={tile.from} crew={tile.crew} crewFlags={tile.crewFlags} implementer={tile.implementer} helpers={tile.helpers} />;
  }
  if (tile.agent !== undefined && design === 'shelf') {
    return <ShelfTile id={id} selected={selected} agent={tile.agent} repo={tile.repo} from={tile.from} crew={tile.crew} crewFlags={tile.crewFlags} implementer={tile.implementer} helpers={tile.helpers} />;
  }
  if (tile.agent !== undefined && simplified) {
    return <CalmTile id={id} selected={selected} agent={tile.agent} repo={tile.repo} from={tile.from} crew={tile.crew} crewFlags={tile.crewFlags} implementer={tile.implementer} helpers={tile.helpers} />;
  }
  if (tile.agent !== undefined) return <AgentTile id={id} selected={selected} agent={tile.agent} repo={tile.repo} from={tile.from} crew={tile.crew} crewFlags={tile.crewFlags} tabs={tile.tabs} implementer={tile.implementer} helpers={tile.helpers} />;
  if (tile.shell !== undefined && simplified) return <CalmShellTile id={id} shell={tile.shell} selected={selected} />;
  if (tile.shell !== undefined) return <ShellTile id={id} shell={tile.shell} selected={selected} />;
  if (tile.external !== undefined) return <ExternalTile id={id} session={tile.external} />;
  return (
    <div
      className="hybrid-tile"
      data-representation="hybrid"
      data-harness={harness}
    >
      <span className="hybrid-tile-harness">{harness}</span>
      <span className="hybrid-tile-label">{tile.label}</span>
    </div>
  );
});

function AgentTile({ id, selected, agent, repo, from, crew, crewFlags, tabs, implementer, helpers }: { id: string; selected: boolean; agent: Agent; repo?: string } & Pick<TileData, 'from' | 'crew' | 'crewFlags' | 'tabs' | 'implementer' | 'helpers'>) {
  const shows = useNeedsYouShows();
  const crewView = useContext(CrewViewContext);
  const chip = from !== undefined && !crewView.framed.has(agent.sessionId);
  const tileActions = useContext(TileActionsContext);
  const { expand, deleteAgent, openLink, openPullRequest, openReviewPage, sendUnsent, clearUnsent, typeFirstPrompt, trustFolder, resendUndelivered, clearUndelivered, restartAgent, wakeAgent, rename, openReview, openGate, openPlan, openDoc, openWhiteboard, showItem, retryAgentStart, continueOnCredits, readWatches } =
    tileActions;
  const commands = useBoardCommands();
  const gate = useGateRun(agent.sessionId);
  const clickOpens = useContext(ClickOpensContext);
  /** Opens it as a double-click does: its pop-up by default. */
  const openAsClicked = () => openAgentTile(clickOpens, tileActions, id, agent);
  const dropOver = dropOverValue.use();
  const jobDrop = useJobDropOver() === agent.sessionId;
  const rounds = roundsOf(useReviews(), agent.sessionId);
  const latestRound = rounds.at(-1);
  const starting = isStarting(agent);
  // A starting reviewer has no room for a subtitle row, so its marker leads its name ("Review · r1 · Rework the…"), where a
  // long name's clamp can't cut it off.
  // A huddle's chat named after its issue alone shows the issue's title, its id leading its about line.
  const whiteboardStore = useContext(WhiteboardStoreContext);
  const simulatorsOut = useSimulatorsOnBoard(agent.sessionId);
  const whiteboards = useHuddleWhiteboards(helpers === undefined ? undefined : agent.sessionId);
  const head = helpers === undefined ? undefined : huddleHead(agent);
  const split = agent.reviewOf === null ? { name: head?.name ?? agent.name } : splitReviewerName(agent.name);
  const shownName = starting && split.subtitle !== undefined ? { name: `${split.subtitle} · ${split.name}` } : split;
  const { renaming, clicks } = useTileRename(id, agent.name, (name) => rename({ kind: 'agent', sessionId: agent.sessionId }, name), selected);
  const menu = useAgentTileMenu(id, agent, { from, implementer }, renaming.startSoon);
  // A huddle's chat: its ⋯ menu leads with the huddle's own items (its board, Watches…, its pull request, what kind of
  // chat it is), and ends with Close huddle…, the one place a huddle closes.
  const { entries: menuEntries, watches, onDoubleClick } = useHuddleTileMenu(id, agent, helpers, menu.entries, head?.id ?? split.name, selected);
  const handoffs = useContext(HandoffsContext);
  const shells = windowShells({ kind: 'agent', agent }, tabs ?? []);
  const held = useHeldJobs(agent.sessionId);
  const origin = useFlowOrigin(agent.sessionId);
  const { show: showFlow } = useContext(FlowLinksContext);
  // What the tile shows at rest: the quiet tile unless Settings › Board › Agent tiles turns parts back on; the rest is in its hover card.
  const look: TileShows = useTileShows();
  const { shown, overflow } = tileFooter(agent, shells.length, held, look, { issueInAbout: helpers !== undefined });
  const ranking = foldRanking(shown);
  const fitted = useFittedLines();
  const ask = askOf(agent);
  const quick = quickAskOf(agent);
  // Claude's own question dialog, answered from the same chip.
  const dialog = quick === undefined ? tileDialogOf(agent) : undefined;
  // An orchestrator in the repo's own checkout says when that checkout is dirty or off its default branch, until it is not.
  // With no worktree of its own (a folder outside git, or a repo with no commits on a git too old for a worktree), it
  // shares where it works; an orchestrator in the main checkout chose that, and its Checkout row said so.
  const notIsolated = agent.plainFolder ? 'shared folder, no worktree' : inRepoCheckout(agent) && agent.branch === '' && !agent.master && !isOrchestratorRole(agent.roleName) ? 'repo checkout, no worktree' : undefined;
  const checkoutWarning = useCheckoutWarning(isOrchestratorRole(agent.roleName) && inRepoCheckout(agent) && agent.endedAt === null ? agent.repoRoot : undefined, true);
  // Until its session's first hook, the tile shows its start's steps where its task goes.
  const { startup } = agent;
  // A hand-off going along one of its edges shows for as long as the edge shows it, however soon it was over.
  // Never over its needing you, as in the daemon: the tile would say it no longer waits.
  const sending = handoffs.sending.has(agent.sessionId) && agent.state !== 'waiting' && agent.state !== 'needs-permission' && ask === undefined;
  const receiving = !sending && handoffs.receiving.has(agent.sessionId);
  // Seen only means something while it still waits: an ended or stopped agent shows its own state.
  const seen = agent.seen && waitsForYou(agent, shows);
  const state = sending ? 'handing-off' : agent.state;
  const mark = tileMark(agent, shows, sending, receiving);
  // Tile B: what it is for, what is true now, its state in a word with a time in steps, and at most one button.
  // A huddle's chat takes the ask of a helper it holds, which has no tile of its own (who asks and what, and Answer opens
  // it), else its merge, a new review or its watches' news.
  const rolled = helpers === undefined ? undefined : huddleAsk(agent, helpers, shows);
  const asker = rolled?.asker ?? agent;
  // Who it speaks for: who asks, else who of its crew started working last. A helper it speaks for lends the tile its
  // pill, its robot and its time: how long it has asked, or worked.
  const speaker = rolled?.speaker ?? agent;
  const speaks = speaker !== agent;
  const speakerNow = useNowForSince(speaker.stateSince);
  const pillFace = speaks ? tileMark(speaker, shows, false, false).pill : mark.pill;
  // It frosts for its chat's sleep only while none of its helpers is live or asks.
  const frosts = rolled?.awake !== true;
  // How long it has been in its state, on its pill: re-read at each whole minute of it.
  const stateNow = useNowForSince(agent.stateSince);
  const waitNow = useNowForSince(agent.messageWait?.since ?? agent.stateSince);
  const age = !look.stateTime || sending || !pillShowsAge(pillFace.state) ? undefined : speaks ? stateAge(speaker.stateSince, speakerNow) : stateAge(agent.stateSince, stateNow);
  const tState = rolled?.dot === true ? 'needs-you' : rolled?.crew === true ? rolled.speakerState : mark.state;
  // Its pill's hover says the state and time of whoever it speaks for.
  const pillLabel = STATE_LABELS[speaks ? speaker.state : state];
  // Speaking for a helper, its mark's hover says the word that names it whole ("Reviewer needs you"), which a narrow tile
  // may cut short.
  const markLabel = speaks && rolled !== undefined ? rolled.word : pillLabel;
  const pillSince = speaks ? sinceLabel(speaker.stateSince, speakerNow) : sinceLabel(agent.stateSince, stateNow);
  const about = head === undefined ? tileAbout(agent) : head.about;
  const ticketId = head?.id;
  const nowLine = rolled === undefined ? tileNow(agent, tState, stateNow) : rolled.line;
  const stateTime = speaks ? tileTime(speaker, tState, shows, speakerNow) : tileTime(agent, tState, shows, stateNow);
  const pickedStyle = useCharacterStyle();
  // A row with a button of its own needs the tile's width more than the tile needs its character: its pill still says.
  const rowWithButton = agent.undelivered.length > 0 || agent.trustFolder !== null || agent.untypedPrompt !== null || agent.unsent !== null || agent.hooksSilent;
  // Beside what it said while its bubble shows; else in its bottom row, by its state's word, where a row's button needs no room.
  const characterStyle = rowWithButton || !look.bubble ? 'off' : pickedStyle;
  const markCharacter = look.bubble ? 'off' : pickedStyle;
  const pill = receiving ? (
    <FlowPill title="Receiving a hand-off">receiving…</FlowPill>
  ) : (
    <StatusPill
      {...pillFace}
      {...(agent.shellHarness === null ? {} : { label: endedShellLabel(agent) })}
      time={age}
      title={age === undefined ? pillLabel : `${pillLabel} ${pillSince}`}
    />
  );
  // Badges that don't fit in its one line fold into the "+N", the lowest ranked first, and fold again whenever what the footer
  // says changes.
  // The chips beside the badges (its review, plan, docs, gate and what waits for it) fold too, after the badges, the least
  // urgent first: an orchestrator holds many, and none may run past the tile. One list draws each chip and words its line
  // in the "+N" list, so the two can't disagree. Its crew's flags never fold: they are what a lead looks for.
  // Its review page's verdict shows on the quiet tile too, where it never folds: it is what the page is written for.
  const written = useTileReview(agent, helpers);
  const verdict = starting ? undefined : written;
  const openVerdict = () => verdict !== undefined && openReviewPage(verdict.author, verdict.page);
  const verdictChip = verdict !== undefined && <ReviewVerdictChip key="verdict" face={verdict.face} open={openVerdict} foldRank={look.chips ? EXTRA_FOLD_RANK.verdict : undefined} detailFolds={!look.chips} />;
  // Before its first pull request, which it is a review of, else after its badges.
  const firstPr = look.chips ? shown.findIndex((badge) => badge.kind === 'pr') : -1;
  const extras: { key: string; rank: number; line: string; open?(): void; chip: ReactNode }[] = [];
  if (!starting && latestRound !== undefined) {
    extras.push({
      key: 'review',
      open: () => openReview(agent.sessionId),
      rank: EXTRA_FOLD_RANK.review,
      line: `Review round ${latestRound.round}`,
      chip: (
        <Chip key="review" className="hybrid-tile-review nodrag" data-fold-rank={EXTRA_FOLD_RANK.review} data-testid="tile-review" data-status={latestRound.status} title={`Review round ${latestRound.round}: open it`} onClick={() => openReview(agent.sessionId)} onDoubleClick={stopPropagation}>
          <FileCheck aria-hidden />r{latestRound.round}
        </Chip>
      ),
    });
  }
  if (!starting && agent.plan !== null) {
    const { plan } = agent;
    extras.push({
      key: 'plan',
      open: () => openPlan(agent),
      rank: EXTRA_FOLD_RANK.plan,
      line: `Plan: ${planBadge(plan)}`,
      chip: (
        <Chip key="plan" className="hybrid-tile-plan nodrag" data-fold-rank={EXTRA_FOLD_RANK.plan} data-testid="tile-plan" data-pending={planPending(agent) || undefined} title={`${plan.title} · ${planStamp(plan).label}: open its Plan tab`} onClick={() => openPlan(agent)} onDoubleClick={stopPropagation}>
          <ClipboardList aria-hidden />
          {planBadge(plan)}
        </Chip>
      ),
    });
  }
  if (!starting && agent.docs.length > 0) {
    const docs = agent.docs.length === 1 ? '1 doc' : `${agent.docs.length} docs`;
    extras.push({
      key: 'docs',
      open: () => openDoc(agent, latestShown(agent.docs)),
      rank: EXTRA_FOLD_RANK.docs,
      line: docs,
      chip: (
        <Chip key="docs" className="hybrid-tile-docs nodrag" data-fold-rank={EXTRA_FOLD_RANK.docs} data-testid="tile-docs" title={`${agent.docs.map((each) => each.title).join('\n')}\nOpen the latest as a Document tab`} onClick={() => openDoc(agent, latestShown(agent.docs))} onDoubleClick={stopPropagation}>
          <FileText aria-hidden />
          {docs}
        </Chip>
      ),
    });
  }
  if (!starting && gate !== undefined) {
    extras.push({
      key: 'gate',
      open: () => openGate(agent, false),
      rank: EXTRA_FOLD_RANK.gate,
      line: `Gate: ${gateBadge(gate)}`,
      chip: (
        <Chip key="gate" className="hybrid-tile-gate nodrag" data-fold-rank={EXTRA_FOLD_RANK.gate} data-testid="tile-gate" data-status={gate.status} title={`The gate, ${gate.command}, on ${shortCommit(gate.commit)}: open its Gate tab`} onClick={() => openGate(agent, false)} onDoubleClick={stopPropagation}>
          {gateBadge(gate)}
        </Chip>
      ),
    });
  }
  if (agent.queuedUntilUp > 0) {
    const queued = `${agent.queuedUntilUp} queued until it's up`;
    extras.push({
      key: 'queued',
      rank: EXTRA_FOLD_RANK.queued,
      line: queued,
      chip: (
        <Chip key="queued" className="hybrid-tile-queued" data-fold-rank={EXTRA_FOLD_RANK.queued} data-testid="tile-queued" title="Sent before its session was up: typed once it is, after its first prompt">
          <Timer aria-hidden />
          {queued}
        </Chip>
      ),
    });
  }
  if (!starting && whiteboards.length > 0) {
    const [{ title }] = whiteboards as [Whiteboard];
    extras.push({
      key: 'whiteboards',
      open: () => openWhiteboard(agent, chipOpens(whiteboards, whiteboardStore.writing)!.id),
      rank: EXTRA_FOLD_RANK.whiteboards,
      line: whiteboards.length === 1 ? `Whiteboard: ${title}` : `${whiteboards.length} whiteboards`,
      chip: <WhiteboardChip key="whiteboards" list={whiteboards} open={(whiteboard) => openWhiteboard(agent, whiteboard)} foldRank={EXTRA_FOLD_RANK.whiteboards} />,
    });
  }
  // Its simulator on the board shows on the quiet tile too, where it never folds: the phone has left its pop-up, and this is
  // the way to it. Short of room its words go, or beside a verdict, whose own words fold, it is its icon alone.
  const lastOut = simulatorsOut.at(-1);
  const simulatorChip = !starting && lastOut !== undefined && (
    <SimulatorOnBoardChip
      key="simulator"
      list={simulatorsOut}
      show={showItem}
      foldRank={look.chips ? EXTRA_FOLD_RANK.simulator : undefined}
      compact={!look.chips && verdict !== undefined}
      wordsFold={!look.chips}
    />
  );
  if (!starting && lastOut !== undefined) {
    extras.push({
      key: 'simulator',
      open: () => showItem(lastOut.itemId),
      rank: EXTRA_FOLD_RANK.simulator,
      line: onBoardLine(simulatorsOut),
      chip: simulatorChip,
    });
  }
  const waiting = messagesWaitingChip(agent, waitNow);
  if (waiting !== undefined) {
    extras.push({
      key: 'messages',
      rank: EXTRA_FOLD_RANK.messages,
      line: waiting.label,
      chip: (
        <Chip key="messages" className="hybrid-tile-queued" data-fold-rank={EXTRA_FOLD_RANK.messages} data-testid="tile-messages-waiting" title={waiting.title}>
          <Timer aria-hidden />
          {waiting.label}
        </Chip>
      ),
    });
  }
  // The flow that started it, on the quiet tile too, where it never folds, but not beside a verdict or its simulator.
  const fromFlow = starting ? undefined : origin;
  const quietFlowChip = fromFlow !== undefined && !look.chips && verdict === undefined && lastOut === undefined && <FlowOriginChip key="flow" origin={fromFlow} />;
  if (fromFlow !== undefined) {
    extras.push({
      key: 'flow',
      rank: EXTRA_FOLD_RANK.flow,
      line: `Started by ${flowWords(fromFlow.name)}`,
      open: () => showFlow(trailOf(fromFlow)),
      chip: <FlowOriginChip key="flow" origin={fromFlow} foldRank={EXTRA_FOLD_RANK.flow} />,
    });
  }
  const continues = !sending && !receiving && continuesOnCredits(agent);
  const footer = useFooterFold({
    key: footerFoldKey(
      [shown, shells.length, latestRound?.round, gate?.status, verdict?.face, gate === undefined ? '' : gateBadge(gate), agent.state, receiving, sending, agent.shellSessionId, agent.endedAt, crewFlags, extras.map((each) => each.line)],
      { mark, statePill: look.statePill, age, stateTime, character: markCharacter, onCredits: continuesOnCredits(agent) },
    ),
    badges: look.chips ? shown.length : 0,
    ranking: look.chips ? ranking : [],
    plusShown: overflow.jobs.length + overflow.pullRequests.length > 0,
  });
  // What the "+N" lists: the badges and chips that folded, the lowest ranked first, then what never had room (the jobs and
  // pull requests past the first and second). A row opens what it names, when it names something to open.
  const ranked: (PlusItem & { rank: number })[] = [
    ...ranking.map((index, rank) => {
      const badge = shown[index]!;
      const open =
        badge.kind === 'pr' ? () => openPullRequest(agent, badge.pr) : badge.kind === 'schedule' ? () => commands.showItem(badge.schedule.clockId) : undefined;
      return { rank, line: badgeLine(badge, shells.length), ...(open === undefined ? {} : { open }) };
    }),
    ...extras.map(({ rank, line, open }) => ({ rank, line, ...(open === undefined ? {} : { open }) })),
    ...(verdict === undefined ? [] : [{ rank: EXTRA_FOLD_RANK.verdict, line: `Review: ${verdict.face.text}`, open: openVerdict }]),
  ];
  const foldedItems: PlusItem[] = [
    ...ranked.sort((a, b) => a.rank - b.rank).slice(0, footer.folded),
    ...overflow.jobs.map((line) => ({ line })),
    ...overflow.pullRequests.map((badge) => ({ line: badgeLine(badge, shells.length), open: () => openPullRequest(agent, badge.pr) })),
  ];
  // Its last message, a hover away, while the body says what it is doing; an ask or a notice is the body's, as it was.
  const card = lastMessageCard(agent);
  const lastMessage = card?.text;
  // Its branch row when its look shows it always, else in its hover card; that it isn't isolated always shows.
  const branchShown = startup === null && (look.branchAlways || notIsolated !== undefined);
  // What the quiet tile leaves off, under its last message in its hover card.
  // With its chips off, the card lists each of them, worded as the "+N" list words them, but for the one still on the tile.
  const chipLines = [
    ...shown.filter((badge) => badge.kind !== 'muted').map((badge) => badgeLine(badge, shells.length)),
    ...overflow.pullRequests.map((badge) => badgeLine(badge, shells.length)),
    ...extras.filter((each) => each.key !== 'simulator' && (each.key !== 'flow' || !quietFlowChip)).map((each) => each.line),
    ...overflow.jobs,
  ];
  const details = starting ? [] : [...tileDetails(agent, look, branchShown, chipLines), ...tileHistory(agent, stateNow)];
  // With details to show and no last message, the card leads with its status or task in full, which the tile's body
  // would otherwise give as a native tooltip: one tooltip at a time.
  const bodyInCard = lastMessage === undefined && details.length > 0;
  const hoverCard = bodyInCard
    ? hoverCardContent(agent.status === null ? agent.description || undefined : statusLine(agent.status), [
        ...(agent.status !== null && agent.description !== '' ? [`Task: ${agent.description}`] : []),
        ...details,
      ])
    : hoverCardContent(lastMessage, details);
  const setBy = agent.status?.setBy ?? null;
  const progress = tileProgress(agent, look);
  return (
    <HoverCard label={card?.label ?? 'Details'} content={hoverCard}>
    <div
      className={frosts ? frostedClasses('hybrid-tile hybrid-tile-agent', agent, shows) : 'hybrid-tile hybrid-tile-agent'}
      data-testid="agent-tile"
      data-representation="hybrid"
      data-harness={agent.harness}
      data-state={agent.state}
      data-tile-state={tState}
      data-flat={(rolled === undefined ? FLAT_STATES.has(tState) : rolled.flat) || undefined}
      data-hatch={look.pausedHatch || undefined}
      data-start={startup === null ? undefined : startup.failed ? 'failed' : 'starting'}
      data-session-id={agent.sessionId}
      data-zone={agent.zoneId ?? ''}
      data-tab-drop={dropKey({ kind: 'agent', id: agent.sessionId })}
      data-drop-over={dropOver === dropKey({ kind: 'agent', id: agent.sessionId }) || undefined}
      data-job-drop={jobDrop || undefined}
      data-muted={agent.muted}
      data-corner={look.cornerAlways ? undefined : 'hover'}
      data-seen={seen || undefined}
      data-needs-you={needsYouNow(agent, shows) || rolled?.needsYouNow || undefined}
      data-huddle={helpers === undefined ? undefined : ''}
      data-crowded={shown.length > 1 || undefined}
      data-handoff={sending ? 'sending' : receiving ? 'receiving' : undefined}
      data-reviewer={agent.reviewOf !== null || undefined}
      data-orchestrator={crew !== undefined || undefined}
      data-master={agent.master || undefined}
      title={hoverCard !== undefined ? undefined : agentTileTip(clickOpens)}
      onDoubleClick={onDoubleClick}
    >
      <CaptainBadge agent={agent} />
      <TileHead
        mark={startup !== null && !startup.failed ? <Spinner /> : <HarnessMark className="hybrid-tile-icon" harness={agent.harness} />}
        name={<EditableName className={nameClass(shownName.name)} value={agent.name} title={agent.name} shown={shownName.name} renaming={renaming} clicks={clicks} label="Agent name" />}
        // The same corner on every tile: Expand and ⋯, which holds the rest (Pop out, Wake, Rename and the like).
        controls={
          <>
            <TileButton icon={<Expand />} aria-label="Expand" title="Expand it here, with its terminal" onClick={() => expand(id)} />
            {/* Done with its changes open, its footer's button is Review: Wake is here, as it is in ⋯. */}
            {wakeAct(agent) === 'restart' && reviewablePr(agent) !== undefined && (
              <TileButton className="hybrid-tile-minor" icon={<Play />} aria-label="Wake" title={WAKE_ENDED_HINT} onClick={() => void wakeAgent(agent)} />
            )}
            <TileMenu entries={menuEntries} onOpen={menu.reread} />
            {watches}
          </>
        }
      >
        {frosts && <FrostMark agent={agent} />}
        {/* With the corner always shown, the pencil sits beside the name; on hover, Rename is in ⋯, so the name takes the whole head at rest. */}
        {look.cornerAlways && <RenameButton renaming={renaming} />}
        {!look.mutedInFooter && agent.muted && <MutedBell />}
        <HandPlacedMark nodeId={id} />
      </TileHead>
      {crew !== undefined && (
        <span className="hybrid-tile-crew-count" data-testid="crew-count" title={`It started ${crew} agent${crew === 1 ? '' : 's'} on the board`}>
          {crew}
        </span>
      )}
      {shownName.subtitle !== undefined && <span className="hybrid-tile-subtitle">{shownName.subtitle}</span>}
      {/* What it is for, in one line, under its name; not while it starts, when its steps and their output take the room. */}
      {startup === null && (
        <span className="hybrid-tile-about" data-testid="tile-about" data-empty={about === undefined || undefined} title={ticketId === undefined ? about : [ticketId, about].filter(Boolean).join(' · ')}>
          {/* A huddle's chat leads with its issue's id, in mono: its pull request stays in its footer, as on any agent. */}
          {ticketId !== undefined && (
            <>
              <span className="hybrid-tile-about-id" data-testid="ticket-id" title={agent.issue === null ? undefined : `${ticketId} · ${agent.issue.title}`}>
                {ticketId}
              </span>
              {about !== undefined && ' · '}
            </>
          )}
          {about ?? (ticketId === undefined ? 'No task yet' : undefined)}
        </span>
      )}
      {/* Not while it starts: the tile's room is its name, its step and its footer; its lead's crew count or the board's zone says whose it is. */}
      {!starting && (branchShown || chip || repo !== undefined) && (
        <span className="hybrid-tile-branch" title={agent.worktree}>
          {chip && (
            <span className="hybrid-tile-from" data-testid="from-chip" title={`Started by ${from.name}`}>
              ↳ from {from.name}
            </span>
          )}
          {repo !== undefined && (
            // Outside every zone of its repo, the tile says which repo it works in.
            <Tag mono className="hybrid-tile-repo" data-testid="tile-repo" title={`Works in ${agent.repoRoot}`}>
              {repo}
            </Tag>
          )}
          {branchShown &&
            (notIsolated !== undefined ? (
              <span className="hybrid-tile-shared" data-testid="not-isolated" title={`Not isolated: it works in ${agent.worktree} itself, shared with any other agent there`}>
                <Folder aria-hidden />
                {notIsolated}
              </span>
            ) : (
              <>
                <GitBranch aria-hidden />
                {branchLine(agent)}
              </>
            ))}
        </span>
      )}
      {!starting && checkoutWarning !== undefined && (
        <span className="hybrid-tile-warning" data-testid="checkout-warning" title={`${checkoutWarning}: ${agent.repoRoot}`}>
          <TriangleAlert aria-hidden />
          {checkoutWarning}
        </span>
      )}
      {!starting && look.trusted && agent.trustedByZone && (
        <span className="hybrid-tile-trusted" data-testid="tile-trusted-by-zone" title="Its zone trusts its folder for new agents: Claude's trust screen was answered by that setting, not by you.">
          <ShieldCheck aria-hidden />
          trusted by this zone&apos;s setting
        </span>
      )}
      <div className="hybrid-tile-said" data-character={characterStyle === 'off' ? undefined : characterStyle}>
        {characterStyle !== 'off' && <TileCharacter harness={speaker.harness} {...lookShown(poseOfPill(pillFace.state), speaker)} style={characterStyle} height={TILE_CHARACTER_HEIGHT} />}
        <div className="hybrid-tile-said-text">
          {agent.undelivered.length > 0 ? (
            // Before all else: its sender heard it was queued, and nothing else says it never went.
            <UndeliveredRow
              fitted={fitted}
              items={agent.undelivered}
              onResend={() => resendUndelivered(agent.sessionId)}
              onClear={() => clearUndelivered(agent.sessionId)}
            />
          ) : agent.trustFolder !== null ? (
            // Before its startup lines: they show the trust screen's last line, which this answers.
            <TrustRow fitted={fitted} folder={agent.trustFolder} onTrust={() => trustFolder(agent.sessionId)} />
          ) : startup !== null ? (
            <>
              {/* Starting, only the step it is on, its worktree in the tooltip; a failed start keeps the worktree step above the one that failed. */}
              <StartSteps lines={starting ? agentStartLines(agent).slice(-1) : agentStartLines(agent)} title={starting ? agent.worktree : undefined} />
              <StartOutput output={startup.output} failed={startup.failed} />
            </>
          ) : agent.untypedPrompt !== null ? (
            // Before the no-hooks warning: a task never typed is what to act on first, and hooks off is often why.
            <UntypedRow fitted={fitted} prompt={agent.untypedPrompt} onSend={() => typeFirstPrompt(agent.sessionId)} />
          ) : agent.hooksSilent ? (
            // Once its task is typed: before what it asks, its flag and notice: with no hooks, none of them can be trusted.
            <HooksSilentRow
              fitted={fitted}
              onOpen={openAsClicked}
              onRestart={canRestartLive(agent) ? () => restartAgent(agent.sessionId) : undefined}
            />
          ) : // Before what it asks: the answer is what sits unsent at its prompt.
          agent.unsent !== null ? (
            <UnsentRow
              fitted={fitted}
              what={agent.unsent}
              asked={ask?.text}
              onSend={() => sendUnsent(agent.sessionId)}
              onClear={() => clearUnsent(agent.sessionId)}
            />
          ) : ask !== undefined ? (
            <>
              {quick !== undefined && (
                <span className="quick-ask-row">
                  <TileQuickAsk sessionId={agent.sessionId} name={agent.name} ask={quick} />
                </span>
              )}
              {dialog !== undefined && (
                <span className="quick-ask-row">
                  <TileDialogAsk sessionId={agent.sessionId} name={agent.name} prompt={dialog} onOpen={openAsClicked} />
                </span>
              )}
              <span ref={fitted} className="hybrid-tile-body hybrid-tile-ask" data-testid="tile-ask" data-question={ask.question} title={ask.title ?? ask.text}>
                <span className="hybrid-tile-text">
                  {ask.where !== undefined && (
                    <>
                      {ask.where}
                      <br />
                    </>
                  )}
                  {ask.tool !== undefined && <strong>{ask.tool} </strong>}
                  {ask.text}
                </span>
              </span>
            </>
          ) : agent.flag !== null ? (
            // Its flag: to the user, the needs-you orange; to its orchestrator, the crew's violet.
            <span ref={fitted} className="hybrid-tile-body hybrid-tile-flag" data-testid="tile-flag" data-to={agent.flag.to} title={agent.flag.reason}>
              <span className="hybrid-tile-text">
                {agent.flag.to === 'orchestrator' ? `⚑ to orchestrator: ${agent.flag.reason}` : `⚑ ${agent.flag.reason}`}
              </span>
            </span>
          ) : agent.notice !== null ? (
            <span ref={fitted} className="hybrid-tile-body hybrid-tile-notice" role="note" title={agent.notice}>
              <span className="hybrid-tile-text">{agent.notice}</span>
            </span>
          ) : look.bubble ? (
            <span
              ref={fitted}
              className="hybrid-tile-body hybrid-tile-description"
              data-testid="tile-description"
              data-empty={(agent.status === null && agent.description === '') || undefined}
              title={hoverCard !== undefined ? undefined : agent.status === null ? agent.description : `${statusLine(agent.status)}\n\nTask: ${agent.description}`}
            >
              <span className="hybrid-tile-text">
                {/* Who set it is in the hover card; a mark says one did. */}
                {!look.setBy && setBy !== null && (
                  <span className="hybrid-tile-set-by-mark" data-testid="tile-set-by-mark" aria-label={`Set by ${setBy}:`}>
                    ◎{' '}
                  </span>
                )}
                {agent.status === null ? agent.description || 'No task yet' : statusLine(agent.status)}
              </span>
            </span>
          ) : nowLine !== undefined ? (
            // What is true now: it keeps the description's test id, as it takes its place.
            <span
              ref={fitted}
              className="hybrid-tile-body hybrid-tile-now"
              data-testid="tile-description"
              data-tone={tState === 'needs-you' ? 'ask' : tState === 'failed' ? 'fail' : undefined}
              title={hoverCard !== undefined ? undefined : agent.status === null || agent.description === '' ? nowLine : `${statusLine(agent.status)}\n\nTask: ${agent.description}`}
            >
              <span className="hybrid-tile-text">
                {!look.setBy && setBy !== null && agent.status !== null && nowLine === statusLine(agent.status) && (
                  <span className="hybrid-tile-set-by-mark" data-testid="tile-set-by-mark" aria-label={`Set by ${setBy}:`}>
                    ◎{' '}
                  </span>
                )}
                {nowLine}
              </span>
            </span>
          ) : null}
          {/* A paused tile says who paused it instead: one line under the body, which yields to the body's lines. */}
          {/* Not on a start, failed either: its footer is Retry and Delete, and nothing there yields to give it room. */}
          {look.setBy && ask === undefined && agent.notice === null && setBy !== null && agent.hibernated === null && startup === null && (
            <span className="hybrid-tile-byline" data-testid="tile-set-by" data-yields="">
              set by ◎ {setBy}
            </span>
          )}
          {look.bubble && agent.hibernated !== null && <PausedLine hibernated={agent.hibernated} />}
          {agent.cleanedUp !== undefined && <CleanedUpLine at={agent.cleanedUp.at} />}
          {agent.commands.length > 0 && <CommandRow agent={agent} />}
        </div>
      </div>
      {startup?.failed === true ? (
        <StartFailedActions onRetry={() => retryAgentStart(agent.sessionId)} onDelete={() => deleteAgent(agent.sessionId)} />
      ) : (
        <span className="hybrid-tile-footer" ref={footer.ref}>
            {shown.map((badge, index) => {
              // Its chips only when its look shows them; a muted bell it puts in its footer is no chip.
              if (!look.chips && badge.kind !== 'muted') return null;
              switch (badge.kind) {
                case 'setup':
                  return (
                    <Tag key="setup" className="hybrid-tile-setup" data-testid="tile-setup" {...(badge.pending === null ? {} : { 'data-pending': badge.pending })} title={agentSetupLine(agent)}>
                      <HarnessMark harness={agent.harness} />
                      <span className="hybrid-tile-badge-text">{setupText(badge)}</span>
                    </Tag>
                  );
                case 'model':
                  return (
                    <Tag key="model" className="hybrid-tile-setup" data-testid="tile-model" title={agentSetupLine(agent)}>
                      <HarnessMark harness={agent.harness} />
                      <span className="hybrid-tile-badge-text">{modelLabel(badge.model)}</span>
                    </Tag>
                  );
                case 'effort':
                  return (
                    <Tag
                      key="effort"
                      className="hybrid-tile-setup"
                      data-testid="tile-effort"
                      {...(badge.pending === null ? {} : { 'data-pending': badge.pending })}
                      title={effortText(agent) ?? undefined}
                    >
                      <Brain aria-hidden />
                      {/* One still to come reads as coming: "Max…". */}
                      <span className="hybrid-tile-badge-text">{`${badge.effort === null ? 'Default' : EFFORT_LABELS[badge.effort]}${badge.pending === null ? '' : '…'}`}</span>
                    </Tag>
                  );
                case 'role':
                  return (
                    <Tag
                      key="role"
                      className="hybrid-tile-setup"
                      data-testid="tile-role"
                      data-orchestrator-role={isOrchestratorRole(badge.name) || undefined}
                      title={agentSetupLine(agent)}
                    >
                      {isOrchestratorRole(badge.name) ? <Network aria-hidden /> : ROLE_ICONS[badge.role]}
                      <span className="hybrid-tile-badge-text">{roleText(badge.role, badge.name)}</span>
                    </Tag>
                  );
                case 'issue':
                  return (
                    <Chip
                      key="issue"
                      tone="accent"
                      mono
                      className="nodrag"
                      data-testid="tile-issue"
                      title={`${badge.issue.title}\nOpen ${badge.issue.id} in ${TRACKER_PROVIDERS[badge.issue.provider].name}`}
                      onClick={() => openLink(badge.issue.url)}
                      onDoubleClick={stopPropagation}
                    >
                      <span className="hybrid-tile-badge-text">{shortIssueId(badge.issue)}</span>
                    </Chip>
                  );
                case 'job':
                  return <JobTicket key={`job-${badge.taken.job.id}`} taken={badge.taken} onOpen={commands.showItem} />;
                case 'finished':
                  return (
                    <Tag key="finished" className="hybrid-tile-setup" data-testid="tile-finished" title={`${badgeLine(badge, shells.length)} (${new Date(badge.at).toLocaleString()})`}>
                      <Check aria-hidden />
                      <span className="hybrid-tile-badge-text">Finished</span>
                    </Tag>
                  );
                case 'pr':
                  return (
                    <Fragment key={badge.pr.number}>
                      {index === firstPr && verdictChip}
                      <PullRequestChip pr={badge.pr} pushed={badge.pushed} open={() => openPullRequest(agent, badge.pr)} />
                    </Fragment>
                  );
                case 'schedule':
                  return <ClockChip key="schedule" schedule={badge.schedule} ended={agent.endedAt !== null} inWords={look.wakeInWords} open={() => commands.showItem(badge.schedule.clockId)} />;
                case 'shells':
                  return <ShellsChip key="shells" agent={agent} shells={shells} />;
                case 'muted':
                  return <MutedBell key="muted" />;
              }
            })}
            {firstPr === -1 && verdictChip}
            {look.chips ? extras.map((each) => each.chip) : simulatorChip || quietFlowChip}
            {look.chips && <PlusChip items={foldedItems} name={agent.name} />}
            {!starting && crewFlags !== undefined && (
              <Chip className="hybrid-tile-crew-flags" data-testid="crew-flags" title={`${crewFlags} crew member${crewFlags === 1 ? '' : 's'} waiting for its answer: sending each a message clears its flag`} aria-label={`${crewFlags} crew flag${crewFlags === 1 ? '' : 's'}`}>
                ⚑ {crewFlags}
              </Chip>
            )}
            <span
              className="hybrid-tile-mark"
              data-testid="tile-mark"
              data-tile-state={tState}
              data-ask={rolled?.dot === false ? rolled.wordKind : undefined}
              data-warn={pillFace.state === 'rate-limited' || undefined}
              title={look.statePill || receiving ? undefined : stateTime === undefined ? markLabel : `${markLabel} ${speaks ? sinceLabel(tileSince(speaker, tState, shows), speakerNow) : sinceLabel(tileSince(agent, tState, shows), stateNow)}`}
            >
              {markCharacter !== 'off' && <TileCharacter harness={speaker.harness} {...lookShown(poseOfPill(pillFace.state), speaker)} style={markCharacter} height={MARK_CHARACTER_HEIGHT} />}
              {look.statePill || receiving ? (
                pill
              ) : (
                <>
                  {rolled?.dot === true && <span className="hybrid-tile-dot" data-testid="tile-dot" aria-hidden />}
                  <span className="hybrid-tile-word" data-testid="tile-state-word">{rolled?.word ?? tileWord(agent, tState)}</span>
                  {stateTime !== undefined && <span className="hybrid-tile-when" data-testid="tile-when">· {stateTime}</span>}
                </>
              )}
            </span>
            {continues && <ContinueButton onContinue={() => continueOnCredits(agent.sessionId)} />}
            {rolled?.button !== undefined && (
              <HuddleOneButton
                button={rolled.button}
                onOpen={() => answerHuddle(clickOpens, tileActions, id, agent, asker)}
                onMerge={() => rolled.pullRequest !== undefined && openPullRequest(rolled.pullRequest.owner, rolled.pullRequest.pr)}
                onWake={() => wakeAgent(asker)}
                onRead={() => readWatches(agent.sessionId)}
              />
            )}
            {rolled === undefined && mark.button !== undefined && (
              <OneTileButton
                button={mark.button}
                onOpen={openAsClicked}
                onReview={() => {
                  const pr = reviewablePr(agent);
                  if (pr !== undefined) openPullRequest(agent, pr);
                }}
                onWake={() => wakeAgent(asker)}
              />
            )}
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

/** A tile's hover card: its last message, then the details the quiet tile leaves off; nothing when it has neither. */
function hoverCardContent(lastMessage: string | undefined, details: string[]): ReactNode {
  if (details.length === 0) return lastMessage;
  return (
    <>
      {lastMessage}
      <span className="hybrid-tile-details" data-testid="tile-details">
        {details.map((line) => (
          <span key={line}>{line}</span>
        ))}
      </span>
    </>
  );
}

/** Each role's mark on its badge. */
const ROLE_ICONS: Record<AgentRole, ReactNode> = {
  implementer: <Hammer aria-hidden />,
  reviewer: <Search aria-hidden />,
  'follow-up-reviewer': <RefreshCw aria-hidden />,
  custom: <PenLine aria-hidden />,
};

/** A shell tile: plain shells in a zone's folder, or at home loose on the board, split into panes in its session window. */
function ShellTile({ id, shell, selected }: { id: string; shell: Shell; selected: boolean }) {
  const tileActions = useContext(TileActionsContext);
  const { expand, openShell, resumeShell, rename } = tileActions;
  const clickOpens = useContext(ClickOpensContext);
  const toBoard = useContext(MoveToBoardContext);
  const { renaming, clicks } = useTileRename(id, shell.name, (name) => rename({ kind: 'shell', shellId: shell.id }, name), selected);
  const dropOver = dropOverValue.use();
  const panes = paneIds(shell.layout).length;
  const live = panes - shell.endedPanes.length;
  const stopped = shell.stoppedPanes.length;
  const look = useTileShows();
  return (
    <div
      className="hybrid-tile hybrid-tile-agent hybrid-tile-shell"
      data-testid="shell-tile"
      data-representation="hybrid"
      data-corner={look.cornerAlways ? undefined : 'hover'}
      data-harness="shell"
      data-shell-id={shell.id}
      data-zone={shell.zoneId ?? ''}
      data-tab-drop={dropKey({ kind: 'shell', id: shell.id })}
      data-drop-over={dropOver === dropKey({ kind: 'shell', id: shell.id }) || undefined}
      data-state={stopped > 0 ? 'stopped-by-restart' : live === 0 ? 'done' : 'idle'}
      title={clickOpens !== 'expand' ? 'Double-click to open its terminal window' : 'Double-click to expand it here'}
      onDoubleClick={() => (clickOpens !== 'expand' ? openShell(shell) : expand(id))}
    >
      <TileHead
        mark={<HarnessMark className="hybrid-tile-icon" harness="shell" />}
        name={<EditableName className={nameClass(shell.name)} value={shell.name} title={shell.name} renaming={renaming} clicks={clicks} label="Shell name" />}
        controls={
          <>
            <TileButton icon={<Expand />} aria-label="Expand" title="Expand it here, with its panes" onClick={() => expand(id)} />
            <TileMenu entries={shellMenu({ nodeId: id, shell, clickOpens, rename: renaming.startSoon, actions: tileActions, ...(toBoard === undefined ? {} : { moveToBoard: toBoard.row({ shells: [shell.id], name: shell.name }) }) })} />
          </>
        }
      >
        {look.cornerAlways && <RenameButton renaming={renaming} />}
        <HandPlacedMark nodeId={id} />
      </TileHead>
      <ShellFolderChip shell={shell} />
      <span className="hybrid-tile-footer">
        <Tag className="hybrid-tile-state" data-testid="shell-tile-panes">
          {panesLabel(panes)}
          {live < panes && ` · ${live} live`}
        </Tag>
        {/* Panes a restart stopped: the board's Wake, as an asleep agent's, reading Resume. */}
        {stopped > 0 && <WakeButton className="hybrid-tile-wake" {...shellWakeLabel('resume')} onWake={() => resumeShell(shell)} />}
      </span>
    </div>
  );
}

/**
 * The rate-limited pill's button: resumes the turn on usage credits, as Claude offers in its terminal. Only shown while
 * its usage limit stops it, and pressed only by the user.
 */
function ContinueButton({ onContinue }: { onContinue(): Promise<void> }) {
  const { pending, run } = usePendingAction();
  return (
    <TileButton
      className="hybrid-tile-continue"
      data-testid="continue-on-credits"
      icon={pending ? <Spinner /> : <Coins />}
      aria-label="Continue on credits"
      title="Continue on credits: resume its turn, for your usage credits to pay for"
      disabled={pending}
      onClick={() => void run(onContinue)}
    />
  );
}

/** The line of a tile whose worktree was removed once its pull request merged. */
function CleanedUpLine({ at }: { at: string }) {
  return (
    <span
      className="hybrid-tile-byline"
      data-testid="tile-cleaned-up"
      data-yields=""
      title={`Its pull request merged and nothing was unsaved, so its worktree was removed, ${new Date(at).toLocaleString()}. Its branch is kept.`}
    >
      worktree cleaned up
    </span>
  );
}

/** A paused tile's line, who paused it and how long ago, kept current while it shows. */
function PausedLine({ hibernated }: { hibernated: NonNullable<Agent['hibernated']> }) {
  const { who, when } = pausedLine(hibernated, useNowForSince(hibernated.at));
  return (
    <span className="hybrid-tile-byline hybrid-tile-paused" data-testid="tile-paused" data-yields="" title={`${who}, ${new Date(hibernated.at).toLocaleString()}`}>
      <Pause aria-hidden />
      {/* A long name gives way; how long ago always shows. */}
      <span className="hybrid-tile-paused-who">{who}</span>
      <span className="hybrid-tile-paused-when">{when}</span>
    </span>
  );
}

/**
 * Its one button (tile B): Open, Review its pull request, or Wake (Resume, for an agent a restart stopped). None of them answers, approves or nudges it: each opens
 * something for the user, or starts a paused agent again as Wake always has.
 */
function OneTileButton({ button, onOpen, onReview, onWake }: { button: OneButton; onOpen(): void; onReview(): void; onWake(): Promise<void> }) {
  if (button.kind === 'wake') return <WakeButton className="hybrid-tile-wake" label={button.label} hint={button.onHover === true ? WAKE_NOW_HINT : WAKE_HINT} onHover={button.onHover === true} onWake={onWake} />;
  return (
    <Button
      size="xs"
      variant={button.prominent ? 'primary' : 'secondary'}
      className="hybrid-tile-act nodrag"
      data-testid="tile-act"
      data-kind={button.kind}
      data-prominent={button.prominent || undefined}
      onClick={button.kind === 'review' ? onReview : onOpen}
      onDoubleClick={stopPropagation}
    >
      {button.label}
    </Button>
  );
}

/**
 * A session started outside the app, reported by the global hooks: its folder's name (or the worker's issue and role),
 * branch, first prompt and state, and what its worker's status file says. It has no terminal here: it can be resumed
 * in agent-board, becoming an agent, or dismissed.
 */
function ExternalTile({ id, session }: { id: string; session: ExternalSession }) {
  const tileActions = useContext(TileActionsContext);
  const { expand } = tileActions;
  const { status } = session;
  const fitted = useFittedLines();
  const look = useTileShows();
  const docs = [status?.handover && `handover ${status.handover}`, status?.reviewDoc && `review ${status.reviewDoc}`].filter(Boolean);
  return (
    <div
      className="hybrid-tile hybrid-tile-agent hybrid-tile-external"
      data-testid="external-tile"
      data-representation="hybrid"
      data-corner={look.cornerAlways ? undefined : 'hover'}
      data-harness={session.harness}
      data-state={session.state}
      data-external-id={session.id}
      data-zone={session.zoneId ?? ''}
      title={`Started outside agent-board in ${session.cwd}. Double-click for its details.`}
      onDoubleClick={() => expand(id)}
    >
      <TileHead
        mark={<HarnessMark className="hybrid-tile-icon" harness={session.harness} />}
        name={<span className="hybrid-tile-name">{session.name}</span>}
        controls={
          <>
            <TileButton icon={<Expand />} aria-label="Expand" title="Expand it here, with its details" onClick={() => expand(id)} />
            <TileMenu entries={externalMenu(session, tileActions)} />
          </>
        }
      />
      <span className="hybrid-tile-branch" title={session.worktree ?? session.cwd}>
        {session.branch ?? session.cwd}
      </span>
      {status !== null ? (
        <span ref={fitted} className="hybrid-tile-status" data-testid="tile-status" data-status-state={status.state} title={status.summary}>
          <span className="hybrid-tile-status-state">{status.state}</span> {status.summary}
        </span>
      ) : (
        <span ref={fitted} className="hybrid-tile-body hybrid-tile-description" title={session.description}>
          {session.description}
        </span>
      )}
      {docs.length > 0 && (
        <span className="hybrid-tile-docs" data-testid="tile-docs" title={docs.join('\n')}>
          {docs.join(' · ')}
        </span>
      )}
      <span className="hybrid-tile-footer">
        <Tag>external</Tag>
        <StatusPill state={session.state} label={TILE_STATE_LABELS[session.state]} title={STATE_LABELS[session.state]} />
      </span>
      <SubagentPerch harness={session.harness} subagents={session.subagents} />
    </div>
  );
}

/**
 * What an agent left running, in a row of its own under its status: the longest-running command, how many more
 * run beside it, and how long it has run.
 */
function CommandRow({ agent }: { agent: Agent }) {
  const now = useNow(true);
  const line = commandLine(agent, now);
  if (line === undefined) return null;
  const all = agent.commands.map((each) => each.command).join('\n');
  return (
    <span className="hybrid-tile-command" data-testid="tile-command" title={`Running in the background:\n${all}`}>
      <Timer aria-hidden />
      <span className="hybrid-tile-command-text">{line.command}</span>
      {line.more > 0 && <span className="hybrid-tile-command-more">+{line.more}</span>}
      <b className="hybrid-tile-command-time">{line.elapsed}</b>
    </span>
  );
}

/** A scheduled agent's clock chip: when it next runs, or that its schedule is paused or off. Selects its clock. */
function ClockChip({ schedule, ended, inWords, open }: { schedule: AgentSchedule; ended: boolean; inWords: boolean; open(): void }) {
  // Re-rendered every second, so "tomorrow 09:00" turns into "09:00" at midnight, and "in 2 m" into "in 1 m".
  const now = useNow(true);
  const badge = clockBadge(schedule, ended, new Date(now));
  // In words, the time to go; its clock time stays in its tooltip.
  const label = inWords && schedule.enabled && schedule.nextRunAt !== null ? timeToGo(new Date(schedule.nextRunAt), new Date(now)) : badge.label;
  const { title } = badge;
  return (
    <Chip
      icon={<Clock />}
      className="hybrid-tile-clock nodrag"
      data-testid="tile-clock"
      data-enabled={schedule.enabled}
      aria-label={`Schedule: ${label}`}
      title={title}
      onClick={open}
      onDoubleClick={stopPropagation}
    >
      {label}
    </Chip>
  );
}
