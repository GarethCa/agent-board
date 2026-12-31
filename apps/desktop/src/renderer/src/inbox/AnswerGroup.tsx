import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ANSWERS_AFTER_MS, answerGuard } from './answer-guard';

/**
 * The buttons that answer a question, round every Allow and Deny in the app, and each other button that decides
 * something and can come up under the pointer: a press counts only if it was meant for this question (`answerGuard`). One that doesn't count never reaches its button, which stays ready for the next.
 * Key it, or what it is in, by what is asked, so each question starts afresh. With no `className`, its buttons are laid
 * out as if it weren't there.
 */
export function AnswerGroup({ className = 'answer-in-place', label = 'Answers', children }: { className?: string; label?: string; children: ReactNode }) {
  const [guard] = useState(answerGuard);
  const [settled, setSettled] = useState(false);
  const group = useRef<HTMLSpanElement>(null);
  // Heard on the document, as a run of presses that ends here may have begun on something else.
  useEffect(() => {
    const document = group.current!.ownerDocument;
    const onDown = (event: MouseEvent) => guard.down(event.detail, group.current?.contains(event.target as Node) === true);
    document.addEventListener('mousedown', onDown, true);
    return () => document.removeEventListener('mousedown', onDown, true);
  }, [guard]);
  useEffect(() => {
    const timer = setTimeout(() => {
      guard.settle();
      setSettled(true);
    }, ANSWERS_AFTER_MS);
    return () => clearTimeout(timer);
  }, [guard]);
  return (
    <span
      ref={group}
      className={className}
      role="group"
      aria-label={label}
      aria-disabled={!settled || undefined}
      onKeyDownCapture={(event) => {
        const typed = event.key === ' ' && (event.target as Element).matches('input, textarea');
        if ((event.key !== 'Enter' && event.key !== ' ') || typed) return;
        if (!event.repeat) return guard.key();
        // One held from whatever had the keyboard before presses nothing.
        event.preventDefault();
        event.stopPropagation();
      }}
      onClickCapture={(event) => {
        if (guard.takes(event.detail)) return;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {children}
    </span>
  );
}
