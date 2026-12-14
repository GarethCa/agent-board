import { useEffect, useState } from 'react';
import type { Agent, Board } from '@agent-board/daemon/protocol';
import { toastPresses } from './toast-press';
import { ChevronDown, ChevronUp, Settings as SettingsIcon, SlidersHorizontal } from 'lucide-react';
import { StatusGlyph } from '../board/StatusMark';
import { useSimplified } from '../design';
import { Inbox } from '../inbox/Inbox';
import { RunningCount } from './RunningCount';
import { Button, Island, Popover, ToolButton } from '../ui';
import { UsageIsland } from './UsagePill';
import { useUsageOnBoard } from './usage-on-board';
import { keyText } from '../keys/registry';
import { useMenuBarAction } from '../keys/menu-bar-bridge';
import type { PaneSide } from '../master/use-master-panel';
import { ElsewhereButton } from '../inbox/OtherBoards';
import type { NeedsYouHere } from '../inbox/needs-you-here';
import { triageActive } from '../inbox/triage';

export interface NeedsYouProps {
  agents: readonly Agent[];
  /** Who needs you on the board shown and on the others (`useNeedsYouHere`). */
  needs: NeedsYouHere;
  /** Opens the agent's session window, on its own board. */
  onOpen(agent: Agent): void;
  /** Shows another board, from the inbox's Other boards. */
  onOpenBoard(board: Board): void;
  /** Opens the Settings window. */
  onSettings(): void;
  /** Opens or closes the Captain's panel. */
  onMaster(): void;
  /** Under the Simplified design: opens the docked pane on the Needs-you list, or closes it from there. */
  onNeedsYou(): void;
  /** Whether the master's panel is open, and which side of it (the Captain's, in Classic). */
  pane: PaneSide | undefined;
}

/**
 * A count badge: the count, or with none an empty badge the stylesheet hides, there for the top row's folds to measure
 * the island at its widest (chrome-folds.ts), so they don't change as something comes to need you.
 */
const Count = ({ className, count }: { className: string; count: number }) => (
  <span className={className} data-none={count === 0 || undefined}>
    {count > 0 ? count : null}
  </span>
);

/** What Classic's pill says: how many agents need the user. */
const pillWords = (count: number): string => (count === 0 ? 'Nothing needs you' : `${count} need${count === 1 ? 's' : ''} you`);

/**
 * The top-right island (chrome C): the Needs-you pill, which says how many agents wait for you on the board shown and
 * opens its inbox over the board, with "+N elsewhere" beside it while agents wait on other boards that aren't muted, the quiet count of agents on a command beside it, the Captain's button, with the same count, and
 * a gear that opens the Settings window.
 *
 * Under the Simplified design it is three buttons: Needs you with its count, the Captain as plain text, with no
 * count of its own, and the sliders that open Settings. Needs you and the Captain each open the one
 * docked pane on their own side, and a second click on the open side closes it. When Settings › Usage shows usage on the
 * board, its figures come first, before Needs you.
 */
export function NeedsYou({ agents, needs, onOpen, onOpenBoard, onSettings, onMaster, onNeedsYou, pane }: NeedsYouProps) {
  const [open, setOpen] = useState(false);
  // A press on a toast (an Undo) is noted as it starts, so the popover stays open for it.
  const [presses] = useState(toastPresses);
  useEffect(() => {
    const note = (event: PointerEvent) => presses.note(event.target);
    document.addEventListener('pointerdown', note, true);
    return () => document.removeEventListener('pointerdown', note, true);
  }, [presses]);
  const count = needs.here;
  const simplified = useSimplified();
  const [usageOnBoard] = useUsageOnBoard();
  // Window › Needs You: the pill's pane, or under Classic its popover.
  useMenuBarAction('needsYou', simplified ? onNeedsYou : () => setOpen((shown) => !shown));
  return (
    <Island className="needs-you island-top-right" data-tour="needs-you">
      {simplified && usageOnBoard && <UsageIsland separated />}
      {simplified ? (
        <Button
          size="md"
          variant="ghost"
          className="needs-you-pill"
          data-testid="inbox-count"
          data-count={count}
          data-attention={count > 0}
          aria-pressed={pane === 'needs-you'}
          icon={<StatusGlyph status="needs-you" />}
          onClick={onNeedsYou}
        >
          Needs you
          <Count className="needs-you-count" count={count} />
        </Button>
      ) : (
        <Popover
          open={open}
          onOpenChange={setOpen}
          aria-label="Needs you"
          align="end"
          className="needs-you-popover"
          // Inside a triage run, Esc leaves the run (its own key), and only the next one closes the popover.
          onEscapeKeyDown={(event) => {
            if (triageActive()) event.preventDefault();
          }}
          // A dismissal's or an accept's Undo is on a toast, outside the popover: pressing it keeps the list open.
          onInteractOutside={(event) => {
            if (presses.keepsOpen(event.target)) event.preventDefault();
          }}
          content={
            <Inbox
              agents={needs.agents}
              {...(needs.boardName === undefined ? {} : { boardName: needs.boardName })}
              elsewhere={needs.elsewhere}
              elsewhereCount={needs.elsewhereCount}
              onOpenBoard={(board) => {
                setOpen(false);
                onOpenBoard(board);
              }}
              onOpen={(agent) => {
                setOpen(false);
                onOpen(agent);
              }}
              onSettings={() => {
                setOpen(false);
                onSettings();
              }}
              onLeave={() => setOpen(false)}
            />
          }
        >
          <Button
            size="md"
            variant="ghost"
            className="needs-you-pill"
            data-testid="inbox-count"
            data-count={count}
            data-attention={count > 0}
            icon={<span className="needs-you-dot" aria-hidden />}
            trailingIcon={open ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
            aria-label={pillWords(count)}
            title={pillWords(count)}
          >
            {/* On a narrow top row the words give way (chrome-folds.ts): the dot, which shows attention, and the chevron stay. */}
            <span className="needs-you-words" data-widest={pillWords(0)}>
              {pillWords(count)}
            </span>
          </Button>
        </Popover>
      )}
      <ElsewhereButton elsewhere={needs.elsewhere} count={needs.elsewhereCount} onOpen={onOpen} />
      {!simplified && <RunningCount agents={agents} onOpen={onOpen} />}
      <Button
        size="md"
        variant="ghost"
        className="master-button"
        data-testid="master-button"
        aria-pressed={pane === 'captain' || (pane !== undefined && !simplified)}
        aria-label="Captain"
        title={`The Captain (${keyText('move.master')})`}
        icon={
          simplified ? undefined : (
            <span className="master-glyph" aria-hidden>
              C
            </span>
          )
        }
        onClick={onMaster}
      >
        <span className="master-button-label">Captain</span>
        {!simplified && <Count className="master-button-count" count={count} />}
      </Button>
      <ToolButton size="sm" icon={simplified ? <SlidersHorizontal /> : <SettingsIcon />} label="Settings" hint="Settings" onClick={onSettings} />
    </Island>
  );
}
