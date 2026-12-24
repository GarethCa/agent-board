import { ZONE_COLORS, type Agent, type Board, type BoardItem, type IntakeFlow, type IntakeGraph, type IntakeFlowLive, type IntakeItem, type IntakeMade, type IntakeTrailStep, type IntakeHeldWay, type IntakeItemSummary, type IntakeLiveItem, type IntakeLiveLine, type IntakeStepAnswer, type Zone } from '@agent-board/daemon/protocol';
import { galleryAgent } from '../board/TileGallery';
import { useGallerySection } from '../gallery-section';
import { tokenNumber } from '../theme';
import { FlowBoardView } from './FlowBoard';
import type { HeldItems } from './flow-board-data';
import { saveProblem } from './flow-board-problems';
import { FLOW_STARTERS } from './flow-starters';
import type { TrackerReads } from './flow-trackers';
import type { SheetReads } from './sheets/sheet-parts';
import type { FlowEditor } from './use-flow-editing';
import type { LiveBoard } from './use-flow-live';

const nothing = () => {};
const [blue, green, amber, , violet] = ZONE_COLORS;

const board = (id: string, name: string, color: string, kind: Board['kind'] = 'board') => ({ id, name, color, kind, icon: null, pausedAt: null }) as unknown as Board;
const INTAKE = board('brd-intake', 'Intake', blue!, 'flow');
const EMPTY = board('brd-alerts', 'Alerts', violet!, 'flow');
const BOARDS = [INTAKE, EMPTY, board('brd-work', 'Work', green!)];
const ZONES = [{ id: 'z-web', boardId: 'brd-work', name: 'Web app' } as Zone, { id: 'z-call', boardId: 'brd-work', name: 'On call' } as Zone];
const ITEMS = [{ id: 'q-bugs', kind: 'queue', zoneId: 'z-web', data: { title: 'Bugs', count: 4 } } as unknown as BoardItem];
const AGENTS: Agent[] = [
  { ...galleryAgent('running'), sessionId: 'call-1', boardId: 'brd-work', zoneId: 'z-call' },
  { ...galleryAgent('waiting'), sessionId: 'call-2', boardId: 'brd-work', zoneId: 'z-call', flag: { to: 'user', reason: 'Needs the runbook' } } as Agent,
  { ...galleryAgent('running'), sessionId: 'web-lead', name: 'Web lead', boardId: 'brd-work', zoneId: 'z-web' },
];
const WORLD = { boards: BOARDS, zones: ZONES, items: ITEMS, agents: AGENTS };

const flow = (id: string, name: string, graph: IntakeGraph, more: Partial<IntakeFlow> = {}): IntakeFlow =>
  ({
    id,
    boardId: INTAKE.id,
    name,
    color: null,
    places: {},
    version: 1,
    paused: false,
    graph,
    createdAt: '2026-12-01T09:00:00.000Z',
    updatedAt: '2026-12-01T09:00:00.000Z',
    savedBy: { kind: 'user' },
    savedAt: '2026-12-01T09:00:00.000Z',
    draft: null,
    ...more,
  }) as IntakeFlow;

/**
 * Issues come in from GitHub; a rule sends bugs to the Bugs queue, an agent assesses feature asks: what it would build
 * waits for your approval, and its no has no line yet. Spam is dropped.
 */
const ISSUES = flow('flow-issues', 'GitHub issues', {
  sources: [{ id: 'issues', kind: 'github', name: 'Issues', next: 'spam', config: { repos: ['acme/web'] } }],
  nodes: [
    { id: 'spam', kind: 'function', name: 'Prompt injection', config: { builtin: 'looksLikeInstructions' }, next: { yes: 'drop', no: 'kind' } },
    {
      id: 'kind',
      kind: 'rule',
      name: 'What is it?',
      config: { answers: [{ answer: 'bug', when: { field: 'labels', test: 'has', value: 'bug' } }], otherwise: 'other' },
      next: { bug: 'bugs', other: 'assess' },
    },
    { id: 'assess', kind: 'quickAgent', name: 'Worth building?', config: { question: 'Is this a feature we would build this quarter?', answers: ['yes', 'no'], maxCost: 0.05 }, next: { yes: 'ok' } },
    { id: 'bugs', kind: 'outcome', name: 'Bugs', outcome: 'queue', config: { zoneId: 'z-web', queue: 'q-bugs' } },
    { id: 'ok', kind: 'outcome', name: 'Your approval', outcome: 'hold', config: {} },
    { id: 'drop', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} },
  ],
});

/** Severe incidents from incident.io start a huddle in the On call zone, two at a time at most. */
const INCIDENTS = flow(
  'flow-incidents',
  'Incidents',
  {
    sources: [{ id: 'incidents', kind: 'incidentio', name: 'Incidents from the status page and the on-call rota, any team', next: 'sev', config: {} }],
    nodes: [
      { id: 'sev', kind: 'rule', name: 'Severe enough to wake someone on call tonight, or wait?', config: { answers: [{ answer: 'yes', when: { field: 'severity', test: 'isAnyOf', value: ['critical', 'major'] } }], otherwise: 'no' }, next: { yes: 'two', no: 'drop' } },
      { id: 'two', kind: 'limit', name: 'Two on call', config: { atATime: 2, perDay: 6, freesWhen: 'huddleClosed' }, next: 'call' },
      { id: 'call', kind: 'outcome', name: 'On call', outcome: 'huddle', config: { zoneId: 'z-call' } },
      { id: 'drop', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} },
    ],
  },
  { color: amber! },
);

/**
 * Linear tickets go by a router: the web team's to the Web lead agent, the ops team's to an agent since gone (its end
 * says so), and the rest wait for your approval.
 */
const TICKETS = flow(
  'flow-tickets',
  'Linear tickets',
  {
    sources: [{ id: 'tickets', kind: 'linear', name: 'Tickets', next: 'team', config: { teams: ['WEB', 'OPS'] } }],
    nodes: [
      {
        id: 'team',
        kind: 'router',
        name: 'By team',
        config: {
          answers: [
            { answer: 'web', when: { field: 'team', test: 'is', value: 'WEB' } },
            { answer: 'ops', when: { field: 'team', test: 'is', value: 'OPS' } },
          ],
          otherwise: 'rest',
        },
        next: { web: 'lead', ops: 'ops', rest: 'ok' },
      },
      { id: 'lead', kind: 'outcome', name: 'Web lead', outcome: 'agent', config: { agentId: 'web-lead' } },
      { id: 'ops', kind: 'outcome', name: 'Ops lead', outcome: 'agent', config: { agentId: 'ops-gone' } },
      { id: 'ok', kind: 'outcome', name: 'Your approval', outcome: 'hold', config: {} },
    ],
  },
  { color: violet! },
);

/** A paused webhook whose queue was deleted: its end says so, and has nowhere to go. */
const DEPLOYS = flow(
  'flow-deploys',
  'Deploy hooks',
  {
    sources: [{ id: 'hook', kind: 'webhook', name: 'Deploys', next: 'gone', config: {} }],
    nodes: [{ id: 'gone', kind: 'outcome', name: 'Releases', outcome: 'queue', config: { zoneId: 'z-old', queue: 'Releases' } }],
  },
  { paused: true, color: green! },
);

const held = (flowId: string, count: number): IntakeItemSummary[] =>
  Array.from({ length: count }, (_, index) => ({ id: `${flowId}-${index}`, flowId, sourceId: 'issues', title: 'An issue', from: 'GitHub', link: null, status: 'held', version: null, outcome: null, reason: null, receivedAt: '2026-12-01T09:00:00.000Z', endedAt: null, waitingAt: null }));
const HELD: HeldItems = new Map([[ISSUES.id, held(ISSUES.id, 3)]]);

/**
 * A flow board with four flows, each end found live (a queue's depth, a zone's agents, an agent, one deleted, one gone),
 * then one with none.
 */
export function FlowBoardGallery() {
  const desk = { gap: tokenNumber('--desk-dot-gap'), size: tokenNumber('--desk-dot-size') };
  return (
    <section className="gallery-prefab-boards" data-testid="flow-board-gallery">
      <div className="gallery-prefab-board" data-size="flows">
        <FlowBoardView board={INTAKE} desk={desk} world={WORLD} mode="select" onMode={nothing} onOpenBoard={nothing} flows={[ISSUES, INCIDENTS, TICKETS, DEPLOYS]} held={HELD} problem={null} sheetReads={SHEET_READS} />
      </div>
      <div className="gallery-prefab-board">
        <FlowBoardView board={EMPTY} desk={desk} world={WORLD} mode="select" onMode={nothing} onOpenBoard={nothing} flows={[]} held={new Map()} problem={null} />
      </div>
    </section>
  );
}

/** A draft an agent made for the user: a support inbox sorted by an agent, shown with what it assumed. */
const DRAFTED = flow(
  'flow-support',
  'Support inbox',
  {
    sources: [{ id: 'mail', kind: 'webhook', name: 'Support mail', next: 'angry', config: {} }],
    nodes: [
      { id: 'angry', kind: 'quickAgent', name: 'Upset customer?', config: { question: 'Is the customer upset?', answers: ['yes', 'no'], maxCost: 0.05 }, next: { yes: 'ok', no: 'bugs' } },
      { id: 'bugs', kind: 'outcome', name: 'Bugs', outcome: 'queue', config: { zoneId: 'z-web', queue: 'q-bugs' } },
      { id: 'ok', kind: 'outcome', name: 'Your approval', outcome: 'hold', config: {} },
    ],
  },
  {
    draft: {
      assumptions: [
        { text: 'Mail comes in by a webhook from your helpdesk.', about: 'mail' },
        { text: 'Upset customers wait for your approval before anyone answers.', about: 'ok' },
      ],
      drafter: { tileId: 'agent-drafter', name: 'Flow drafter' },
      closesDrafter: true,
      createdAt: '2026-12-01T09:00:00.000Z',
    },
  },
);

/** The issues flow with a change that wasn't saved: a limit whose line goes to a step that was deleted. */
const UNSAVED_GRAPH: IntakeGraph = {
  ...ISSUES.graph,
  nodes: [...ISSUES.graph.nodes, { id: 'limit', kind: 'limit', name: 'Limit', config: { atATime: 1 }, next: 'triage' }],
};

const EDITOR: FlowEditor = {
  unsaved: new Map([[ISSUES.id, { graph: UNSAVED_GRAPH, problem: saveProblem('step limit goes to "triage", which is no step of the flow', UNSAVED_GRAPH), baseVersion: 1 }]]),
  canUndo: true,
  canRedo: false,
  change: nothing,
  move: async () => true,
  addLoose: nothing,
  removeLoose: nothing,
  join: async () => undefined,
  addFlow: async () => undefined,
  undo: nothing,
  redo: nothing,
  keep: nothing,
  discard: nothing,
  versions: async () => [],
};

/** A flow board being edited: its toolbar, a change that wasn't saved on the step it is about, and a draft to keep. */
export function FlowBoardEditGallery() {
  const desk = { gap: tokenNumber('--desk-dot-gap'), size: tokenNumber('--desk-dot-size') };
  return (
    <section className="gallery-prefab-boards" data-testid="flow-board-edit-gallery">
      <div className="gallery-prefab-board" data-size="flows">
        <FlowBoardView board={INTAKE} desk={desk} world={WORLD} mode="select" onMode={nothing} onOpenBoard={nothing} flows={[ISSUES, DRAFTED]} held={HELD} problem={null} edit={EDITOR} sheetReads={SHEET_READS} />
      </div>
    </section>
  );
}

/** The time the sheets' fakes are drawn at, so "waited 38 min" stays the same in every shot. */
const SHEET_NOW = Date.parse('2026-12-01T10:00:00.000Z');
const minutesAgo = (minutes: number) => new Date(SHEET_NOW - minutes * 60_000).toISOString();

const answer = (seq: number, itemId: string, title: string, said: string, reason: string, cost: number): IntakeStepAnswer => ({
  seq,
  nodeId: 'assess',
  name: 'Worth building?',
  kind: 'quickAgent',
  answer: said,
  reason,
  at: minutesAgo(seq * 7),
  ms: 2400 + seq * 300,
  cost,
  itemId,
  title,
});

/** The item being assessed: the steps it took to get there. */
const TRAIL = {
  item: { ...held(ISSUES.id, 1)[0]!, id: 'iss-9', title: 'Dark mode for the dashboard', status: 'running', body: '', fields: {} },
  steps: (
    [
      ['issues', 'Issues', 'source', null, 'came in from GitHub', 0, null],
      ['spam', 'Prompt injection', 'function', 'no', 'built-in check', 2, null],
      ['kind', 'What is it?', 'rule', 'other', 'no label matched', 4, null],
      ['assess', 'Worth building?', 'quickAgent', null, 'Worth building? could not decide: it timed out', 1500, null],
      ['assess', 'Worth building?', 'quickAgent', 'yes', 'Asked for by several teams and on this quarter’s list.', 3100, 0.004],
    ] as const
  ).map(([nodeId, name, kind, answer, reason, ms, cost], index): IntakeTrailStep => ({ seq: index + 1, nodeId, name, kind, answer, reason, ms, cost, at: new Date(SHEET_NOW - 60_000 + ms).toISOString() })),
  made: [],
} satisfies { item: IntakeItem; steps: IntakeTrailStep[]; made: IntakeMade[] };

/** What the sheets read, made up: a limit with two slots held and two waiting, a replay, and a quick agent's last answers. */
const SHEET_READS: SheetReads = {
  limits: async () => [
    {
      nodeId: 'two',
      name: 'Two on call',
      config: { atATime: 2, perDay: 6, freesWhen: 'huddleClosed' },
      slots: [
        { itemId: 'inc-1', title: 'Checkout errors in eu-west', agent: 'call-1', job: null, since: minutesAgo(52), cutOff: null },
        { itemId: 'inc-2', title: 'Login latency over 4 s', agent: 'call-2', job: null, since: minutesAgo(20), cutOff: null },
      ],
      waiting: [
        { itemId: 'inc-3', title: 'Payments webhook timing out', since: minutesAgo(38) },
        { itemId: 'inc-4', title: 'Search index behind by an hour', since: minutesAgo(9) },
      ],
      lastHour: 2,
      lastDay: 5,
    },
  ],
  replay: async () => ({ items: 50, changed: [], answers: { bug: 41, other: 9 } }),
  answers: async () => [
    answer(1, 'iss-1', 'Dark mode for the dashboard', 'yes', 'Asked for by several teams and on this quarter’s list.', 0.004),
    answer(2, 'iss-2', 'Export reports to PDF', 'no', 'Not on the roadmap; a one-off ask.', 0.003),
    answer(3, 'iss-3', 'Keyboard shortcut for search', 'yes', 'Small and in the search work already planned.', 0.004),
  ],
  trail: async () => TRAIL,
  testFire: async () => ({ flowId: ISSUES.id, version: 1, item: { title: TRAIL.item.title, from: TRAIL.item.from, sourceId: 'issues' }, steps: [], end: { kind: 'hold', reason: 'a draft runs nothing' } }),
  stoppedAt: async () => null,
  sendNow: async () => null,
  ok: async () => null,
  done: async () => null,
  drop: async () => null,
  onMoved: () => nothing,
};

const line = (from: string, to: string, lastHour: number, answer: string | null = null): IntakeLiveLine => ({ from, answer, to, lastHour });

/** An item held in `flowId` for the user, going `way` when they let it. Its reason is its summary's. */
const heldLive = (flowId: string, title: string, way: IntakeHeldWay): IntakeLiveItem => ({ itemId: `${flowId}-${title}`, title, place: 'held', nodeId: null, why: null, since: minutesAgo(20), way });
/** The issues flow with one item being assessed and one on its way in, a limit full, and an agent that is gone. */
const LIVE: LiveBoard = {
  flows: new Map(
    (
      [
        {
          flowId: ISSUES.id,
          lines: [line('issues', 'spam', 14), line('spam', 'drop', 1, 'yes'), line('spam', 'kind', 13, 'no'), line('kind', 'bugs', 8, 'bug'), line('kind', 'assess', 5, 'other'), line('assess', 'ok', 4, 'yes')],
          items: [
            { itemId: 'iss-9', title: 'Dark mode for the dashboard', place: 'running', nodeId: 'assess', why: null, since: null },
            heldLive(ISSUES.id, 'Offline mode', { does: 'done', version: 1 }),
            heldLive(ISSUES.id, 'Export reports to PDF', { does: 'on', from: 'assess', answer: 'no', to: 'bugs', version: 1 }),
            heldLive(ISSUES.id, 'Keyboard shortcut for search', { does: 'again', from: 'assess', version: 1 }),
            heldLive(ISSUES.id, 'Single sign-on for every workspace, with roles from the directory', { does: 'done', version: 1 }),
          ],
          heldCount: 4,
          stuck: [],
        },
        {
          flowId: INCIDENTS.id,
          lines: [line('incidents', 'sev', 6), line('sev', 'two', 4, 'yes'), line('sev', 'drop', 2, 'no'), line('two', 'call', 2)],
          items: [heldLive(INCIDENTS.id, 'Checkout errors in us-east', { does: 'again', from: 'call', version: 1 })],
          heldCount: 1,
          stuck: [{ nodeId: 'two', kind: 'limitFull', why: 'all 2 slots are taken', since: minutesAgo(38) }],
        },
        {
          flowId: TICKETS.id,
          lines: [line('tickets', 'team', 3), line('team', 'lead', 2, 'web'), line('team', 'ops', 1, 'ops'), line('team', 'ok', 0, 'rest')],
          items: [
            { itemId: 'tkt-1', title: 'Rotate the staging keys', place: 'waiting', nodeId: 'team', why: 'its agent is gone', since: minutesAgo(12), goneAt: 'ops' },
            { itemId: 'tkt-2', title: 'Renew the wildcard certificate', place: 'waiting', nodeId: 'team', why: 'its agent is gone', since: minutesAgo(7), goneAt: 'ops' },
          ],
          heldCount: 0,
          stuck: [{ nodeId: 'ops', kind: 'destinationGone', why: 'its agent is gone', since: minutesAgo(12) }],
        },
      ] satisfies IntakeFlowLive[]
    ).map((each) => [each.flowId, each]),
  ),
  travels: [{ id: 1, flowId: ISSUES.id, itemId: 'iss-10', title: 'Crash on save', legs: [line('kind', 'bugs', 8, 'bug')] }],
};

const heldFor = (flowId: string, title: string, reason: string | null): IntakeItemSummary => ({ ...held(flowId, 1)[0]!, id: `${flowId}-${title}`, title, reason });
/** Four at the issues flow's Your approval, one more than it shows, and one in the incidents flow, which has none: on the step it stopped at. */
const LIVE_HELD: HeldItems = new Map([
  [
    ISSUES.id,
    [
      heldFor(ISSUES.id, 'Offline mode', null),
      heldFor(ISSUES.id, 'Export reports to PDF', null),
      heldFor(ISSUES.id, 'Keyboard shortcut for search', 'it may have been routed: check first (it took longer than 60 s)'),
      heldFor(ISSUES.id, 'Single sign-on for every workspace, with roles from the directory', null),
    ],
  ],
  [INCIDENTS.id, [heldFor(INCIDENTS.id, 'Checkout errors in us-east', 'the zone On call has no folder to start an agent in')]],
]);

const LIVE_EDITOR: FlowEditor = { ...EDITOR, unsaved: new Map(), canUndo: false };
const LIVE_READS: SheetReads = { ...SHEET_READS, stoppedAt: async () => 'call' };

/** A flow board at work: an item on its way, one being worked on, some held for your approval, and two stuck steps. */
export function FlowBoardLiveGallery() {
  const desk = { gap: tokenNumber('--desk-dot-gap'), size: tokenNumber('--desk-dot-size') };
  const section = useGallerySection();
  // An open trail takes Esc wherever the focus is, so it isn't there while another section is shown alone.
  const showsTrail = section === null || section === 'flow-board-live-gallery';
  const live = { board: LIVE, arrived: nothing };
  return (
    <section className="gallery-prefab-boards" data-testid="flow-board-live-gallery">
      {[[ISSUES], [INCIDENTS, TICKETS]].map((flows) => (
        <div key={flows[0]!.id} className="gallery-prefab-board" data-size="flows" data-testid="flow-board-live-state">
          <FlowBoardView
            board={INTAKE}
            desk={desk}
            world={WORLD}
            mode="select"
            onMode={nothing}
            onOpenBoard={nothing}
            flows={flows}
            held={new Map([...LIVE_HELD].filter(([id]) => flows.some((each) => each.id === id)))}
            problem={null}
            edit={LIVE_EDITOR}
            live={live}
            sheetReads={LIVE_READS}
            sheetNow={SHEET_NOW}
          />
        </div>
      ))}
      {showsTrail && (
        <div className="gallery-prefab-board" data-size="flows" data-testid="flow-board-live-state">
          <FlowBoardView board={INTAKE} desk={desk} world={WORLD} mode="select" onMode={nothing} onOpenBoard={nothing} flows={[ISSUES]} held={new Map()} problem={null} edit={LIVE_EDITOR} followed={{ flowId: ISSUES.id, itemId: TRAIL.item.id }} sheetReads={SHEET_READS} sheetNow={SHEET_NOW} />
        </div>
      )}
    </section>
  );
}

/** A replay whose script steps used up its runs, so a rule's counts are of some of the items only. */
const CUT_SHORT_READS: SheetReads = { ...SHEET_READS, replay: async () => ({ items: 50, changed: [], unreplayed: 23, scriptsCutShort: true, answers: { bug: 22, other: 5 } }) };

/** Each kind of step opened in its sheet: a limit, a router, a rule and a quick agent, then the rule with its replay cut short. */
const SHEETS: { flow: IntakeFlow; stepId: string; reads?: SheetReads }[] = [
  { flow: INCIDENTS, stepId: 'two' },
  { flow: TICKETS, stepId: 'team' },
  { flow: ISSUES, stepId: 'kind' },
  { flow: ISSUES, stepId: 'assess' },
  { flow: ISSUES, stepId: 'kind', reads: CUT_SHORT_READS },
];

/** A flow board with a step opened, once for each kind of sheet. */
export function FlowBoardSheetsGallery() {
  const desk = { gap: tokenNumber('--desk-dot-gap'), size: tokenNumber('--desk-dot-size') };
  const editor: FlowEditor = { ...EDITOR, unsaved: new Map(), canUndo: false };
  return (
    <section className="gallery-prefab-boards" data-testid="flow-board-sheets-gallery">
      {SHEETS.map(({ flow: opened, stepId, reads = SHEET_READS }, index) => (
        <div key={index} className="gallery-prefab-board" data-size="flows" data-testid="flow-board-sheet-state">
          <FlowBoardView
            board={INTAKE}
            desk={desk}
            world={WORLD}
            mode="select"
            onMode={nothing}
            onOpenBoard={nothing}
            flows={[opened]}
            held={new Map()}
            problem={null}
            edit={editor}
            opened={{ flowId: opened.id, stepId }}
            sheetReads={reads}
            sheetNow={SHEET_NOW}
          />
        </div>
      ))}
    </section>
  );
}

/** GitHub connected and Linear not, so a card says so. */
const TRACKERS: TrackerReads = {
  status: async (provider) => ({ provider, connected: provider === 'github' }),
  scopes: async (provider) => (provider === 'github' ? { status: 'ok', scopes: [{ key: 'acme/web', name: 'acme/web' }] } : { status: 'needsCredential' }),
};
const STARTED = flow('flow-started', FLOW_STARTERS[0]!.name, FLOW_STARTERS[0]!.graph);

/** A flow board with nothing on it yet, then one with a flow just made from it, its guide asking for the first blank. */
export function FlowBoardBlankGallery() {
  const desk = { gap: tokenNumber('--desk-dot-gap'), size: tokenNumber('--desk-dot-size') };
  const shared = { board: EMPTY, desk, world: WORLD, mode: 'select', onMode: nothing, onOpenBoard: nothing, onConnect: nothing, held: new Map(), problem: null, edit: { ...EDITOR, unsaved: new Map(), canUndo: false }, trackers: TRACKERS, sheetReads: SHEET_READS } as const;
  return (
    <section className="gallery-prefab-boards" data-testid="flow-board-blank-gallery">
      <div className="gallery-prefab-board" data-size="wide">
        <FlowBoardView {...shared} flows={[]} />
      </div>
      <div className="gallery-prefab-board" data-size="wide">
        <FlowBoardView {...shared} flows={[STARTED]} guided={STARTED} />
      </div>
    </section>
  );
}
