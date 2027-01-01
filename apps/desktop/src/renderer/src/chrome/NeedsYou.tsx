import { useEffect, useState } from 'react';
import type { Agent, Board } from '@agent-board/daemon/protocol';
import { needWords } from '../../../shared/needs-you';
import { toastPresses } from './toast-press';
import { ChevronDown, ChevronUp, EyeOff, Settings as SettingsIcon } from 'lucide-react';
import { usePart } from '../board/board-parts';
import { setControlsAway, useControlsAway } from '../board/controls-away';
import { Inbox } from '../inbox/Inbox';
import { RunningCount } from './RunningCount';
import { Button, Island, Popover, ToolButton } from '../ui';
import { keyText } from '../keys/registry';
import { useMenuBarAction } from '../keys/menu-bar-bridge';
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
  /** Whether the Captain's panel is open. */
  masterOpen: boolean;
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

/** What the pill says: how many agents need the user. */
const pillWords = (count: number): string => (count === 0 ? 'Nothing needs you' : needWords(count));

/**
 * The top-right island (chrome C): the Needs-you pill, which says how many agents wait for you on the board shown and
 * opens its inbox over the board, with "+N elsewhere" beside it while agents wait on other boards that aren't muted, the quiet count of agents on a command beside it, the Captain's button, with the same count, and
 * a gear that opens the Settings window. With the controls away (⌘.) it is the one thing left: the pill while anyone
 * here needs you, "+N elsewhere" while anyone does on another board, and an eye that brings the rest back. While a
 * window is over the board it fades with the other controls, and a sign says who needs you (NeedsYouSign).
 */
export function NeedsYou({ agents, needs, onOpen, onOpenBoard, onSettings, onMaster, masterOpen }: NeedsYouProps) {
  const [open, setOpen] = useState(false);
  // A press on a toast (an Undo) is noted as it starts, so the popover stays open for it.
  const [presses] = useState(toastPresses);
  useEffect(() => {
    const note = (event: PointerEvent) => presses.note(event.target);
    document.addEventListener('pointerdown', note, true);
    return () => document.removeEventListener('pointerdown', note, true);
  }, [presses]);
  const count = needs.here;
  const away = useControlsAway();
  const captain = usePart('captain');
  // The menu bar's Needs You opens it with none waiting too.
  const pill = !away || count > 0 || open;
  // Window › Needs You: the pill's popover.
  useMenuBarAction('needsYou', () => setOpen((shown) => !shown));
  return (
    <Island className="needs-you island-top-right" data-tour="needs-you" data-quiet={(!pill && needs.elsewhereCount === 0) || undefined}>
      {pill && (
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
      {away ? (
        <ToolButton size="sm" icon={<EyeOff />} label="Bring the controls back" shortcut={keyText('move.hideControls')} onClick={() => setControlsAway(false)} />
      ) : (
        <>
          <RunningCount agents={agents} onOpen={onOpen} />
          {captain && (
            <Button
              size="md"
              variant="ghost"
              className="master-button"
              data-testid="master-button"
              aria-pressed={masterOpen}
              aria-label="Captain"
              title={`The Captain (${keyText('move.master')})`}
              icon={
                <span className="master-glyph" aria-hidden>
                  C
                </span>
              }
              onClick={onMaster}
            >
              <span className="master-button-label">Captain</span>
              <Count className="master-button-count" count={count} />
            </Button>
          )}
          <ToolButton size="sm" icon={<SettingsIcon />} label="Settings" hint="Settings" onClick={onSettings} />
        </>
      )}
    </Island>
  );
}
