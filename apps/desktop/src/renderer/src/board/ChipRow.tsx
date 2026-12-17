import type { HTMLAttributes } from 'react';
import { RowTight, useChipFit } from './chip-fit';

/** A row of chips in New agent or the box a crew starts from. Where their names are too long for it, they keep readable (`fitChips`). */
export function ChipRow({ className = 'new-agent-row', ...rest }: HTMLAttributes<HTMLDivElement>) {
  const [row, tight] = useChipFit();
  return (
    <RowTight value={tight}>
      <div {...rest} ref={row} className={className} />
    </RowTight>
  );
}
