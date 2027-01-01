import { useRef, type ComponentProps, type ReactElement, type ReactNode, type RefObject } from 'react';
import * as RadixPopover from '@radix-ui/react-popover';
import { cx } from './cx';
import { placementProps } from './placement';
import { focusAfterClose, outOfUse } from './popover-focus';
import { useFitInWindow } from './use-fit-in-window';

interface PopoverProps {
  /** The button that opens it: one element that takes a ref and DOM props, such as a Button. */
  children: ReactElement;
  /** What it shows: a few controls or a short list. */
  content: ReactNode;
  /** Its accessible name. */
  'aria-label': string;
  open?: boolean;
  onOpenChange?(open: boolean): void;
  align?: 'start' | 'center' | 'end';
  /** How far along from that it is moved, px, told where its button is. */
  alignOffset?(button: DOMRect): number;
  side?: 'top' | 'right' | 'bottom' | 'left';
  className?: string;
  /** Hears a press outside it, which closes it, before it closes. */
  onPointerDownOutside?(event: Event): void;
  /** Hears a press or a focus outside it, which closes it, before it closes: `preventDefault()` keeps it open. */
  onInteractOutside?(event: Event): void;
  /** As it opens and focuses its first control: `preventDefault()` leaves focus to what it shows. */
  onOpenAutoFocus?(event: Event): void;
  /** As it closes and gives focus back to its button: `preventDefault()` keeps focus where it went instead. */
  onCloseAutoFocus?(event: Event): void;
  /** Hears Esc before it closes: `preventDefault()` keeps it open, for a field inside that takes Esc itself. */
  onEscapeKeyDown?(event: KeyboardEvent): void;
}

/**
 * A card that opens from a button, over the page, for a few controls that don't need a dialog. Esc or a click
 * elsewhere closes it and gives focus back to the button, or to what had it before while the button has faded out.
 */
export function Popover({
  children,
  content,
  open,
  onOpenChange,
  align = 'start',
  alignOffset,
  side = 'bottom',
  className,
  onPointerDownOutside,
  onInteractOutside,
  onOpenAutoFocus,
  onCloseAutoFocus,
  onEscapeKeyDown,
  ...rest
}: PopoverProps) {
  const button = useRef<HTMLButtonElement>(null);
  const before = useRef<HTMLElement>(null);
  return (
    <RadixPopover.Root open={open} onOpenChange={onOpenChange}>
      <RadixPopover.Trigger ref={button} asChild>{children}</RadixPopover.Trigger>
      <RadixPopover.Portal>
        <FittedContent
          className={cx('ui-card ui-popover', className)}
          aria-label={rest['aria-label']}
          align={align}
          alignOffset={open === true && button.current !== null ? alignOffset?.(button.current.getBoundingClientRect()) : undefined}
          side={side}
          sideOffset={6}
          onKeyDown={(event) => event.stopPropagation()}
          onPointerDownOutside={onPointerDownOutside}
          onInteractOutside={onInteractOutside}
          onOpenAutoFocus={(event) => {
            before.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            onOpenAutoFocus?.(event);
          }}
          onCloseAutoFocus={(event) => {
            onCloseAutoFocus?.(event);
            if (event.defaultPrevented || button.current === null) return;
            const to = focusAfterClose({ buttonOut: outOfUse(button.current), taken: document.activeElement !== null && document.activeElement !== document.body, before: before.current });
            if (to === undefined) return;
            event.preventDefault();
            to?.focus();
          }}
          onEscapeKeyDown={onEscapeKeyDown}
        >
          {content}
        </FittedContent>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
}

/** An open popover's card, kept inside the window wherever what it opens from is. */
function FittedContent(props: ComponentProps<typeof RadixPopover.Content>) {
  const content = useRef<HTMLDivElement>(null);
  const fit = useFitInWindow(content);
  return <RadixPopover.Content {...props} {...placementProps({ fitted: true })} ref={content} style={fit.style} />;
}

/** A popover's card drawn open in place, for the component gallery. */
export function PopoverPreview({ children, className, ...rest }: { children: ReactNode; className?: string; 'aria-label': string }) {
  return (
    <div className={cx('ui-card ui-popover', className)} role="dialog" aria-label={rest['aria-label']}>
      {children}
    </div>
  );
}

/** Something on the page to point at that is not an element of the popover's own: its box, measured as it opens. */
export interface Measured {
  getBoundingClientRect(): DOMRect;
}

interface AnchoredPopoverProps {
  /**
   * What it points at: one element that takes a ref, such as an outline drawn on the board, or `{ measured }`, a box
   * read as it opens and as it follows, such as the frame of the tile a control sits in.
   */
  anchor: ReactElement | { measured: RefObject<Measured | null> };
  /** What it shows. */
  children: ReactNode;
  'aria-label': string;
  open: boolean;
  onOpenChange(open: boolean): void;
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'right' | 'bottom' | 'left';
  /** How far from the anchor, px; negative overlaps it. */
  sideOffset?: number;
  className?: string;
  /** Hears a press outside it, which closes it, before it closes. */
  onPointerDownOutside?(event: Event): void;
  /** As it closes and gives focus back: `preventDefault()` keeps focus where it went instead. */
  onCloseAutoFocus?(event: Event): void;
  /** Hears Esc, which closes it, before it closes: `preventDefault()` keeps it open, for a field that takes Esc itself. */
  onEscapeKeyDown?(event: KeyboardEvent): void;
  /** As it opens and focuses its first control: `preventDefault()` leaves focus to what it shows. */
  onOpenAutoFocus?(event: Event): void;
}

/**
 * A popover with no button: it opens beside `anchor` while `open`. Esc or a click elsewhere asks to close it; focus
 * moving away does not, as the menu that opened it hands focus back to its own button as it closes. Keys typed in it
 * stay in it, so the board's shortcuts don't fire.
 */
export function AnchoredPopover({
  anchor,
  children,
  open,
  onOpenChange,
  align = 'start',
  side = 'right',
  sideOffset = 10,
  className,
  onPointerDownOutside,
  onCloseAutoFocus,
  onEscapeKeyDown,
  onOpenAutoFocus,
  ...rest
}: AnchoredPopoverProps) {
  return (
    <RadixPopover.Root open={open} onOpenChange={onOpenChange}>
      {'measured' in anchor ? (
        <RadixPopover.Anchor virtualRef={anchor.measured as RefObject<Measured>} />
      ) : (
        <RadixPopover.Anchor asChild>{anchor}</RadixPopover.Anchor>
      )}
      <RadixPopover.Portal>
        <FittedContent
          className={cx('ui-card ui-popover', className)}
          aria-label={rest['aria-label']}
          align={align}
          side={side}
          sideOffset={sideOffset}
          onFocusOutside={(event) => event.preventDefault()}
          onKeyDown={(event) => event.stopPropagation()}
          onPointerDownOutside={onPointerDownOutside}
          onCloseAutoFocus={onCloseAutoFocus}
          onEscapeKeyDown={onEscapeKeyDown}
          onOpenAutoFocus={onOpenAutoFocus}
        >
          {children}
        </FittedContent>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
}
