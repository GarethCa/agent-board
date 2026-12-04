// An intake flow's tile in each of its states, for the visual specs: Classic's five beside its ⋯ menu, and Simplified's.
import { AGENT_TILE_SIZE } from '@agent-board/daemon/board-layout';
import { MenuPreview } from '../ui';
import { flowTile, type FlowTileState } from './flow-tile';
import { FLOW_TILE_NOW, flowTileFixture } from './flow-tile-fixtures';
import { FlowTile, flowMenuEntries, type FlowTileActions } from './FlowTile';

const STATES: FlowTileState[] = ['running', 'held', 'down', 'paused', 'draft'];

const NOTHING: FlowTileActions = { open() {}, rename() {}, press() {}, choose() {} };

const faceOf = (state: FlowTileState) => flowTile(flowTileFixture(state), FLOW_TILE_NOW);

/** A held tile as selected on the board, so its corner shows without a pointer over it; in its place, not the board's. */
const Selected = ({ look, testId }: { look: 'classic' | 'calm'; testId: string }) => (
  <div className="react-flow__node selected" style={{ ...AGENT_TILE_SIZE, position: 'relative' }} data-testid={testId}>
    <FlowTile face={faceOf('held')} actions={NOTHING} look={look} />
  </div>
);

export function FlowTileGallery() {
  return (
    <div className="tile-gallery" data-testid="flow-tile-gallery">
      {STATES.map((state) => (
        <div key={state} style={AGENT_TILE_SIZE} data-testid={`flow-tile-${state}`}>
          <FlowTile face={faceOf(state)} actions={NOTHING} />
        </div>
      ))}
      <Selected look="classic" testId="flow-tile-corner" />
      {/* Its own row, so its width leaves the tiles' columns alone. */}
      <div data-testid="flow-tile-menu" style={{ gridColumn: '1 / -1', justifySelf: 'start' }}>
        <MenuPreview entries={flowMenuEntries(faceOf('held'), NOTHING)} />
      </div>
    </div>
  );
}

/** Simplified's flow tile: one grey line led by its time, one button, and this hour's ticket cap as its bar. */
export function CalmFlowTileGallery() {
  return (
    <div className="tile-gallery" data-testid="calm-flow-tile-gallery">
      {STATES.map((state) => (
        <div key={state} style={AGENT_TILE_SIZE} data-testid={`calm-flow-tile-${state}`}>
          <FlowTile face={faceOf(state)} actions={NOTHING} look="calm" />
        </div>
      ))}
      <Selected look="calm" testId="calm-flow-tile-corner" />
    </div>
  );
}
