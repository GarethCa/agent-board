/**
 * Whether a press outside the Needs-you popover was on a toast (a dismissal's or an accept's Undo), which keeps the
 * popover open. The popover hears of the press only on the click that follows, when an Undo has already taken its
 * toast away, so the press itself is noted as it starts.
 */
export function toastPresses() {
  let pressed = false;
  const onToast = (target: EventTarget | null) => typeof (target as Element | null)?.closest === 'function' && (target as Element).closest('.ui-toasts') !== null;
  return {
    /** Notes where a press starts. */
    note(target: EventTarget | null): void {
      pressed = onToast(target);
    },
    /** Whether an interaction outside the popover leaves it open. The press noted is used up. */
    keepsOpen(target: EventTarget | null): boolean {
      const keeps = pressed || onToast(target);
      pressed = false;
      return keeps;
    },
  };
}
