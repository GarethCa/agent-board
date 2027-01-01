import { memo, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useReactFlow, type NodeProps } from '@xyflow/react';
import { Bot, Inbox, Ticket } from 'lucide-react';
import { QUEUE_CARD_SIZE, LIST_CARD_FOLDED_SIZE, LIST_CARD_MIN_SIZE, type QueueAudience, type QueueChange, type QueueJob, type StepsWho } from '@agent-board/daemon/protocol';
import { IconButton, useToast } from '../../ui';
import { ItemActionsContext, nodeElement, useOnlySelected, type ItemNodeType } from './items';
import { scopeText } from './list-card-text';
import { needsYouEntries } from '../../../../shared/needs-you';
import { useNeedsYouShows } from '../../needs-you-setting';
import { goThrough, moveGoingThrough, openDrain, openHandOn, QueueBoardContext, stopGoingThrough, useGoingThrough } from './queue-board';
import { lookCount, lookItems, needsInScope } from './to-look-at';
import { QueueGoThrough } from './QueueGoThrough';
import { QueueCardView, QueueIconView, QueuePeek, saveEdit, type AddJob, type JobActions } from './QueueCard';
import { QueueFull } from './QueueFull';
import { useNow } from '../../inbox/use-now';
import { usagePauseText, useQueuePause } from '../../usage-pause';
import { agentLine, freshJob, hasJobToStart, jobLine, newestChange, nextJob, queueData, queueTitle, takerHarnesses } from './queue-card';
import { CardResizer, FoldedPicture } from './CardSizing';
import { foldTo } from './card-size';
import { FlowLinksContext } from '../../flowboard/flow-links';
import { QueueFedBy } from '../../flowboard/FlowLinkChips';
import { ListCardPeekPopover, ListCardToolbar, useFocusOnce, useFresh, useFullKey, useRows, useZone } from './ListCardNodeParts';
import { errorMessage } from '../../../../shared/errors';

/** A queue's jobs and notes as the daemon lists them, for the user. */
const readJobs = (id: string) => window.agentBoard.items.readQueue(id).then((view) => view.jobs);

/**
 * A queue on the board: open, a card listing its jobs in order with a box to add one (C); folded, its ticket icon alone
 * (E), or the inbox for a queue that is the user's. A click on the icon opens the peek beside it, with every job to
 * search, edit, reorder, finish, put back or remove; a double-click on either, or ⌘↵ while it is selected, opens it full
 * screen, its jobs in groups beside the one picked.
 */
export const QueueNode = memo(function QueueNode({ id: nodeId, data, selected: picked, dragging, width, height }: NodeProps<ItemNodeType>) {
  const selected = useOnlySelected(picked);
  const { update, remove } = useContext(ItemActionsContext);
  const toast = useToast();
  const { item } = data;
  const queue = queueData(item.data);
  const zone = useZone(item.zoneId);
  const scope = scopeText(queue.noAgents, zone.name);
  const jobs = useRows(item.id, item.updatedAt, readJobs, (error) =>
    toast.show({ tone: 'error', id: `queue-read-${item.id}`, message: `Could not read “${queue.title}”: ${errorMessage(error)}` }),
  );
  // A queue just made opens with its add box focused.
  const focusAdd = useFocusOnce(nodeId, data.editing);
  const fresh = useFresh(jobs, freshJob, newestChange);
  const [peek, setPeek] = useState(false);
  const [full, setFull] = useState(false);
  const openFull = useCallback(() => {
    setPeek(false);
    setFull(true);
  }, []);
  useFullKey(selected, full, openFull);
  const now = new Date(useNow(false));
  const shown = jobs ?? [];
  const { origins } = useContext(FlowLinksContext);
  // Oldest first, so the last is the newest a flow added; those done say nothing of what feeds it now.
  const fedBy = shown
    .filter((job) => job.state !== 'done')
    .toSorted((one, other) => one.createdAt.localeCompare(other.createdAt))
    .flatMap((job) => origins.get(job.id) ?? []);
  // The user's queue shows Needs-you rows too: its zone's agents', or every agent's when it is loose.
  const board = useContext(QueueBoardContext);
  const pause = useQueuePause(item.boardId, takerHarnesses(item.id, queue, board.fedCrews));
  const drained = queue.drain?.on === true;
  const paused = pause === null || !hasJobToStart(shown, drained && !board.fedCrews.some((crew) => crew.queueId === item.id)) ? undefined : usagePauseText(pause);
  const shows = useNeedsYouShows();
  const needs = useMemo(() => (queue.audience === 'user' ? needsInScope(needsYouEntries(board.agents, shows), item.zoneId) : []), [queue.audience, board.agents, shows, item.zoneId]);
  const { setNodes } = useReactFlow();
  const start = () => {
    setPeek(false);
    setFull(false);
    goThrough(item.id);
    // Selected, so its keys work at once: the peek's button is outside the tile, and clicking it selects nothing.
    setNodes((nodes) => nodes.map((node) => ((node.selected === true) === (node.id === nodeId) ? node : { ...node, selected: node.id === nodeId })));
  };
  // Going through its things one at a time, in the tile: open, as a folded one has no room; back to its list once none is left.
  const goingThrough = useGoingThrough();
  const going = goingThrough?.queueId === item.id;
  const looks = useMemo(() => lookItems(shown, needs), [shown, needs]);
  const taken = shown.some((job) => job.state === 'taken');

  const change = useCallback(
    (what: QueueChange) =>
      window.agentBoard.items.changeQueue(item.id, what).then(
        () => true,
        (error: unknown) => {
          toast.show({ tone: 'error', id: `queue-${item.id}`, message: `Could not change “${queue.title}”: ${errorMessage(error)}` });
          return false;
        },
      ),
    [item.id, queue.title, toast],
  );
  const add: AddJob = (job) => void change({ action: 'add', ...job });
  /** Puts a removed row back from its history, as it last was: its text, its body and whose it is. Undefined when it can't be. */
  const putBack = async (job: QueueJob): Promise<QueueJob | undefined> => {
    try {
      const kept = (await window.agentBoard.items.queueHistory(item.id, job.id)).find((version) => version.value !== null);
      if (kept === undefined) throw new Error('its history is gone');
      return (await change({ action: 'restore', job: job.id, version: kept.version })) ? (kept.value ?? undefined) : undefined;
    } catch (error) {
      toast.show({ tone: 'error', id: `queue-${item.id}`, message: `Could not put back “${jobLine(job)}”: ${errorMessage(error)}` });
      return undefined;
    }
  };
  const edit: JobActions['onEdit'] = (job, line) => void change({ action: 'edit', job: job.id, ...line });
  // A removed row is one Undo from back, where it was: its history keeps its text, and the row after it says where.
  const removeJob = (job: QueueJob) => {
    const open = shown.filter((each) => each.state !== 'done');
    const after = job.state === 'done' ? undefined : open[open.findIndex((each) => each.id === job.id) + 1];
    void change({ action: 'remove', job: job.id }).then((removed) => {
      if (!removed) return;
      toast.show({
        message: `Removed “${jobLine(job)}” from “${queue.title}”`,
        action: {
          label: 'Undo',
          onClick: () =>
            void putBack(job).then(async (back) => {
              // Back where it was, when the row that followed it is still open: else at the end, where restore puts it.
              if (back !== undefined && after !== undefined) await window.agentBoard.items.changeQueue(item.id, { action: 'move', job: job.id, before: after.id }).catch(() => undefined);
            }),
        },
      });
    });
  };
  // What a row can have done to it, the same from the peek and from full screen.
  const acts: JobActions = {
    onAdd: add,
    onEdit: edit,
    onMove: (job, before) => change({ action: 'move', job: job.id, before: before?.id ?? null }),
    onDone: (job) => change({ action: 'done', job: job.id }),
    onDrop: (job) => change({ action: 'drop', job: job.id }),
    onLater: (job, later) => change({ action: 'later', job: job.id, ...(later ? {} : { until: null }) }),
    onRemove: removeJob,
    onGone: (job, draft) =>
      toast.show({
        message: `“${jobLine(job)}” was removed while you edited it`,
        ...(draft.trim() === '' ? {} : { persistent: true, action: { label: 'Add your text back', onClick: () => void putBack(job).then((back) => back !== undefined && saveEdit(back, draft, edit)) } }),
      }),
    // A queue set to No agents gives its jobs to no agent: no Hand, as no drag.
    onHand: queue.noAgents
      ? undefined
      : (job) => {
          setPeek(false);
          setFull(false);
          openHandOn({ queueId: item.id, jobId: job.id });
        },
  };
  const history = useCallback((job: QueueJob) => window.agentBoard.items.queueHistory(item.id, job.id), [item.id]);
  const agentOf = (who: StepsWho) => (who.kind === 'agent' ? board.agents.find((agent) => agent.sessionId === who.sessionId) : undefined);
  const fold = (folded: boolean) => {
    if (folded) setPeek(false);
    const { size, kept } = foldTo(item, folded, { folded: LIST_CARD_FOLDED_SIZE, open: QUEUE_CARD_SIZE });
    update({ id: item.id, data: { folded, ...kept }, ...size });
  };
  const goingFolded = going && queue.folded === true;
  const goingEmpty = going && jobs !== undefined && looks.length === 0;
  useEffect(() => {
    if (goingFolded) fold(false);
    // Only as it starts: `fold` is made anew each render.
  }, [goingFolded]);
  useEffect(() => {
    if (goingEmpty) stopGoingThrough();
  }, [goingEmpty]);
  // Who it is for; a name it was given for its audience follows it, one the user typed stays.
  const setAudience = (audience: QueueAudience) => {
    if (audience === queue.audience) return;
    const named = queue.title === queueTitle(queue.audience, zone.name);
    // The user's queue starts no agents: a drain that was on goes off with the switch.
    const drain = audience === 'user' && queue.drain?.on === true ? { drain: { ...queue.drain, on: false } } : {};
    update({ id: item.id, data: { audience, ...drain, ...(named ? { title: queueTitle(audience, zone.name) } : {}) } });
  };
  const forYou = queue.audience === 'user';
  const toolbar = (
    <ListCardToolbar
      visible={selected && !dragging}
      folded={queue.folded === true}
      onFold={fold}
      agents={{ noAgents: queue.noAgents, scope: scopeText(false, zone.name), toggle: () => update({ id: item.id, data: { noAgents: !queue.noAgents } }) }}
      noun="queue"
      onDelete={() => remove(item.id)}
    >
      <IconButton
        icon={forYou ? <Ticket /> : <Inbox />}
        size="sm"
        disabled={taken}
        aria-label={forYou ? 'Make it a queue for agents' : 'Make it a queue for you'}
        tooltip={taken ? 'An agent has a job from it: it stays for agents' : forYou ? 'For agents: they take its jobs' : 'For you: things to look at, which no agent takes'}
        onClick={() => setAudience(forYou ? 'agents' : 'user')}
      />
      {!forYou && (
        <IconButton
          icon={<Bot />}
          size="sm"
          aria-label="Start agents to take jobs"
          tooltip={queue.drain?.on === true ? `Agents start for its jobs, at most ${queue.drain.most}: change it` : 'Start agents to take jobs…'}
          onClick={() => openDrain(item.id)}
        />
      )}
    </ListCardToolbar>
  );

  const body = going && !queue.folded && jobs !== undefined && looks.length > 0 ? (
    <QueueGoThrough
      title={queue.title}
      items={looks}
      selected={selected}
      place={goingThrough.place}
      onPlace={(place) => moveGoingThrough(item.id, place)}
      start={goingThrough.start}
      openAgent={(look) => board.openAgent(look.entry.agent)}
      openLink={board.openLink}
      change={(job, action) => void change(action === 'done' ? { action: 'done', job: job.id } : { action: 'move', job: job.id, before: null })}
      onBack={stopGoingThrough}
    >
      {toolbar}
    </QueueGoThrough>
  ) : queue.folded ? (
    <QueueIconView
      audience={queue.audience}
      title={queue.title}
      scope={scope}
      zoneColor={zone.color}
      count={lookCount(jobs === undefined ? queue.count : shown.filter((job) => job.state !== 'done').length, needs)}
      next={nextJob(shown, drained)}
      pulse={fresh !== undefined}
      sub={fresh === undefined ? undefined : agentLine(fresh)}
      foot={fedBy.length === 0 ? undefined : <QueueFedBy origins={fedBy} />}
      onOpen={() => setPeek(true)}
      onFull={openFull}
    >
      {toolbar}
    </QueueIconView>
  ) : (
    <QueueCardView
      title={queue.title}
      scope={scope}
      zoneColor={zone.color}
      zoneName={zone.name}
      audience={queue.audience}
      jobs={shown}
      count={jobs === undefined ? queue.count : undefined}
      loaded={jobs !== undefined}
      onAdd={add}
      onOpen={() => setPeek(true)}
      onFull={openFull}
      onAudience={setAudience}
      needs={needs}
      onOpenAgent={board.openAgent}
      onStart={start}
      dragFrom={queue.noAgents ? undefined : { queueId: item.id, zoneId: item.zoneId }}
      drain={queue.drain}
      paused={paused}
      onDrain={() => openDrain(item.id)}
      onMoveUp={(job) => void change({ action: 'later', job: job.id, until: null })}
      fresh={fresh?.id}
      focusAdd={focusAdd}
    >
      {toolbar}
    </QueueCardView>
  );

  return (
    <>
      <CardResizer
        visible={selected}
        least={LIST_CARD_MIN_SIZE}
        picture={queue.folded === true ? LIST_CARD_FOLDED_SIZE : undefined}
        onResized={(frame) => update({ id: item.id, ...frame })}
      />
      <ListCardPeekPopover
        anchor={
          <div className="listcard-anchor">
            <FoldedPicture picture={queue.folded === true ? LIST_CARD_FOLDED_SIZE : undefined} width={width} height={height} item={item}>
              {body}
            </FoldedPicture>
          </div>
        }
        open={peek}
        onOpenChange={setPeek}
        aria-label={`${queue.title}: every job`}
        className="listcard-peek-popover"
      >
        <QueuePeek
          needs={needs}
          onOpenAgent={board.openAgent}
          onStart={start}
          dragFrom={queue.noAgents ? undefined : { queueId: item.id, zoneId: item.zoneId }}
          {...acts}
          title={queue.title}
          scope={scope}
          zoneColor={zone.color}
          audience={queue.audience}
          jobs={shown}
          drained={drained}
          focusAdd={shown.length === 0}
        />
      </ListCardPeekPopover>
      {full && (
        <QueueFull
          title={queue.title}
          scope={scope}
          audience={queue.audience}
          jobs={shown}
          needs={needs}
          now={now}
          history={history}
          agentOf={agentOf}
          onOpenAgent={board.openAgent}
          openLink={board.openLink}
          onStart={forYou ? start : undefined}
          drain={queue.drain}
          paused={paused}
          onDrain={forYou ? undefined : () => openDrain(item.id)}
          onClose={() => setFull(false)}
          object={() => nodeElement(nodeId)}
          {...acts}
        />
      )}
    </>
  );
});
