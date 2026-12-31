import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CircleAlert } from 'lucide-react';
import type { Agent } from '@agent-board/daemon/protocol';
import { usePart } from '../board/board-parts';
import { Button, EmptyState } from '../ui';
import { foldAgentMessages, senderLook, type SenderLook } from './agent-message';
import { agentAtWork, chatItems, type ChatItem, type RunsChoice } from './chat';
import { holdAgentMessages, setIncludeAgents, useIncludeAgents } from './chat-filter';
import { liveCallId, liveState } from './chat-live';
import { ChatPlace, heldStill, onceDrawn } from './chat-place';
import { holdReading, keptReading } from './chat-reading';
import { ChatSettingContext, useChatSetting, type ChatSetting } from './chat-parts';
import { useChatStyle } from './chat-style';
import { chatWidthStyle, useDrawnChatWidth, type WidthPlace } from './chat-width';
import { useSkillLength } from './agent-skills';
import { AttachmentRow } from './AttachmentRow';
import { ChatDoing, ChatPrompt, isPrompt, LiveCard } from './ChatLive';
import { CHAT_LOOKS, type ChatLook } from './chat-looks';
import { ChipsStream } from './ChatChips';
import { RuledStream } from './ChatRuled';
import { Beat, ChatStream, OwnWords } from './ChatStream';
import { ChatTurns } from './ChatTurns';
import { flash } from './flash';
import { isShort } from './long-text';
import { useReviewPages } from './PressMessage';
import { recordCopies, recordDiscarded, recordSending, useSentRecords } from './sent-attachments';
import { sentLabel, sentMessages, settle, useSentMessages, type SentMessage } from './sent-messages';
import { useLiveAgents } from './use-live-board';
import { useTranscript } from './use-transcript';
import { composerBlock } from './composer-block';
import { askOf, useOpenSubagent, withoutAsksOf } from './open-subagent';
import { usePromptSeen, type PromptSeen } from './prompt-seen';
import { findCall } from './shell-show';
import { useChatShells } from './use-chat-shells';
import type { ChatShellTray } from './use-shell-tray';
import { chatJumpDone, findJumpTarget, jumpNeedles, useChatJump } from './chat-jump';

export interface ChatViewProps {
  agent: Agent;
  /** Where it is, for how wide its words run: on the board, or in full screen. */
  widthPlace: WidthPlace;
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
  /** Told whether the prompt it draws is in sight, while its agent can take no message for one. */
  onPromptSeen?(seen: PromptSeen): void;
  /** The Background card under the chat, which its background commands' badges open; without it they have none. */
  shellTray?: ChatShellTray;
  /** It is its agent's own screen's chat: the reader's place in it is kept for the next one drawn, as the chat changes side. */
  keeps?: boolean;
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
export function ChatView({ agent, widthPlace, active, onShowTerminal, runs, onOpenLink, onOpenPlan, onPromptSeen, shellTray, keeps = false }: ChatViewProps) {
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
  const [place] = useState(() => new ChatPlace(keeps ? keptReading(sessionId) : undefined));
  useLayoutEffect(() => (keeps ? holdReading(sessionId) : undefined), [keeps, sessionId]);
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
  // Before it is painted, so a copy never shows its placeholder first.
  useLayoutEffect(() => recordCopies(sessionId, sent, confirmed, transcript), [sessionId, sent, confirmed, transcript]);
  useEffect(() => {
    sentMessages.confirm(sessionId, confirmed);
  }, [sessionId, confirmed]);
  const sentRecords = useSentRecords();
  // A turn starting counts for the messages sent before it: one that ends with no copy of them was not seen.
  const atWork = agentAtWork(agent);
  const wasAtWork = useRef(atWork);
  useEffect(() => {
    if (atWork && !wasAtWork.current) sentMessages.turnStarted(sessionId);
    wasAtWork.current = atWork;
  }, [sessionId, atWork]);
  useEffect(() => sentMessages.dropUnseen(sessionId, waiting, atWork), [sessionId, atWork, waiting]);
  // The runs opened or closed by a click since Expand all or Collapse all was last pressed: a press clears them.
  const [toggles, setToggles] = useState<{ at: number; open: ReadonlyMap<string, boolean> }>({ at: runs.at, open: NO_TOGGLES });
  const toggled = toggles.at === runs.at ? toggles.open : NO_TOGGLES;
  const onToggle = useCallback(
    (key: string, open: boolean) =>
      setToggles((current) => ({ at: runs.at, open: new Map(current.at === runs.at ? current.open : NO_TOGGLES).set(key, open) })),
    [runs.at],
  );

  const style = useChatStyle();
  const look = CHAT_LOOKS[style];
  // How wide its words run, when a width is set that its look takes where it is; the message box keeps its own.
  const width = useDrawnChatWidth(style, widthPlace);
  // What the agent is doing now, from its hooks and its transcript, at the end of the chat.
  // What a subagent asks is in its own box over the message box while that is open, not here too.
  const inBox = useOpenSubagent(sessionId);
  const live = useMemo(() => liveState(withoutAsksOf(agent, inBox), items, transcript?.status === 'ok' ? transcript.entries : []), [agent, inBox, items, transcript]);
  // The call the live state stands for is drawn there; a running one too, but in Cards, which keeps it as its card in
  // the stream.
  const cards = look.work === 'cards';
  const standsAt = liveCallId(live) ?? (!cards && live?.kind === 'tool' ? live.call.id : undefined);
  // Who the messages other agents sent are from, as far as the board still has them; and whether to show them.
  const includeAgents = useIncludeAgents(sessionId);
  const shown = useMemo(() => foldAgentMessages(items, includeAgents), [items, includeAgents]);
  const holdsAgents = useMemo(() => items.some((item) => item.kind === 'user' && item.from !== undefined), [items]);
  useEffect(() => (holdsAgents ? holdAgentMessages(sessionId) : undefined), [sessionId, holdsAgents]);
  const senderRefs = useMemo(() => [...new Set(items.flatMap((item) => (item.kind === 'user' && item.from ? [item.from.ref] : [])))], [items]);
  const onShowAgents = useCallback(() => setIncludeAgents(sessionId, true), [sessionId]);
  // What its presses of review page buttons were on: the pages are read only once the chat shows one.
  const holdsPresses = useMemo(() => items.some((item) => item.kind === 'user' && item.press !== undefined), [items]);
  const reviewPages = useReviewPages(sessionId, holdsPresses);
  const shells = useChatShells(active, agent, transcript, shellTray);
  const setting = useMemo<ChatSetting>(
    () => ({ style, harness, sessionId, onOpenLink, onOpenPlan, runs: runs.mode, toggled, onToggle, atWork, liveCallId: standsAt, onShowAgents, reviewPages, shells, sentRecords }),
    [style, harness, sessionId, onOpenLink, onOpenPlan, runs.mode, toggled, onToggle, atWork, standsAt, onShowAgents, reviewPages, shells, sentRecords],
  );

  // Follows the conversation while the reader is at its end; leaves them be while they read back.
  useLayoutEffect(() => {
    if (!log) return;
    // What was just sent can be drawn before the conversation has been read.
    if (transcript !== undefined) place.begins(log);
    place.gained(log);
  }, [log, place, transcript, waiting, active, live?.kind, style]);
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
    showAt(place, target);
  }, [log, place, jump, items]);
  // A command the Background card asks to show: the fold it is in is opened first, and it is looked for again once drawn.
  const show = active ? shellTray?.show : undefined;
  const onShown = shellTray?.onShown;
  useEffect(() => {
    if (!log || show === undefined) return;
    const found = findCall(log, show.callId);
    if (found !== undefined && 'foldedIn' in found && toggled.get(found.foldedIn) !== true) {
      onToggle(found.foldedIn, true);
      return;
    }
    if (found !== undefined && 'line' in found) showAt(place, found.line);
    onShown?.();
  }, [log, place, show, onShown, toggled, onToggle]);

  const asks = active && transcript !== undefined && composerBlock(agent) !== undefined;
  const askedInBox = inBox !== undefined && askOf(agent, inBox) !== undefined;
  const drawsPrompt = log !== null && live !== undefined && isPrompt(live);
  const onSeen = useCallback(
    (seen: PromptSeen) => {
      if (asks) onPromptSeen?.(seen);
    },
    [asks, onPromptSeen],
  );
  usePromptSeen(log, active && drawsPrompt, onSeen);
  useLayoutEffect(() => {
    if (asks && !drawsPrompt) onPromptSeen?.(askedInBox ? 'in' : 'none');
  }, [asks, drawsPrompt, askedInBox, onPromptSeen]);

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
      <SentBubble
        message={message}
        agent={agent}
        label={sentLabel(message, agent)}
        onRetry={() => void recordSending(sessionId, message.shown, () => sentMessages.retry(sessionId, message.id, atWork))}
        onDrop={() => {
          recordDiscarded(message);
          sentMessages.drop(sessionId, message.id);
        }}
      />
    </Beat>
  ));
  const said = (children: ReactNode) => (senderRefs.length === 0 ? children : <WithSenders refs={senderRefs}>{children}</WithSenders>);
  const stream = (
    <>
      <ChatSettingContext.Provider value={setting}>
        {said(<LookStream work={look.work} items={shown} />)}
        {sentBubbles}
      </ChatSettingContext.Provider>
      {liveProps && cards && <LiveCard {...liveProps} />}
      {liveProps && isPrompt(liveProps.live) && !cards && (
        <Beat part="live">
          <ChatPrompt {...liveProps} />
        </Beat>
      )}
      {liveProps && !isPrompt(liveProps.live) && liveProps.live.kind !== 'interrupted' && !cards && (
        <Beat part="live">
          <ChatSettingContext.Provider value={setting}>
            <ChatDoing live={liveProps.live} />
          </ChatSettingContext.Provider>
        </Beat>
      )}
    </>
  );
  return (
    <div className="chat-frame" data-style={style} data-testid="chat-frame">
      <div
        ref={setLog}
        className="chat-view"
        data-testid="chat-view"
        data-style={style}
        data-width={width === undefined ? undefined : ''}
        style={chatWidthStyle(width)}
        role="log"
        aria-label={`Conversation with ${name}`}
        onScroll={(event) => place.scrolled(event.currentTarget)}
        onScrollEnd={(event) => place.note(event.currentTarget)}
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
    </div>
  );
}

/** Shows part of the conversation in the middle, flashed; the chat stops following its end. */
function showAt(place: ChatPlace, target: Element): void {
  place.leave();
  target.scrollIntoView?.({ block: 'center' });
  flash(target);
}

/**
 * Who the senders of the agents' messages in a chat are, as far as the board still has them, for their bubbles'
 * characters. Only a chat that holds such a message listens to the agents, and its children re-render only when
 * one of those senders changes or the Captain is turned on or off, not with every hook of every agent.
 */
function WithSenders({ refs, children }: { refs: string[]; children: ReactNode }) {
  const setting = useChatSetting();
  const { agents } = useLiveAgents();
  const captainOn = usePart('captain');
  const key = refs
    .map((ref) => {
      const look = senderLook(agents ?? [], ref, captainOn);
      return `${ref} ${look?.harness ?? ''} ${look?.master ?? ''}`;
    })
    .join('\n');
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
function SentBubble({ message, agent, label, onRetry, onDrop }: { message: SentMessage; agent: Agent; label: string; onRetry(): void; onDrop(): void }) {
  const failed = message.status === 'failed';
  const { words, attachments } = message.shown ?? { words: message.text, attachments: [] };
  const skill = useSkillLength(agent.sessionId, agent.harness, words);
  return (
    <div className="chat-user chat-sent" data-testid="chat-sent" data-short={isShort(words)} data-failed={failed}>
      <AttachmentRow attachments={attachments} />
      {words !== '' && <OwnWords text={words} skill={skill} />}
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

/** The conversation drawn the way its look puts the agent's work. */
export function LookStream({ work, items }: { work: ChatLook['work']; items: ChatItem[] }) {
  switch (work) {
    case 'ruled':
      return <RuledStream items={items} />;
    case 'chips':
      return <ChipsStream items={items} />;
    case 'top':
      return <ChatTurns items={items} />;
    default:
      return <ChatStream items={items} />;
  }
}

const NO_TOGGLES: ReadonlyMap<string, boolean> = new Map();
