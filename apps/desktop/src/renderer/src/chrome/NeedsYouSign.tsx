import { useLayoutEffect, useRef, useState } from 'react';
import { useWindowOver, type WindowOver } from '../board/window-over';
import { tokenNumber } from '../theme';
import { signTop, signWords } from './needs-you-sign';

/**
 * Who needs you, here and on other boards, in words, while a window is over the board and the pill that says so has faded with the other controls
 *: a sign, not a button. In the corner over the dimmed board, above the window where it reaches that far,
 * and left out where it leaves no room there.
 */
export function NeedsYouSign({ here, elsewhere }: { here: number; elsewhere: number }) {
  const front = useWindowOver();
  const words = signWords(here, elsewhere);
  return front === undefined || words === undefined ? null : <Sign front={front} words={words} />;
}

function Sign({ front, words }: { front: WindowOver; words: string }) {
  const over = front.element;
  const sign = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState<number>();
  useLayoutEffect(() => {
    const own = sign.current;
    if (own === null) return;
    // By their offsets on the board, which the window's scale as it opens doesn't change. (A pop-up's are in its scrim, which fills the board.)
    const measure = () => {
      const middle = tokenNumber('--island-inset') + tokenNumber('--island-height') / 2;
      setTop(signTop({ x: own.offsetLeft, width: own.offsetWidth, height: own.offsetHeight }, middle, { x: over.offsetLeft, y: over.offsetTop, width: over.offsetWidth, height: over.offsetHeight }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const each of [own, over, over.offsetParent]) if (each !== null) observer.observe(each);
    return () => observer.disconnect();
  }, [over]);
  return (
    <div ref={sign} className="needs-you-sign" data-testid="needs-you-sign" data-over={front.kind} data-no-room={top === undefined || undefined} style={{ top }}>
      <span className="needs-you-dot" aria-hidden />
      {words}
    </div>
  );
}
