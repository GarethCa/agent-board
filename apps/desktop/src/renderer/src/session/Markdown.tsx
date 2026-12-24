import { createContext, memo, useContext, type ReactNode } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { toText } from 'hast-util-to-text';
import type { Element, Root } from 'hast';
import { isWebUrl } from '@agent-board/daemon/web-url';
import { prefabDraftOfLink } from '@agent-board/daemon/protocol';
import type { Nodes as MdastNodes, PhrasingContent, Root as MdastRoot } from 'mdast';
import { remarkFindings } from '../doc/remark-findings';
import { FindingsTools } from '../doc/FindingsTools';
import { ChatCode } from './ChatCode';
import { ChatTable } from './ChatTable';
import { highlighted } from './highlight';

/** Highlights each fenced code block whose language the app knows, as `hljs-*` spans. */
function rehypeHighlight() {
  return (tree: Root) => {
    const visit = (node: Root | Element) => {
      for (const child of node.children) {
        if (child.type !== 'element') continue;
        const code = child.tagName === 'pre' ? child.children.find((inner): inner is Element => inner.type === 'element' && inner.tagName === 'code') : undefined;
        const language = code && languageOf(code);
        if (code && language !== undefined) code.children = highlighted(language, toText(code, { whitespace: 'pre' })) ?? code.children;
        else visit(child);
      }
    };
    visit(tree);
  };
}

/** The language a code element's `language-*` class names. */
function languageOf(code: Element): string | undefined {
  const classes = code.properties.className;
  const named = Array.isArray(classes) ? classes.find((name) => String(name).startsWith('language-')) : undefined;
  return named === undefined ? undefined : String(named).slice('language-'.length);
}

interface MarkdownProps {
  text: string;
  /**
   * `chat` (the default) is a message's density. `message` is an agent's message in a conversation: the same, with tables
   * that sort and copy and code blocks that name their language and copy. `read` is a document's: headings get ids and findings fold (see
   * remarkFindings), styled as `.doc-read`. `card` is the reading styles alone, for text lifted from a document. `cards` is an agent's message in the Cards look: the
   * chat's density and its own code blocks, with the tables that sort and copy.
   */
  variant?: 'chat' | 'message' | 'cards' | 'read' | 'card';
  /** Opens an https link in the OS browser. */
  onOpenLink(url: string): void;
}

/**
 * An agent's message as Markdown (CommonMark and GFM: tables, task lists, strikethrough, autolinks), with its code
 * blocks highlighted. Its text comes from outside the app, so nothing in it runs or loads: raw HTML is dropped, an
 * image shows only its alt text, and only an https link is a link, opened in the OS browser, besides the link to a
 * crew an agent drafted (written bare too), which opens it on its board. Memoised on its text: a
 * long transcript re-renders only what changed.
 */
export const Markdown = memo(function Markdown({ text, onOpenLink, variant = 'chat' }: MarkdownProps) {
  // The components are the same objects every render: a new one is a new element type, which would remount (and so
  // refold) every finding whenever the text changed.
  return (
    <OpenLink.Provider value={onOpenLink}>
      <div className={variant === 'chat' || variant === 'cards' ? 'chat-md' : variant === 'message' ? 'chat-md chat-words' : variant === 'read' ? 'doc-read' : 'doc-read doc-read-card'}>
        <ReactMarkdown
          remarkPlugins={variant === 'read' ? READ_PLUGINS : CHAT_PLUGINS}
          rehypePlugins={[rehypeHighlight]}
          skipHtml
          urlTransform={keepDraftLinks}
          components={variant === 'read' ? READ_COMPONENTS : variant === 'message' ? MESSAGE_COMPONENTS : variant === 'cards' ? CARDS_COMPONENTS : CHAT_COMPONENTS}
        >
          {text}
        </ReactMarkdown>
      </div>
    </OpenLink.Provider>
  );
});

/** How a link in the Markdown opens: the OS browser, as the Markdown's owner says. */
const OpenLink = createContext<(url: string) => void>(() => {});

const CHAT_COMPONENTS: Components = {
  a: ({ href, children }) => <Link href={href}>{children}</Link>,
  img: ({ alt }) => (alt ? <span className="chat-md-image">{alt}</span> : null),
  pre: ({ children }) => <pre className="chat-md-code">{children}</pre>,
  // A task list's boxes show what is done; they aren't for ticking here.
  input: ({ type, checked }) => (type === 'checkbox' ? <input type="checkbox" disabled checked={checked} /> : null),
};

const MESSAGE_COMPONENTS: Components = {
  ...CHAT_COMPONENTS,
  pre: ({ node, children }) => <ChatCode node={node}>{children}</ChatCode>,
  table: ({ node, children }) => <ChatTable node={node}>{children}</ChatTable>,
};

const CARDS_COMPONENTS: Components = {
  ...CHAT_COMPONENTS,
  table: MESSAGE_COMPONENTS.table,
};

const READ_COMPONENTS: Components = {
  ...CHAT_COMPONENTS,
  div: ({ node, className, children, ...rest }) =>
    className === 'findings-tools' ? (
      <FindingsTools count={Number(node?.properties.dataCount ?? 0)} />
    ) : (
      <div className={className} {...rest}>
        {children}
      </div>
    ),
  // A wide table scrolls sideways in its own box, not the page.
  table: ({ children }) => (
    <div className="read-table">
      <table>{children}</table>
    </div>
  ),
};

const DRAFT_LINK = /agent-board:\/\/draft\/[0-9a-f-]+/gi;

/**
 * Makes the link to a drafted crew, written bare in the text, a link: GFM autolinks only the web's schemes. Not in
 * code, nor inside a link already.
 */
function remarkDraftLinks() {
  return (tree: MdastRoot) => {
    const visit = (node: MdastNodes) => {
      if (!('children' in node) || node.type === 'link') return;
      node.children = (node.children as MdastNodes[]).flatMap((child): MdastNodes[] => {
        if (child.type !== 'text') {
          visit(child);
          return [child];
        }
        const parts: PhrasingContent[] = [];
        let from = 0;
        for (const match of child.value.matchAll(DRAFT_LINK)) {
          if (prefabDraftOfLink(match[0]) === undefined) continue;
          if (match.index > from) parts.push({ type: 'text', value: child.value.slice(from, match.index) });
          parts.push({ type: 'link', url: match[0], children: [{ type: 'text', value: match[0] }] });
          from = match.index + match[0].length;
        }
        if (parts.length === 0) return [child];
        if (from < child.value.length) parts.push({ type: 'text', value: child.value.slice(from) });
        return parts;
      }) as typeof node.children;
    };
    visit(tree);
  };
}

/** react-markdown's own rules for a link's address, which drop a scheme of the app's own: the draft link is kept. */
const keepDraftLinks = (url: string): string => (prefabDraftOfLink(url) === undefined ? defaultUrlTransform(url) : url);

const CHAT_PLUGINS = [remarkGfm, remarkDraftLinks];
const READ_PLUGINS = [remarkGfm, remarkFindings, remarkDraftLinks];

function Link({ href, children }: { href: string | undefined; children: ReactNode }) {
  const onOpenLink = useContext(OpenLink);
  const draft = href === undefined ? undefined : prefabDraftOfLink(href);
  if (draft !== undefined)
    return (
      <a
        href={href}
        title="Opens the draft on its board"
        onClick={(event) => {
          event.preventDefault();
          void window.agentBoard.windows.requestBoard({ kind: 'prefabDraft', id: draft });
        }}
      >
        {children}
      </a>
    );
  if (href === undefined || !isWebUrl(href)) return <>{children}</>;
  return (
    <a
      href={href}
      title={href}
      onClick={(event) => {
        event.preventDefault();
        onOpenLink(href);
      }}
    >
      {children}
    </a>
  );
}
