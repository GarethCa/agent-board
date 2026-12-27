const FLASHED = 'data-chat-jumped';

/** Flashes what a press or a search has just shown, in the places whose styles say how (`chat-jumped`). */
export function flash(target: Element): void {
  target.removeAttribute(FLASHED);
  // Read between the two, for the flash to start again on what was flashed before.
  void (target as HTMLElement).offsetWidth;
  target.setAttribute(FLASHED, '');
}

/** The same, for what may be hidden and shown again: the mark goes as the flash ends, or showing it would play it again. */
export function flashOnce(target: Element): void {
  flash(target);
  const playing = () => target.getAnimations().find((each) => each instanceof CSSAnimation && each.animationName === 'chat-jumped');
  const clear = () => {
    // Not while a later press flashes it, which ends this one early.
    if (!playing()) target.removeAttribute(FLASHED);
  };
  const played = playing();
  if (played) played.finished.then(clear, clear);
  else clear();
}
