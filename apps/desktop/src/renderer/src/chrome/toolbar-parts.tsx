// What the main board's creation toolbar and a flow board's toolbar share: the tools for how a drag acts.
import { Hand, MousePointer2, SquareDashed } from 'lucide-react';
import { keyText } from '../keys/registry';
import { ToolButton } from '../ui';

/**
 * How a drag on the board acts: selecting and moving what it starts on; the same, but a zone's body draws a marquee and
 * the zone moves only by its tab (box select); or panning the board.
 */
export type PointerMode = 'select' | 'box' | 'hand';

interface PointerToolsProps {
  /** The mode to show as on; none while a tool is armed. */
  mode: PointerMode | undefined;
  onMode(mode: PointerMode): void;
  /** Whether Box select is among them: a board where one thing is picked at a time has no use for it. */
  box?: boolean;
}

/** How a drag acts, first on a board's toolbar: Select, Box select and Hand. */
export function PointerTools({ mode, onMode, box = true }: PointerToolsProps) {
  return (
    <>
      <ToolButton label="Select" icon={<MousePointer2 />} shortcut={keyText('move.select')} hint="Select and move" pressed={mode === 'select'} onClick={() => onMode('select')} />
      {box && <ToolButton label="Box select" icon={<SquareDashed />} shortcut={keyText('move.box')} hint="Draw a box round what to select, in a zone too" pressed={mode === 'box'} onClick={() => onMode('box')} />}
      <ToolButton label="Hand" icon={<Hand />} shortcut={keyText('move.hand')} hint="Pan the board" pressed={mode === 'hand'} onClick={() => onMode('hand')} />
    </>
  );
}
