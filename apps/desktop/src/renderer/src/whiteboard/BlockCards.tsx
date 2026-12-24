// A whiteboard's Markdown and code cards, drawn. An agent may have written what is in them, so a card only
// ever shows it: no raw HTML, nothing loaded, and a path is a name, not a link.
import { Component, useMemo, type ReactNode } from 'react';
import type { ElementContent } from 'hast';
import { Code } from 'lucide-react';
import type { WhiteboardBlockData } from '@agent-board/daemon/protocol';
import { Markdown } from '../session/Markdown';
import { codeLines, lineRange } from './code-lines';
import { MarkdownIcon } from './MarkdownIcon';

/** Who made a card, as the dot at the end of its header. */
export interface CardAuthor {
  name: string;
  ink: string;
}

export function CardHeader({ icon, author, children }: { icon: ReactNode; author: CardAuthor | undefined; children: ReactNode }) {
  return (
    <figcaption className="whiteboard-card-header">
      {icon}
      {children}
      {author !== undefined && <span className="whiteboard-card-author" role="img" aria-label={`By ${author.name}`} title={`By ${author.name}`} style={{ background: author.ink }} />}
    </figcaption>
  );
}

/** Draws `children`, or `source` as plain text when they can't be: one card's source never takes the sheet with it. Keyed on all it is drawn from, so a change is tried again. */
class DrawnOrPlain extends Component<{ source: string; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override render(): ReactNode {
    return this.state.failed ? <Plain source={this.props.source} /> : this.props.children;
  }
}

const Plain = ({ source }: { source: string }) => <pre className="whiteboard-card-plain">{source}</pre>;

/**
 * The most Markdown a card draws, and the most characters in it that may be markup. Reading it can take time that grows
 * with the square of those, and the window waits for it: written to be slow, 64 KB takes 20 s, and this under 0.1 s.
 */
const MAX_MARKDOWN = 8_000;
const MAX_MARKS = 1_500;
/** Lists and quotes begun inside each other on one line, this many deep: slower still, and nobody's writing. */
const DEEPLY_NESTED = /^(?:[ \t]*(?:>|[-+*][ \t]|\d{1,9}[.)][ \t])){15}/m;
const isTooMuch = (markdown: string) => markdown.length > MAX_MARKDOWN || markdown.replace(/[^*_[\]<`~|]/g, '').length > MAX_MARKS || DEEPLY_NESTED.test(markdown);

export const Blank = () => <p className="whiteboard-card-blank">Nothing in it yet</p>;

/** The header a card has, drawn or typed in. */
export const MarkdownHeader = ({ author }: { author?: CardAuthor | undefined }) => (
  <CardHeader icon={<MarkdownIcon />} author={author}>
    <b>Markdown</b>
  </CardHeader>
);

export function MarkdownCard({ source, onOpenLink, author }: { source: string; onOpenLink(url: string): void; author?: CardAuthor | undefined }) {
  return (
    <>
      <MarkdownHeader author={author} />
      <div className="whiteboard-card-body">
        {source.trim() === '' ? (
          <Blank />
        ) : isTooMuch(source) ? (
          <>
            <p className="whiteboard-card-too-much">Too much to draw, so shown as it is written</p>
            <Plain source={source} />
          </>
        ) : (
          <DrawnOrPlain key={source} source={source}>
            <Markdown text={source} onOpenLink={onOpenLink} />
          </DrawnOrPlain>
        )}
      </div>
    </>
  );
}

/** The header of a code card typed in: `children` are its fields. */
export const CodeHeader = ({ author, children }: { author?: CardAuthor | undefined; children: ReactNode }) => (
  <CardHeader icon={<Code aria-hidden />} author={author}>
    {children}
  </CardHeader>
);

export function CodeCard({ data, author }: { data: WhiteboardBlockData; author?: CardAuthor | undefined }) {
  const { source, language, path, startLine = 1 } = data;
  return (
    <>
      <CodeHeader author={author}>
        <span className="whiteboard-card-path" title={path || undefined}>
          {path || language || 'Code'}
        </span>
        {path !== undefined && path !== '' && source !== '' && <span className="whiteboard-card-range">{lineRange(source, startLine)}</span>}
      </CodeHeader>
      <div className="whiteboard-card-body whiteboard-card-code">
        {source.trim() === '' ? (
          <Blank />
        ) : (
          <DrawnOrPlain key={[language, path, source].join('\n')} source={source}>
            <Lines data={data} from={startLine} />
          </DrawnOrPlain>
        )}
      </div>
    </>
  );
}

function Lines({ data, from }: { data: WhiteboardBlockData; from: number }) {
  const { source, language, path } = data;
  const { lines, more } = useMemo(() => codeLines({ source, ...(language !== undefined && { language }), ...(path !== undefined && { path }) }), [source, language, path]);
  return (
    <pre className="chat-md">
      {lines.map((line, at) => (
        <div key={at} className="whiteboard-card-line" data-line={from + at}>
          <span>{line.map(coloured)}</span>
        </div>
      ))}
      {more > 0 && <div className="whiteboard-card-more">{more.toLocaleString('en-GB')} more lines</div>}
    </pre>
  );
}

/** A highlighted piece of a line. Its text is only ever text. */
function coloured(node: ElementContent, at: number): ReactNode {
  if (node.type === 'text') return node.value;
  if (node.type !== 'element') return null;
  const { className } = node.properties;
  return (
    <span key={at} className={Array.isArray(className) ? className.join(' ') : undefined}>
      {node.children.map(coloured)}
    </span>
  );
}
