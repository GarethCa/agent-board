// What goes with shapes made from a Mermaid block, once one is picked: all of them, their source, or the block again.
import { createContext, Fragment, useState } from 'react';
import { NodeToolbar, Position } from '@xyflow/react';
import { BoxSelect, Workflow } from 'lucide-react';
import type { WhiteboardBlockData, WhiteboardItem } from '@agent-board/daemon/protocol';
import { useCopy } from '../session/CopyText';
import { Button } from '../ui';
import { nodeIdOf } from './sheet-nodes';

/** Turns a Mermaid block into shapes, its source as it is typed now, which `endTyping` saves; undefined on a sheet that is only looked at. */
export const ConvertContext = createContext<((blockId: string, source: string, endTyping?: () => void) => void) | undefined>(undefined);

interface MermaidShapesProps {
  block: WhiteboardItem;
  /** The shapes it is under. */
  shapes: readonly string[];
  /** What going back loses. */
  warning: string;
  onPickAll(): void;
  /** Going back was thought better of. The button that says so goes, so the focus needs a place. */
  onKeep(): void;
  onBack(): void;
}

export function MermaidShapes({ block, shapes, warning, onPickAll, onKeep, onBack }: MermaidShapesProps) {
  const [asking, setAsking] = useState(false);
  const { copy, icon, words } = useCopy('Copy source', () => (block.data as unknown as WhiteboardBlockData).source);
  return (
    <NodeToolbar nodeId={shapes.map(nodeIdOf)} isVisible position={Position.Bottom} className="sticky-toolbar whiteboard-mermaid-shapes" role="group" aria-label="Shapes made from Mermaid">
      {/* Keyed, so no button of one is kept as a button of the other: the focus would stay on it, and Enter twice would lose the shapes. */}
      {asking ? (
        <Fragment key="asking">
          <span role="alert">{warning}</span>
          <div className="whiteboard-mermaid-answers">
            <Button
              size="sm"
              variant="ghost"
              autoFocus
              onClick={() => {
                setAsking(false);
                onKeep();
              }}
            >
              Keep the shapes
            </Button>
            <Button size="sm" variant="danger" onClick={onBack}>
              Back to Mermaid
            </Button>
          </div>
        </Fragment>
      ) : (
        <Fragment key="offers">
          <Button size="sm" variant="ghost" icon={<BoxSelect />} onClick={onPickAll}>
            Select all
          </Button>
          <Button size="sm" variant="ghost" icon={icon} onClick={copy}>
            {words}
          </Button>
          <Button size="sm" variant="ghost" icon={<Workflow />} onClick={() => setAsking(true)}>
            Back to Mermaid…
          </Button>
        </Fragment>
      )}
    </NodeToolbar>
  );
}
