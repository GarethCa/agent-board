import { ReactFlowProvider, type NodeProps } from '@xyflow/react';
import { AGENT_TILE_SIZE } from '@agent-board/daemon/board-layout';
import { LIST_CARD_FOLDED_SIZE, QUEUE_CARD_SIZE, ZONE_COLORS, type Agent, type QueueJob, type Zone } from '@agent-board/daemon/protocol';
import { HybridTile } from '../board/HybridTile';
import { PortholeTile } from '../board/PortholeTile';
import { ShelfTile } from '../board/ShelfTile';
import { QueueCardView, QueueIconView } from '../board/items/QueueCard';
import { QueueFull } from '../board/items/QueueFull';
import { nextJob } from '../board/items/queue-card';
import { galleryAgent } from '../board/TileGallery';
import { ZoneNode, zoneNode, type ZoneNodeType } from '../board/ZoneNode';
import { QueueFedBy } from './FlowLinkChips';
import { FlowLinksContext, type FlowLinks, type FlowOrigin } from './flow-links';

const noop = () => {};
const NOW = new Date(2026, 11, 1, 15, 0);
const at = (hour: number, minute = 0) => new Date(2026, 11, 1, hour, minute).toISOString();

/** A name longer than any chip has room for. */
const LONG_NAME = 'Implementers for bugs, chores and anything else filed against the api';

const origin = (itemId: string, name = 'Implementers'): FlowOrigin => ({ flowId: `flow-${name.toLowerCase()}`, name, boardId: 'brd-flows', itemId, version: 12 });
const landing = (name: string, running: number) => ({ flowId: `flow-${name.toLowerCase()}`, name, boardId: 'brd-flows', stepId: 'lands', running });

const WORKER: Agent = { ...galleryAgent('running'), sessionId: 'gallery-flow-worker', name: 'Rate limits' };
const LONG_WORKER: Agent = { ...galleryAgent('running'), sessionId: 'gallery-long-flow-worker', name: 'Refund retries' };
const BY_HAND: Agent = { ...galleryAgent('running'), sessionId: 'gallery-hand-worker', name: 'Started by hand' };

const job = (id: string, text: string, minute: number, more: Partial<QueueJob> = {}): QueueJob => ({
  id,
  queueId: 'gallery',
  kind: 'task',
  text,
  link: null,
  state: 'queued',
  takenBy: null,
  takenAt: null,
  drops: 0,
  doneBy: null,
  doneAt: null,
  result: null,
  hiddenUntil: null,
  madeBy: { kind: 'user' },
  textBy: { kind: 'user' },
  changedBy: { kind: 'user' },
  lastChange: 'add',
  createdAt: at(9, minute),
  updatedAt: at(9, minute),
  ...more,
});
/** Two jobs a flow added, one with a link, and one added by hand. */
const JOBS = [job('f1', 'Rate-limit the login route', 40, { link: 'https://example.test/acme/api/issues/84' }), job('f2', 'Retry failed refunds', 45), job('h1', 'Fix the flaky cart test', 50)];

const LINKS: FlowLinks = {
  origins: new Map([
    [WORKER.sessionId, origin('item-1')],
    [LONG_WORKER.sessionId, origin('item-4', LONG_NAME)],
    ['f1', origin('item-2')],
    ['f2', origin('item-3')],
  ]),
  landings: new Map([
    ['zone-one', [landing('Implementers', 2)]],
    ['zone-several', [landing('Implementers', 2), landing('Triage', 1)]],
    ['zone-long', [landing(LONG_NAME, 2)]],
    ['zone-narrow', [landing('Implementers', 2)]],
  ]),
  show: noop,
};

const NO_PLACES = { at: {}, slots: {}, order: {} };
const zone = (id: string, name: string, width: number): Zone => ({
  id,
  boardId: 'brd-work',
  kind: 'unbound',
  repoRoot: null,
  folder: '',
  name,
  color: ZONE_COLORS[0]!,
  fillOpacity: null,
  x: 0,
  y: 0,
  width,
  height: 120,
  codexBypassHookTrust: false,
  trustsFolder: false,
  boardMcp: true,
  claudeAccount: 'claude',
  codexAccount: 'codex',
  gateCommand: null,
  tracker: null,
  spacing: 'normal',
  placements: {},
  layoutMode: 'free',
  layoutRule: 'off',
  lanes: null,
  handPlaced: [],
  free: [],
  clusterPlaces: { islands: NO_PLACES, grid: NO_PLACES },
  folded: false,
  sizedByHand: false,
  clone: null,
  managedClone: false,
  defaultRepo: null,
  groupFolder: null,
  userFolder: false,
  createdAt: at(9),
});
/** A zone one flow lands in, one several do, one a flow with a long name does, one none does, and one too narrow for the chip's words. */
const ZONES = [zone('zone-one', 'api', 480), zone('zone-several', 'web', 480), zone('zone-long', 'payments', 480), zone('zone-none', 'docs', 300), zone('zone-narrow', 'billing', 220)];
const zoneProps = (each: Zone) => {
  const node = zoneNode(each);
  return { ...node, selected: false, dragging: false, positionAbsoluteX: 0, positionAbsoluteY: 0 } as unknown as NodeProps<ZoneNodeType>;
};

/** What says a flow made it: the zones flows land in, a queue flows feed (open, folded and full screen), and an agent's tile beside one started by hand. */
export function FlowLinksGallery() {
  return (
    <FlowLinksContext value={LINKS}>
      <section className="listcard-gallery" data-testid="flow-links-gallery" aria-label="Links to a flow board">
        <ReactFlowProvider>
          <div className="listcard-gallery-row flow-links-gallery-zones" data-testid="flow-links-zones">
            {ZONES.map((each) => (
              <div key={each.id} className="flow-links-gallery-zone" style={{ width: each.width, height: each.height }}>
                <ZoneNode {...zoneProps(each)} />
              </div>
            ))}
          </div>
        </ReactFlowProvider>
        <div className="listcard-gallery-row" data-testid="flow-links-queue">
          <div style={{ width: QUEUE_CARD_SIZE.width, height: QUEUE_CARD_SIZE.height }}>
            <QueueCardView title="api jobs" scope="Zone · api" zoneColor={ZONE_COLORS[0]} zoneName="api" audience="agents" jobs={JOBS} onAdd={noop} onOpen={noop} onMoveUp={noop} />
          </div>
          <div style={{ width: LIST_CARD_FOLDED_SIZE.width, height: LIST_CARD_FOLDED_SIZE.height }}>
            <QueueIconView audience="agents" title="api jobs" scope="Zone · api" count={JOBS.length} next={nextJob(JOBS)} foot={<QueueFedBy origins={[origin('item-2'), origin('item-3')]} />} onOpen={noop} />
          </div>
          <div style={{ width: LIST_CARD_FOLDED_SIZE.width, height: LIST_CARD_FOLDED_SIZE.height }}>
            <QueueIconView audience="agents" title="refunds" scope="Zone · api" count={1} next={JOBS[1]} foot={<QueueFedBy origins={[origin('item-4', LONG_NAME)]} />} onOpen={noop} />
          </div>
        </div>
        <div className="listcard-gallery-full" data-testid="flow-links-queue-full">
          <QueueFull
            title="api jobs"
            scope="Zone · api"
            audience="agents"
            jobs={JOBS}
            now={NOW}
            initial={{ picked: 'f1' }}
            onAdd={noop}
            onEdit={noop}
            onMove={noop}
            onDone={noop}
            onDrop={noop}
            onLater={noop}
            onRemove={noop}
            openLink={noop}
            onClose={noop}
            inline
          />
        </div>
        <div className="listcard-gallery-row flow-links-gallery-tiles" data-testid="flow-links-tiles">
          {[WORKER, LONG_WORKER, BY_HAND].map((agent) => (
            <div key={agent.sessionId} className="listcard-gallery-tile">
              <div style={AGENT_TILE_SIZE}>
                <HybridTile id={agent.sessionId} tile={{ label: agent.name, harness: agent.harness, agent }} />
              </div>
            </div>
          ))}
          {/* The glance designs, whichever look the gallery is in, by a flow with a name of the usual length and a long one. */}
          {([['porthole', PortholeTile], ['shelf', ShelfTile]] as const).flatMap(([design, Tile]) =>
            [WORKER, LONG_WORKER].map((agent) => (
              <div key={`${design} ${agent.sessionId}`} className="listcard-gallery-tile">
                <div style={AGENT_TILE_SIZE}>
                  <Tile id={agent.sessionId} selected={false} agent={agent} />
                </div>
              </div>
            )),
          )}
        </div>
      </section>
    </FlowLinksContext>
  );
}
