import { memo, useMemo, type ComponentType, type ReactNode } from 'react';
import { Asterisk, Bot, ChevronRight, CircleX, RefreshCw, Square } from 'lucide-react';
import { plural } from '@agent-board/daemon/text-words';
import { HarnessMark } from '../board/HarnessMark';
import { Button } from '../ui';
import { AgentMessage, HiddenAgents } from './AgentMessage';
import { useSkillLength } from './agent-skills';
import { PressMessage } from './PressMessage';
import { Markdown } from './Markdown';
import { chatItems, duration, msBetween, toolKind, toolLine, toolWhole, type ChatItem, type SubagentMessage, type ToolCall, type Transcript } from './chat';
import { workRuns, type WorkRun } from './chat-chips';
import { CHAT_LOOKS } from './chat-looks';
import { callName, callStatus, CallOutcome, ChatSettingContext, ToolBody, ToolIcon, useChatSetting, useOpen, type CallStatus, type ChatSetting, type StateTone } from './chat-parts';
import { LongText } from './LongText';
import { ShellBadge, ShellChips, useCallShell } from './ShellBadge';
import { isShort, OWN_LINES } from './long-text';
import { SentAttachments } from './SentAttachments';
import { attachmentsIn, type SentRecord } from './sent-attachments';
import { runParts, runSummary } from './run-summary';
import { useTranscript } from './use-transcript';

/**
 * The conversation's items in turn, the same for every look: the user's messages, the agent's as Markdown, and between
 * them its thinking and runs of calls, each folded to a quiet line. The looks restyle it (`chat-looks.css`). Memoised:
 * it changes only with the transcript, not with every hook the agent hears.
 */
export const ChatStream = memo(function ChatStream({ items }: { items: ChatItem[] }) {
  const { style } = useChatSetting();
  const Item = CHAT_LOOKS[style].work === 'cards' ? CardItem : StreamItem;
  return items.map((item, index) => <Item key={item.key} item={item} last={index === items.length - 1} />);
});

/** The items with each stretch of work between the words drawn by `Run`, `going` while it is the last and the agent is at work. */
export function WorkRunStream({ items, Run }: { items: ChatItem[]; Run: ComponentType<{ run: WorkRun; going: boolean }> }) {
  const { atWork } = useChatSetting();
  const runs = useMemo(() => workRuns(items), [items]);
  return runs.map((run, index) => {
    const last = index === runs.length - 1;
    return run.kind === 'work' ? <Run key={run.key} run={run} going={atWork && last} /> : <StreamItem key={run.key} item={run} last={last} />;
  });
}

/** What a piece of the stream is, which says how much air is round it. */
type Part = 'user' | 'agent' | 'said' | 'act' | 'note' | 'live';

/** One piece of the stream. */
export function Beat({ part, children }: { part: Part; children: ReactNode }) {
  return (
    <div className="chat-beat" data-part={part}>
      {children}
    </div>
  );
}

/** One item. `last`: the conversation's newest, whose calls can still be running. */
export function StreamItem({ item, last }: { item: ChatItem; last: boolean }) {
  const { atWork } = useChatSetting();
  switch (item.kind) {
    case 'user':
      return (
        <Beat part={item.from === undefined ? 'user' : 'agent'}>
          <SaidMessage item={item} />
        </Beat>
      );
    case 'agents-hidden':
      return (
        <Beat part="note">
          <HiddenAgents count={item.count} notAgents={item.notAgents} />
        </Beat>
      );
    case 'assistant':
      return (
        <Beat part="said">
          <AssistantMessage text={item.text} at={item.at} />
        </Beat>
      );
    case 'notice':
      return (
        <Beat part="note">
          <p className="chat-turn-notice">{item.text}</p>
        </Beat>
      );
    case 'thinking':
      return (
        <Beat part="act">
          <Thinking item={item} />
        </Beat>
      );
    case 'compacted':
      return (
        <Beat part="note">
          <p className="chat-note" data-testid="chat-compacted">
            <RefreshCw aria-hidden />
            Compacted · {COMPACTED}
          </p>
        </Beat>
      );
    case 'interrupted':
      return (
        <Beat part="note">
          <p className="chat-note" data-testid="chat-interrupted">
            <Square aria-hidden />
            Interrupted · {stoppedText(item.stopped)}
          </p>
        </Beat>
      );
    case 'tools':
      return <Run rows={item.rows} going={atWork && last} />;
  }
}

// Each message and call carries its `at` as `data-at`, which a search hit names it by (`findJumpTarget`).

const NO_RECORDS: readonly SentRecord[] = [];

/** A message of the user's own: its images and files over its words, as when it was sent, and the paired `device` it came from, if any. */
function UserMessage({ text, skill = 0, images, device, at }: { text: string; skill?: number; images?: readonly string[]; device?: string; at?: string }) {
  const { sessionId, harness, sentRecords = NO_RECORDS } = useChatSetting();
  const { words, attachments } = useMemo(() => attachmentsIn({ session: sessionId, text, images, at }, sentRecords) ?? { words: text, attachments: [] }, [sessionId, text, images, at, sentRecords]);
  // Claude Code's transcript says which skill a message ran; Codex's has only the words.
  const named = useSkillLength(sessionId, harness, words, harness === 'codex');
  return (
    <div className="chat-user" data-testid="chat-user" data-short={isShort(words)} data-at={at}>
      {device !== undefined && <span className="chat-user-device">You, from {device}</span>}
      {attachments.length > 0 && <SentAttachments attachments={attachments} />}
      {words !== '' && <OwnWords text={words} skill={skill > 0 && words.startsWith(text.slice(0, skill)) ? skill : named} />}
    </div>
  );
}

/** What a message of the user's own says, folded past a few lines, the skill's name that its first `skill` characters are marked. */
export function OwnWords({ text, skill }: { text: string; skill?: number }) {
  return <LongText of="user" text={text} lines={OWN_LINES} skill={skill} />;
}

/** A message the user typed, or one another agent sent, drawn apart. */
function SaidMessage({ item }: { item: Extract<ChatItem, { kind: 'user' }> }) {
  if (item.from !== undefined) return <AgentMessage text={item.text} from={item.from} at={item.at} />;
  return item.press === undefined ? <UserMessage text={item.text} skill={item.skill} images={item.images} device={item.device} at={item.at} /> : <PressMessage press={item.press} at={item.at} />;
}

function AssistantMessage({ text, at }: { text: string; at?: string }) {
  const { onOpenLink } = useChatSetting();
  return (
    <div className="chat-assistant" data-testid="chat-assistant" data-at={at}>
      <Markdown text={text} variant="message" onOpenLink={onOpenLink} />
    </div>
  );
}

/** How long the model thought, as its item says it: "Thought for 12s", or just "Thought" untimed. */
export const thoughtFor = (ms: number | undefined) => (ms === undefined ? 'Thought' : `Thought for ${duration(ms).replace('.0s', 's')}`);

/** What a compaction left, in a few words. */
const COMPACTED = 'earlier turns summarised';

/** What an interruption stopped, if it cut a call short. */
const stoppedText = (stopped: ToolCall | undefined) => (stopped === undefined ? 'what should it do instead?' : `${toolLine(stopped).detail || stopped.name} stopped`);

export function Thinking({ item }: { item: Extract<ChatItem, { kind: 'thinking' }> }) {
  const [open, setOpen] = useOpen(item.key, false);
  if (item.text === '')
    return (
      <p className="chat-fold" data-testid="chat-thinking">
        {thoughtFor(item.ms)}
      </p>
    );
  return (
    <div data-testid="chat-thinking">
      <button type="button" className="chat-fold" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight aria-hidden />
        {thoughtFor(item.ms)}
      </button>
      {open && <p className="chat-thought">{item.text}</p>}
    </div>
  );
}

/** The times of the calls, for one element that stands for them all: `data-at~=` finds any. */
export const timesOf = (calls: readonly ToolCall[]) => calls.flatMap((call) => (call.at === undefined ? [] : [call.at])).join(' ') || undefined;

type Row = ToolCall | SubagentMessage;

/** A run's parts without the call the live state draws, which is left to it. */
const partsOf = (rows: readonly Row[], liveCallId: string | undefined) => runParts(rows.filter((row) => row.kind !== 'call' || row.id !== liveCallId));

/** Whether a click opened one of a run's calls: one opened on its own stays in sight once others join it. */
const holdsOpened = (rows: readonly Row[], toggled: ReadonlyMap<string, boolean> | undefined) => rows.some((row) => row.kind === 'call' && toggled?.get(row.id) === true);

/** A run of calls: folded to a line, its plans and questions each in full beside it. The call the live state draws is left to it. */
function Run({ rows, going }: { rows: readonly Row[]; going: boolean }) {
  const { liveCallId } = useChatSetting();
  return partsOf(rows, liveCallId).map((part) => (
    <Beat key={part.key} part="act">
      {part.kind === 'fold' ? <RunFold id={part.key} rows={part.rows} going={going} /> : <RunRow row={part.row} going={going} />}
    </Beat>
  ));
}

export function RunRow({ row, going }: { row: Row; going: boolean }) {
  return row.kind === 'call' ? <CallRow call={row} status={callStatus(row, going)} /> : <SubagentMessageRow message={row} />;
}

/** The line some work folds to: what was done, always how many failed, and how long it took. */
export function FoldLine({ open, onOpen, said, statuses, ms }: { open: boolean; onOpen(open: boolean): void; said: ReactNode; statuses: readonly CallStatus[]; ms: number | undefined }) {
  const count = (wanted: CallStatus) => statuses.filter((status) => status === wanted).length;
  const [failed, stopped, running] = [count('failed'), count('stopped'), count('running')];
  return (
    <button type="button" className="chat-fold" aria-expanded={open} onClick={() => onOpen(!open)}>
      <ChevronRight aria-hidden />
      <span className="chat-fold-said">{said}</span>
      {failed > 0 && (
        <span className="chat-fold-failed">
          <CircleX aria-hidden />
          {failed} failed
        </span>
      )}
      {stopped > 0 && <span className="chat-fold-failed">{stopped} stopped</span>}
      {running > 0 ? (
        <span className="chat-fold-running">
          <span className="chat-pulse" aria-hidden />
          {running} running
        </span>
      ) : (
        ms !== undefined && <span className="chat-fold-time">{duration(ms)}</span>
      )}
    </button>
  );
}

/** A run of calls as one line: what was done, always how many failed, and how long it took. Open, each call has its own. */
function RunFold({ id, rows, going }: { id: string; rows: readonly Row[]; going: boolean }) {
  const { toggled } = useChatSetting();
  const calls = rows.filter((row) => row.kind === 'call');
  const messages = rows.length - calls.length;
  const statuses = calls.map((call) => callStatus(call, going));
  const [open, setOpen] = useOpen(id, holdsOpened(rows, toggled));
  const summary = runSummary(calls);
  const said = [calls.length > 0 && summary.sentence, messages > 0 && `${plural(messages, 'message')} between agents`].filter(Boolean).join(', ');
  return (
    // The `at` of each call: the one a hit names is in it.
    <div data-testid="chat-tool-run" data-at={timesOf(calls)}>
      <FoldLine open={open} onOpen={setOpen} said={said} statuses={statuses} ms={summary.ms} />
      {!open && <ShellChips calls={calls} foldedIn={id} />}
      {open && (
        <ul className="chat-calls">
          {rows.map((row) => (
            <li key={row.kind === 'call' ? row.id : row.key}>
              <RunRow row={row} going={going} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * A call as its line, opening on a click to what went in and came out, or a subagent's own conversation. A ruled look
 * has the whole of a command or path it shortens beside it too, for Hover to show in its place.
 */
function CallRow({ call, status }: { call: ToolCall; status: CallStatus }) {
  const { onOpenPlan, style } = useChatSetting();
  const [open, setOpen] = useOpen(call.id, false);
  const shell = useCallShell(call.id);
  const kind = toolKind(call.name);
  const took = msBetween(call.at, call.result?.at);
  const { detail } = toolLine(call);
  const whole = toolWhole(call);
  const unshortened = CHAT_LOOKS[style].work === 'ruled' && whole !== detail;
  return (
    <div className="chat-call" data-testid="chat-tool" data-kind={kind} data-status={status} data-open={open} data-call={call.id} data-at={call.at}>
      <div className="chat-call-head">
        <button type="button" className="chat-call-line" aria-expanded={open} data-testid="chat-tool-line" onClick={() => setOpen(!open)}>
          <ToolIcon name={call.name} />
          <b>{callName(call)}</b>
          <span className="chat-call-target" title={whole || undefined}>
            {detail}
          </span>
          {unshortened && (
            <span className="chat-call-whole">
              {whole}
            </span>
          )}
          {status === 'failed' && <CircleX className="chat-call-failed" aria-hidden />}
          {/* A command left running is told of by its badge: the call itself only started it. */}
          {shell === undefined && (
            <>
              <CallOutcome call={call} status={status} />
              <span className="chat-call-time">{took === undefined ? '' : duration(took)}</span>
            </>
          )}
        </button>
        {shell && <ShellBadge shell={shell} />}
        {kind === 'plan' && onOpenPlan && (
          <Button size="xs" onClick={onOpenPlan}>
            Open plan
          </Button>
        )}
      </div>
      {open && (
        <div className="chat-call-body">
          <CallDetail call={call} />
        </div>
      )}
    </div>
  );
}

/**
 * What a call opens to: what went in and came out, or a Claude subagent's own conversation. A subagent that failed says
 * why above its conversation, as it may never have started one; `whole` has what went in and came out there always.
 */
export function CallDetail({ call, whole = false }: { call: ToolCall; whole?: boolean }) {
  const { harness } = useChatSetting();
  if (toolKind(call.name) !== 'subagent' || harness !== 'claude') return <ToolBody call={call} />;
  const detailed = whole || call.result?.isError === true;
  return (
    <>
      {detailed && <ToolBody call={call} />}
      <SubagentThread call={call} detailed={detailed} />
    </>
  );
}

/**
 * A Claude subagent's own conversation, read as its call opens and followed until the call has its result. With none to
 * read, what went in and came out stands in for it, unless that is shown already (`detailed`).
 */
function SubagentThread({ call, detailed }: { call: ToolCall; detailed: boolean }) {
  const setting = useChatSetting();
  const agentId = call.result?.agentId;
  const transcript = useTranscript(true, (since, generation) => window.agentBoard.agents.subagentTranscript(setting.sessionId, call.id, agentId, since, generation), { follow: call.result === undefined });
  if (transcript === undefined) return null;
  const none = (
    <>
      {!detailed && <ToolBody call={call} />}
      <p className="chat-turn-notice">{UNREAD}</p>
    </>
  );
  return <SubagentTalk transcript={transcript} style={setting.style} sessionId={setting.sessionId} onOpenLink={setting.onOpenLink} atWork={call.result === undefined} none={none} />;
}

/** What stands for a subagent's conversation that can't be read. */
export const UNREAD = "Its own conversation isn't in a transcript the chat can read.";

interface SubagentTalkProps extends Pick<ChatSetting, 'style' | 'sessionId' | 'onOpenLink' | 'atWork'> {
  transcript: Transcript | undefined;
  /** What shows while there is nothing in it. */
  none: ReactNode;
}

/** A Claude subagent's own conversation, in its call in the chat or in its robot's open box. */
export function SubagentTalk({ transcript, style, sessionId, onOpenLink, atWork, none }: SubagentTalkProps) {
  const items = useMemo(() => (transcript?.status === 'ok' ? chatItems(transcript.entries) : []), [transcript]);
  const inner = useMemo<ChatSetting>(() => ({ style, harness: 'claude', sessionId, onOpenLink, atWork, subagent: true }), [style, sessionId, onOpenLink, atWork]);
  if (items.length === 0) return none;
  return (
    <div className="chat-subagent" data-style={style} aria-label="Subagent conversation" data-testid="chat-subagent">
      {transcript?.earlier && <p className="chat-turn-notice">Its earlier messages are in the terminal.</p>}
      <ChatSettingContext.Provider value={inner}>
        <ChatStream items={items} />
      </ChatSettingContext.Provider>
    </div>
  );
}

/** A message between Codex agents: a task handed on (encrypted in the rollout) or an answer. */
function SubagentMessageRow({ message }: { message: SubagentMessage }) {
  return (
    <p className="chat-subagent-message" data-testid="chat-subagent-message">
      <Bot className="chat-tool-icon" aria-hidden />
      <b>{message.from}</b>
      <span className="chat-tool-detail">{message.text === '' ? `handed a task to ${message.to}` : message.text}</span>
    </p>
  );
}

// ---------- Cards: the chat as it was before 0.12 ----------

/** One item in the Cards look: the messages as they are, and a card for each call, thinking, compaction and interruption. */
function CardItem({ item, last }: { item: ChatItem; last: boolean }) {
  const { atWork, liveCallId } = useChatSetting();
  switch (item.kind) {
    case 'user':
      return <SaidMessage item={item} />;
    case 'agents-hidden':
      return <HiddenAgents count={item.count} notAgents={item.notAgents} />;
    case 'assistant':
      return <CardsAssistantMessage text={item.text} at={item.at} />;
    case 'notice':
      return <p className="chat-turn-notice">{item.text}</p>;
    case 'thinking':
      return <ThinkingCard item={item} />;
    case 'compacted':
      return <NoteCard tone="think" Icon={RefreshCw} label="Compacted" detail={COMPACTED} />;
    case 'interrupted':
      return <NoteCard tone="muted" Icon={Square} label="Interrupted" detail={stoppedText(item.stopped)} />;
    case 'tools': {
      const going = atWork && last;
      // A run whose only call is the live one is drawn as the live state, at the end.
      if (item.rows.every((row) => row.kind === 'call' && row.id === liveCallId)) return null;
      return (
        <div className="chat-cards">
          {item.rows.map((row) =>
            row.kind === 'subagent-message' ? (
              <SubagentMessageRow key={row.key} message={row} />
            ) : row.id === liveCallId ? null : (
              <CallCard key={row.id} call={row} status={callStatus(row, going)} />
            ),
          )}
        </div>
      );
    }
  }
}

function CardsAssistantMessage({ text, at }: { text: string; at?: string }) {
  const { harness, subagent, onOpenLink } = useChatSetting();
  return (
    <div className="chat-assistant" data-testid="chat-assistant" data-at={at}>
      {!subagent && <HarnessMark className="chat-assistant-mark" harness={harness} />}
      <Markdown text={text} variant="cards" onOpenLink={onOpenLink} />
    </div>
  );
}

function NoteCard({ tone, Icon, label, detail }: { tone: StateTone; Icon: typeof Square; label: string; detail: string }) {
  return (
    <div className="chat-cards">
      <div className="chat-card" data-tone={tone} data-testid="chat-card">
        <div className="chat-card-head">
          <Icon className="chat-tool-icon" aria-hidden />
          <b>{label}</b>
          <span className="chat-tool-detail">{detail}</span>
        </div>
      </div>
    </div>
  );
}

function ThinkingCard({ item }: { item: Extract<ChatItem, { kind: 'thinking' }> }) {
  const [open, setOpen] = useOpen(item.key, false);
  const foldable = item.text !== '';
  const head = (
    <>
      <Asterisk className="chat-tool-icon" aria-hidden />
      <b>{thoughtFor(item.ms)}</b>
      <span className="chat-tool-detail" />
      {foldable && <ChevronRight className="chat-tool-chevron" aria-hidden />}
    </>
  );
  return (
    <div className="chat-cards">
      <div className="chat-card chat-card-thinking" data-testid="chat-thinking" data-open={foldable && open}>
        {foldable ? (
          <button type="button" className="chat-card-head" aria-expanded={open} onClick={() => setOpen(!open)}>
            {head}
          </button>
        ) : (
          <div className="chat-card-head">{head}</div>
        )}
        {foldable && open && <p className="chat-card-body chat-thinking-text">{item.text}</p>}
      </div>
    </div>
  );
}

/** A call as a card: its line, opening on a click to what went in and came out, and a subagent's own conversation. */
function CallCard({ call, status }: { call: ToolCall; status: CallStatus }) {
  const { onOpenPlan } = useChatSetting();
  const [open, setOpen] = useOpen(call.id, status === 'running');
  const shell = useCallShell(call.id);
  const kind = toolKind(call.name);
  const { label, detail } = toolLine(call);
  const name = kind === 'plan' ? 'Plan' : kind === 'ask' ? 'Question' : label;
  return (
    <div className="chat-card" data-testid="chat-tool" data-kind={kind} data-status={status} data-tone={kind === 'plan' ? 'think' : undefined} data-open={open} data-call={call.id} data-at={call.at}>
      <button type="button" className="chat-card-head chat-tool-line" aria-expanded={open} data-testid="chat-tool-line" onClick={() => setOpen(!open)}>
        <ToolIcon name={call.name} />
        <b>{name}</b>
        <span className="chat-tool-detail">{detail}</span>
        {shell === undefined && <CallOutcome call={call} status={status} />}
        <ChevronRight className="chat-tool-chevron" aria-hidden />
      </button>
      {shell && (
        <span className="chat-card-head-action">
          <ShellBadge shell={shell} />
        </span>
      )}
      {kind === 'plan' && onOpenPlan && (
        <span className="chat-card-head-action">
          <Button size="xs" onClick={onOpenPlan}>
            Open plan
          </Button>
        </span>
      )}
      {open && (
        <div className="chat-card-body">
          <CallDetail call={call} />
        </div>
      )}
    </div>
  );
}
