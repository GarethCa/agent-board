import type { HTMLAttributes, ReactNode, Ref } from 'react';
import { cx } from './cx';
import { Kbd } from './Label';
import { Tooltip } from './Tooltip';

type IslandProps = HTMLAttributes<HTMLDivElement> & { 'data-testid'?: string; ref?: Ref<HTMLDivElement> };

/**
 * A floating island over the board (chrome C): a white pill of controls with a soft shadow. Where it sits is up to
 * its caller.
 */
export function Island({ className, ...rest }: IslandProps) {
  return <div className={cx('ui-island', className)} {...rest} />;
}

/** A thin rule between an island's groups. */
export function IslandSeparator() {
  return <span className="ui-island-separator" aria-hidden />;
}

interface ToolButtonProps {
  /** Its name, for screen readers and its tooltip. */
  label: string;
  icon: ReactNode;
  /** The key that does the same, named after it in its tooltip and said by a screen reader, never drawn on it. */
  shortcut?: string;
  /** A tool that stays armed, such as Text: whether it is now. */
  pressed?: boolean;
  /** How to use it: under its name and key in the tooltip, or in the name's place where it has no key. */
  hint?: string;
  size?: 'sm' | 'md';
  /** Does nothing for now; its tooltip still shows, to say why. */
  disabled?: boolean;
  className?: string;
  onClick?(): void;
  ref?: Ref<HTMLButtonElement>;
  /** Holds it in its hover, active or focus look, for the component gallery. */
  'data-preview'?: string;
}

/** A square tool on an island: an icon, with its name and its key in a tooltip that opens on hover and on keyboard focus. */
export function ToolButton({ label, icon, shortcut, pressed, hint, size = 'md', disabled = false, className, onClick, ref, ...rest }: ToolButtonProps) {
  return (
    <Tooltip
      side="bottom"
      content={shortcut === undefined ? (hint ?? label) : <ToolTip label={label} shortcut={shortcut} hint={hint} />}
    >
      <button
        ref={ref}
        type="button"
        className={cx('ui-tool', className)}
        data-size={size}
        aria-label={label}
        aria-pressed={pressed}
        aria-keyshortcuts={shortcut}
        aria-disabled={disabled || undefined}
        onClick={disabled ? undefined : onClick}
        {...rest}
      >
        {icon}
      </button>
    </Tooltip>
  );
}

/** A tool with a key, in its tooltip: its name and the key, then how to use it on a line of its own. */
function ToolTip({ label, shortcut, hint }: { label: string; shortcut: string; hint: string | undefined }) {
  const named = (
    <>
      {label}
      <Kbd>{shortcut}</Kbd>
    </>
  );
  if (hint === undefined) return named;
  return (
    <span className="ui-tool-tip">
      <span className="ui-tool-tip-name">{named}</span>
      <span className="ui-tool-tip-hint">{hint}</span>
    </span>
  );
}
