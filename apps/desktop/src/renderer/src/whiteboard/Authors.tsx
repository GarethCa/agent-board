import { Fragment, type CSSProperties } from 'react';
import { useStore, ViewportPortal } from '@xyflow/react';
import type { WhiteboardItem } from '@agent-board/daemon/protocol';
import { rotatedBounds } from '../geometry';
import { authorName, inkOf, outlineOf, signaturesOf, whenDrawn, type Inks } from './sections';
import { isNarrow, noteSide } from './sheet-view';

/** Most authors signed for by name; the rest are counted. */
const MAX_SIGNED = 5;

/** "you", in the middle of a line. */
const called = (key: string, name: string): string => (key === 'user' ? 'you' : name);

/**
 * Who drew `items`, the ones in the section shown, each in their own ink: in a line under the tabs of a narrow sheet,
 * which gives its place to the bar of a thing `picked`.
 */
export function SignatureCorner({ items, section, inks, picked }: { items: readonly WhiteboardItem[]; section: string | undefined; inks: Inks; picked: boolean }) {
  const narrow = useStore((state) => isNarrow(state.width));
  const all = signaturesOf(items);
  if (narrow) return picked ? null : <SignatureLine items={items} inks={inks} underTabs />;
  if (all.length === 0) return null;
  // You are last, and always signed for.
  const signed = all.length <= MAX_SIGNED ? all : [...all.slice(0, MAX_SIGNED - 1), all.at(-1)!];
  return (
    <div className="whiteboard-signature" data-testid="whiteboard-signature">
      <small>{section === undefined ? 'Drawn here by' : `Drawn in ${section} by`}</small>
      {signed.map(({ key, name, count }) => (
        <span key={key} style={{ color: inks.get(key) }}>
          {called(key, name)} · {count} {count === 1 ? 'item' : 'items'}
        </span>
      ))}
      {all.length > signed.length && <small>and {all.length - signed.length} more</small>}
    </div>
  );
}

/** The same in a line, as at the foot of a tile's picture of a sheet. With no room for every name, yours is still whole. */
export function SignatureLine({ items, inks, underTabs = false }: { items: readonly WhiteboardItem[]; inks: Inks; underTabs?: boolean }) {
  const all = signaturesOf(items);
  if (all.length === 0) return null;
  const you = all.find(({ key }) => key === 'user');
  const agents = all.filter((each) => each !== you);
  return (
    <p className="whiteboard-signature-line" data-under-tabs={underTabs || undefined} data-testid="whiteboard-signature-line">
      {agents.length > 0 && (
        <span className="whiteboard-signature-agents">
          {agents.map(({ key, name }, at) => (
            <Fragment key={key}>
              {at > 0 && ' & '}
              <span style={{ color: inks.get(key) }}>{name}</span>
            </Fragment>
          ))}
        </span>
      )}
      {you !== undefined && (
        <span className="whiteboard-signature-you">
          {agents.length > 0 && ' & '}
          <span style={{ color: inks.get(you.key) }}>{you.name}</span>
        </span>
      )}
    </p>
  );
}

/**
 * Round each of `outlined`, an outline in an ink: its author's, with who drew it and when beside it, or `ink` alone. A
 * line's is its ring, which goes where the line does (`ringed`).
 */
export function AuthorOutlines({ outlined, items, inks, ink }: { outlined: readonly WhiteboardItem[]; items: readonly WhiteboardItem[]; inks: Inks; ink?: string | undefined }) {
  const x = useStore((state) => state.transform[0]);
  const zoom = useStore((state) => state.transform[2]);
  const width = useStore((state) => state.width);
  return (
    <ViewportPortal>
      {outlined.map((item) => {
        const box = outlineOf(item, items);
        if (box === undefined) return null;
        const style = { '--whiteboard-ink': ink ?? inkOf(inks, item.madeBy), '--whiteboard-unzoom': 1 / zoom } as CSSProperties;
        const bounds = rotatedBounds(box, box.rotation);
        const side = noteSide(bounds, { x, zoom }, width);
        return (
          <Fragment key={item.id}>
            {item.kind !== 'connector' && (
              <div
                className="whiteboard-outline"
                data-testid="whiteboard-outline"
                style={{ ...style, width: box.width, height: box.height, transform: `translate(${box.x}px, ${box.y}px) rotate(${box.rotation}deg)` }}
              />
            )}
            {ink === undefined && (
              <div
                className="whiteboard-drawn-by"
                data-testid="whiteboard-drawn-by"
                data-side={side}
                style={{ ...style, left: side === 'right' ? bounds.x + bounds.width : bounds.x, top: side === 'under' ? bounds.y + bounds.height : bounds.y }}
              >
                {authorName(item.madeBy)}, {whenDrawn(item.madeAt, new Date())}
              </div>
            )}
          </Fragment>
        );
      })}
    </ViewportPortal>
  );
}
