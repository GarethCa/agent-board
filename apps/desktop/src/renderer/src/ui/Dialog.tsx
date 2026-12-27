import { useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import * as RadixDialog from '@radix-ui/react-dialog';
import { CloseButton } from './Button';

/** What a focusable control in a dialog's body is, to focus the first one when the dialog opens. */
const FIELD = 'input:not([type="hidden"]):not(:disabled), textarea:not(:disabled), select:not(:disabled), [role="listbox"]';

interface DialogProps {
  /** The heading. It also names the dialog, unless `aria-label` gives a shorter name. */
  title: ReactNode;
  /** A control beside the heading, not part of it: a switch of what the dialog is for. */
  headEnd?: ReactNode;
  /** The dialog's accessible name, when the title is long or changes: "New agent", not "New Codex agent in web". */
  'aria-label'?: string;
  /** Closing it any way: Esc, the close button or a click on the scrim. */
  onClose(): void;
  /** The actions, right-aligned under the body: Cancel (ghost) before the primary action. */
  footer: ReactNode;
  /** An action set apart at the footer's start, such as Unlink or Remove. */
  footerStart?: ReactNode;
  children?: ReactNode;
  /**
   * `alertdialog` asks before something that can't be undone, or warns: it has no close button, and a click on the
   * scrim doesn't dismiss it, so an answer is a choice of the footer's buttons (or Esc).
   */
  role?: 'dialog' | 'alertdialog';
  /** Makes the dialog a form: Enter in a field submits it, through the footer's submit button. */
  onSubmit?(event: FormEvent<HTMLFormElement>): void;
  /**
   * ⌘↵ (or Ctrl+↵) submits the form from anywhere in it, the cards and menus opened from it too; with `body`, not from
   * its header or footer, so that it starts nothing with the focus on Cancel.
   */
  submitKey?: boolean | 'body';
  /** Drawn open in place, not over the page: for the component gallery. */
  inline?: boolean;
  /** Wider, for a footer of three actions, kept on one row: a button whose label is long gives way with an ellipsis. */
  wide?: boolean;
  'data-testid'?: string;
}

/**
 * A modal dialog: a header with the title and a close button, a body, and a footer of actions. Focus is trapped in it
 * while it is open and returns to what opened it after, unless something else already took the focus as it closed (a
 * hand-over to Add zone), which keeps it; Esc closes it. It opens on the body's first field (or the one
 * marked autoFocus), else on the footer's last button, the primary action; an alertdialog on its first, the safe answer.
 */
export function Dialog({ title, headEnd, onClose, footer, footerStart, children, role = 'dialog', onSubmit, submitKey = false, inline = false, wide = false, ...rest }: DialogProps) {
  const alert = role === 'alertdialog';
  // Its parent opens it by mounting it, so Radix has no trigger to give focus back to: this is that trigger.
  const [opener] = useState(() => openerOf(document.activeElement));
  const card = (
    <>
      <div className="ui-dialog-head">
        <RadixDialog.Title className="ui-dialog-title">{title}</RadixDialog.Title>
        {headEnd}
        {!alert && (
          <RadixDialog.Close asChild>
            <CloseButton esc />
          </RadixDialog.Close>
        )}
      </div>
      {children !== undefined && <div className="ui-dialog-body">{children}</div>}
      <div className="ui-dialog-foot">
        {footerStart ? <span className="ui-dialog-foot-start">{footerStart}</span> : null}
        {footer}
      </div>
    </>
  );
  const props = {
    className: 'ui-card ui-dialog',
    role,
    // A given name replaces the title's: aria-labelledby would win over it.
    ...(rest['aria-label'] !== undefined && { 'aria-label': rest['aria-label'], 'aria-labelledby': undefined }),
    'data-testid': rest['data-testid'],
    'data-inline': inline || undefined,
    'data-wide': wide || undefined,
    // The dialog's text is the title and body; no separate description is wired.
    'aria-describedby': undefined,
  };
  const body = onSubmit === undefined ? <div {...props}>{card}</div> : (
    <form {...props} onSubmit={onSubmit} onKeyDownCapture={submitKey === false ? undefined : (event) => submitOnKey(event, submitKey === 'body')}>
      {card}
    </form>
  );

  if (inline) {
    // Radix's Title needs a Root; a non-modal, always-open one draws the card where it stands, with no portal or trap.
    return (
      <RadixDialog.Root open modal={false}>
        {body}
      </RadixDialog.Root>
    );
  }
  return (
    <RadixDialog.Root open onOpenChange={(open) => !open && onClose()}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="ui-scrim" />
        <RadixDialog.Content
          asChild
          onOpenAutoFocus={(event) => {
            // Radix fires it on the content: the dialog's card.
            const root = event.target as HTMLElement | null;
            const first =
              root?.querySelector<HTMLElement>(`.ui-dialog-body :is(${FIELD})`) ??
              // A question that can't be undone opens on its safe answer (Cancel, Back); the rest on the primary action.
              [...(root?.querySelectorAll<HTMLElement>('.ui-dialog-foot button:not(:disabled)') ?? [])].at(alert ? 0 : -1);
            if (first === undefined) return;
            event.preventDefault();
            first.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            // Something took the focus as the dialog handed over to it (Add zone's search field): leave it there, and
            // keep the opener for that to give the focus back to when it closes.
            held = null;
            const active = document.activeElement;
            if (active instanceof HTMLElement && active !== document.body) {
              if (opener !== null) held = { opener, to: active };
              return;
            }
            // Without scrolling: an opener on the board sits in React Flow's overflow-hidden pane, and scrolling that
            // would slide the board out from under its own view.
            if (opener?.isConnected) opener.focus({ preventScroll: true });
          }}
          // Radix hears Esc before the field it is pressed in does, so a field with an Esc of its own says so.
          onEscapeKeyDown={(event) => event.target instanceof Element && event.target.matches('[data-own-escape]') && event.preventDefault()}
          // An alertdialog wants an answer; and a click on a toast (a Retry raised meanwhile) never throws the dialog away.
          onPointerDownOutside={(event) => (alert || onToast(event.target)) && event.preventDefault()}
          onInteractOutside={(event) => (alert || onToast(event.target)) && event.preventDefault()}
        >
          {body}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

/**
 * ⌘↵ in a form. It is heard on the way down to the control, so that a button or a menu doesn't take it as its own ↵,
 * and a card opened over the dialog, which keeps its keys from the board, still passes it on. With `bodyOnly`, the
 * dialog's header and footer keep it.
 */
export function submitOnKey(event: KeyboardEvent<HTMLFormElement>, bodyOnly: boolean) {
  if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
  if (bodyOnly && event.target instanceof Element && event.target.closest('.ui-dialog-head, .ui-dialog-foot') !== null) return;
  event.preventDefault();
  event.stopPropagation();
  const form = event.currentTarget;
  // A field that keeps what is typed only as it is left (a typed model id) keeps it first.
  if (event.target instanceof HTMLElement && event.target.matches('[data-own-escape]')) flushSync(() => (event.target as HTMLElement).blur());
  form.requestSubmit();
}

/**
 * What a dialog gives focus back to when it closes: what had focus when it opened, or, for a menu's row (gone once the
 * menu closes), the button that opened the menu.
 */
function openerOf(active: Element | null): HTMLElement | null {
  const menu = active?.closest('[role="menu"]');
  const trigger = menu ? document.getElementById(menu.getAttribute('aria-labelledby') ?? '') : active;
  return trigger instanceof HTMLElement ? trigger : null;
}

/** A dialog that closed onto another element that already had the focus: its opener, and the element it handed on to. */
let held: { opener: HTMLElement; to: HTMLElement } | null = null;

/**
 * The opener of a dialog that closed to hand the focus on to something inside `within` (Add zone), for that to give
 * the focus back to when it closes. Once, and only if the dialog handed on to `within` and the opener is still there.
 */
export function takeHeldOpener(within: Element): HTMLElement | null {
  const taken = held;
  held = null;
  return taken !== null && taken.opener.isConnected && within.contains(taken.to) ? taken.opener : null;
}

const onToast = (target: EventTarget | null) => target instanceof Element && target.closest('.ui-toasts') !== null;
