import { createContext, memo, useContext, useEffect, useRef, type ComponentType, type CSSProperties } from 'react';
import { NodeToolbar, Position, useReactFlow, type EdgeTypes, type NodeProps, type NodeTypes } from '@xyflow/react';
import { MAX_WHITEBOARD_TITLE, type Agent, type WhiteboardAgentData, type WhiteboardBlockData, type WhiteboardPenData, type WhiteboardSectionData } from '@agent-board/daemon/protocol';
import { connectorPaint } from '../board-colors';
import { ConnectorEdge } from '../board/connectors/ConnectorEdge';
import { LineColors } from '../board/connectors/LineColors';
import { withConnectorHandles } from '../board/connectors/ConnectorHandles';
import { HarnessMark } from '../board/HarnessMark';
import { ItemActionsContext, useOnlySelected, type ItemNodeType } from '../board/items/items';
import { ItemResizer } from '../board/items/ItemHandles';
import { ImageNode } from '../board/items/ImageNode';
import { ShapeNode } from '../board/items/ShapeNode';
import { StickyNode } from '../board/items/StickyNode';
import { withRotation } from '../board/items/Rotatable';
import { DeleteButton, TextNode } from '../board/items/TextNode';
import { CodeCard, MarkdownCard } from './BlockCards';
import { CardEditor } from './CardEditor';
import { MermaidCard } from './MermaidCard';
import { authorName, inkOf, type Inks } from './sections';
import { penPath, type SheetOnlyNode } from './sheet-nodes';

/** The colour of each who drew on the sheet, for the dot on a card; without it, a card has no dot. */
export const SheetInksContext = createContext<Inks | undefined>(undefined);

/** The agents a sheet's chips name, and what a click on one does; without `open` a chip only shows its agent. */
export interface SheetAgents {
  agents: readonly Agent[];
  open?: ((agent: Agent) => void) | undefined;
}
export const SheetAgentsContext = createContext<SheetAgents>({ agents: [] });

/** The least any of them is resized to. */
const LEAST = 24;

/** What one of them has once it is selected on its own: handles to resize it, and its bar, with its colour if it has one. */
function Tools({ data: { item, editing }, selected, dragging, color }: Pick<NodeProps<SheetOnlyNode>, 'data' | 'selected' | 'dragging'> & { color?: string | null }) {
  const alone = useOnlySelected(selected);
  const { update, remove } = useContext(ItemActionsContext);
  return (
    <>
      {item.kind !== 'pen' && (
        <ItemResizer isVisible={alone} handleClassName="item-resize-handle" lineClassName="item-resize-line" minWidth={LEAST} minHeight={LEAST} onResizeEnd={(_event, { x, y, width, height }) => update({ id: item.id, x, y, width, height })} />
      )}
      {/* A section's is at its right, clear of its title. */}
      <NodeToolbar isVisible={alone && !dragging && editing !== true} position={Position.Top} align={item.kind === 'section' ? 'end' : 'center'} className="sticky-toolbar">
        {color !== undefined && <LineColors color={color} onPick={(next) => update({ id: item.id, data: { color: next } })} />}
        <DeleteButton onClick={() => remove(item.id)} />
      </NodeToolbar>
    </>
  );
}

const PenNode = memo(function PenNode({ data, selected, dragging }: NodeProps<SheetOnlyNode>) {
  const { item } = data;
  const { points, color, thickness } = item.data as unknown as WhiteboardPenData;
  const path = penPath(points);
  return (
    <>
      <svg className="whiteboard-pen" data-testid="whiteboard-pen" data-selected={selected || undefined} aria-hidden>
        {/* What the pointer takes hold of, wider than the stroke: never the empty paper in its box. */}
        <path d={path} className="whiteboard-pen-reach" />
        <path d={path} strokeWidth={thickness} style={color === null ? undefined : { stroke: connectorPaint(color) }} />
      </svg>
      <Tools data={data} selected={selected} dragging={dragging} color={color} />
    </>
  );
});

/** A section's title, typed in place: kept as it ends (Enter, or a click elsewhere), or as it was on Esc or left blank. */
function SectionTitleEditor({ nodeId, title, save }: { nodeId: string; title: string; save(title: string): void }) {
  const { updateNodeData } = useReactFlow<SheetOnlyNode>();
  const draft = useRef(title);
  const latest = useRef(save);
  latest.current = save;
  // Kept even when the sheet closes under it.
  useEffect(
    () => () => {
      const typed = draft.current.trim();
      if (typed !== '' && typed !== title) latest.current(typed);
    },
    // Only as it goes: the title it began with is the one typed over.
    [],
  );
  const end = () => updateNodeData(nodeId, { editing: false });
  return (
    <input
      className="whiteboard-section-title whiteboard-section-editor nodrag nopan nowheel"
      aria-label="Section title"
      defaultValue={title}
      maxLength={MAX_WHITEBOARD_TITLE}
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => {
        draft.current = event.target.value;
      }}
      onBlur={end}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'Escape') draft.current = title;
        end();
      }}
    />
  );
}

const SectionNode = memo(function SectionNode({ id, data, selected, dragging }: NodeProps<SheetOnlyNode>) {
  const { item, editing = false } = data;
  const { update } = useContext(ItemActionsContext);
  const { updateNodeData } = useReactFlow<SheetOnlyNode>();
  const { title, color } = item.data as unknown as WhiteboardSectionData;
  return (
    <section className="whiteboard-section" data-testid="whiteboard-section" data-selected={selected || undefined} aria-label={title} style={color === null ? undefined : ({ '--whiteboard-section-edge': connectorPaint(color) } as CSSProperties)}>
      {editing ? (
        <SectionTitleEditor nodeId={id} title={title} save={(typed) => update({ id: item.id, data: { title: typed } })} />
      ) : (
        <h3 className="whiteboard-section-title" onDoubleClick={() => updateNodeData(id, { editing: true })}>
          {title}
        </h3>
      )}
      <Tools data={data} selected={selected} dragging={dragging} color={color} />
    </section>
  );
});

const AgentChipNode = memo(function AgentChipNode({ data, selected, dragging }: NodeProps<SheetOnlyNode>) {
  const { sessionId, name: named } = data.item.data as unknown as Partial<WhiteboardAgentData>;
  const { agents, open } = useContext(SheetAgentsContext);
  const agent = agents.find((each) => each.sessionId === sessionId);
  // One just put there has no name of its own until it is saved.
  const name = agent?.name ?? named ?? 'Agent';
  const tools = <Tools data={data} selected={selected} dragging={dragging} />;
  const body = (
    <>
      {agent !== undefined && <HarnessMark harness={agent.harness} />}
      <span className="whiteboard-agent-name">{name}</span>
    </>
  );
  if (agent === undefined || open === undefined)
    return (
      <>
        <span className="whiteboard-agent" data-testid="whiteboard-agent" data-gone={agent === undefined || undefined} title={agent === undefined ? `${name} is no longer on the board` : undefined}>
          {body}
        </span>
        {tools}
      </>
    );
  return (
    <>
      <button
        type="button"
        className="whiteboard-agent"
        data-testid="whiteboard-agent"
        title={`Go to ${agent.name}`}
        // With Shift or ⌘ held the click picks the chip instead, as on anything else on the sheet.
        onClick={(event) => {
          if (!event.shiftKey && !event.metaKey && !event.ctrlKey) open(agent);
        }}
      >
        {body}
      </button>
      {tools}
    </>
  );
});

/** Double-clicked, or Enter pressed on it, a card is typed in. */
export const BlockNode = memo(function BlockNode({ id, data, selected, dragging }: NodeProps<SheetOnlyNode>) {
  const { item, editing = false } = data;
  const block = item.data as unknown as WhiteboardBlockData;
  const { openLink } = useContext(ItemActionsContext);
  const { updateNodeData } = useReactFlow<SheetOnlyNode>();
  const inks = useContext(SheetInksContext);
  const author = inks && { name: authorName(item.madeBy), ink: inkOf(inks, item.madeBy) };
  return (
    <>
      {/* Picked, it scrolls; otherwise the wheel is the sheet's. */}
      <figure
        className={selected ? 'whiteboard-block nowheel' : 'whiteboard-block'}
        data-testid="whiteboard-block"
        data-kind={item.kind}
        // Its code's colours are the page's, not a terminal's.
        data-chat-theme="match"
        onDoubleClick={!editing ? () => updateNodeData(id, { editing: true }) : undefined}
      >
        {item.kind === 'mermaid' ? (
          <MermaidCard nodeId={id} item={item} author={author} editing={editing} picked={selected} />
        ) : editing ? (
          <CardEditor nodeId={id} item={item} author={author} />
        ) : item.kind === 'markdown' ? (
          <MarkdownCard source={block.source} onOpenLink={openLink} author={author} />
        ) : (
          <CodeCard data={block} author={author} />
        )}
      </figure>
      <Tools data={data} selected={selected} dragging={dragging} />
    </>
  );
});

/** `Node` at its item's angle, with the handles a connector is drawn from and its ends are fixed to. */
const placed = (Node: ComponentType<NodeProps<SheetOnlyNode>>) => withRotation(withConnectorHandles(Node) as unknown as ComponentType<NodeProps<ItemNodeType>>);

// Module-level so React Flow never sees a new object and re-mounts every node. The board's own nodes are named here, not
// looked up in its kinds: one of those kinds draws a sheet.
export const SHEET_NODE_TYPES = {
  'item:shape': withRotation(withConnectorHandles(ShapeNode)),
  'item:sticky': withRotation(withConnectorHandles(StickyNode)),
  'item:text': withRotation(withConnectorHandles(TextNode)),
  'item:image': withRotation(withConnectorHandles(ImageNode)),
  pen: placed(PenNode),
  section: placed(SectionNode),
  agent: placed(AgentChipNode),
  block: placed(BlockNode),
} as NodeTypes;
export const SHEET_EDGE_TYPES: EdgeTypes = { connector: ConnectorEdge };
