// A whiteboard's Mermaid block: its diagram, its source, or both. The source is drawn apart from the window
// (main/mermaid-page.ts) and shown here as a picture, so nothing in it runs or loads.
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type SyntheticEvent } from 'react';
import { useReactFlow } from '@xyflow/react';
import { Hourglass, RefreshCw, Shapes, TriangleAlert, Workflow } from 'lucide-react';
import { opensAsDiagram } from '@agent-board/daemon/mermaid';
import type { WhiteboardBlockData, WhiteboardItem } from '@agent-board/daemon/protocol';
import type { MermaidLook, MermaidPicture } from '../../../shared/mermaid';
import type { FirstDrawings } from './first-drawing';
import { CopyText } from '../session/CopyText';
import { Button, Segmented } from '../ui';
import { Blank, CardHeader, type CardAuthor } from './BlockCards';
import { CardEditor, type CardTypingEnds } from './CardEditor';
import { createMermaidFollower, type MermaidShown } from './mermaid-follower';
import { ConvertContext } from './MermaidShapes';
import type { SheetOnlyNode } from './sheet-nodes';

/** The blocks waiting for their first drawing; undefined on a sheet that is only looked at. */
export const FirstDrawingContext = createContext<Pick<FirstDrawings, 'waits' | 'drawn'> | undefined>(undefined);

/** Picked, a card's buttons lie over the foot of its drawing: the room `whiteboard.css` leaves there, --space-12. */
const FOOT_ROOM = 48;

/** Tells a block's first drawing once its card shows it, as laid out, which the board's zoom does not change. */
function useFirstDrawing(blockId: string, picture: MermaidPicture | undefined, editing: boolean) {
  const first = useContext(FirstDrawingContext);
  const inCard = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    // Typed in, it is left alone: it would grow and shrink under the source.
    if (!first?.waits(blockId) || editing || picture === undefined) return;
    const card = inCard.current?.closest<HTMLElement>('.whiteboard-block');
    const image = card?.querySelector('img');
    if (!card || !image) return;
    first.drawn(blockId, picture, { width: card.offsetWidth - image.clientWidth, height: card.offsetHeight - image.clientHeight + FOOT_ROOM });
  }, [first, blockId, picture, editing]);
  return inCard;
}

type MermaidView = 'diagram' | 'source' | 'split';
const VIEWS = [
  { id: 'diagram', label: 'Diagram' },
  { id: 'source', label: 'Source' },
  { id: 'split', label: 'Split' },
] as const;

const scheme = (): MermaidLook => (document.documentElement.dataset.scheme === 'dark' ? 'dark' : 'light');
function followScheme(changed: () => void): () => void {
  const watch = new MutationObserver(changed);
  watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-scheme'] });
  return () => watch.disconnect();
}

function useMermaid(source: string) {
  const follower = useMemo(() => {
    const by = crypto.randomUUID();
    return createMermaidFollower({
      draw: (text, look, again) => window.agentBoard.mermaid.draw(text, look, by, again),
      withdraw: () => void window.agentBoard.mermaid.withdraw(by).catch(() => {}),
    });
  }, []);
  const look = useSyncExternalStore(followScheme, scheme);
  useEffect(() => follower.follow(source, look), [follower, source, look]);
  useEffect(() => follower.stop, [follower]);
  return { shown: useSyncExternalStore(follower.subscribe, follower.shown), onLost: follower.pictureLost, onAgain: follower.again };
}

/** The drawing, with what is wrong with its source, or that it waits, over its foot; `source` as text until there is one. */
export function Diagram({ source, shown: { picture, error, mistake, stopped, waiting, load }, onLost, onAgain }: { source: string; shown: MermaidShown; onLost?(): void; onAgain?(): void }) {
  return (
    <div className="whiteboard-card-body whiteboard-mermaid" data-testid="whiteboard-mermaid">
      {source.trim() === '' ? (
        <Blank />
      ) : picture === undefined ? (
        (error !== undefined || waiting) && <pre className="whiteboard-card-plain">{source}</pre>
      ) : (
        <img key={load} src={picture.url} width={picture.width} height={picture.height} alt="Mermaid diagram" draggable={false} data-stale={error !== undefined || undefined} onError={onLost} />
      )}
      {error !== undefined && (
        <div className="whiteboard-mermaid-error" role="status">
          <TriangleAlert aria-hidden />
          <div>
            {mistake ? 'There’s a mistake in the source.' : error}
            {picture !== undefined && ' This is the last drawing that worked.'}
            {mistake && <pre>{error}</pre>}
          </div>
          {stopped && (
            <Button
              className="nodrag"
              size="sm"
              icon={<RefreshCw />}
              onClick={(event) => {
                passFocusOn(event.currentTarget);
                onAgain?.();
              }}
              onDoubleClick={kept}
            >
              Try again
            </Button>
          )}
        </div>
      )}
      {waiting && (
        <p className="whiteboard-mermaid-waiting" role="status">
          <Hourglass aria-hidden />
          Waiting to be drawn
        </p>
      )}
    </div>
  );
}

const kept = (event: SyntheticEvent) => event.stopPropagation();

/** From a button that goes once pressed: to the source being typed in, or else the sheet. Left to fall, the next key would be the board's behind it. */
function passFocusOn(button: HTMLElement): void {
  const source = button.closest('.whiteboard-card-editor')?.querySelector<HTMLElement>('.whiteboard-card-source');
  (source ?? button.closest<HTMLElement>('.whiteboard-sheet'))?.focus({ preventScroll: true });
}

/** Turns `source` into shapes. For a kind that can't be, it says so before it is pressed. */
export function ConvertButton({ source, onConvert }: { source: string; onConvert(): void }) {
  const blank = source.trim() === '';
  const can = blank || opensAsDiagram(source);
  return (
    <Button
      size="sm"
      variant="primary"
      icon={<Shapes />}
      disabled={blank}
      // Not `disabled`, which would hide the tooltip saying why.
      aria-disabled={!can || undefined}
      tooltip={can ? undefined : 'Only flowcharts and class diagrams can be turned into shapes'}
      onClick={can ? onConvert : undefined}
    >
      Convert to shapes
    </Button>
  );
}

/** Picked, its header picks what it shows; in its source and split views it is typed in. */
export function MermaidCard({ nodeId, item, author, editing, picked }: { nodeId: string; item: WhiteboardItem; author: CardAuthor | undefined; editing: boolean; picked: boolean }) {
  const { source } = item.data as unknown as WhiteboardBlockData;
  const { updateNodeData } = useReactFlow<SheetOnlyNode>();
  const convert = useContext(ConvertContext);
  const [typed, setTyped] = useState(source);
  const [typedIn, setTypedIn] = useState<'source' | 'split'>('split');
  const current = editing ? typed : source;
  const { shown, onLost, onAgain } = useMermaid(current);
  const view: MermaidView = editing ? typedIn : 'diagram';
  const inCard = useFirstDrawing(item.id, shown.picture, editing);
  const pick = (next: MermaidView, typing?: CardTypingEnds) => {
    if (next === 'diagram') return typing?.end();
    setTypedIn(next);
    if (typing === undefined) updateNodeData(nodeId, { editing: true });
    else typing.focusSource();
  };
  const header = (typing?: CardTypingEnds) => (
    <CardHeader icon={<Workflow aria-hidden />} author={author}>
      <b>Mermaid</b>
      {(picked || editing) && (
        <span className="whiteboard-mermaid-views nodrag" onDoubleClick={kept}>
          <Segmented options={VIEWS} value={view} onChange={(next) => pick(next, typing)} aria-label="Show" />
        </span>
      )}
    </CardHeader>
  );
  const foot = (typing?: CardTypingEnds) => (picked || editing) && (
    <div className="whiteboard-mermaid-foot nodrag" onDoubleClick={kept}>
      {convert !== undefined && (
        <ConvertButton source={current} onConvert={() => convert(item.id, current, typing?.end)} />
      )}
      <CopyText label="Copy source" text={() => current} />
    </div>
  );
  const diagram = <Diagram source={current} shown={shown} onLost={onLost} onAgain={onAgain} />;
  if (editing)
    return (
      <CardEditor nodeId={nodeId} item={item} author={author} header={header} foot={foot} onDraft={setTyped}>
        {view === 'split' && diagram}
      </CardEditor>
    );
  return (
    <>
      {header()}
      {diagram}
      {foot()}
      <span ref={inCard} hidden />
    </>
  );
}
