// A whiteboard's Mermaid, Markdown or code card typed in where it is: its source, and a code card's path, language and first line.
import { useContext, useEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from 'react';
import { useReactFlow } from '@xyflow/react';
import type { WhiteboardBlockData, WhiteboardItem } from '@agent-board/daemon/protocol';
import { ItemActionsContext, type ItemNodeType } from '../board/items/items';
import { CodeHeader, MarkdownHeader, type CardAuthor } from './BlockCards';
import { createCardTyping, type CardTyped } from './card-typing';

const SOURCES: Partial<Record<WhiteboardItem['kind'], { label: string; placeholder: string }>> = {
  mermaid: { label: 'Mermaid source', placeholder: 'flowchart LR\n  A[Start] --> B[Done]' },
  markdown: { label: 'Markdown', placeholder: '# A heading, a list, a table…' },
  code: { label: 'Code', placeholder: 'Paste or type a snippet' },
};

/** What a card's header and foot may ask of its typing. */
export interface CardTypingEnds {
  /** Ends it, as Esc does. */
  end(): void;
  /** Back to its source from a button. */
  focusSource(): void;
}

interface CardEditorProps {
  nodeId: string;
  item: WhiteboardItem;
  author: CardAuthor | undefined;
  /** What a Mermaid block has round its source and beside it (`children`). A press there is still in the card. */
  header?(typing: CardTypingEnds): ReactNode;
  foot?(typing: CardTypingEnds): ReactNode;
  children?: ReactNode;
  /** Hears the source as it is typed. */
  onDraft?(source: string): void;
}

/** Ends with Esc or a click elsewhere, keeping what was typed; one left with nothing in it goes. */
export function CardEditor({ nodeId, item, author, header, foot, children, onDraft }: CardEditorProps) {
  const { updateNodeData } = useReactFlow<ItemNodeType>();
  const actions = useContext(ItemActionsContext);
  const latest = useRef(actions);
  latest.current = actions;
  const [typing] = useState(() =>
    createCardTyping({
      data: item.data as unknown as WhiteboardBlockData,
      save: (edit) => latest.current.update({ id: item.id, data: edit }),
      remove: () => latest.current.remove(item.id, { abandoned: true }),
    }),
  );
  const [typed, setTyped] = useState(typing.typed);
  useEffect(() => onDraft?.(typed.source), [typed.source, onDraft]);
  /** What was typed or pasted last was more than a card holds, and was left out. */
  const [tooLong, setTooLong] = useState(false);
  const source = useRef<HTMLTextAreaElement>(null);
  const end = () => {
    if (typing.finish()) updateNodeData(nodeId, { editing: false });
  };
  const ends: CardTypingEnds = { end, focusSource: () => source.current?.focus() };
  const type = (change: Partial<CardTyped>) => {
    setTooLong(!typing.type(change));
    setTyped(typing.typed);
  };
  // As typing begins only: coming back from another app, the caret is where it was left.
  useEffect(() => source.current?.setSelectionRange(source.current.value.length, source.current.value.length), []);
  // Saved too when the window goes, as no blur comes then, or the sheet closes under it.
  useEffect(() => {
    window.addEventListener('pagehide', typing.flush);
    return () => {
      window.removeEventListener('pagehide', typing.flush);
      typing.flush();
    };
  }, [typing]);
  return (
    <div
      className="whiteboard-card-editor nodrag nopan nowheel"
      // On a button of its header or foot too, a key is the card's: the sheet's would delete or move it.
      data-keys-own
      onBlur={(event: FocusEvent<HTMLDivElement>) => {
        // From one of its fields to another it is still typed in, and so it is in another app: the focus comes back here.
        if (event.currentTarget.contains(event.relatedTarget)) return;
        if (!document.hasFocus()) typing.flush();
        else end();
      }}
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
        const ends = event.key === 'Escape' || (event.key === 'Enter' && event.target instanceof HTMLInputElement);
        if (event.nativeEvent.isComposing || !ends) return;
        event.preventDefault();
        (event.target as HTMLElement).blur();
      }}
    >
      {item.kind === 'code' ? (
        <CodeHeader author={author}>
          {FIELDS.map(({ name, label, placeholder, maxLength }) => (
            <input
              key={name}
              className="whiteboard-card-field"
              data-field={name}
              aria-label={label}
              placeholder={placeholder}
              maxLength={maxLength}
              value={typed[name]}
              spellCheck={false}
              onChange={(event) => type({ [name]: event.target.value })}
            />
          ))}
        </CodeHeader>
      ) : (
        (header?.(ends) ?? <MarkdownHeader author={author} />)
      )}
      <div className="whiteboard-card-typed">
        <textarea
          ref={source}
          className="whiteboard-card-source"
          aria-label={SOURCES[item.kind]?.label}
          placeholder={SOURCES[item.kind]?.placeholder}
          value={typed.source}
          spellCheck={item.kind === 'markdown'}
          autoFocus
          onChange={(event) => type({ source: event.target.value })}
        />
        {children}
      </div>
      {tooLong && (
        <p className="whiteboard-card-too-long" role="alert">
          Left out: a card holds up to 64 KB
        </p>
      )}
      {foot?.(ends)}
    </div>
  );
}

const FIELDS: { name: Exclude<keyof CardTyped, 'source'>; label: string; placeholder: string; maxLength: number }[] = [
  { name: 'path', label: 'File path', placeholder: 'File path', maxLength: 1_000 },
  { name: 'startLine', label: 'First line', placeholder: 'Line', maxLength: 9 },
  { name: 'language', label: 'Language', placeholder: 'Language', maxLength: 40 },
];
