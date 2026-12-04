import { useContext } from 'react';
import { RotateCcw } from 'lucide-react';
import type { Zone } from '@agent-board/daemon/protocol';
import { Chip } from '../ui';
import type { ClusterView } from './shelves';
import { ZoneBindingContext } from './zone-contexts';

/**
 * A zone in clusters' Tidy (islands) or Re-sort (a grid), on its tab once the user has put anything in it: it forgets
 * where they put things and lays the clusters out afresh, by status. Nothing while nothing is placed.
 */
export function ClustersTidyChip({ zone, view, className }: { zone: Zone; view: ClusterView | undefined; className: string }) {
  const binding = useContext(ZoneBindingContext);
  if (view?.arranged !== true) return null;
  const islands = view.style === 'islands';
  return (
    <Chip
      className={`${className} nodrag`}
      data-testid="zone-clusters-tidy"
      icon={<RotateCcw />}
      title={islands ? 'Tidy: lay the clusters out afresh, by status, forgetting where you put them' : 'Re-sort: unpin every cluster and put the rows back in order'}
      onClick={() => binding.tidy(zone)}
    >
      {islands ? 'Tidy' : 'Re-sort'}
    </Chip>
  );
}
