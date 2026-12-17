// The Shape tool and its picker, for the board's toolbar and a whiteboard's.
import { useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { noteShapeUsed, useRecentShapes } from '../board/items/shapes/recents';
import { ShapeIcon } from '../board/items/shapes/ShapeArt';
import { ShapePicker } from '../board/items/shapes/ShapePicker';
import { Popover, ToolButton } from '../ui';

interface ShapePicking {
  armed: boolean;
  onTool(tool: 'shape' | undefined): void;
  /** What the shape is then drawn on. */
  surface?: 'board' | 'sheet';
  /** Which side of the button the picker opens on. */
  side?: 'top' | 'bottom';
  /** Takes the focus at the pick or press that closes the picker with the tool still armed: else it falls to the page. */
  onArmed?(): void;
}

/**
 * The Shape tool: its button draws the shape picked last, which a drag on the board (or a whiteboard) then draws. Arming
 * it, from the button or S, opens the shape picker under it, its search focused. A pick arms that shape and closes
 * the picker; a press on the board closes it too and draws, while Esc or the button again puts the tool down.
 */
export function ShapeTool({ armed, onTool, shortcut, ...where }: ShapePicking & { shortcut?: string }) {
  const { last, popover, picker } = useShapePicker({ armed, onTool, ...where });
  return (
    <Popover {...popover} content={picker}>
      <ToolButton
        label="Shape"
        className="create-toolbar-shape"
        icon={
          <>
            <ShapeIcon shape={last} room={{ width: 20, height: 16 }} />
            <ChevronDown className="create-toolbar-shape-more" aria-hidden />
          </>
        }
        shortcut={shortcut}
        hint={`Add a shape, then drag on the ${where.surface ?? 'board'}`}
        pressed={armed}
      />
    </Popover>
  );
}

/**
 * The shape picker's state, for whichever button it opens under: open whenever the Shape tool is armed, until it is
 * picked from or the board is pressed. A pick arms that shape and closes it; a press on the board closes it too and
 * draws, while Esc or a press elsewhere puts the tool down.
 */
export function useShapePicker({ armed, onTool, surface = 'board', side, onArmed }: ShapePicking) {
  const last = useRecentShapes()[0] ?? 'rectangle';
  const [closed, setClosed] = useState(false);
  const [wasArmed, setWasArmed] = useState(armed);
  if (wasArmed !== armed) {
    setWasArmed(armed);
    setClosed(false);
  }
  /** Closed by a pick or a press on the board: the tool stays armed, and focus stays off the button. */
  const keepArmed = useRef(false);
  const stayArmed = () => {
    keepArmed.current = true;
    // Now, not as the picker gives its focus back: that is a moment later, when a key would already have gone elsewhere.
    onArmed?.();
  };
  return {
    last,
    popover: {
      'aria-label': 'Shapes',
      className: 'shape-picker-popover',
      ...(side !== undefined && { side }),
      open: armed && !closed,
      onOpenChange: (open: boolean) => {
        if (open) {
          setClosed(false);
          onTool('shape');
        } else if (keepArmed.current) setClosed(true);
        else onTool(undefined);
      },
      onPointerDownOutside: (event: Event) => {
        if ((event.target as Element | null)?.closest('.board-tool')) stayArmed();
      },
      onCloseAutoFocus: (event: Event) => {
        if (keepArmed.current) event.preventDefault();
        keepArmed.current = false;
      },
    },
    picker: (
      <ShapePicker
        current={last}
        hint={
          <>
            <span>Click, then drag on the {surface}</span>·<span>↵ the first match</span>
          </>
        }
        onEscape={() => onTool(undefined)}
        onPick={(shape) => {
          noteShapeUsed(shape);
          stayArmed();
          setClosed(true);
        }}
      />
    ),
  };
}
