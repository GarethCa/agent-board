/** Whether a press outside a popover, as Radix tells of one, was inside `element`. */
export function pressedIn(event: Event, element: Element | null): boolean {
  const pressed = (event as CustomEvent<{ originalEvent?: Event } | null>).detail?.originalEvent?.target ?? event.target;
  return pressed instanceof Node && element !== null && element.contains(pressed);
}
