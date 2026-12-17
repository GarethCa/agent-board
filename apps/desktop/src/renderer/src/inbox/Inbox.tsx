import type { KeyboardEvent, ReactNode } from 'react';
import type { Agent, Board, Zone } from '@agent-board/daemon/protocol';
import { Ban, BookOpen, CheckCheck, MousePointerClick, Play, SquareArrowOutUpRight, Terminal } from 'lucide-react';
import { Button, EmptyState, Kbd, useToast } from '../ui';
import { HarnessMark } from '../board/HarnessMark';
import { dismissal, heldPrompts, needsYouEffortSections, rowTicks, secondsLeft, sinceText, waitsOnBoard, type NeedsYouEffort, type NeedsYouEffortSection, type NeedsYouRowKind } from '../../../shared/needs-you';
import { useNeedsYouShows } from '../needs-you-setting';
import { useNow, useNowForSince } from './use-now';
import { useSimplified } from '../design';
import { GroupedInbox } from './GroupedInbox';
import { AlertLine, OpenAlertLink, openAlerted } from './alert-parts';
import { DraftsList, useDraftsToReview } from './DraftsList';
import { inboxTitle, OtherBoardsGroup } from './OtherBoards';
import type { BoardNeeds } from '../../../shared/needs-you-boards';
import { startDismissal, useDismissing } from './dismiss-later';
import { ROW_TAGS, RowBody } from './row-body';
import { startOrResumeTriage, triageView, useTriage } from './triage';
import { TriageResume, TriageRun } from './TriageRun';
import { pressed } from '../keys/registry';
import { isTyping } from '../keys/typing';
import { dismissProblem, useDismissedProblems } from './dismissed-problems';

interface InboxProps {
  agents: readonly Agent[];
  /** The board's zones, which the Simplified design groups the list by. */
  zones?: readonly Zone[];
  /** Opens the agent's session window. */
  onOpen(agent: Agent): void;
  /** Opens the settings, where what it lists is picked. */
  onSettings?(): void;
  /** Whether it names itself; the docked pane's own header does that instead. */
  heading?: boolean;
  /** A row opened something in another place (a draft on its board), for a popover to close. */
  onLeave?(): void;
  /** The board shown's name, which the heading carries when there are other boards. */
  boardName?: string;
  /** The other boards anyone waits on, for the folded Other boards group last (`OtherBoardsGroup`). */
  elsewhere?: readonly BoardNeeds[];
  /** How many wait on the other boards that aren't muted (`elsewhereCount`): Other boards' count. */
  elsewhereCount?: number;
  /** Shows another board, from its line in Other boards. */
  onOpenBoard?(board: Board): void;
}

/**
 * The needs-you inbox: what agents asked of the user (a permission prompt, a question, a plan, or a flag with its
 * reason), changes ready to accept, failed or stuck agents and, if the settings say so, every agent whose turn ended,
 * each row tagged with its kind and answerable without opening its shell. Its rows are in sections by what each takes
 * (`needsYouEffortSections`): one click, read then decide, and a command to run outside the app, each oldest first.
 * ↑ and ↓ move between rows across sections, Return opens the row's agent, 1–9 pick a question's answer, and D
 * dismisses a request that isn't real (a question's being its Skip), held a moment for Undo. It follows the agents live, so an item goes as soon as the agent moves on,
 * however it was answered. An item whose session was opened since it began asking is read: it stays while the agent
 * waits, but no longer counts. A flag goes once its session is opened. Below it, apart, a Done list holds what agents
 * alerted the user is done: no request, so it counts toward no badge, and it goes once the agent's session is opened.
 * Below that, the crews agents drafted for the user, each opened on its board. It lists the board shown's agents: given
 * the other boards anyone waits on, a folded Other boards group comes last, a line for each.
 * The Simplified design groups it by zone instead (`GroupedInbox`), with the same items.
 */
export function Inbox({ zones = [], ...props }: InboxProps) {
  return useSimplified() ? <GroupedInbox zones={zones} {...props} /> : <ClassicInbox zones={zones} {...props} />;
}

/** Each section's icon: a click, something to read, a terminal. */
const EFFORT_ICONS: Record<NeedsYouEffort, ReactNode> = {
  one: <MousePointerClick aria-hidden className="inbox-effort-icon" />,
  read: <BookOpen aria-hidden className="inbox-effort-icon" />,
  out: <Terminal aria-hidden className="inbox-effort-icon" />,
};

/** How long a section's oldest request waits before its head says so in the waiting colour. */
const LONG_WAIT_MS = 30 * 60_000;

/** What a section's head says of its oldest row's wait, and whether that wait is long enough to stand out. */
export function sectionWait(oldest: string, now: number): { text: string; long: boolean } {
  return { text: `oldest ${sinceText(oldest, now)}`, long: now - Date.parse(oldest) >= LONG_WAIT_MS };
}

/**
 * A section's head: its icon, name, count and how long its oldest row has waited. Its own minute clock keeps that wait
 * moving, as rows that count nothing down (a failure, a pull request) never re-render the list.
 */
function SectionHead({ section, oldest }: { section: NeedsYouEffortSection; oldest: string }) {
  const wait = sectionWait(oldest, useNowForSince(oldest));
  return (
    <h3 className="inbox-group-head">
      {EFFORT_ICONS[section.id]}
      <span className="inbox-group-name">{section.title}</span>
      <span className="inbox-group-count" aria-label={`${section.rows.length} waiting`}>
        {section.rows.length}
      </span>
      <span className="inbox-effort-wait" data-testid="inbox-effort-wait" data-long={wait.long}>
        {wait.text}
      </span>
    </h3>
  );
}

function ClassicInbox({ agents, zones = [], onOpen, onSettings, onLeave, heading = true, boardName, elsewhere = [], elsewhereCount = 0, onOpenBoard }: InboxProps) {
  const shows = useNeedsYouShows();
  const drafts = useDraftsToReview();
  const [dismissed] = useDismissedProblems();
  const dismissing = useDismissing();
  // A row whose dismissal waits for Undo is hidden meanwhile; Undo brings it back.
  const sections = needsYouEffortSections(
    agents.filter((agent) => !dismissing.has(agent.sessionId)),
    shows,
    dismissed,
  );
  const count = sections.reduce((sum, section) => sum + section.rows.length, 0);
  const now = useNow(sections.some(({ rows }) => rows.some(({ agent }) => rowTicks(agent))));
  const triage = useTriage();
  const left = triage === undefined || triage.active ? undefined : triageView(triage.run, sections);
  const startTriage = () => startOrResumeTriage(sections);
  const onKey = (event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || isTyping(event) || !pressed('dialog.triage', event) || (count === 0 && triage === undefined)) return;
    event.preventDefault();
    startTriage();
  };
  if (triage?.active)
    return (
      <section className="inbox" data-testid="needs-you-inbox" aria-label="Needs you">
        <TriageRun run={triage.run} sections={sections} agents={agents} zones={zones} now={now} onOpen={onOpen} />
      </section>
    );
  return (
    <section className="inbox" data-testid="needs-you-inbox" aria-label="Needs you" onKeyDown={onKey}>
      {(heading || count > 0) && (
        <header className="inbox-head">
          {heading && <h2>{inboxTitle(boardName)}</h2>}
          {count > 1 && <span className="inbox-order">oldest first</span>}
          {count > 0 && (left === undefined || left.left === 0) && (
            <Button size="xs" variant="secondary" className="inbox-triage" data-testid="inbox-triage" icon={<Play />} title="Answer them one card at a time" onClick={startTriage}>
              Triage <Kbd aria-hidden>T</Kbd>
            </Button>
          )}
        </header>
      )}
      {left !== undefined && left.left > 0 && <TriageResume at={left.at} of={left.of} next={left.current?.row.agent.name} onResume={startTriage} />}
      {count === 0 ? (
        // Drafts waiting are something to look at, so it never says nothing is.
        drafts.length === 0 && (
          <EmptyState framed={false} title={elsewhere.length > 0 ? 'Nothing needs you on this board.' : 'Nothing needs you.'}>
            {shows === 'explicit'
              ? 'Questions, permission prompts and agents that flag you show here.'
              : 'Agents waiting for an answer or a permission show here.'}
          </EmptyState>
        )
      ) : (
        sections.map((section) => {
          const oldest = section.rows[0]!.since;
          return (
            <section key={section.id} className="inbox-group inbox-effort" data-testid="inbox-group" data-section={section.id} aria-label={section.title}>
              <SectionHead section={section} oldest={oldest} />
              <ul className="inbox-items">
                {section.rows.map(({ agent, kind }) => (
                  <InboxItem
                    key={agent.sessionId}
                    agent={agent}
                    kind={kind}
                    lead={agents.find((each) => each.sessionId === agent.spawnedBy)}
                    gated={zones.find((zone) => zone.id === agent.zoneId)?.gateCommand != null}
                    now={now}
                    onOpen={onOpen}
                  />
                ))}
              </ul>
            </section>
          );
        })
      )}
      <DoneList agents={agents} onOpen={onOpen} />
      <DraftsList drafts={drafts} {...(onLeave === undefined ? {} : { onOpened: onLeave })} />
      {onOpenBoard && <OtherBoardsGroup elsewhere={elsewhere} count={elsewhereCount} onOpenBoard={onOpenBoard} />}
      <footer className="inbox-foot" data-testid="inbox-foot">
        <span>{shows === 'explicit' ? 'Explicit requests only' : 'Explicit requests and finished turns'}</span>
        {onSettings && (
          <>
            <span aria-hidden>·</span>
            <button type="button" className="inbox-foot-settings" onClick={onSettings}>
              Settings
            </button>
          </>
        )}
      </footer>
    </section>
  );
}

/** What agents alerted the user is done, oldest first: each agent's latest line, its link, and Open. */
function DoneList({ agents, onOpen }: { agents: readonly Agent[]; onOpen(agent: Agent): void }) {
  const alerted = agents.filter((agent) => agent.alert !== undefined).sort((a, b) => a.alert!.at.localeCompare(b.alert!.at));
  if (alerted.length === 0) return null;
  return (
    <section className="inbox-group" data-testid="inbox-group" data-section="done" aria-label="Done">
      <h3 className="inbox-group-head">
        <span className="inbox-group-name">Done</span>
        <span className="inbox-group-count" aria-label={`${alerted.length} done`}>
          {alerted.length}
        </span>
      </h3>
      <ul className="inbox-items">
        {alerted.map((agent) => {
          const alert = agent.alert!;
          return (
            <li key={agent.sessionId} className="inbox-item" data-testid="inbox-item" data-session-id={agent.sessionId} data-state={agent.state} data-kind="done">
              <div className="inbox-item-head">
                <HarnessMark className="inbox-item-mark" harness={agent.harness} />
                <span className="inbox-item-name" title={agent.name}>{agent.name}</span>
                <span className="inbox-kind" data-testid="inbox-kind" data-kind="done">
                  <CheckCheck aria-hidden />
                  Done
                </span>
                <Button size="sm" variant="ghost" className="inbox-item-open" icon={<SquareArrowOutUpRight />} aria-label={`Open ${agent.name}`} onClick={() => openAlerted(agent.sessionId, () => onOpen(agent))}>
                  Open
                </Button>
              </div>
              <AlertLine alert={alert} className="inbox-item-note" />
              {alert.link !== null && (
                <div className="inbox-item-actions">
                  <OpenAlertLink link={alert.link} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function InboxItem({ agent, kind, lead, gated, now, onOpen }: { agent: Agent; kind: NeedsYouRowKind; lead: Agent | undefined; gated: boolean; now: number; onOpen(agent: Agent): void }) {
  const tag = ROW_TAGS[kind];
  // A flag stands until its session is opened, so a row with one is never read while it is listed.
  const flag = agent.flag?.to === 'user' ? agent.flag : null;
  const read = flag === null && agent.seen && kind !== 'accept' && kind !== 'problem';
  const open = () => onOpen(agent);
  const dismiss = useRowDismiss(agent, kind);
  return (
    <li
      className="inbox-item"
      data-testid="inbox-item"
      data-session-id={agent.sessionId}
      data-state={agent.state}
      data-kind={kind}
      data-read={read}
      tabIndex={0}
      onKeyDown={(event) => rowKeys(event, open, dismiss)}
    >
      <div className="inbox-item-head">
        <HarnessMark className="inbox-item-mark" harness={agent.harness} />
        <span className="inbox-item-name" title={agent.name}>{agent.name}</span>
        <span className="inbox-kind" data-testid="inbox-kind" data-kind={kind}>
          {tag.icon}
          {tag.label}
        </span>
        {dismiss !== undefined && (
          <Button size="xs" variant="ghost" className="inbox-item-dismiss" icon={<Ban />} aria-keyshortcuts="d" tooltip={<>Dismiss: not a real request <Kbd>D</Kbd></>} aria-label={`Dismiss ${agent.name}'s request`} onClick={dismiss}>
            <span className="inbox-item-dismiss-label">Dismiss</span>
          </Button>
        )}
        <Button size="sm" variant="ghost" className="inbox-item-open" icon={<SquareArrowOutUpRight />} aria-label={`Open ${agent.name}`} onClick={open}>
          Open
        </Button>
      </div>
      <RowBody agent={agent} kind={kind} lead={lead} gated={gated} now={now} onOpen={onOpen} />
    </li>
  );
}

/**
 * Keys on a focused row: ↑ and ↓ move to the row before or after it, across sections; Return opens its agent; 1–9
 * press the answer with that number; D dismisses it, or skips a question.
 */
function rowKeys(event: KeyboardEvent<HTMLLIElement>, open: () => void, dismiss: (() => void) | undefined) {
  if (event.target !== event.currentTarget) return;
  const action = rowKeyAction(event, dismiss !== undefined);
  if (action === undefined) return;
  const row = event.currentTarget;
  const press = (selector: string) => {
    const button = row.querySelector<HTMLButtonElement>(selector);
    if (button === null || button.disabled) return;
    event.preventDefault();
    button.click();
  };
  if (action === 'open') {
    event.preventDefault();
    open();
  } else if (action === 'dismiss') {
    event.preventDefault();
    dismiss?.();
  } else if (action === 'skip') press('.inbox-ask-skip');
  else if (typeof action === 'number') press(`button[aria-keyshortcuts="${action}"]`);
  else {
    const rows = [...(row.closest('.inbox')?.querySelectorAll<HTMLElement>('.inbox-effort [data-testid="inbox-item"]') ?? [])];
    const next = rowAfter(rows, row, action);
    if (next === undefined) return;
    event.preventDefault();
    next.focus();
  }
}

/** What a key does on a focused Needs-you row: open it, dismiss it (Skip on a question), answer 1–9, or move up or down. */
export type RowKeyAction = 'open' | 'dismiss' | 'skip' | 'next' | 'previous' | number;

/** The action for a key pressed on a focused row (`dismisses`: the row has Dismiss), or none. */
export function rowKeyAction(key: { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean }, dismisses: boolean): RowKeyAction | undefined {
  if (key.metaKey || key.ctrlKey || key.altKey) return undefined;
  if (key.key === 'Enter') return 'open';
  if (/^[1-9]$/.test(key.key)) return Number(key.key);
  if (key.key === 'd' || key.key === 'D') return dismisses ? 'dismiss' : 'skip';
  if (key.key === 'ArrowDown') return 'next';
  if (key.key === 'ArrowUp') return 'previous';
  return undefined;
}

/** The row ↑ or ↓ moves to from `row`, across every section in list order; none past either end. */
export function rowAfter<Row>(rows: readonly Row[], row: Row, way: 'next' | 'previous'): Row | undefined {
  const at = rows.indexOf(row);
  return at === -1 ? undefined : rows[at + (way === 'next' ? 1 : -1)];
}

/**
 * Dismiss for a row whose request isn't real (`dismissal`): it hides the row and holds the call `DISMISS_AFTER_MS`
 * with Undo on a toast (`startDismissal`). Undefined for a row that has no Dismiss.
 */
function useRowDismiss(agent: Agent, kind: NeedsYouRowKind): (() => void) | undefined {
  const toast = useToast();
  const what = dismissal({ agent, kind });
  if (what === undefined) return undefined;
  return () => startDismissal(agent, what, { dismissFlag: window.agentBoard.agents.dismissFlag, dismissProblem, toast });
}

/**
 * Says why an agent's terminal shows no permission prompt yet: the daemon is holding its request for the inbox.
 * Nothing while none is held, or only ones its terminal asks at the same time, or never asks by itself (`waitsOnBoard`),
 * which the banner over the terminal says.
 */
export function HeldPromptsNotice({ agent }: { agent: Agent }) {
  const held = heldPrompts(agent).filter((prompt) => !prompt.asksInTerminal && !waitsOnBoard(prompt));
  const now = useNow(held.length > 0);
  if (held.length === 0) return null;
  const seconds = Math.max(...held.map((prompt) => secondsLeft(prompt, now)));
  const tools = [...new Set(held.map((prompt) => prompt.toolName))].join(', ');
  return (
    <p className="held-notice" data-testid="held-prompts-notice">
      {tools} is held for an answer in the Needs you inbox. Answer it there, or here once this terminal asks (within{' '}
      {seconds} s).
    </p>
  );
}
