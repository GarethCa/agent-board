import { useRef, type ReactNode } from 'react';
import { Bot, Code, Ellipsis, Frame, Hand, History, Image, MousePointer2, MoveUpRight, PenLine, StickyNote, Type, Workflow } from 'lucide-react';
import type { Agent } from '@agent-board/daemon/protocol';
import { HarnessMark } from '../board/HarnessMark';
import { ShapeTool } from '../chrome/ShapeTool';
import { Island, IslandSeparator, Menu, ToolButton, type MenuEntry } from '../ui';
import { MarkdownIcon } from './MarkdownIcon';
import type { DrawTool } from './sheet-drawing';

/** What the pointer does on the sheet: picks and moves things, pans, or draws one. */
export type SheetTool = 'select' | 'pan' | DrawTool;

/** Each tool, and how it is used. */
const TOOLS: Partial<Record<SheetTool, { label: string; icon: ReactNode; how?: string }>> = {
  select: { label: 'Select', icon: <MousePointer2 /> },
  sticky: { label: 'Sticky note', icon: <StickyNote />, how: 'Click where it goes' },
  text: { label: 'Text', icon: <Type />, how: 'Click, then type' },
  connector: { label: 'Connector', icon: <MoveUpRight />, how: 'Drag from one thing to another' },
  pen: { label: 'Pen', icon: <PenLine />, how: 'Draw freely' },
  section: { label: 'Section', icon: <Frame />, how: 'Drag round what goes in it' },
  mermaid: { label: 'Mermaid', icon: <Workflow />, how: 'Click, then write or paste a diagram' },
  markdown: { label: 'Markdown', icon: <MarkdownIcon />, how: 'Click, then write' },
  code: { label: 'Code', icon: <Code />, how: 'Click, then paste a snippet' },
  pan: { label: 'Pan', icon: <Hand />, how: 'Drag the paper' },
};
const IMAGE = { label: 'Image', icon: <Image />, hint: 'Add an image, or drop or paste one' };
const AGENT_CHIP = { label: 'Agent chip', icon: <Bot />, how: 'A link to an agent' };
/** The tools a narrow sheet has in its More menu, with Image and Agent chip: a row there has no room for them. */
const IN_MORE = ['mermaid', 'markdown', 'code'] as const satisfies readonly SheetTool[];

/** A tool's tooltip: its name, then how it is used. */
const hintOf = ({ label, how }: { label: string; how?: string }): string => (how === undefined ? label : `${label}: ${how.charAt(0).toLowerCase()}${how.slice(1)}`);

const agentRows = (agents: readonly Agent[], onAgent: (agent: Agent) => void): MenuEntry[] =>
  agents.map((agent) => ({ id: agent.sessionId, label: agent.name, icon: <HarnessMark harness={agent.harness} />, onSelect: () => onAgent(agent) }));

/** The rows of a narrow sheet's More menu: its tools, each with how it is used under it. */
export function moreRows({ tool, onTool, agents, onAgent, onImage }: Pick<SheetToolbarProps, 'tool' | 'onTool' | 'agents' | 'onAgent'> & { onImage(): void }): MenuEntry[] {
  return [
    ...IN_MORE.map((id) => {
      const { label, icon, how } = TOOLS[id]!;
      return { label, icon, hint: how, checked: tool === id, onSelect: () => onTool(id) };
    }),
    'separator',
    { ...IMAGE, onSelect: onImage },
    { label: AGENT_CHIP.label, icon: AGENT_CHIP.icon, hint: AGENT_CHIP.how, disabled: agents.length === 0, entries: agentRows(agents, onAgent) },
  ];
}

export interface SheetToolbarProps {
  /** Whether the sheet is narrow, with its less used tools in a menu. */
  narrow: boolean;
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
export function SheetToolbar({ narrow, tool, onTool, onShapePicked, agents, onImages, onAgent, onHistory }: SheetToolbarProps) {
  const files = useRef<HTMLInputElement>(null);
  const pick = (id: SheetTool) => {
    const { label, icon } = TOOLS[id]!;
    return <ToolButton key={id} label={label} icon={icon} hint={hintOf(TOOLS[id]!)} pressed={tool === id} onClick={() => onTool(tool === id ? 'select' : id)} />;
  };
  const addImage = () => files.current?.click();
  const inMore = IN_MORE.find((id) => id === tool);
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
      {narrow ? (
        <Menu
          side="top"
          align="center"
          entries={moreRows({ tool, onTool, agents, onAgent, onImage: addImage })}
          // A tool picked gave the sheet its keys, and they stay there.
          onCloseFocus={(event) => document.activeElement !== document.body && event.preventDefault()}
        >
          {/* With one of its tools in hand it shows which, as that tool's own button would. */}
          <ToolButton
            label={inMore === undefined ? 'More tools' : `More tools: ${TOOLS[inMore]!.label}`}
            icon={inMore === undefined ? <Ellipsis /> : TOOLS[inMore]!.icon}
            hint={inMore === undefined ? 'More: Mermaid, Markdown, code, an image or an agent chip' : hintOf(TOOLS[inMore]!)}
            pressed={inMore !== undefined}
          />
        </Menu>
      ) : (
        <>
          {IN_MORE.map((id) => pick(id))}
          <ToolButton {...IMAGE} onClick={addImage} />
          <Menu side="top" align="center" entries={agentRows(agents, onAgent)}>
            <ToolButton label={AGENT_CHIP.label} icon={AGENT_CHIP.icon} hint={hintOf(AGENT_CHIP)} disabled={agents.length === 0} />
          </Menu>
        </>
      )}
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
