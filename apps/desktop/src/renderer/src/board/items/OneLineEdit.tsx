import { useRef, type KeyboardEvent } from 'react';

interface LineEditEnds {
  /** ↵ (`entered`), or the field left. */
  onSave(entered: boolean): void;
  onCancel(): void;
}

/** How an edit of one line ends: ↵, or leaving the field, saves it; Esc cancels it, and `cancelled` keeps the blur that Esc brings from saving after all. */
export function lineEditEnds(cancelled: { current: boolean }, { onSave, onCancel }: LineEditEnds) {
  return {
    onKeyDown(event: Pick<KeyboardEvent, 'key' | 'nativeEvent' | 'preventDefault'>) {
      // ⇧↵ saves too: it is one line.
      if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
        event.preventDefault();
        onSave(true);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        cancelled.current = true;
        onCancel();
      }
    },
    onBlur() {
      if (!cancelled.current) onSave(false);
    },
  };
}

/** A queue's row or a to-do list's line as it is edited: one line, however long it wraps. */
export function OneLineEdit({ value, onChange, label, maxLength, className, ...ends }: LineEditEnds & { value: string; onChange(text: string): void; label: string; maxLength: number; className: string }) {
  const cancelled = useRef(false);
  return (
    <textarea
      className={className}
      value={value}
      maxLength={maxLength}
      autoFocus
      aria-label={label}
      // A line break typed or pasted becomes a space, so nothing after it is lost.
      onChange={(event) => onChange(event.target.value.replace(/\s*\n\s*/g, ' '))}
      {...lineEditEnds(cancelled, ends)}
    />
  );
}
