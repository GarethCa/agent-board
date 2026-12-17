import { useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';

/** How long the button says how the copy went. */
const SAID_FOR = 1600;

const WORDS = { idle: 'Copy', done: 'Copied', failed: "Can't copy here" } as const;

/**
 * Copies a piece of a message: a table, a code block. The button itself says how it went, since a kept chat has no
 * toasts. `name` is what it copies, for screen readers.
 */
export function CopyText({ name, text }: { name: string; text: () => string }) {
  const [said, setSaid] = useState<keyof typeof WORDS>('idle');
  useEffect(() => {
    if (said === 'idle') return undefined;
    const back = setTimeout(() => setSaid('idle'), SAID_FOR);
    return () => clearTimeout(back);
  }, [said]);
  const copy = (): void =>
    void navigator.clipboard.writeText(text()).then(
      () => setSaid('done'),
      () => setSaid('failed'),
    );
  return (
    <button type="button" className="chat-quiet" data-said={said} onClick={copy}>
      {said === 'done' ? <Check aria-hidden /> : <Copy aria-hidden />}
      <span aria-live="polite">{WORDS[said]}</span>
      {said === 'idle' && <span className="visually-hidden"> {name}</span>}
    </button>
  );
}
