import { Smartphone } from 'lucide-react';
import { Chip } from '../../ui';
import type { SimulatorOnBoard } from './simulators-on-board';

/** What the chip says: that a huddle's simulator is on the board, or how many are. */
export const onBoardLine = (list: readonly SimulatorOnBoard[]): string => (list.length > 1 ? `${list.length} simulators on the board` : 'Simulator on the board');

/** A tile's chip for `list`, the simulators its agent has on the board; a click goes to the one put there last. `compact`, it is its icon alone; `wordsFold`, a full footer leaves its words out. */
export function SimulatorOnBoardChip({ list, show, foldRank, compact = false, wordsFold = false }: { list: readonly SimulatorOnBoard[]; show(itemId: string): void; foldRank?: number | undefined; compact?: boolean; wordsFold?: boolean }) {
  const last = list.at(-1);
  if (last === undefined) return null;
  const said = `${onBoardLine(list)}: ${list.map((each) => each.deviceName).join(', ')}`;
  return (
    <Chip
      tone="accent"
      className="simulator-chip nodrag"
      data-testid="tile-simulator"
      data-fold-rank={foldRank}
      data-icon-only={compact || undefined}
      title={`${said}\nGo to ${list.length > 1 ? last.deviceName : 'it'}`}
      aria-label={said}
      onClick={() => show(last.itemId)}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <Smartphone aria-hidden />
      {!compact && (wordsFold ? <span data-fold-detail="">{onBoardLine(list)}</span> : onBoardLine(list))}
    </Chip>
  );
}
