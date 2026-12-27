import { Trash2 } from 'lucide-react';
import { keyText } from '../../keys/registry';
import { IconButton, Kbd } from '../../ui';

/** A selected card's Delete, last in its bar: `tip` says more than its label, for a card that only leaves the board. */
export function DeleteButton({ label, tip = label, onClick }: { label: string; tip?: string; onClick(): void }) {
  return (
    <IconButton
      icon={<Trash2 />}
      size="sm"
      aria-label={label}
      tooltip={
        <>
          {tip}
          <Kbd>{keyText('edit.delete')}</Kbd>
        </>
      }
      onClick={onClick}
    />
  );
}
