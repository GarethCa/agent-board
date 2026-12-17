import { useRef, type ReactNode } from 'react';
import { Bot, Frame, Hand, History, Image, MousePointer2, MoveUpRight, PenLine, StickyNote, Type } from 'lucide-react';
import type { Agent } from '@agent-board/daemon/protocol';
import { HarnessMark } from '../board/HarnessMark';
import { ShapeTool } from '../chrome/ShapeTool';
import { Island, IslandSeparator, Menu, ToolButton } from '../ui';
import type { DrawTool } from './sheet-drawing';

/** What the pointer does on the sheet: picks and moves things, pans, or draws one. */
export type SheetTool = 'select' | 'pan' | DrawTool;

const TOOLS: Partial<Record<SheetTool, { label: string; icon: ReactNode; hint?: string }>> = {
  select: { label: 'Select', icon: <MousePointer2 /> },
  sticky: { label: 'Sticky note', icon: <StickyNote />, hint: 'Sticky note: click where it goes' },
  text: { label: 'Text', icon: <Type />, hint: 'Text: click, then type' },
  connector: { label: 'Connector', icon: <MoveUpRight />, hint: 'Connector: drag from one thing to another' },
  pen: { label: 'Pen', icon: <PenLine />, hint: 'Pen: draw freely' },
  section: { label: 'Section', icon: <Frame />, hint: 'Section: drag round what goes in it' },
  pan: { label: 'Pan', icon: <Hand />, hint: 'Pan: drag the paper' },
};

interface SheetToolbarProps {
  tool: SheetTool;
  onTool(tool: SheetTool): void;
  /** A shape is picked, for the next drag to draw: the sheet has its keys back. */
  onShapePicked(): void;
  agents: readonly Agent[];
  onImages(files: File[]): void;
  onAgent(agent: Agent): void;
  /** Shows the history in the tools' place: on a narrow sheet, where it is folded to its icon among them. */
  onHistory: (() => void) | undefined;
}

/** The sheet's tools, floating at its foot. Each draws one thing and gives way to Select, but the pen, which stays. */
export function SheetToolbar({ tool, onTool, onShapePicked, agents, onImages, onAgent, onHistory }: SheetToolbarProps) {
  const files = useRef<HTMLInputElement>(null);
  const pick = (id: SheetTool) => {
    const { label, icon, hint } = TOOLS[id]!;
    return <ToolButton label={label} icon={icon} {...(hint !== undefined && { hint })} pressed={tool === id} onClick={() => onTool(tool === id ? 'select' : id)} />;
  };
  return (
    <Island className="whiteboard-toolbar" role="toolbar" aria-label="Drawing tools" data-testid="whiteboard-toolbar">
      {pick('select')}
      <IslandSeparator />
      <ShapeTool armed={tool === 'shape'} onTool={(next) => onTool(next ?? 'select')} surface="sheet" side="top" onArmed={onShapePicked} />
      {pick('sticky')}
      {pick('text')}
      {pick('connector')}
      {pick('pen')}
      {pick('section')}
      <ToolButton label="Image" icon={<Image />} hint="Add an image, or drop or paste one" onClick={() => files.current?.click()} />
      <Menu
        side="top"
        align="center"
        entries={agents.map((agent) => ({ id: agent.sessionId, label: agent.name, icon: <HarnessMark harness={agent.harness} />, onSelect: () => onAgent(agent) }))}
      >
        <ToolButton label="Agent chip" icon={<Bot />} hint="Agent chip: a link to an agent" disabled={agents.length === 0} />
      </Menu>
      <IslandSeparator />
      {pick('pan')}
      {onHistory !== undefined && <ToolButton className="whiteboard-history-unfold" label="History" icon={<History />} hint="History: who changed what, and undo a change" onClick={onHistory} />}
      <input
        ref={files}
        type="file"
        hidden
        multiple
        accept="image/png,image/jpeg,image/gif,image/webp"
        data-testid="whiteboard-image-file"
        onChange={(event) => {
          onImages([...(event.target.files ?? [])]);
          // The same file picked again is a change too.
          event.target.value = '';
        }}
      />
    </Island>
  );
}
