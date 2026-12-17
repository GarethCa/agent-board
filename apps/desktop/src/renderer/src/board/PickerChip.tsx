import { ChevronDown, Plus } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '../ui';
import type { ButtonProps } from '../ui/Button';
import { cx } from '../ui/cx';
import { useChipsLocked } from './chip-lock';

interface PickerChipProps extends Omit<ButtonProps, 'size' | 'trailingIcon' | 'children' | 'title'> {
  /** What it reads: cut with an ellipsis when long, whole in its tooltip. */
  text: string;
  /** The same in fewer words, read while its row is short of room. */
  short?: string;
  /** What its tooltip says in place of its text. */
  title?: string;
  /** Gives way to the chips beside it, its text cut short. */
  gives?: boolean;
  /** Its text is code, such as a branch. */
  code?: boolean;
  /** Nothing is set yet: it reads as a quiet +, with no border. */
  adds?: boolean;
  /** It only says what is so: greyed, with no chevron, and opens nothing. It still takes the focus, for its tooltip. */
  locked?: boolean;
  /** After its text: a tag, a count. */
  end?: ReactNode;
}

/** A chip of the New agent pop-up that opens a menu or a card: an icon, its value on one line, and a chevron. */
export function PickerChip({ text, short, title = text, gives = false, code = false, adds = false, locked = false, icon, end, className, disabled, ...rest }: PickerChipProps) {
  const starting = useChipsLocked();
  return (
    <Button
      size="sm"
      variant={adds ? 'ghost' : 'secondary'}
      className={cx('new-agent-chip', className)}
      data-gives={gives || undefined}
      data-code={code || undefined}
      data-adds={adds || undefined}
      disabled={disabled || starting}
      aria-disabled={locked || undefined}
      title={title}
      aria-label={short === undefined ? undefined : text}
      icon={adds ? <Plus /> : icon}
      trailingIcon={adds || locked ? undefined : <ChevronDown />}
      {...rest}
    >
      <span className="agent-setup-text">
        {short === undefined ? (
          text
        ) : (
          <>
            <span className="new-agent-words">{text}</span>
            <span className="new-agent-short-words">{short}</span>
          </>
        )}
      </span>
      {end}
    </Button>
  );
}
