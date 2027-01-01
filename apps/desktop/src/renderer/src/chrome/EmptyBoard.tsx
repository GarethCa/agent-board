import { Plus, SquareDashedMousePointer } from 'lucide-react';
import type { ArmedTool } from '../board/ToolOverlay';
import { Button, EmptyState } from '../ui';
import { BrandMark } from './BrandMark';
import type { ZoneSource } from './zones';

/**
 * What a board with no zones shows in its middle: the two ways to start, a new agent (which arms the Agent tool,
 * as the toolbar's does) and a zone.
 */
export function EmptyBoard({ onAddZone, onTool }: { onAddZone(source: ZoneSource): void; onTool(tool: ArmedTool, byKeys?: boolean): void }) {
  return (
    <div className="empty-board">
      <EmptyState
        data-testid="empty-board"
        title="An empty board"
        art={<BrandMark variant="plain" className="empty-board-mark" />}
        action={
          <div className="empty-board-actions">
            <Button variant="primary" icon={<Plus />} onClick={(event) => onTool('agent', event.detail === 0)}>
              New agent
            </Button>
            <Button icon={<SquareDashedMousePointer />} onClick={() => onAddZone('empty')}>
              Zone
            </Button>
          </div>
        }
      >
        Put an agent straight on the board, or start with a zone to keep agents, shells and notes together.
      </EmptyState>
    </div>
  );
}
