/**
 * Whether ⌘[ and ⌘], pressed at `target`, step through a whiteboard's sections: on a sheet with more than one,
 * and on any presented. The window's own uses of those keys leave them be then.
 */
export const stepsSections = (target: EventTarget | null): boolean => target instanceof Element && target.closest('.whiteboard-sheet')?.querySelector('[data-steps]') != null;
