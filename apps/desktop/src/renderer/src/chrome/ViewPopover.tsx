import { useEffect, useState, type CSSProperties } from 'react';
import { ChevronDown, ChevronRight, Eye } from 'lucide-react';
import { pickLevel, setPart, usePart, usePartsShown } from '../board/board-parts';
import { setControlsAway, useControlsAway } from '../board/controls-away';
import { isOwnMix, levelOf, type Level } from '../board/parts-shown';
import { setViewSetting, useViewSetting } from '../board/view-settings';
import { keyText } from '../keys/registry';
import { Button, Hint, Kbd, Popover, Segmented, Switch, ToolButton } from '../ui';

/** The levels, each with a small picture of the board at it: its bars, as left, top and width in % of the picture. */
const LEVELS: readonly { id: Level | 'hidden'; label: string; hint: string; bars: readonly (readonly [left: number, top: number, width: number])[] }[] = [
  { id: 'everything', label: 'Everything', hint: 'Every part of the board', bars: [[5, 8, 18], [32, 8, 36], [76, 8, 18], [5, 80, 18], [40, 80, 20], [70, 80, 25], [78, 58, 17]] },
  { id: 'calm', label: 'Calm', hint: 'The zones, the dock and New agent, with the rest put away', bars: [[5, 8, 18], [42, 8, 16], [76, 8, 18], [5, 80, 14], [40, 80, 20], [90, 80, 6]] },
  { id: 'hidden', label: 'Hidden', hint: `Only the board, and the button that brings the rest back (${keyText('move.hideControls')})`, bars: [[84, 8, 11]] },
];

/**
 * The zoom bar's View button, an eye: how much of the board shows, as pictured levels, whether the Captain does, which connections it draws, and
 * the way to Settings › Board › What shows, where each part has its own switch. A set of parts that is no level is the
 * user's own mix, kept as a level takes its place, to come back to. Hidden is no such set: it passes, and changes none
 * of the switches (board/controls-away.ts).
 */
export function ViewPopover() {
  const [open, setOpen] = useState(false);
  const shown = usePartsShown();
  const level = levelOf(shown);
  const myMix = useViewSetting('myMix');
  const fromLevel = useViewSetting('fromLevel');
  const ownMix = isOwnMix(shown, { myMix, fromLevel });
  const connections = useViewSetting('connections');
  const captain = usePart('captain');
  const away = useControlsAway();
  // Its button has gone, by the key too.
  useEffect(() => {
    if (away) setOpen(false);
  }, [away]);
  const choosePartByPart = () => {
    setOpen(false);
    void window.agentBoard.setup.openSettings('board.shows').catch((error: unknown) => console.error('Could not open Settings', error));
  };
  return (
    <Popover
      aria-label="View"
      open={open}
      onOpenChange={setOpen}
      side="top"
      align="end"
      className="view-popover"
      content={
        <>
          <div className="view-levels" role="group" aria-label="What shows">
            {LEVELS.map(({ id, label, hint, bars }) => (
              <button key={id} type="button" className="view-level" aria-pressed={level === id} title={hint} onClick={() => (id === 'hidden' ? setControlsAway(true) : pickLevel(shown, id))}>
                <span className="view-level-picture" aria-hidden>
                  {bars.map(([left, top, width]) => (
                    <span key={`${left} ${top}`} style={{ '--bar-left': `${left}%`, '--bar-top': `${top}%`, '--bar-width': `${width}%` } as CSSProperties} />
                  ))}
                </span>
                {label}
              </button>
            ))}
            <button type="button" className="view-level view-mix" aria-pressed={ownMix} title="The parts you picked one by one" onClick={() => pickLevel(shown, 'mix')}>
              Your mix
            </button>
          </div>
          <div className="view-row">
            <Switch label="Captain" checked={captain} onChange={(event) => setPart('captain', event.currentTarget.checked)} />
            <Hint>Off, it keeps running, as an ordinary agent.</Hint>
          </div>
          <div className="view-row">
            <div className="view-label">
              Connections <Kbd>{keyText('move.connections')}</Kbd>
            </div>
            <Segmented
              aria-label="Connections"
              options={[
                { id: 'all', label: 'All' },
                { id: 'handoffs', label: 'Hand-offs' },
                { id: 'none', label: 'None' },
              ]}
              value={connections}
              onChange={(value) => setViewSetting('connections', value)}
            />
          </div>
          <Button variant="ghost" className="view-more" trailingIcon={<ChevronRight aria-hidden />} onClick={choosePartByPart}>
            Choose part by part…
          </Button>
        </>
      }
    >
      <ToolButton size="sm" className="view-button" icon={
          <>
            <Eye />
            <ChevronDown className="view-caret" aria-hidden />
          </>
        } label="View" hint="How much of the board shows, and which connections" pressed={open} />
    </Popover>
  );
}
