import { useEffect, useRef, type Ref } from 'react';
import type { Agent, Zone } from '@agent-board/daemon/protocol';
import { Ban, Check, CheckCheck, Clock, Play, SkipForward, SquareArrowOutUpRight } from 'lucide-react';
import { Button, Kbd, useToast } from '../ui';
import { HarnessMark } from '../board/HarnessMark';
import { pressed } from '../keys/registry';
import { isTyping } from '../keys/typing';
import { dismissal, sinceText, type NeedsYouEffortSection, type NeedsYouRow, type NeedsYouRowKind } from '../../../shared/needs-you';
import { OnCard } from './answer-key';
import { ROW_TAGS, RowBody } from './row-body';
import { startDismissal } from './dismiss-later';
import { dismissProblem } from './dismissed-problems';
import { undoAccept, useAccepting } from './accept-later';
import { dismissTriage, laterTriage, leaveTriage, skipTriage, syncTriage, triageView, updateTriage, type TriageGroup, type TriageRun as Run, type TriageView } from './triage';

/** What a key does inside a triage run. */
export type TriageKeyAction = 'leave' | 'later' | 'skip' | 'dismiss' | 'open' | 'main' | 1 | 2 | 3;

/** A key pressed: the document's event, or a test's stand-in. */
type KeyPressed = Pick<globalThis.KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'target'>;

/**
 * The action for a key pressed inside a run, or none. Esc leaves from anywhere in it; the rest wait while a field has
 * the focus, so a reply can be typed, and Return gives the main answer only when no button has the focus.
 */
export function triageKeyAction(event: KeyPressed): TriageKeyAction | undefined {
  if (pressed('dialog.triageLeave', event)) return 'leave';
  if (isTyping(event)) return undefined;
  if (pressed('dialog.triageAnswer', event)) {
    if (event.key !== 'Enter') return Number(event.key) as 1 | 2 | 3;
    const target = event.target as Element | null;
    return target?.closest?.('button, a, summary') ? undefined : 'main';
  }
  if (pressed('dialog.triageLater', event)) return 'later';
  if (pressed('dialog.triageSkip', event)) return 'skip';
  if (pressed('dialog.dismiss', event)) return 'dismiss';
  if (pressed('dialog.triageOpen', event)) return 'open';
  return undefined;
}

/** Why a card's Dismiss is greyed: its request is real by its nature, and is answered, not cleared. */
const NO_DISMISS: Partial<Record<NeedsYouRowKind, string>> = {
  permission: 'a prompt: Deny it',
  plan: 'a plan: Reject it',
  steps: 'steps: answer them',
  todo: 'your approval: answer it',
  accept: 'changes: Open to close them',
};

/**
 * A question card's Skip, once a press of it counts. Before that (`AnswerGroup`) its card stays: gone from the run, its
 * agent would wait on.
 */
export function readySkip(card: Pick<HTMLElement, 'querySelector'> | null): HTMLButtonElement | undefined {
  const skip = card?.querySelector<HTMLButtonElement>('.inbox-ask-skip') ?? undefined;
  return skip === undefined || skip.disabled || skip.closest('[aria-disabled="true"]') !== null ? undefined : skip;
}

/** How a card's Dismiss clears its request, or why it has none: a question's is its Skip, heard as no answer. */
export function cardDismiss(row: NeedsYouRow): { what: 'flag' | 'problem' | 'ask'; why: string } | { what?: undefined; why: string } {
  const what = dismissal(row);
  if (what !== undefined) return { what, why: what === 'problem' ? 'stays failed, unlisted' : 'not a real request' };
  if (row.kind === 'asks' && row.agent.ask !== null) return { what: 'ask', why: 'skips its question' };
  return { why: NO_DISMISS[row.kind] ?? 'nothing to clear' };
}

interface TriageRunProps {
  run: Run;
  /** The list as it is now, without the rows whose dismissal waits. */
  sections: readonly NeedsYouEffortSection[];
  agents: readonly Agent[];
  zones: readonly Zone[];
  now: number;
  onOpen(agent: Agent): void;
}

/**
 * A triage run, drawn in the panel in place of the list: its head with the progress, then the current card and its
 * foot, or All clear. It follows the list live: an answered card drops out, a new request joins the end of its
 * section, and an Undo brings a dismissed or accepted card back. Its keys work from anywhere in the panel, and from a
 * popover that lost the focus (to a toast's button, say); Esc leaves it, its place kept for Resume.
 */
export function TriageRun({ run, sections, agents, zones, now, onOpen }: TriageRunProps) {
  const toast = useToast();
  const accepting = useAccepting();
  const root = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLElement>(null);
  const view = triageView(run, sections);
  const current = view.current;
  // A request new to the list joins the run. The same run when nothing changed.
  useEffect(() => updateTriage((each) => syncTriage(each, sections)));
  // The card answered has gone with its buttons: the run keeps the keyboard.
  useEffect(() => {
    const element = root.current;
    if (element !== null && !element.contains(document.activeElement)) element.focus({ preventScroll: true });
  }, [current?.key]);
  // An accept from a card moves the run on at once, so its Undo goes on a toast for as long as the merge waits. Only
  // the card's own: the card shown before this accept began.
  const accepted = useRef(accepting);
  const shown = useRef(current?.key);
  useEffect(() => {
    for (const sessionId of accepting) {
      const agent = agents.find((each) => each.sessionId === sessionId);
      if (accepted.current.has(sessionId) || agent === undefined || shown.current?.startsWith(`${sessionId}:accept:`) !== true) continue;
      toast.show({
        id: `triage-accept-${sessionId}`,
        message: `Accepting ${agent.name}'s changes. Nothing is merged until this goes.`,
        action: { label: 'Undo', onClick: () => undoAccept(sessionId) },
        lingerMs: window.agentBoard.windows.acceptAfterMs,
      });
    }
    accepted.current = accepting;
  }, [accepting, agents, toast]);
  useEffect(() => {
    shown.current = current?.key;
  }, [current?.key]);

  const leave = () => leaveTriage(sections);
  const answer = (n: 1 | 2 | 3) => {
    const button = card.current?.querySelector<HTMLButtonElement>(`[data-answer="${n}"], button[aria-keyshortcuts="${n}"]`);
    if (button == null || button.disabled) return false;
    button.click();
    return true;
  };
  const dismiss = (row: NeedsYouRow) => {
    const how = cardDismiss(row);
    if (how.what === undefined) return;
    if (how.what === 'ask') {
      const skip = readySkip(card.current);
      if (skip === undefined) return;
      updateTriage((each) => dismissTriage(each, current!.key));
      skip.click();
      return;
    }
    updateTriage((each) => dismissTriage(each, current!.key));
    startDismissal(row.agent, how.what, { dismissFlag: window.agentBoard.agents.dismissFlag, dismissProblem, toast });
  };
  const onKey = (event: globalThis.KeyboardEvent) => {
    const action = triageKeyAction(event);
    if (action === undefined) return;
    if (action === 'leave') {
      event.preventDefault();
      event.stopPropagation();
      leave();
      return;
    }
    if (event.defaultPrevented || current === undefined) return;
    // An answer's key held down never goes on to answer the next card.
    if (event.repeat && (action === 'main' || typeof action === 'number')) return;
    const done =
      action === 'later'
        ? (updateTriage((each) => laterTriage(each, current.key)), true)
        : action === 'skip'
          ? (updateTriage((each) => skipTriage(each, current.key)), true)
          : action === 'dismiss'
            ? (dismiss(current.row), true)
            : action === 'open'
              ? (onOpen(current.row.agent), true)
              : answer(action === 'main' ? 1 : action);
    if (done) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  // The keys are heard on the document, so they work wherever the focus is in the panel, or with none (the button
  // that had it gone). In a popover only: a docked panel leaves a key pressed on the board to the board. Heard as they
  // go down, as the popover keeps its keys from the board on their way up.
  const onKeyRef = useRef(onKey);
  onKeyRef.current = onKey;
  useEffect(() => {
    const element = root.current;
    if (element === null) return;
    const scope = element.closest('[role="dialog"]');
    const listen = (event: globalThis.KeyboardEvent) => {
      const target = event.target as Node | null;
      const inside = target !== null && (element.contains(target) || scope?.contains(target) === true);
      const loose = scope !== null && (target === document.body || target === document.documentElement);
      if (inside || loose) onKeyRef.current(event);
    };
    document.addEventListener('keydown', listen, true);
    return () => document.removeEventListener('keydown', listen, true);
  }, []);
  const row = current?.row;
  return (
    <div ref={root} className="nyt-run" data-testid="triage-run" tabIndex={-1}>
      {row === undefined ? (
        <TriageAllClear view={view} empty={sections.length === 0} onDone={leave} />
      ) : (
        <>
          <TriageHead view={view} onLeave={leave} />
          {view.carry && <TriageCarry carry={view.carry} />}
          <TriageCard
            key={current!.key}
            ref={card}
            row={row}
            section={view.groups.find((group) => group.state === 'now')!.title}
            lead={agents.find((each) => each.sessionId === row.agent.spawnedBy)}
            gated={zones.find((zone) => zone.id === row.agent.zoneId)?.gateCommand != null}
            now={now}
            onOpen={onOpen}
          />
          <TriageFoot
            dismiss={cardDismiss(row)}
            onLater={() => updateTriage((each) => laterTriage(each, current!.key))}
            onSkip={() => updateTriage((each) => skipTriage(each, current!.key))}
            onDismiss={() => dismiss(row)}
          />
        </>
      )}
    </div>
  );
}

/** The run's head: Triage, which card of how many, Leave, and the progress bar grouped by section. */
function TriageHead({ view, onLeave }: { view: TriageView; onLeave(): void }) {
  return (
    <header className="nyt-head">
      <div className="nyt-head-line">
        <h2>Triage</h2>
        <span className="nyt-count" data-testid="triage-count">
          {view.at} of {view.of}
        </span>
        <Button size="xs" variant="ghost" className="nyt-leave" aria-keyshortcuts="Escape" onClick={onLeave}>
          Leave <Kbd aria-hidden>esc</Kbd>
        </Button>
      </div>
      <TriageProgress groups={view.groups} />
    </header>
  );
}

/** One segment an item, grouped by section, each group as wide as it has items, labelled under it. */
function TriageProgress({ groups }: { groups: readonly TriageGroup[] }) {
  return (
    <div className="nyt-progress" data-testid="triage-progress">
      {groups.map((group) => (
        <div key={group.id} className="nyt-progress-group" data-state={group.state} style={{ flexGrow: group.items.length }}>
          <div className="nyt-progress-bar">
            {group.items.map((item) => (
              <span key={item.key} className="nyt-step" data-step={item.step} />
            ))}
          </div>
          <span className="nyt-progress-label">{group.title}</span>
        </div>
      ))}
    </div>
  );
}

/** The line as the run carries on from a finished section into the next. */
function TriageCarry({ carry }: { carry: NonNullable<TriageView['carry']> }) {
  const said = [carry.answered > 0 && `${carry.answered} answered`, carry.dismissed > 0 && `${carry.dismissed} dismissed`, carry.skipped > 0 && `${carry.skipped} skipped`].filter(Boolean);
  return (
    <p className="nyt-carry" data-testid="triage-carry" role="status">
      <Check aria-hidden />
      <strong>{carry.from} done</strong>
      <span>
        {said.length > 0 ? `${said.join(', ')} · ` : ''}on to {carry.to}
      </span>
    </p>
  );
}

interface TriageCardProps {
  row: NeedsYouRow;
  /** The section it is in. */
  section: string;
  lead: Agent | undefined;
  gated: boolean;
  now: number;
  onOpen(agent: Agent): void;
  ref?: Ref<HTMLElement>;
}

/** One request as a card: its kind, section and wait, who asks, then the request with its answers on keys 1, 2, 3. */
function TriageCard({ row, section, lead, gated, now, onOpen, ref }: TriageCardProps) {
  const { agent, kind } = row;
  const tag = ROW_TAGS[kind];
  return (
    <article ref={ref} className="nyt-card" data-testid="triage-card" data-session-id={agent.sessionId} data-kind={kind} aria-label={`${agent.name}: ${tag.label}`}>
      <div className="nyt-card-top">
        <span className="inbox-kind" data-kind={kind}>
          {tag.icon}
          {tag.label}
        </span>
        <span className="nyt-card-section">{section}</span>
        <span className="nyt-card-wait">
          <Clock aria-hidden />
          waiting {sinceText(row.since, now).replace(/ ago$/, '')}
        </span>
      </div>
      <div className="nyt-card-who">
        <HarnessMark className="inbox-item-mark" harness={agent.harness} />
        <span className="nyt-card-name" title={agent.name}>
          {agent.name}
        </span>
        {agent.branch !== null && <span className="nyt-card-where">{agent.branch}</span>}
        <Button size="xs" variant="ghost" className="nyt-card-open" icon={<SquareArrowOutUpRight />} aria-label={`Open ${agent.name}`} onClick={() => onOpen(agent)}>
          Open <Kbd aria-hidden>o</Kbd>
        </Button>
      </div>
      <div className="nyt-card-body">
        <OnCard.Provider value={true}>
          <RowBody agent={agent} kind={kind} lead={lead} gated={gated} now={now} onOpen={onOpen} />
        </OnCard.Provider>
      </div>
    </article>
  );
}

/** Under the card: Later, Skip and Dismiss with their keys; Dismiss greyed, and why, where the request is real. */
function TriageFoot({ dismiss, onLater, onSkip, onDismiss }: { dismiss: { what?: string; why: string }; onLater(): void; onSkip(): void; onDismiss(): void }) {
  return (
    <footer className="nyt-foot" data-testid="triage-foot">
      <span className="nyt-pick">
        <Button size="sm" variant="secondary" icon={<Clock />} onClick={onLater}>
          Later <Kbd aria-hidden>L</Kbd>
        </Button>
        <span className="nyt-pick-hint">end of this section</span>
      </span>
      <span className="nyt-pick">
        <Button size="sm" variant="secondary" icon={<SkipForward />} onClick={onSkip}>
          Skip <Kbd aria-hidden>s</Kbd>
        </Button>
        <span className="nyt-pick-hint">stays in Needs you</span>
      </span>
      <span className="nyt-pick nyt-pick-dismiss">
        <Button size="sm" variant="ghost" icon={<Ban />} disabled={dismiss.what === undefined} onClick={onDismiss}>
          Dismiss <Kbd aria-hidden>d</Kbd>
        </Button>
        <span className="nyt-pick-hint">{dismiss.why}</span>
      </span>
    </footer>
  );
}

/** The run's end: what was answered in each section, how many dismissed and skipped, and Done. */
function TriageAllClear({ view, empty, onDone }: { view: TriageView; empty: boolean; onDone(): void }) {
  return (
    <section className="nyt-clear" data-testid="triage-all-clear" aria-label="All clear">
      <CheckCheck className="nyt-clear-mark" aria-hidden />
      <h2>{empty ? 'All clear' : 'Triage done'}</h2>
      <p className="nyt-clear-line">{empty ? 'Nothing waits on you.' : view.skipped > 0 ? `What you skipped stays in Needs you.` : 'What is left came in as you went.'}</p>
      <ul className="nyt-clear-counts">
        {view.answered.map((section) => (
          <li key={section.id}>
            <Check aria-hidden />
            <span>{section.title}</span>
            <span className="nyt-clear-count">{section.count} answered</span>
          </li>
        ))}
        {view.dismissed > 0 && (
          <li>
            <Ban aria-hidden />
            <span>Dismissed</span>
            <span className="nyt-clear-count">{view.dismissed}</span>
          </li>
        )}
        {view.skipped > 0 && (
          <li>
            <SkipForward aria-hidden />
            <span>Skipped</span>
            <span className="nyt-clear-count">{view.skipped}</span>
          </li>
        )}
      </ul>
      <Button size="sm" variant="primary" onClick={onDone}>
        Back to the list <Kbd aria-hidden>esc</Kbd>
      </Button>
    </section>
  );
}

/** Tops the list while a run is left with items still to answer: where it stopped, what is next, and Resume. */
export function TriageResume({ at, of, next, onResume }: { at: number; of: number; next: string | undefined; onResume(): void }) {
  return (
    <p className="nyt-resume" data-testid="triage-resume">
      <Play aria-hidden />
      <strong>Triage paused</strong>
      <span>
        · {at} of {of}
        {next !== undefined && ` · next: ${next}`}
      </span>
      <Button size="xs" variant="primary" className="nyt-resume-go" onClick={onResume}>
        Resume <Kbd aria-hidden>T</Kbd>
      </Button>
    </p>
  );
}
