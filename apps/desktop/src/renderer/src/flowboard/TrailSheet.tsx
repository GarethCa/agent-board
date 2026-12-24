// The trail of one item, beside the board: each step it took with its answer, why, when and what it cost, its way lit
// on the board and the rest dimmed. From here its huddle opens, it runs through a draft without anything done, and the
// trail is copied.
import { ChevronDown, Copy, Gauge, Inbox, Play, Route, Signpost, Sparkles, Split, SquareFunction, TriangleAlert, User, X, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { IntakeFlow } from '@agent-board/daemon/protocol';
import { Button, IconButton, Menu, useToast } from '../ui';
import { usePendingAction } from '../ui/use-pending-action';
import { inOverlay } from '../keys';
import { isTyping } from '../keys/typing';
import { ipcErrorMessage } from '../../../shared/errors';
import type { FlowLane } from './flow-board-layout';
import { closesTrail, replayChoices, replayOn, trailKeys, trailRows, trailRule, trailSteps, trailText, type TrailRow } from './flow-board-trail';
import { useMoved, useRead, type SheetReads } from './sheets/sheet-parts';

const ICONS: Record<TrailRow['kind'], LucideIcon> = { source: Inbox, rule: Split, function: SquareFunction, router: Signpost, quickAgent: Sparkles, limit: Gauge, outcome: Play, user: User };

interface ShownProps {
  flowId: string;
  lanes: readonly FlowLane[];
  /** The board's flows an agent drafted and the user hasn't kept: what the item can be run through. */
  drafts: readonly IntakeFlow[];
  /** Whether the agent a huddle started as is still on a board. */
  hasAgent(sessionId: string): boolean;
  onOpenHuddle(sessionId: string): void;
  onClose(): void;
}

export interface TrailSheetProps extends ShownProps {
  itemId: string;
  /** Nothing was opened since: no step's sheet, and no line is being joined. */
  onTop: boolean;
  reads: SheetReads;
  /** Told the steps on the item's way, once, when its trail is read: what the board brings clear of the panel. */
  onWay(flowId: string, stepIds: string[]): void;
}

/** Mounted anew for each item followed, so what one replay found is never shown as another's. */
export function TrailSheet({ itemId, onTop, reads, onWay, ...shown }: TrailSheetProps) {
  const { flowId, onClose } = shown;
  const [moved] = useMoved(reads, flowId);
  const { value, problem } = useRead(`${itemId}:${moved}`, () => reads.trail(itemId));
  const [replayed, setReplayed] = useState<string>();
  const { pending, run } = usePendingAction();
  const toasts = useToast();
  const fail = (what: string) => (error: unknown) => void toasts.show({ message: `Could not ${what}: ${ipcErrorMessage(error)}`, tone: 'error' });
  const scope = useId();
  // What was read of another item is never shown, nor lit, as this one's.
  const trail = value?.item.id === itemId ? value : undefined;
  const lane = shown.lanes.find((each) => each.flowId === flowId);
  // Once, so it never fights the person's own panning.
  const told = useRef(false);
  useEffect(() => {
    if (told.current || trail === undefined || lane === undefined) return;
    told.current = true;
    onWay(flowId, trailSteps(trail.steps, lane.lines));
  }, [trail, lane, flowId, onWay]);
  // On the window, as the focus stays on the chip or row that was pressed; ahead of a step's sheet opened before it.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!closesTrail(event, { typing: isTyping(event), overlay: inOverlay(), onTop })) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose, onTop]);

  return (
    <TrailView
      {...shown}
      scope={scope}
      trail={trail}
      problem={problem}
      replayed={replayed}
      replaying={pending}
      onReplay={(draft) => void run(() => replayOn(reads.testFire, draft, itemId).then(setReplayed)).catch(fail('replay the item'))}
      onCopy={(text) => void navigator.clipboard.writeText(text).then(() => toasts.show({ message: 'Copied the trail', tone: 'success' }), fail('copy the trail'))}
    />
  );
}

export interface TrailViewProps extends ShownProps {
  /** Names this trail's panel, so its rules reach the board it is on and no other. */
  scope: string;
  /** Undefined while it is read, or when it can't be. */
  trail: Awaited<ReturnType<SheetReads['trail']>> | undefined;
  problem: string | undefined;
  replayed: string | undefined;
  replaying: boolean;
  onReplay(draft: IntakeFlow): void;
  onCopy(text: string): void;
}

export function TrailView({ scope, flowId, lanes, drafts, hasAgent, onOpenHuddle, onClose, trail, problem, replayed, replaying, onReplay, onCopy }: TrailViewProps) {
  const lane = lanes.find((each) => each.flowId === flowId);
  const rows = trail === undefined ? [] : trailRows(trail.steps);
  const huddle = trail?.made.findLast(({ kind }) => kind === 'huddle')?.ref;
  const noHuddle = huddle === undefined ? 'This item started no huddle' : hasAgent(huddle) ? undefined : "The huddle's agent is no longer on a board";
  // Said for one still on its way: the last step of one that has ended says where it is.
  const status = trail === undefined || trail.item.status === 'routed' || trail.item.status === 'dropped' ? undefined : trail.item.status;

  return (
    <aside className="flow-trail" data-trail={scope} aria-label="Trail" data-testid="flow-trail">
      {trail !== undefined && lane !== undefined && <style>{trailRule(trailKeys(flowId, trail.steps, lane.lines), scope)}</style>}
      <header className="flow-trail-head">
        <span className="flow-trail-mark">
          <Route aria-hidden />
        </span>
        <span className="flow-trail-title">
          <span className="flow-sheet-label">{['Trail', trail && `from ${trail.item.from}`, status].filter(Boolean).join(' · ')}</span>
          <strong title={trail?.item.title}>{trail?.item.title}</strong>
        </span>
        <IconButton icon={<X aria-hidden />} aria-label="Close the trail" onClick={onClose} />
      </header>
      {problem !== undefined && trail === undefined && <p className="flow-trail-note" role="alert">Could not read the trail: {problem}</p>}
      <ol className="flow-trail-steps">
        {rows.map((row, index) => {
          const Icon = row.failed ? TriangleAlert : ICONS[row.kind];
          return (
            <li key={row.seq} data-kind={row.kind} data-last={index === rows.length - 1 || undefined} data-failed={row.failed}>
              <span className="flow-trail-dot">
                <Icon aria-hidden />
              </span>
              <span className="flow-trail-words">
                <span className="flow-trail-step">
                  <strong>{row.title}</strong>
                  <time>{row.time}</time>
                </span>
                <span>{row.line}</span>
              </span>
            </li>
          );
        })}
      </ol>
      {replayed !== undefined && <p className="flow-trail-note" role="status">{replayed}</p>}
      {trail !== undefined && (
        <footer className="flow-trail-actions">
          {/* Not `disabled`, which would take the focus its reason is read with. */}
          <Button size="sm" variant="primary" aria-disabled={noHuddle !== undefined} tooltip={noHuddle} onClick={() => noHuddle === undefined && huddle !== undefined && onOpenHuddle(huddle)}>
            Open huddle
          </Button>
          {drafts.length === 0 ? (
            <Button size="sm" aria-disabled tooltip="There is no draft on this board to replay it on">
              Replay on a draft
            </Button>
          ) : (
            <Menu side="top" entries={replayChoices(drafts, onReplay)}>
              <Button size="sm" loading={replaying} trailingIcon={<ChevronDown aria-hidden />} tooltip="Nothing is started or saved">
                Replay on a draft
              </Button>
            </Menu>
          )}
          <IconButton variant="secondary" icon={<Copy aria-hidden />} aria-label="Copy trail" tooltip="Copy trail" onClick={() => onCopy(trailText(trail.item, trail.steps))} />
        </footer>
      )}
    </aside>
  );
}
