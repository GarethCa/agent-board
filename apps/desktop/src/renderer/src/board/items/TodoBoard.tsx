// A to-do list full screen's board: its lines as cards in lanes (To do, In progress, Done), on the same lines and changes
// as its list. Drag a card up or down a lane to reorder it, or to another lane to move it: into Done ticks it, out of
// Done unticks it. The arrows move between cards, ⌥ with them moves the card.
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { Check, Circle, CircleCheck, CircleDashed, Copy, Eye, Pencil, Plus, Trash2 } from 'lucide-react';
import type { TodoLine } from '@agent-board/daemon/protocol';
import { Button, ContextMenu, IconButton, type MenuEntry } from '../../ui';
import { isTyping } from '../../keys/typing';
import { Box, WriterChip, type TodoCardActions } from './TodoCard';
import { todoFullKey } from './todo-full';
import { boardCursor, boardLanes, cardStep, DONE_LANE_ID, laneStep, placeFor, TODO_LANE_ID, type CardTarget } from './todo-lanes';
import { writerOf, type TodoLookup } from './todo-view';

export interface TodoBoardProps {
  /** Every line of the list, in its one order. */
  lines: readonly TodoLine[];
  /** The lines its search and chips leave: the cards shown. */
  shown: readonly TodoLine[];
  lookup: TodoLookup;
  actions: Pick<TodoCardActions, 'add' | 'edit' | 'tick' | 'remove' | 'clear' | 'place' | 'copy' | 'showAgent'>;
  /** The card with the cursor, shared with the list so a switch keeps it. */
  picked: string | undefined;
  onPick(id: string | undefined): void;
  /** The add field at To do's foot: open, and what is typed in it. */
  adding: boolean;
  onAdding(adding: boolean): void;
  /** How many lines are ticked, for Done's foot. */
  ticked: number;
}

/** Each lane's mark at its head: To do and Done their own, a lane between them dashed, as work under way. */
const LANE_ICONS: Record<string, typeof Circle> = { [TODO_LANE_ID]: Circle, [DONE_LANE_ID]: CircleCheck };

export function TodoBoard({ lines, shown, lookup, actions, picked, onPick, adding, onAdding, ticked }: TodoBoardProps) {
  const lanes = boardLanes(shown);
  const [dragged, setDragged] = useState<string>();
  const [over, setOver] = useState<string>();
  const [editing, setEditing] = useState<{ line: string; text: string }>();
  const [draft, setDraft] = useState('');
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; line: TodoLine }>();
  const root = useRef<HTMLDivElement>(null);
  const cards = lanes.flatMap((lane) => lane.lines);
  const current = cards.find((line) => line.id === picked) ?? cards[0];

  // A drop or a key redraws the card in another lane once its change is saved: then, and only then, it gets the focus
  // back, unless the user went elsewhere. Kept as the lines it was made on, so a later change never takes the focus.
  const refocus = useRef<readonly TodoLine[]>(undefined);
  useEffect(() => {
    if (refocus.current === undefined || refocus.current === lines) return;
    refocus.current = undefined;
    const active = document.activeElement;
    const lost = !(active instanceof HTMLElement) || active === document.body || !active.isConnected || active.getAttribute('role') === 'dialog';
    if (lost) root.current?.querySelector<HTMLElement>('.todo-board-card[aria-current="true"]')?.focus();
  });

  const focusCard = (id: string | undefined) => {
    if (id === undefined) return;
    onPick(id);
    root.current?.querySelector<HTMLElement>(`[data-card="${CSS.escape(id)}"]`)?.focus();
  };
  const place = (line: TodoLine, where: ReturnType<typeof placeFor>) => {
    if (where === undefined) return;
    refocus.current = lines;
    onPick(line.id);
    actions.place(line, where);
  };
  const tick = (line: TodoLine) => {
    refocus.current = lines;
    actions.tick(line, line.done === null);
  };
  const remove = (line: TodoLine) => {
    refocus.current = lines;
    const lane = lanes.find((each) => each.lines.includes(line))?.lines ?? [];
    const at = lane.indexOf(line);
    onPick((lane[at + 1] ?? lane[at - 1])?.id);
    actions.remove(line, lines.indexOf(line));
  };
  /** Saves the card's edit; true when it changed, so the card comes back with the saved lines. */
  const save = (line: TodoLine) => {
    const text = editing?.text.trim() ?? '';
    setEditing(undefined);
    if (text === '' || text === line.text) return false;
    refocus.current = lines;
    actions.edit(line, text);
    return true;
  };
  const startEdit = (line: TodoLine) => {
    onPick(line.id);
    setEditing({ line: line.id, text: line.text });
  };
  const openMenu = (event: MouseEvent, line: TodoLine) => {
    event.preventDefault();
    event.stopPropagation();
    onPick(line.id);
    setMenu({ at: { x: event.clientX, y: event.clientY }, line });
  };
  const menuEntries = (line: TodoLine): MenuEntry[] => {
    const writer = writerOf(line.by, lookup);
    return [
      { label: line.done === null ? 'Tick' : 'Untick', icon: <Check />, shortcut: 'Space', onSelect: () => tick(line) },
      { label: 'Edit', icon: <Pencil />, shortcut: '↵', onSelect: () => startEdit(line) },
      { label: 'Copy text', icon: <Copy />, onSelect: () => actions.copy(line.text) },
      ...(writer.kind === 'agent' && actions.showAgent ? [{ label: `Show ${writer.name}`, icon: <Eye />, onSelect: () => actions.showAgent?.(writer.sessionId) }] : []),
      'separator',
      { label: 'Delete', icon: <Trash2 />, shortcut: '⌫', danger: true, onSelect: () => remove(line) },
    ];
  };
  const add = async () => {
    const text = draft.trim();
    if (text === '') return onAdding(false);
    // ↵ adds it, and the field stays for the next one.
    setDraft('');
    const id = await actions.add(text, null);
    if (id !== undefined) onPick(id);
  };

  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isTyping(event) || current === undefined) return;
    const key = todoFullKey(event);
    const onCard = (event.target as HTMLElement).closest('.todo-board-card') !== null;
    // Only the arrows move the cursor from elsewhere on the board: a foot's button takes Space and ↵ as its own click,
    // and ⌫ or ⌥ there would act on a card the user is not on. The full screen keeps them from the board behind it.
    const arrow = key === 'up' || key === 'down' || key === 'left' || key === 'right';
    if (!arrow && !onCard) return;
    if (key === 'up' || key === 'down' || key === 'left' || key === 'right') focusCard(boardCursor(lanes, current.id, key));
    else if (key === 'laneLeft' || key === 'laneRight') place(current, laneStep(lines, current.id, key === 'laneLeft' ? -1 : 1));
    else if (key === 'raise' || key === 'lower') place(current, cardStep(lines, lanes, current.id, key === 'raise' ? -1 : 1));
    else if (key === 'tick') tick(current);
    else if (key === 'edit') startEdit(current);
    else if (key === 'delete') remove(current);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const dragOver = (event: DragEvent, lane: string) => {
    if (dragged === undefined) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    setOver(lane);
  };
  const drop = (event: DragEvent, lane: string, target?: CardTarget) => {
    if (dragged === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    const line = lines.find((each) => each.id === dragged);
    setDragged(undefined);
    setOver(undefined);
    if (line !== undefined) place(line, placeFor(lines, line.id, lane, target));
  };
  // A drop on a card's upper half lands just before it, on its lower half just after it.
  const targetOf = (event: DragEvent, line: TodoLine): CardTarget => {
    const box = event.currentTarget.getBoundingClientRect();
    return event.clientY < box.top + box.height / 2 ? { before: line.id } : { after: line.id };
  };

  const card = (line: TodoLine, lane: string) => (
    <li
      key={line.id}
      className="todo-board-card"
      data-card={line.id}
      data-done={line.done !== null || undefined}
      data-dragged={line.id === dragged || undefined}
      aria-current={line.id === current?.id || undefined}
      aria-label={line.text}
      tabIndex={line.id === current?.id ? 0 : -1}
      draggable={editing?.line !== line.id}
      onFocus={() => onPick(line.id)}
      onClick={() => onPick(line.id)}
      onDoubleClick={() => startEdit(line)}
      onContextMenu={(event) => openMenu(event, line)}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', line.text);
        setDragged(line.id);
      }}
      onDragEnd={() => {
        setDragged(undefined);
        setOver(undefined);
      }}
      onDragOver={(event) => dragOver(event, lane)}
      onDrop={(event) => drop(event, lane, targetOf(event, line))}
    >
      <span className="todo-board-card-top">
        <button type="button" className="todo-tick" role="checkbox" aria-checked={line.done !== null} aria-label={line.done === null ? `Tick ${line.text}` : `Untick ${line.text}`} tabIndex={-1} onClick={() => tick(line)}>
          <Box done={line.done !== null} />
        </button>
        {editing?.line === line.id ? (
          <textarea
            className="todo-board-card-text todo-full-edit"
            value={editing.text}
            maxLength={500}
            autoFocus
            aria-label={`Edit ${line.text}`}
            // A line is one line: a line break typed or pasted becomes a space.
            onChange={(event) => setEditing({ line: line.id, text: event.target.value.replace(/\s*\n\s*/g, ' ') })}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                // Nothing to save: the card takes the focus back now, as no saved lines will bring it.
                if (!save(line)) focusCard(line.id);
              } else if (event.key === 'Escape') {
                event.preventDefault();
                setEditing(undefined);
                focusCard(line.id);
              }
            }}
            onBlur={() => save(line)}
          />
        ) : (
          <>
            <span className="todo-board-card-text">{line.text}</span>
            {/* Under the pointer or the keys: the mouse's way to edit and delete, as ↵ and ⌫ are the keys'. */}
            <span className="todo-board-card-tools">
              <IconButton size="xs" icon={<Pencil />} aria-label={`Edit ${line.text}`} title="Edit ↵" tabIndex={-1} onClick={() => startEdit(line)} />
              <IconButton size="xs" icon={<Trash2 />} aria-label={`Delete ${line.text}`} title="Delete ⌫" tabIndex={-1} onClick={() => remove(line)} />
            </span>
          </>
        )}
      </span>
      <span className="todo-board-card-meta">
        <WriterChip writer={writerOf(line.by, lookup)} />
      </span>
    </li>
  );

  return (
    <div ref={root} className="todo-board" data-dragging={dragged !== undefined || undefined} onKeyDown={keys}>
      {lanes.map((lane) => (
        <section key={lane.id} className="todo-lane" data-lane={lane.id} data-over={over === lane.id || undefined} aria-label={lane.name} onDragOver={(event) => dragOver(event, lane.id)} onDragLeave={(event) => !event.currentTarget.contains(event.relatedTarget as Node | null) && setOver(undefined)} onDrop={(event) => drop(event, lane.id)}>
          <h4 className="todo-lane-head" data-lane={lane.id}>
            {(() => {
              const Icon = LANE_ICONS[lane.id] ?? CircleDashed;
              return <Icon aria-hidden />;
            })()}
            {lane.name}
            <span className="todo-lane-count">{lane.lines.length}</span>
          </h4>
          <ul className="todo-lane-cards">
            {lane.lines.map((line) => card(line, lane.id))}
            {lane.lines.length === 0 && <li className="todo-lane-none">{lane.id === DONE_LANE_ID ? 'Drop a card here to tick it' : 'Nothing here'}</li>}
          </ul>
          {lane.id === TODO_LANE_ID && (
            <div className="todo-lane-foot">
              {adding ? (
                <input
                  className="list-full-name todo-full-input todo-full-add"
                  value={draft}
                  maxLength={500}
                  autoFocus
                  placeholder="What to do"
                  aria-label="Add a to-do"
                  onChange={(event) => setDraft(event.target.value)}
                  onBlur={() => draft.trim() === '' && onAdding(false)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      void add();
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      event.stopPropagation();
                      setDraft('');
                      onAdding(false);
                    }
                  }}
                />
              ) : (
                <Button size="sm" variant="ghost" className="todo-lane-add" icon={<Plus />} onClick={() => onAdding(true)}>
                  Add a to-do
                </Button>
              )}
            </div>
          )}
          {lane.id === DONE_LANE_ID && ticked > 0 && (
            <div className="todo-lane-foot">
              <Button size="sm" variant="ghost" className="todo-lane-clear" onClick={actions.clear}>
                Clear {ticked} done
              </Button>
            </div>
          )}
        </section>
      ))}
      {menu && <ContextMenu at={menu.at} label="To-do" entries={menuEntries(menu.line)} onClose={() => setMenu(undefined)} />}
    </div>
  );
}
