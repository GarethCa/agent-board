// The box a press of a robot on the message box opens, and keeps open: that subagent's output as it goes, with what it
// asks of the user and the answers, or from the "+N" the list of them all. Its robots are `SubagentRow.tsx`.
import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { ChevronLeft, X } from 'lucide-react';
import type { Agent, Subagent, TranscriptChunk } from '@agent-board/daemon/protocol';
import { useNow } from '../inbox/use-now';
import { AnchoredPopover, Button, ErrorText, IconButton } from '../ui';
import { useAction } from '../use-action';
import { ChatPlace, heldStill, onceDrawn } from './chat-place';
import { useChatStyle } from './chat-style';
import { ChatPrompt } from './ChatLive';
import { SubagentTalk, UNREAD } from './ChatStream';
import { Markdown } from './Markdown';
import { askOf, subagentOpen } from './open-subagent';
import { pressedIn } from './pressed-in';
import { DoingLine, iconOf, toneOf } from './subagent-parts';
import { listed, nameOf, robotWords, timeOf, type Standing } from './subagent-row';
import { usePageVisible } from './use-page-visible';
import { useTranscript } from './use-transcript';

/** How long after one has ended its output is still read: its last words can reach its transcript after its end is told. */
const LAST_WORDS_MS = 2_000;

/** Reads one's output, from where the last read stopped. The gallery has its own. */
type ReadOutput = (sessionId: string, subagent: Subagent, since: number, generation?: number) => Promise<TranscriptChunk>;
export const ReadOutputContext = createContext<ReadOutput>((sessionId, { id, toolUseId }, since, generation) =>
  // Its id alone finds it; the daemon keeps what it read under the call's.
  window.agentBoard.agents.subagentTranscript(sessionId, toolUseId ?? id, id, since, generation),
);

/** What the box shows: one's output, from its robot or from the list, or the list itself. */
export interface Opened {
  id?: string;
  fromList: boolean;
}

interface SubagentOpenProps {
  agent: Agent;
  standing: readonly Standing[];
  opened: Opened;
  chatTheme: string | undefined;
  /** It is over a huddle's tile, narrower than it. */
  onTile: boolean;
  onOpen(opened: Opened): void;
  /** Shut by Esc or its ✕: the keyboard goes back to the message. */
  onClose(): void;
  /** Shut by a press somewhere else, where the keyboard may be going. */
  onLeave(): void;
  /** Shows the agent's terminal, for a prompt only it can answer; without it what one asks stays where it is asked. */
  onShowTerminal: (() => void) | undefined;
}

/** Memoised, as the message box is drawn again with every key typed in it. */
export const SubagentOpen = memo(function SubagentOpen({ agent, standing, opened, chatTheme, onTile, onOpen, onClose, onLeave, onShowTerminal }: SubagentOpenProps) {
  const subagent = standing.find((one) => one.latest.id === opened.id)?.latest;
  const anchor = useRef<HTMLSpanElement>(null);
  const pressedOut = useRef(false);
  // The chat covered by another view, its message box is there but not drawn, and neither is the box over it.
  useEffect(() => {
    const at = anchor.current;
    if (!at) return;
    const drawn = new ResizeObserver(() => at.getClientRects().length === 0 && onLeave());
    drawn.observe(at);
    return () => drawn.disconnect();
  }, [onLeave]);
  const label = subagent === undefined ? 'Subagents' : `Output of ${nameOf(subagent)}`;
  return (
    <AnchoredPopover
      anchor={<span ref={anchor} className="subagent-open-anchor" aria-hidden />}
      open
      onOpenChange={(open) => !open && (pressedOut.current ? onLeave() : onClose())}
      side="top"
      sideOffset={8}
      className={onTile ? 'subagent-open subagent-open-tile' : 'subagent-open'}
      aria-label={label}
      onOpenAutoFocus={(event) => event.preventDefault()}
      onCloseAutoFocus={(event) => event.preventDefault()}
      // An input method's own Esc is not for the box.
      onEscapeKeyDown={(event) => event.isComposing && event.preventDefault()}
      onPointerDownOutside={(event) => {
        // A robot opens another, and the message box is for typing with the box open.
        if (pressedIn(event, anchor.current?.closest('.composer') ?? null)) return event.preventDefault();
        pressedOut.current = true;
      }}
    >
      <div className="subagent-open-card" data-surface="window" data-page-theme={chatTheme ?? 'match'} data-testid="subagent-open">
        {subagent === undefined ? (
          <SubagentList standing={standing} onOpen={(id) => onOpen({ id, fromList: true })} onClose={onClose} />
        ) : (
          <SubagentOutput
            key={subagent.id}
            agent={agent}
            subagent={subagent}
            back={opened.fromList ? { count: listed(standing).length, go: () => onOpen({ fromList: true }) } : undefined}
            onClose={onClose}
            onShowTerminal={onShowTerminal}
          />
        )}
      </div>
    </AnchoredPopover>
  );
});

const CloseButton = ({ onClose }: { onClose(): void }) => <IconButton icon={<X />} size="sm" aria-label="Close" onClick={onClose} />;

/** Its time, which ticks by itself. */
const Time = ({ subagent }: { subagent: Subagent }) => <time>{timeOf(subagent, useNow(subagent.endedAt === null))}</time>;

/** Every one of them, those that need the user first. */
export function SubagentList({ standing, onOpen, onClose }: { standing: readonly Standing[]; onOpen(id: string): void; onClose(): void }) {
  const subagents = listed(standing);
  const rows = useRef<HTMLUListElement>(null);
  useEffect(() => rows.current?.querySelector('button')?.focus({ preventScroll: true }), []);
  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const buttons = [...event.currentTarget.querySelectorAll('button')];
    const at = buttons.indexOf(event.target as HTMLButtonElement);
    const to = { ArrowUp: at - 1, ArrowDown: at + 1, Home: 0, End: buttons.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    buttons[Math.max(0, Math.min(buttons.length - 1, to))]?.focus();
  };
  return (
    <>
      <header className="subagent-open-head">
        <b>Subagents</b>
        <CloseButton onClose={onClose} />
      </header>
      <ul ref={rows} className="subagent-open-list" onKeyDown={onKeyDown}>
        {subagents.map((subagent) => (
          <li key={subagent.id}>
            <button type="button" className="subagent-open-row" data-tone={toneOf(subagent)} onClick={() => onOpen(subagent.id)}>
              {iconOf(subagent)}
              <span>
                <b>{nameOf(subagent)}</b>
                <span className="subagent-open-doing">{robotWords(subagent)}</span>
              </span>
              <Time subagent={subagent} />
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

interface OutputProps extends Pick<SubagentOpenProps, 'agent' | 'onClose' | 'onShowTerminal'> {
  subagent: Subagent;
  /** The way back to the list it was opened from. */
  back: { count: number; go(): void } | undefined;
}

/** One's output, over what it asks of the user. */
export function SubagentOutput({ agent, subagent, back, onClose, onShowTerminal }: OutputProps) {
  const { sessionId } = agent;
  const { id } = subagent;
  const answers = onShowTerminal !== undefined;
  // Before it is painted, so what it asks is never both here and in the chat.
  useLayoutEffect(() => (answers ? subagentOpen(sessionId, id) : undefined), [answers, sessionId, id]);
  const prompt = answers ? askOf(agent, id) : undefined;
  const log = useRef<HTMLDivElement>(null);
  // Never to Allow, which a second Return would press.
  useEffect(() => log.current?.focus({ preventScroll: true }), []);
  const asked = prompt?.id;
  useEffect(() => {
    // The button pressed went with what it answered, whether or not it asks something else.
    if (document.activeElement === document.body) log.current?.focus({ preventScroll: true });
  }, [asked]);
  return (
    <>
      <header className="subagent-open-head">
        {back !== undefined && (
          <Button size="xs" variant="ghost" className="subagent-open-back" onClick={back.go}>
            <ChevronLeft aria-hidden />
            All {back.count}
          </Button>
        )}
        <b title={nameOf(subagent)}>{nameOf(subagent)}</b>
        <Time subagent={subagent} />
        <CloseButton onClose={onClose} />
      </header>
      <OutputLog sessionId={sessionId} name={nameOf(subagent)} codex={agent.harness === 'codex'} subagent={subagent} scroller={log} />
      {prompt === undefined || onShowTerminal === undefined ? (
        <footer className="subagent-open-foot">
          <DoingLine subagent={subagent} />
        </footer>
      ) : (
        <div className="subagent-open-ask" data-testid="subagent-ask">
          <ChatPrompt agent={agent} live={{ kind: 'permission', prompt }} onShowTerminal={onShowTerminal} />
        </div>
      )}
    </>
  );
}

/** Whether `over` has been so for a while; at once for one that was over from the start. */
function useSettled(over: boolean): boolean {
  const [settled, setSettled] = useState(over);
  useEffect(() => {
    if (!over) return setSettled(false);
    const timer = setTimeout(() => setSettled(true), LAST_WORDS_MS);
    return () => clearTimeout(timer);
  }, [over]);
  return settled;
}

/** What it has said and done, read while the window can be seen, and until it has ended; it follows its end as a chat does. */
function OutputLog({ sessionId, name, codex, subagent, scroller }: { sessionId: string; name: string; codex: boolean; subagent: Subagent; scroller: RefObject<HTMLDivElement | null> }) {
  const over = subagent.endedAt !== null;
  const settled = useSettled(over);
  const seen = usePageVisible();
  // Codex keeps no conversation of a subagent's own to read.
  const read = useContext(ReadOutputContext);
  const transcript = useTranscript(seen && !codex, (since, generation) => read(sessionId, subagent, since, generation), { follow: !settled });
  const style = useChatStyle();
  const { error, run } = useAction();
  const openLink = useCallback((url: string) => run(() => window.agentBoard.trackers.openLink(url)), [run]);
  const [place] = useState(() => new ChatPlace());
  const words = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (scroller.current) place.gained(scroller.current);
  }, [scroller, place, transcript]);
  // Both what it holds and its own room change its end: a call opened or drawn late, a question under it.
  useEffect(() => {
    const log = scroller.current;
    if (!log || !words.current) return;
    const sizes = new ResizeObserver(() => place.resized(log));
    sizes.observe(log);
    sizes.observe(words.current);
    return () => sizes.disconnect();
  }, [scroller, place]);
  const { result } = subagent;
  const none =
    result !== null && result !== '' ? (
      <Markdown text={result} onOpenLink={openLink} />
    ) : (
      (codex || transcript !== undefined) && <p className="subagent-open-none">{noneYet(codex, transcript?.status === 'unsupported', over)}</p>
    );
  return (
    <div
      ref={scroller}
      className="subagent-open-log"
      role="log"
      aria-label={`Output of ${name}`}
      tabIndex={0}
      data-testid="subagent-output"
      onScroll={(event) => place.scrolled(event.currentTarget)}
      onClickCapture={(event) => {
        const held = event.target instanceof Element ? heldStill(event.target) : undefined;
        if (held) onceDrawn(event.currentTarget, place.pressed(event.currentTarget, held.still, held.opens));
      }}
    >
      <div ref={words}>
        <SubagentTalk transcript={transcript} style={style} sessionId={sessionId} onOpenLink={openLink} atWork={!over} none={none} />
        {error && <ErrorText>{error}</ErrorText>}
      </div>
    </div>
  );
}

/** What stands in for output there is none of. */
function noneYet(codex: boolean, unread: boolean, over: boolean): string {
  if (unread) return UNREAD;
  if (over) return 'It ended without an answer.';
  return codex ? "Codex doesn't show a subagent's steps. Its answer comes here when it's done." : 'Nothing from it yet.';
}
