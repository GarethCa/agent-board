import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { ChevronDown } from 'lucide-react';
import { MessageText } from './chat-parts';
import { hidesLines, isLong } from './long-text';

/**
 * A message's text, folded past `lines` of them, with Show all. Its first `skill` characters are a skill's name, marked.
 */
export function LongText({ of, text, lines, skill = 0 }: { of: 'agent' | 'user'; text: string; lines: number; skill?: number }) {
  const [open, setOpen] = useState(false);
  // Long by its lines until it shows how many it takes at the width the chat has: folded to the clamp, it overflows it.
  const [overflows, setOverflows] = useState(() => isLong(text, lines));
  const long = open || overflows;
  const textRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = textRef.current;
    if (!element || open) return;
    const measure = () => setOverflows(hidesLines(element));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, open]);
  return (
    <>
      <div ref={textRef} className={`chat-long chat-${of}-text`} data-collapsed={!open} style={{ '--chat-lines': lines } as CSSProperties}>
        {skill > 0 && (
          <span className="chat-skill" data-testid="chat-skill">
            {text.slice(0, skill)}
          </span>
        )}
        {text.length > skill && <MessageText text={text.slice(skill)} />}
      </div>
      {long && (
        <button type="button" className={`chat-more chat-${of}-more`} aria-expanded={open} data-testid={`chat-${of}-more`} onClick={() => setOpen(!open)}>
          {open ? 'Show less' : 'Show all'}
          <ChevronDown aria-hidden data-open={open} />
        </button>
      )}
    </>
  );
}
