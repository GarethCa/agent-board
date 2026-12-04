// An intake flow's tile: the whole flow as one tile, first in its zone. It is built from an agent tile's parts (its
// size, corner, footer and hover), so it reads as one of them: Classic's head, chips and counts, or Simplified's one grey
// line, a button and a bar for this hour's ticket cap. It never outlines: Review N is its only call on the user.
import type { CSSProperties, ReactNode } from 'react';
import { Copy, Network, Pause, PenLine, Play, SlidersHorizontal, Sparkles, SquareArrowOutUpRight, Trash2, Workflow, Zap } from 'lucide-react';
import { Button, type MenuEntry } from '../ui';
import { cx } from '../ui/cx';
import { flowMenuRows, type FlowButtonKind, type FlowMenuAction, type FlowMenuItem, type FlowMenuRow, type FlowSubmenu, type FlowTileFace } from './flow-tile';
import { nameClass, stopPropagation, TileButton, TileHead, TileMenu } from './tile-parts';

/** What a flow tile's buttons and menu do. */
export interface FlowTileActions {
  /** Its pop-up, on Dashboard: a double-click, ↗ or ⋯ › Open. */
  open(): void;
  /** Renames it in place. */
  rename(): void;
  /** Its footer's button: Review, Fix…, Resume or Keep. */
  press(kind: FlowButtonKind): void;
  /** A row of its ⋯ menu other than Open and Rename. */
  choose(action: FlowMenuAction): void;
}

const MENU_ICONS: Partial<Record<FlowMenuAction, ReactNode>> = {
  open: <SquareArrowOutUpRight />,
  'whole-flow': <Network />,
  ask: <Sparkles />,
  'test-fire': <Zap />,
  pause: <Pause />,
  resume: <Play />,
  rename: <PenLine />,
  delete: <Trash2 />,
};

const SUBMENU_ICONS: Record<FlowSubmenu['submenu'], ReactNode> = { settings: <SlidersHorizontal />, copy: <Copy /> };

function itemEntry(row: FlowMenuItem, actions: FlowTileActions): MenuEntry {
  const { action } = row;
  const onSelect = action === 'open' ? actions.open : action === 'rename' ? actions.rename : () => actions.choose(action);
  return { label: row.label, icon: MENU_ICONS[action], onSelect, detail: row.detail, danger: row.danger, disabled: row.disabled, hint: row.hint };
}

function menuEntry(row: FlowMenuRow | 'separator', actions: FlowTileActions): MenuEntry {
  if (row === 'separator') return 'separator';
  if ('submenu' in row) return { label: row.label, icon: SUBMENU_ICONS[row.submenu], entries: row.entries.map((each) => itemEntry(each, actions)) };
  return itemEntry(row, actions);
}

/** Its ⋯ menu's entries, as the menu draws them. */
export function flowMenuEntries(face: Pick<FlowTileFace, 'state'>, actions: FlowTileActions): MenuEntry[] {
  return flowMenuRows(face.state).map((row) => menuEntry(row, actions));
}

/** The flow mark: the workflow icon in a soft chip, where an agent's tile has its harness's mark. */
const FlowMark = () => (
  <span className="flow-tile-mark" aria-hidden="true">
    <Workflow />
  </span>
);

function Corner({ face, actions, calm }: { face: FlowTileFace; actions: FlowTileActions; calm: boolean }) {
  // Simplified's corner is the same on every tile: one button and ⋯, which holds the rest.
  if (calm)
    return (
      <>
        <TileButton icon={<SquareArrowOutUpRight />} aria-label="Open the pop-up" onClick={actions.open} />
        <TileMenu entries={flowMenuEntries(face, actions)} />
      </>
    );
  return (
    <>
      <TileButton icon={<PenLine />} aria-label="Rename" onClick={actions.rename} />
      {/* Where an agent's Expand sits. Its band on the board comes later, so it waits greyed. */}
      <TileButton icon={<Network />} aria-label="Show the whole flow" disabled />
      <TileButton icon={<SquareArrowOutUpRight />} aria-label="Open the pop-up" onClick={actions.open} />
      <TileMenu entries={flowMenuEntries(face, actions)} />
    </>
  );
}

function FootButton({ face, actions, className }: { face: FlowTileFace; actions: FlowTileActions; className: string }) {
  const button = face.button;
  if (button === null) return null;
  return (
    <Button
      size="xs"
      variant={button.kind === 'keep' ? 'primary' : 'secondary'}
      className={cx(className, 'nodrag')}
      data-testid="flow-tile-action"
      data-held={button.kind === 'review' || undefined}
      onClick={() => actions.press(button.kind)}
      onDoubleClick={stopPropagation}
    >
      {button.kind === 'resume' && <Play className="flow-tile-play" aria-hidden="true" />}
      {button.label}
    </Button>
  );
}

function Word({ face }: { face: FlowTileFace }) {
  return (
    <span className="flow-tile-word" data-tone={face.word.tone} data-testid="flow-tile-word">
      <span className="flow-tile-dot" aria-hidden="true" />
      {face.word.text}
    </span>
  );
}

/** A flow's tile, in Classic or in Simplified (`calm`). */
export function FlowTile({ face, actions, look = 'classic' }: { face: FlowTileFace; actions: FlowTileActions; look?: 'classic' | 'calm' }) {
  const calm = look === 'calm';
  return (
    <div
      className={cx('hybrid-tile hybrid-tile-agent flow-tile', calm && 'calm-tile')}
      data-testid="flow-tile"
      data-corner="hover"
      data-flow-state={face.state}
      title="Double-click to open its pop-up"
      onDoubleClick={actions.open}
    >
      <TileHead look={calm ? 'calm' : 'classic'} mark={<FlowMark />} name={<span className={nameClass(face.name)}>{face.name}</span>} controls={<Corner face={face} actions={actions} calm={calm} />} />
      {calm ? (
        <span className="calm-tile-line" data-testid="flow-tile-line">
          {face.calmLine}
        </span>
      ) : (
        <>
          <span className="flow-tile-sources" data-testid="flow-tile-sources">
            {face.chips.map((chip) => (
              <span key={chip.id} className="flow-tile-source" data-down={chip.down || undefined} title={chip.down ? `${chip.label}: stopped answering` : chip.label}>
                <span className="flow-tile-source-dot" aria-hidden="true" />
                {chip.label}
              </span>
            ))}
            {face.more > 0 && (
              <span className="flow-tile-source" data-more="" title={`${face.more} more source${face.more === 1 ? '' : 's'}`}>
                +{face.more}
              </span>
            )}
          </span>
          {face.draftLine !== undefined ? (
            <span className="flow-tile-draft" data-testid="flow-tile-draft-line">
              {face.draftLine}
            </span>
          ) : (
            <span className="flow-tile-counts" data-testid="flow-tile-counts">
              {face.counts.map((count) => (
                <span key={count.label} className="flow-tile-count" data-tone={count.tone}>
                  <b>{count.n}</b>
                  <span>{count.label}</span>
                </span>
              ))}
            </span>
          )}
        </>
      )}
      {calm ? (
        <span className="calm-tile-foot">
          <Word face={face} />
          <FootButton face={face} actions={actions} className="calm-tile-action" />
        </span>
      ) : (
        <span className="hybrid-tile-footer flow-tile-footer">
          <Word face={face} />
          {face.when && <span className="flow-tile-when">· {face.when}</span>}
          <FootButton face={face} actions={actions} className="flow-tile-action" />
        </span>
      )}
      {calm && face.capUsed !== undefined && (
        <span
          className="hybrid-tile-progress flow-tile-cap"
          role="progressbar"
          aria-label="New tickets this hour, of its cap"
          aria-valuenow={face.capUsed}
          aria-valuemin={0}
          aria-valuemax={100}
          style={{ '--progress': `${face.capUsed}%` } as CSSProperties}
        />
      )}
    </div>
  );
}
