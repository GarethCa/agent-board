import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CircleAlert } from 'lucide-react';
import type { Agent } from '@agent-board/daemon/protocol';
import { Button, EmptyState } from '../ui';
import { useSimplified } from '../design';
import { foldAgentMessages, senderLook, type SenderLook } from './agent-message';
import { agentAtWork, chatItems, type RunsChoice } from './chat';
import { holdAgentMessages, setIncludeAgents, useIncludeAgents } from './chat-filter';
import { liveCallId, liveState } from './chat-live';
import { ChatPlace, heldStill, onceDrawn } from './chat-place';
import { ChatSettingContext, useChatSetting, type ChatSetting } from './chat-parts';
import { useChatStyle } from './chat-style';
import { ChatAsksBelow, ChatDoing, ChatPrompt, ChatStateLine, isPrompt, LiveCard } from './ChatLive';
import { CHAT_LOOKS } from './chat-looks';
import { Beat, ChatStream, OwnWords } from './ChatStream';
import { ChatTurns } from './ChatTurns';
import { isShort } from './long-text';
import { useReviewPages } from './PressMessage';
import { TimelineLive, TimelineRail } from './TimelineRail';
import { sentLabel, sentMessages, settle, useSentMessages, type SentMessage } from './sent-messages';
import { useLiveAgents } from './use-live-board';
import { useTranscript } from './use-transcript';
import { composerBlock } from './composer-block';
import { paneAnswers } from './pane-decision';
import { usePromptSeen, type PromptSeen } from './prompt-seen';
import { chatJumpDone, findJumpTarget, jumpNeedles, useChatJump } from './chat-jump';

export interface ChatViewProps {
  agent: Agent;
  /** Whether it is on show: it reads the transcript only then. */
  active: boolean;
  /** Shows the terminal instead, for a transcript the chat can't read. */
  onShowTerminal(): void;
  /** How its runs of tool calls open, as Expand all or Collapse all was last pressed. */
  runs: RunsChoice;
  /** Opens an https link from a message in the OS browser. */
  onOpenLink(url: string): void;
  /** Opens the agent's plans, from a plan's card or line; without it they have no Open plan. */
  onOpenPlan?(): void;
  /** Drawn as the Simplified design's Timeline view, the rail with the time down the side, over the look picked for every chat. */
  rail?: boolean;
  /** Told whether the prompt it draws is in sight, while its agent can take no message for one. */
  onPromptSeen?(seen: PromptSeen): void;
  /** The pane has a card of its own under the chat for a question, plan or permission prompt, with its answers. */
  asksBelow?: boolean;
}

/**
 * The chat view of a session window: the agent's conversation read from its harness's transcript as it grows,
 * its messages in turn (the agent's as Markdown), its calls and thinking folded between them, and its live state at the
 * end, in the look picked for every chat (`useChatStyle`). What the agent waits on you for is answered where it shows. A transcript its adapter can't read leaves only the terminal, saying
 * so. It shows the latest messages of a long one; the earlier ones are in the terminal.
 *
 * With the keep-sessions setting on, it is drawn in a React root of its own (`KeptChatView.tsx`), which has the app's
 * strict mode and tooltips and nothing else: its tree reads no other context from around it (no toasts), or it fails
 * only there.
 */
export function ChatView({ agent, active, onShowTerminal, runs, onOpenLink, onOpenPlan, rail = false, onPromptSeen, asksBelow = false }: ChatViewProps) {
  const { sessionId, harness, name } = agent;
  const transcript = useTranscript(active, (since, generation) => window.agentBoard.agents.transcript(sessionId, since, generation), {
    // The daemon says when the transcript changes; a change of state (its hooks) may come before it can watch the file.
    changes: (read) =>
      window.agentBoard.agents.onTranscriptChanged((change) => {
        if (change.sessionId === sessionId) read();
      }),
    poke: agent.state,
  });
  // The conversation's scroller, once it shows.
  const [log, setLog] = useState<HTMLDivElement | null>(null);
  const [place] = useState(() => new ChatPlace());
  // The agent re-renders this on every hook; the items change only with the transcript.
  const items = useMemo(() => (transcript?.status === 'ok' ? chatItems(transcript.entries) : []), [transcript]);
  // What was sent from the message box, shown until the transcript shows it, then swapped for its copy in one render.
  const sent = useSentMessages(sessionId);
  const { waiting, confirmed } = useMemo(() => settle(sent, transcript), [sent, transcript]);
  useEffect(() => {
    if (transcript !== undefined && transcript.status !== 'unsupported') {
      sentMessages.read(sessionId, { generation: transcript.generation, end: transcript.first + transcript.entries.length });
    }
  }, [sessionId, transcript]);
  useEffect(() => sentMessages.confirm(sessionId, confirmed), [sessionId, confirmed]);
  // A turn starting counts for the messages sent before it: one that ends with no copy of them was not seen.
  const atWork = agentAtWork(agent);
  const wasAtWork = useRef(atWork);
  useEffect(() => {
    if (atWork && !wasAtWork.current) sentMessages.turnStarted(sessionId);
    wasAtWork.current = atWork;
  }, [sessionId, atWork]);
  // The runs opened or closed by a click since Expand all or Collapse all was last pressed: a press clears them.
  const [toggles, setToggles] = useState<{ at: number; open: ReadonlyMap<string, boolean> }>({ at: runs.at, open: NO_TOGGLES });
  const toggled = toggles.at === runs.at ? toggles.open : NO_TOGGLES;
  const onToggle = useCallback(
    (key: string, open: boolean) =>
      setToggles((current) => ({ at: runs.at, open: new Map(current.at === runs.at ? current.open : NO_TOGGLES).set(key, open) })),
    [runs.at],
  );

  // Under the Simplified rail too, where its subagents' conversations, opened from a call, are drawn in it.
  const style = useChatStyle();
  const look = CHAT_LOOKS[style];
  const drawnAs = rail ? 'rail' : style;
  // What the agent is doing now, from its hooks and its transcript, at the end of the chat.
  const live = useMemo(() => liveState(agent, items, transcript?.status === 'ok' ? transcript.entries : []), [agent, items, transcript]);
  // The call the live state stands for is drawn there; a running one too, but for the rail, which keeps it in its row.
  // Cards keeps a running call as its card in the stream.
  const cards = look.work === 'cards' && !rail;
  const standsAt = liveCallId(live) ?? (!rail && !cards && live?.kind === 'tool' ? live.call.id : undefined);
  // Who the messages other agents sent are from, as far as the board still has them; and whether to show them.
  const includeAgents = useIncludeAgents(sessionId);
  const shown = useMemo(() => foldAgentMessages(items, includeAgents), [items, includeAgents]);
  const holdsAgents = useMemo(() => items.some((item) => item.kind === 'user' && item.from !== undefined), [items]);
  useEffect(() => (holdsAgents ? holdAgentMessages(sessionId) : undefined), [sessionId, holdsAgents]);
  const captainHat = useSimplified();
  const senderRefs = useMemo(() => [...new Set(items.flatMap((item) => (item.kind === 'user' && item.from ? [item.from.ref] : [])))], [items]);
  const onShowAgents = useCallback(() => setIncludeAgents(sessionId, true), [sessionId]);
  // What its presses of review page buttons were on: the pages are read only once the chat shows one.
  const holdsPresses = useMemo(() => items.some((item) => item.kind === 'user' && item.press !== undefined), [items]);
  const reviewPages = useReviewPages(sessionId, holdsPresses);
  const lanes = useLanes(log, look.work === 'margin' && !rail);
  const setting = useMemo<ChatSetting>(
    () => ({ style, rail, harness, sessionId, onOpenLink, onOpenPlan, runs: runs.mode, toggled, onToggle, atWork, liveCallId: standsAt, lanes, captainHat, onShowAgents, reviewPages }),
    [style, rail, harness, sessionId, onOpenLink, onOpenPlan, runs.mode, toggled, onToggle, atWork, standsAt, lanes, captainHat, onShowAgents, reviewPages],
  );

  // Follows the conversation while the reader is at its end; leaves them be while they read back.
  useLayoutEffect(() => {
    if (log) place.gained(log);
  }, [log, place, transcript, waiting, active, live?.kind, style, rail]);
  // And while it shrinks, as when the Captain's For you is dragged taller, or what it holds grows after it is drawn, as
  // when a live row gains its button: a resize moves no scroll position.
  useEffect(() => {
    if (!log) return;
    const follow = () => place.resized(log);
    const sizes = new ResizeObserver(follow);
    sizes.observe(log);
    for (const child of log.children) sizes.observe(child);
    // A row's words or parts changed deep in the log, which can make it longer before any box it watches resizes. It
    // follows once a frame, however many changes a streamed reply makes in it.
    let frame: number | undefined;
    const children = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type !== 'childList' || record.target !== log) continue;
        for (const row of record.addedNodes) if (row instanceof Element) sizes.observe(row);
        for (const row of record.removedNodes) if (row instanceof Element) sizes.unobserve(row);
      }
      frame ??= requestAnimationFrame(() => {
        frame = undefined;
        follow();
      });
    });
    children.observe(log, { childList: true, subtree: true, characterData: true });
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      sizes.disconnect();
      children.disconnect();
    };
  }, [log, place]);
  // A message ⌘K found, asked for with ⌘↵: shown in the middle and flashed, and the chat stops following its end. Looked
  // for again as the transcript is read, until it is found or the ask goes stale.
  const jump = useChatJump(active ? sessionId : undefined);
  useEffect(() => {
    if (!log || jump === undefined) return;
    const target = findJumpTarget(log, jump.messageAt, jumpNeedles(jump.text, jump.marks));
    if (target === undefined) return;
    chatJumpDone();
    place.leave();
    target.scrollIntoView?.({ block: 'center' });
    target.removeAttribute('data-chat-jumped');
    // Read between the two, for the flash to start again on a second jump to the same message.
    void (target as HTMLElement).offsetWidth;
    target.setAttribute('data-chat-jumped', '');
  }, [log, place, jump, items]);

  // The rail has its prompts over the message box, or in a row of its own.
  const asks = active && transcript !== undefined && composerBlock(agent) !== undefined;
  const answersBelow = asksBelow && live !== undefined && paneAnswers(live);
  const drawsPrompt = !rail && log !== null && live !== undefined && isPrompt(live) && !answersBelow;
  const [promptSeen, setPromptSeen] = useState<PromptSeen>();
  const onSeen = useCallback(
    (seen: PromptSeen) => {
      setPromptSeen(seen);
      if (asks) onPromptSeen?.(seen);
    },
    [asks, onPromptSeen],
  );
  usePromptSeen(log, active && drawsPrompt, onSeen);
  useLayoutEffect(() => {
    if (asks && !drawsPrompt) onPromptSeen?.('none');
  }, [asks, drawsPrompt, onPromptSeen]);

  if (transcript?.status === 'unsupported') {
    return (
      <EmptyState
        className="chat-view chat-notice"
        data-testid="chat-view"
        framed={false}
        title="Terminal only"
        action={
          <Button size="sm" onClick={onShowTerminal}>
            Show terminal
          </Button>
        }
      >
        The chat can't read this transcript ({transcript.reason}). Its terminal shows everything.
      </EmptyState>
    );
  }
  if (waiting.length === 0 && (transcript === undefined || transcript.status === 'none' || items.length === 0)) {
    return (
      <EmptyState className="chat-view" data-testid="chat-view" framed={false} title={transcript === undefined ? 'Reading the conversation…' : 'No conversation yet'}>
        {transcript !== undefined && `${name}'s messages show here once it starts.`}
      </EmptyState>
    );
  }
  const liveProps = live && { agent, live, onOpenPlan, onShowTerminal };
  const sentBubbles = waiting.map((message) => (
    <Beat key={message.id} part="user">
      <SentBubble message={message} label={sentLabel(message, agent)} onRetry={() => void sentMessages.retry(sessionId, message.id, atWork)} onDrop={() => sentMessages.drop(sessionId, message.id)} />
    </Beat>
  ));
  const said = (children: ReactNode) => (senderRefs.length === 0 ? children : <WithSenders refs={senderRefs}>{children}</WithSenders>);
  const stream = rail ? (
    <ChatSettingContext.Provider value={setting}>
      {said(<TimelineRail items={shown} after={sentBubbles} foot={liveProps && live?.kind !== 'interrupted' ? <TimelineLive {...liveProps} asksBelow={answersBelow} /> : undefined} />)}
    </ChatSettingContext.Provider>
  ) : (
    <>
      <ChatSettingContext.Provider value={setting}>
        {said(look.work === 'stream' || look.work === 'cards' ? <ChatStream items={shown} /> : <ChatTurns items={shown} work={look.work} />)}
        {sentBubbles}
      </ChatSettingContext.Provider>
      {liveProps && cards && !answersBelow && <LiveCard {...liveProps} />}
      {liveProps && isPrompt(liveProps.live) && (!cards || answersBelow) && (
        <Beat part="live">
          {answersBelow ? <ChatAsksBelow live={liveProps.live} /> : <ChatPrompt {...liveProps} />}
        </Beat>
      )}
      {liveProps && !isPrompt(liveProps.live) && liveProps.live.kind !== 'interrupted' && look.doing === 'stream' && !cards && (
        <Beat part="live">
          <ChatSettingContext.Provider value={setting}>
            <ChatDoing live={liveProps.live} />
          </ChatSettingContext.Provider>
        </Beat>
      )}
    </>
  );
  return (
    <div className="chat-frame" data-style={drawnAs} data-lanes={lanes || undefined} data-testid="chat-frame">
      <div
        ref={setLog}
        className="chat-view"
        data-testid="chat-view"
        data-style={drawnAs}
        role="log"
        aria-label={`Conversation with ${name}`}
        onScroll={(event) => place.scrolled(event.currentTarget)}
        onClickCapture={(event) => {
          const held = event.target instanceof Element ? heldStill(event.target) : undefined;
          if (held) onceDrawn(event.currentTarget, place.pressed(event.currentTarget, held.still, held.opens));
        }}
      >
        {transcript?.notice !== undefined && (
          <p className="chat-turn-notice" data-testid="chat-format-notice">
            {transcript.notice}
          </p>
        )}
        {transcript?.earlier && <p className="chat-turn-notice">Earlier messages are in the terminal.</p>}
        {stream}
      </div>
      {liveProps && !rail && look.doing === 'box' && (
        <ChatSettingContext.Provider value={setting}>
          <ChatStateLine live={liveProps.live} asksHere={answersBelow || promptSeen !== 'out'} />
        </ChatSettingContext.Provider>
      )}
    </div>
  );
}

/**
 * Who the senders of the agents' messages in a chat are, as far as the board still has them, for their bubbles'
 * characters. Only a chat that holds such a message listens to the agents, and its children re-render only when
 * one of those senders changes, not with every hook of every agent.
 */
function WithSenders({ refs, children }: { refs: string[]; children: ReactNode }) {
  const setting = useChatSetting();
  const { agents } = useLiveAgents();
  const key = refs.map((ref) => `${ref} ${senderLook(agents ?? [], ref)?.harness ?? ''} ${senderLook(agents ?? [], ref)?.master ?? ''}`).join('\n');
  const senderLookOf = useMemo(() => {
    const looks = new Map(
      key.split('\n').map((line): [string, SenderLook | undefined] => {
        const [ref, harness, master] = line.split(' ');
        return [ref!, harness === '' || harness === undefined ? undefined : { harness: harness as SenderLook['harness'], master: master === 'true' }];
      }),
    );
    return (ref: string) => looks.get(ref);
  }, [key]);
  const value = useMemo(() => ({ ...setting, senderLook: senderLookOf }), [setting, senderLookOf]);
  return <ChatSettingContext.Provider value={value}>{children}</ChatSettingContext.Provider>;
}

/**
 * A message sent from the message box that the transcript doesn't show yet, saying how it is getting on. Once the
 * daemon has answered it can be discarded (the bubble only: what was delivered stays delivered); one that failed can
 * be sent again.
 */
function SentBubble({ message, label, onRetry, onDrop }: { message: SentMessage; label: string; onRetry(): void; onDrop(): void }) {
  const failed = message.status === 'failed';
  return (
    <div className="chat-user chat-sent" data-testid="chat-sent" data-short={isShort(message.text)} data-failed={failed}>
      <OwnWords text={message.text} />
      <span className="chat-sent-status">
        {failed && <CircleAlert className="chat-tool-icon" aria-hidden />}
        <span data-testid="chat-sent-status">{label}</span>
        {failed && (
          <Button size="xs" variant="ghost" onClick={onRetry}>
            Retry
          </Button>
        )}
        {message.status !== 'sending' && (
          <Button size="xs" variant="ghost" onClick={onDrop}>
            Discard
          </Button>
        )}
      </span>
    </div>
  );
}

/** How wide a chat is before Side notes has room for its margin. */
const LANES_FROM = 900;

/** Whether the chat drawn in `log` has room for the work in a margin beside its words, where its look `wants` that. */
function useLanes(log: HTMLElement | null, wants: boolean): boolean {
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    if (!log || !wants) return;
    // A chat that is hidden, or parked out of its pane, has no width: it keeps what it had.
    const measure = () => log.offsetWidth > 0 && setWide(log.offsetWidth >= LANES_FROM);
    measure();
    const sizes = new ResizeObserver(measure);
    // With its padding: without the margin the words stay as wide as they were, however wide the chat gets.
    sizes.observe(log, { box: 'border-box' });
    return () => sizes.disconnect();
  }, [log, wants]);
  return wants && wide;
}

const NO_TOGGLES: ReadonlyMap<string, boolean> = new Map();
