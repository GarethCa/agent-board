// The parts an agent's tile is made of: its head's buttons, its name's class, the rows that wait on
// the user's click (unsent, undelivered, trust, untyped), and its last message for the hover card.
import { useEffect, useState, type MouseEvent, type ReactNode } from 'react';
import { BellOff, FolderCheck, Power, SendHorizontal, SquareTerminal } from 'lucide-react';
import { permissionPrompt, planPending, questionPrompt, type Agent, type UndeliveredMessage } from '@agent-board/daemon/protocol';
import { stepsWaitLine, toolSummary, WAITS_IN_NEEDS_YOU, waitsOnBoard } from '../../../shared/needs-you';
import { Button, IconButton, usePendingAction, type IconButtonProps, type MenuEntry } from '../ui';
import { cx } from '../ui/cx';
import { AnswerGroup } from '../inbox/AnswerGroup';
import { usePart } from './board-parts';
import { MoreMenu } from './MoreMenu';
import { askTitle, tileDialogOf } from './quick-ask';
import { twoStep, TWO_STEP_MS, type TwoStep, type TwoStepEvent } from './two-step';

/** A muted agent's bell, beside its name (or, on a Classic tile with every part shown, in its footer). */
export function MutedBell() {
  return (
    <span className="hybrid-tile-muted" data-testid="tile-muted" role="img" aria-label="Notifications muted" title="Notifications muted">
      <BellOff aria-hidden />
    </span>
  );
}

/** The Captain's badge on its tile's top edge, in every design: nothing on any other agent's, or with the Captain turned off. */
export function CaptainBadge({ agent }: { agent: Pick<Agent, 'master'> }) {
  const shown = usePart('captain');
  if (!agent.master || !shown) return null;
  return (
    <span className="hybrid-tile-master-badge" data-testid="master-badge">
      CAPTAIN
    </span>
  );
}

/**
 * The agent's last message for the card that shows below its tile, with the time its turn ended in the card's label:
 * none while the tile's body is an ask or a notice, which take its place.
 */
export function lastMessageCard(agent: Agent): { text: string; label: string } | undefined {
  if (askOf(agent) !== undefined || agent.notice !== null || !agent.lastMessage) return undefined;
  const at = agent.finishedAt === null ? undefined : new Date(agent.finishedAt);
  const time = at === undefined || Number.isNaN(at.getTime()) ? '' : ` · ${at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  return { text: agent.lastMessage, label: `Last message${time}` };
}

/**
 * What a tile waiting for you asks, in place of its task: the tool it wants to use, the question it asks through the
 * board with its options, or the plan it waits on. An ask on its steps card isn't repeated: the tile points
 * at it, the question in its tooltip. `where` says a prompt only the board asks waits in Needs you. Its last message is
 * on its hover card instead.
 */
export function askOf(agent: Agent): { where?: string; tool?: string; text: string; title?: string; question?: true } | undefined {
  // A permission comes before questions: it is what Needs you lists the agent for.
  const prompt = permissionPrompt(agent) ?? questionPrompt(agent);
  // Claude's question tool's call shows as its questions with their options, as a question through the board does.
  if (prompt?.questions != null) {
    const text = prompt.questions.map(({ question, options }) => (options.length === 0 ? question : `${question}\n${options.map((option) => option.label).join(' · ')}`)).join('\n');
    const where = tileDialogOf(agent) !== undefined ? 'Answer from its chip, or in its terminal.' : 'Open the agent to answer.';
    return { text, title: `${text}\n\n${where}`, question: true };
  }
  if (prompt !== undefined) {
    const wants = { tool: prompt.toolName, text: toolSummary(prompt) };
    if (!waitsOnBoard(prompt)) return wants;
    const where = `Waits ${WAITS_IN_NEEDS_YOU}`;
    return { where, ...wants, title: `${where}\n${wants.tool} ${wants.text}` };
  }
  if (agent.ask !== null && agent.ask.card !== null) return { text: 'Asking you on a steps card', title: agent.ask.question, question: true };
  if (agent.ask !== null && agent.ask.questions.length > 1) return { text: agent.ask.question, title: askTitle(agent.name, agent.ask), question: true };
  if (agent.ask !== null) return { text: agent.ask.options.length === 0 ? agent.ask.question : `${agent.ask.question}\n${agent.ask.options.join(' · ')}`, question: true };
  if (planPending(agent)) return { text: `Waiting for you to decide on its plan: ${agent.plan.title}` };
  // Loose: a record from an older daemon has no steps wait at all.
  if (agent.stepsWait != null) return { text: stepsWaitLine(agent.stepsWait) };
  return undefined;
}

/** A row in an agent's body for what waits on the user before the agent can go on: a line, then its buttons. */
function WaitRow({ fitted, testId, title, text, children }: { fitted: (element: HTMLElement | null) => void; testId: string; title: string; text: ReactNode; children: ReactNode }) {
  return (
    <span ref={fitted} className="hybrid-tile-body hybrid-tile-unsent" role="note" data-testid={testId} title={title} onDoubleClick={stopPropagation}>
      <span className="hybrid-tile-text">{text}</span>
      {children}
    </span>
  );
}

/** `usePendingAction` for a row of two buttons: which of them is pending, as both are disabled meanwhile. */
function usePendingKey<Key extends string>() {
  const [pending, setPending] = useState<Key>();
  const run = (key: Key, action: () => Promise<void>) => {
    setPending(key);
    void action().finally(() => setPending(undefined));
  };
  return { pending, run };
}

/**
 * What was typed at the agent's prompt and never sent, its Enter lost however often pressed: Send presses it again,
 * and Clear clears its prompt. Nothing more is typed at the agent until one of them is done. The question the agent
 * asked, which the row hides, is in its tooltip.
 */
export function UnsentRow({
  fitted,
  what,
  asked,
  onSend,
  onClear,
}: {
  fitted: (element: HTMLElement | null) => void;
  what: string;
  asked: string | undefined;
  onSend(): Promise<void>;
  onClear(): Promise<void>;
}) {
  const { pending, run } = usePendingKey<'send' | 'clear'>();
  const text = pending === 'send' ? `Sending ${what.charAt(0).toLowerCase()}${what.slice(1)}…` : `${what} not sent: it is typed at its prompt`;
  return (
    <WaitRow fitted={fitted} testId="tile-unsent" title={asked === undefined ? text : `${text}\n\nIt asked: ${asked}`} text={text}>
      <Button size="xs" variant="primary" icon={<SendHorizontal />} className="nodrag" data-testid="send-unsent" disabled={pending !== undefined} onClick={() => run('send', onSend)}>
        Send
      </Button>
      <Button size="xs" className="nodrag" data-testid="clear-unsent" disabled={pending !== undefined} onClick={() => run('clear', onClear)}>
        Clear
      </Button>
    </WaitRow>
  );
}

/**
 * What was sent to the agent before its session was up and never typed: Resend sends it again (an ended agent starts
 * again with it), Clear forgets it.
 */
export function UndeliveredRow({
  fitted,
  items,
  onResend,
  onClear,
}: {
  fitted: (element: HTMLElement | null) => void;
  items: readonly UndeliveredMessage[];
  onResend(): Promise<void>;
  onClear(): Promise<void>;
}) {
  const { pending, run } = usePendingKey<'resend' | 'clear'>();
  const what = items.length === 1 ? `${items[0]!.what} not delivered:` : `${items.length} messages not delivered:`;
  return (
    <WaitRow
      fitted={fitted}
      testId="tile-undelivered"
      title={items.map((item) => `${item.what} (${item.reason}):\n${item.text}`).join('\n\n')}
      text={
        pending === 'resend' ? (
          'Resending…'
        ) : (
          <>
            <strong>{what}</strong> {items.map((item) => item.text).join(' · ')}
          </>
        )
      }
    >
      <Button size="xs" variant="primary" icon={<SendHorizontal />} className="nodrag" data-testid="resend-undelivered" disabled={pending !== undefined} onClick={() => run('resend', onResend)}>
        Resend
      </Button>
      <Button size="xs" className="nodrag" data-testid="clear-undelivered" disabled={pending !== undefined} onClick={() => run('clear', onClear)}>
        Clear
      </Button>
    </WaitRow>
  );
}

/**
 * Claude's trust screen, which its first prompt waits on: Trust folder answers it `Yes, I trust this folder`, only on
 * the user's click; the first prompt is typed once its session is up.
 */
export function TrustRow({ fitted, folder, onTrust }: { fitted: (element: HTMLElement | null) => void; folder: string; onTrust(): Promise<void> }) {
  const { pending, run } = usePendingAction();
  return (
    <WaitRow
      fitted={fitted}
      testId="tile-trust"
      title={`Claude is asking whether to trust this folder before it starts:\n${folder}\n\nTrust folder answers "Yes, I trust this folder"; its first prompt is typed once it is up.`}
      text={
        pending ? (
          'Trusting its folder…'
        ) : (
          <>
            <strong>Claude asks to trust this folder:</strong> {folder}
          </>
        )
      }
    >
      {/* It can take the place of the row for what wasn't delivered. */}
      <AnswerGroup label="Trust folder">
        <Button
          size="xs"
          variant="primary"
          icon={<FolderCheck />}
          className="nodrag"
          data-testid="trust-folder"
          disabled={pending}
          onClick={() => void run(onTrust)}
        >
          Trust folder
        </Button>
      </AnswerGroup>
    </WaitRow>
  );
}

/**
 * The first prompt its session never said it was up for, so never typed: Send types it at its prompt, once the user
 * has seen its terminal is ready for it (a startup screen of its harness answered).
 */
export function UntypedRow({ fitted, prompt, onSend }: { fitted: (element: HTMLElement | null) => void; prompt: string; onSend(): Promise<void> }) {
  const { pending, run } = usePendingAction();
  return (
    <WaitRow
      fitted={fitted}
      testId="tile-untyped"
      title={`Its first prompt is not typed yet: its session never said it was up. Answer its terminal first, then Send.\n\n${prompt}`}
      text={
        pending ? (
          'Sending its first prompt…'
        ) : (
          // What to do before Send (beside it), short enough to fit the one line a crowded tile leaves the row: Send on a
          // startup screen (trust this folder?) answers it.
          <>
            <strong>Answer its terminal first:</strong> {prompt}
          </>
        )
      }
    >
      <Button
        size="xs"
        variant="primary"
        icon={<SendHorizontal />}
        className="nodrag"
        data-testid="send-untyped"
        disabled={pending}
        onClick={() => void run(onSend)}
      >
        Send
      </Button>
    </WaitRow>
  );
}

/** Why a session whose hooks never came leaves the board blind to it, and what to try: the warning row's tooltip. */
const HOOKS_SILENT_TITLE =
  "Its session sent no hooks in its first minute, nor since, so the board can't follow its turns: its state, needs-you and hand-offs don't update.\n\nHooks may be turned off in its settings (disableAllHooks), not installed, or unable to reach the board. Open shows its terminal; Stop and restart, pressed twice, ends it and starts it again, carrying on its conversation (the board can't tell whether it is mid-turn). This stays through restarts and clears on its first hook.";

/**
 * A live agent whose session sent no hook in its first minute, nor since: the board can't follow its turns. Open shows
 * its terminal; Stop and restart, offered only when its restart carries it on in place (`canRestartLive`), asks first, then
 * ends it and starts it again. The row goes on its first hook.
 */
export function HooksSilentRow({ fitted, onOpen, onRestart }: { fitted: (element: HTMLElement | null) => void; onOpen(): void; onRestart?: () => void }) {
  return (
    <WaitRow
      fitted={fitted}
      testId="tile-hooks-silent"
      title={HOOKS_SILENT_TITLE}
      text={
        <>
          <strong>No hooks from this session:</strong> the board can&apos;t follow its turns
        </>
      }
    >
      <Button size="xs" icon={<SquareTerminal />} className="nodrag" data-testid="hooks-silent-open" onClick={onOpen}>
        Open
      </Button>
      {onRestart !== undefined && <StopAndRestart onRestart={onRestart} />}
    </WaitRow>
  );
}

/** Stop and restart, in two steps: a first press asks "Restart?", and only a second, separate one stops the agent. */
function StopAndRestart({ onRestart }: { onRestart(): void }) {
  const [step, setStep] = useState<TwoStep>('idle');
  const send = (event: TwoStepEvent) => {
    const next = twoStep(step, event);
    setStep(next.step);
    if (next.act) onRestart();
  };
  const armed = step !== 'idle';
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setStep((now) => twoStep(now, { kind: 'timeout' }).step), TWO_STEP_MS);
    return () => clearTimeout(timer);
  }, [armed]);
  return (
    <Button
      size="xs"
      variant={armed ? 'danger' : undefined}
      icon={<Power />}
      className="nodrag"
      data-testid="hooks-silent-restart"
      data-armed={armed || undefined}
      title={armed ? 'Press again to stop it and start it again' : undefined}
      onClick={() => send({ kind: 'press', now: Date.now() })}
      onPointerLeave={() => armed && send({ kind: 'leave' })}
      onBlur={() => armed && send({ kind: 'leave' })}
    >
      {armed ? 'Restart?' : 'Stop and restart'}
    </Button>
  );
}

/** A name this long fills both of its lines, so the rename pencil laid over its end would hide letters: it leaves room. */
const LONG_NAME = 24;
export const nameClass = (name: string) => (name.length > LONG_NAME ? 'hybrid-tile-name hybrid-tile-name-long' : 'hybrid-tile-name');

/** Keeps a double-click on a tile's control from also opening its session. */
export const stopPropagation = (event: MouseEvent) => event.stopPropagation();

/** An icon button in a tile's head: small, and kept from dragging the tile or opening its session. */
export function TileButton(props: Omit<IconButtonProps, 'size'>) {
  return <IconButton size="xs" {...props} className={cx('nodrag', props.className)} onDoubleClick={stopPropagation} />;
}

/** A tile's More button and its menu of the rarer actions; `onOpen` is called as the menu opens. */
export function TileMenu({ entries, onOpen }: { entries: MenuEntry[]; onOpen?(): void }) {
  return (
    <MoreMenu entries={entries} onOpen={onOpen} size="xs" className="nodrag" onDoubleClick={stopPropagation} aria-label="More" title="More actions" />
  );
}

/** Which design's head a tile draws: Classic's, or a glance design's name row. */
export type TileHeadLook = 'classic' | 'porthole' | 'shelf';

const HEAD_CLASS: Record<TileHeadLook, string> = {
  classic: 'hybrid-tile-head',
  porthole: 'porthole-name',
  shelf: 'shelf-tile-head',
};

type TileHeadProps = {
  /** Its harness's mark, or a spinner while it starts. */
  mark?: ReactNode;
  /** Its name, renamed in place. */
  name: ReactNode;
  /** The marks after its name: frozen, muted, placed by hand and the like. */
  children?: ReactNode;
  look?: TileHeadLook;
  /**
   * Its buttons: Expand and ⋯, and the like. Classic lays them in the corner over the head's end; a glance
   * design in a tray that takes its room in the row while it shows, so the name ends before it.
   */
  controls?: ReactNode;
};

/** The class of a glance design's tray of buttons, beside the one both share. */
const TRAY_CLASS = { porthole: 'porthole-tools', shelf: 'shelf-tile-tools' } as const;

/** A head's buttons, held as its design holds them. */
function HeadControls({ look, children }: { look: TileHeadLook; children: ReactNode }) {
  if (look === 'classic') {
    return (
      <span className="hybrid-tile-corner">
        <span className="hybrid-tile-actions">{children}</span>
      </span>
    );
  }
  return (
    <span className={`glance-tools ${TRAY_CLASS[look]}`} data-testid="tile-controls">
      {children}
    </span>
  );
}

/**
 * A tile's head row, the same on every tile design: its mark, its name, the marks after it, then its buttons. On a tile
 * whose corner shows on hover the buttons are hidden at rest; Classic changes only their opacity, so nothing
 * moves, and on a glance design the name shortens to give them its room.
 */
export function TileHead({ look = 'classic', mark, name, children, controls }: TileHeadProps) {
  return (
    <div className={HEAD_CLASS[look]}>
      {mark}
      {name}
      {children}
      {controls !== undefined && <HeadControls look={look}>{controls}</HeadControls>}
    </div>
  );
}
