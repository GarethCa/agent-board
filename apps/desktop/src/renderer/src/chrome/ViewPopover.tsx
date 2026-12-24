import { useState } from 'react';
import { ChevronDown, Eye } from 'lucide-react';
import type { ConnectionsView } from '../board/connections-view';
import { keyText } from '../keys/registry';
import { Button, Kbd, Popover, Segmented, Switch, ToolButton } from '../ui';

export interface ViewPopoverProps {
  connections: ConnectionsView;
  onConnections(value: ConnectionsView): void;
  /** Whether the board draws its tethers: the Captain's lines to the orchestrators it watches, a schedule's lines and an agent's notes' lines. */
  tethers: boolean;
  onTethers(on: boolean): void;
  /** Whether a whiteboard on the board shows who drew what on it. */
  marks: boolean;
  onMarks(on: boolean): void;
  /**
   * Snapping to the grid and the minimap, as switches in the popover: the Simplified design's, which has no buttons of
   * their own for them on the zoom bar. Classic leaves them out.
   */
  toggles?: { grid: boolean; onGrid(): void; minimap: boolean; onMinimap(): void };
}

/**
 * The zoom bar's View button: a popover with the settings that only change how the board is drawn: which
 * connections it shows, whether it draws its tethers, and whether its whiteboards show who drew what, so none needs the Settings window. With `toggles`
 * it is the Simplified design's View menu: a labelled button, and the grid and minimap switches under them.
 */
export function ViewPopover({ connections, onConnections, tethers, onTethers, marks, onMarks, toggles }: ViewPopoverProps) {
  const [open, setOpen] = useState(false);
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
              onChange={onConnections}
            />
          </div>
          <Switch label="Tethers" checked={tethers} onChange={(event) => onTethers(event.currentTarget.checked)} />
          <Switch label="Show marks" title="Who drew what, on each whiteboard on the board" checked={marks} onChange={(event) => onMarks(event.currentTarget.checked)} />
          {toggles !== undefined && (
            <div className="view-switches">
              <Switch label="Snap to grid" checked={toggles.grid} onChange={toggles.onGrid} />
              <Switch label="Minimap" checked={toggles.minimap} onChange={toggles.onMinimap} />
            </div>
          )}
          <p className="view-foot">Only changes the view. More in Settings → Board.</p>
        </>
      }
    >
      {toggles !== undefined ? (
        <Button size="sm" variant="ghost" className="view-menu-button" trailingIcon={<ChevronDown aria-hidden />} aria-pressed={open} tooltip="What the board shows">
          View
        </Button>
      ) : (
        <ToolButton size="sm" className="view-button" icon={
            <>
              <Eye />
              <ChevronDown className="view-caret" aria-hidden />
            </>
          } label="View" hint="Which connections, tethers and marks the board shows" pressed={open} />
      )}
    </Popover>
  );
}
