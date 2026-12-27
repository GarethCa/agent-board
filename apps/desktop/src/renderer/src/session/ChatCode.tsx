import { useRef, type ReactNode } from 'react';
import { toText } from 'hast-util-to-text';
import type { Element } from 'hast';
import { CopyText } from './CopyText';
import { useEdges } from './use-edges';

/** A code block in a message: its language as the agent wrote it, Copy, and the code in a box that scrolls sideways. */
export function ChatCode({ node, children }: { node?: Element; children?: ReactNode }) {
  const code = node?.children.find((child): child is Element => child.type === 'element' && child.tagName === 'code');
  const language = fenceLanguage(code);
  const box = useRef<HTMLPreElement>(null);
  useEdges(box);
  return (
    <figure className="chat-code" data-testid="chat-code">
      <figcaption>
        <span>{language ?? 'text'}</span>
        <CopyText name={language === undefined ? 'code' : `${language} code`} text={() => (code === undefined ? '' : toText(code, { whitespace: 'pre' }).replace(/\n$/, ''))} />
      </figcaption>
      {/* Focusable, so the keyboard can scroll it. */}
      <pre ref={box} tabIndex={0}>
        {children}
      </pre>
    </figure>
  );
}

/** The language after the fence, whether or not the app can highlight it. */
export function fenceLanguage(code: Element | undefined): string | undefined {
  const classes = code?.properties.className;
  const named = Array.isArray(classes) ? classes.find((name) => String(name).startsWith('language-')) : undefined;
  return named === undefined ? undefined : String(named).slice('language-'.length);
}
