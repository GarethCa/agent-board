import { useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';

/** How long the button says how the copy went. */
const SAID_FOR = 1600;

export const COPY_WORDS = { done: 'Copied', failed: "Can't copy here" } as const;

/** Copying `text()`, and what to say of it: how it went, for a moment, and `label` otherwise. */
export function useCopy(label: string, text: () => string) {
  const [said, setSaid] = useState<keyof typeof COPY_WORDS | 'idle'>('idle');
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
  return { said, copy, icon: said === 'done' ? <Check aria-hidden /> : <Copy aria-hidden />, words: <span aria-live="polite">{said === 'idle' ? label : COPY_WORDS[said]}</span> };
}

/**
 * Copies a piece of a message: a table, a code block. The button itself says how it went, since a kept chat has no
 * toasts. `name` is what it copies, for screen readers; `label` what the button says until pressed, for a second way to
 * copy the same thing ("Copy for spreadsheet"), which then needs no name.
 */
export function CopyText({ name, label = 'Copy', text }: { name?: string; label?: string; text: () => string }) {
  const { said, copy, icon, words } = useCopy(label, text);
  return (
    <button type="button" className="chat-quiet" data-said={said} onClick={copy}>
      {icon}
      {words}
      {said === 'idle' && name !== undefined && <span className="visually-hidden"> {name}</span>}
    </button>
  );
}
