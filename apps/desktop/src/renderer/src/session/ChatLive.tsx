import { HARNESS_LABELS, type Agent, type PermissionPrompt } from '@agent-board/daemon/protocol';
import { ChevronRight, CircleCheck, ShieldAlert } from 'lucide-react';
import { toolKind } from './chat';
import type { LiveState } from './chat-live';
import { asksToRun, hasActions, hasTime, LineTime, LiveActions, LiveGlyph, liveLine, useOpen, type LiveLine } from './chat-parts';
import { CallDetail } from './ChatStream';
import { AskedInput, NoInput } from '../inbox/AskedInput';
import { permissionSentence } from '../../../shared/permission-sentence';
import { visibleText } from '../../../shared/visible-text';
import { doing } from './run-summary';

const WAITING = 'Waiting for you';

export interface LiveProps {
  agent: Agent;
  live: LiveState;
  onOpenPlan?(): void;
  onShowTerminal(): void;
}

/** What the agent waits on the user for, or a limit or failure they can do something about: the ask, and its answers. */
export function ChatPrompt({ agent, live, onOpenPlan, onShowTerminal }: LiveProps) {
  const asked = liveLine(live);
  const command = asksToRun(live);
  const line = command ? { ...asked, label: wantsToRun(live.prompt, HARNESS_LABELS[agent.harness]) ?? asked.label, Icon: ShieldAlert } : asked;
  const question = live.kind === 'ask' || (live.kind === 'permission' && live.prompt.questions !== null);
  const why = command ? whyOf(live.prompt.toolInput) : undefined;
  return (
    <section className="chat-prompt" tabIndex={-1} aria-label={line.label} data-tone={line.tone} data-live={live.kind} data-question={question || undefined} data-testid="chat-live">
      <p className="chat-prompt-head">
        <LiveGlyph line={line} />
        <b>{line.label}</b>
      </p>
      {command ? <AskedCall prompt={live.prompt} /> : line.detail && <p className="chat-prompt-detail">{line.detail}</p>}
      {why !== undefined && <p className="chat-prompt-detail">{why}</p>}
      <LiveActions agent={agent} live={live} onOpenPlan={onOpenPlan} onShowTerminal={onShowTerminal} roomy />
    </section>
  );
}

/** A prompt the pane under the chat has the answers to: the chat says only that its agent waits. */
export function ChatAsksBelow({ live }: { live: LiveState }) {
  return (
    <p className="chat-doing" data-live={live.kind} data-testid="chat-live">
      <LiveGlyph line={liveLine(live)} />
      <span className="chat-doing-said">
        <AnswerBelow />
      </span>
    </p>
  );
}

/** What a chat says of a prompt the pane under it has the answers to. */
export function AnswerBelow() {
  return (
    <>
      <b>{WAITING}</b> to answer below
    </>
  );
}

/** What a prompt asks to run, whole. Keyed by the prompt, so the next one starts at its top. */
export function AskedCall({ prompt, className }: { prompt: PermissionPrompt; className?: string }) {
  const { detail, rest, change } = permissionSentence(prompt);
  return detail === '' ? <NoInput /> : <AskedInput key={prompt.id} text={detail} rest={rest} change={change} className={className} />;
}

/** A shell command's prompt in words, "Claude wants to run a command"; none for another tool, or a call with no command to show. */
function wantsToRun({ toolName, toolInput, subagent }: PermissionPrompt, harness: string): string | undefined {
  if (toolKind(toolName) !== 'shell' || typeof toolInput !== 'object' || toolInput === null || !('command' in toolInput)) return undefined;
  return `${subagent ? `Its ${subagent.type} subagent` : harness} wants to run a command`;
}

/** What the agent says a command is for, where it says so beside the command: Claude's `description`. */
function whyOf(input: unknown): string | undefined {
  if (typeof input !== 'object' || input === null || !('command' in input) || !('description' in input)) return undefined;
  return typeof input.description === 'string' && input.description.trim() !== '' ? visibleText(input.description) : undefined;
}

/**
 * The live state as a card at the end of the stream, in the Cards look, with its answers; a running call is its own card
 * already. A prompt's card is the chat's prompt, which the bar over the message box looks for (`prompt-seen.ts`).
 */
export function LiveCard({ agent, live, onOpenPlan, onShowTerminal }: LiveProps) {
  const line = liveLine(live);
  if (live.kind === 'tool' || live.kind === 'interrupted') return null;
  const thinking = live.kind === 'thinking';
  const prompt = isPrompt(live);
  return (
    <div className="chat-cards">
      <div
        className={thinking ? 'chat-card chat-card-thinking' : prompt ? 'chat-card chat-card-prompt' : 'chat-card'}
        tabIndex={prompt ? -1 : undefined}
        data-tone={line.tone}
        data-live={live.kind}
        data-testid="chat-live"
      >
        <div className="chat-card-head">
          <LiveGlyph line={line} />
          <b>{line.label}</b>
          <span className="chat-tool-detail">{line.detail ?? ''}</span>
          {hasTime(line) && (
            <span className="chat-tool-outcome" data-tone={thinking ? 'pending' : 'muted'} data-testid="chat-time">
              <LineTime line={line} />
            </span>
          )}
        </div>
        {prompt && (
          <div className="chat-card-body">
            {live.kind === 'permission' &&
              (asksToRun(live) ? <AskedCall prompt={live.prompt} className="chat-tool-io" /> : line.detail && <pre className="chat-tool-io">{line.detail}</pre>)}
            <LiveActions agent={agent} live={live} onOpenPlan={onOpenPlan} onShowTerminal={onShowTerminal} />
          </div>
        )}
      </div>
    </div>
  );
}

/** Whether a live state is a box to answer (`ChatPrompt`), or a line saying what the agent is doing (`ChatDoing`). */
export const isPrompt = hasActions;

/**
 * What the agent is doing, as one line: a call running, thinking, compacting, or its turn done. A running call opens to
 * what went in, or a subagent's conversation as it goes; it joins the stream once it ends.
 */
export function ChatDoing({ live }: { live: LiveState }) {
  const line = liveLine(live);
  if (live.kind === 'tool') return <CallDoing call={live.call} line={line} />;
  // An interruption is in the stream already, as the transcript has it.
  if (live.kind === 'interrupted') return null;
  return (
    <p className="chat-doing" data-live={live.kind} data-testid="chat-live">
      {line.going ? <span className="chat-pulse" data-tone={line.tone} aria-hidden /> : <CircleCheck aria-hidden />}
      <span className="chat-doing-said">
        <b>{line.label}</b> {line.detail}
      </span>
      <Took line={line} />
    </p>
  );
}

function CallDoing({ call, line }: { call: Extract<LiveState, { kind: 'tool' }>['call']; line: LiveLine }) {
  const [open, setOpen] = useOpen(call.id, false);
  const { verb, target } = doing(call);
  return (
    <div data-live="tool" data-testid="chat-live" data-at={call.at}>
      <button type="button" className="chat-doing" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="chat-pulse" data-tone={line.tone} aria-hidden />
        <span className="chat-doing-said">
          <b>Working</b> {verb} <code>{target}</code>
        </span>
        <Took line={line} />
        <ChevronRight aria-hidden />
      </button>
      {open && (
        <div className="chat-call-body">
          <CallDetail call={call} />
        </div>
      )}
    </div>
  );
}

/** How long it has been, or took. Not read out: it would be, ten times a second. */
function Took({ line }: { line: LiveLine }) {
  return (
    hasTime(line) && (
      <span className="chat-doing-time" data-testid="chat-time" aria-hidden>
        <LineTime line={line} />
      </span>
    )
  );
}

/** A live state in words, as its line has them. */
function stateWords(live: LiveState, line: LiveLine): string {
  if (isPrompt(live)) return line.tone === 'wait' ? WAITING : line.label;
  if (live.kind !== 'tool') return [line.label, line.detail].filter(Boolean).join(' ');
  const { verb, target } = doing(live.call);
  return `Working: ${verb} ${target}`;
}

/**
 * The line held over the message box, in a look that keeps it there: what the agent is doing, or that it waits on the
 * user, which only a screen reader is told while the prompt itself is in sight (`asksHere`).
 */
export function ChatStateLine({ live, asksHere = false }: { live: LiveState; asksHere?: boolean }) {
  const line = liveLine(live);
  const quiet = asksHere && isPrompt(live);
  return (
    <div className="chat-state-line" data-quiet={quiet || undefined} data-testid="chat-state-line">
      {/* Read out as it changes: the words alone, as the line beside them can open to a whole conversation. */}
      <span className="visually-hidden" role="status">
        {stateWords(live, line)}
      </span>
      {quiet ? null : isPrompt(live) ? (
        <p className="chat-doing">
          <LiveGlyph line={line} />
          <span className="chat-doing-said">
            <b>{line.tone === 'wait' ? WAITING : line.label}</b>
          </span>
        </p>
      ) : live.kind === 'interrupted' ? (
        <p className="chat-doing">
          <LiveGlyph line={line} />
          <span className="chat-doing-said">
            <b>{line.label}</b> {line.detail}
          </span>
        </p>
      ) : (
        <ChatDoing live={live} />
      )}
    </div>
  );
}
