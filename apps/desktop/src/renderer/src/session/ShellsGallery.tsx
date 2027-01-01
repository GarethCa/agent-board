// The gallery of what runs in the background (`#gallery-shells`, a page of the dev gallery's own): a command's or a
// workflow's badge in each chat look, and the bar and card under the chat in each state. Fixed data and no daemon, so its
// shots are the same every run; the badges, the bar and the card can be pressed.
import { useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { Agent, ChatEntry, ShellEnd, ShellOutput, WorkflowAgent, WorkflowEnd, WorkflowPhase, WorkflowRun } from '@agent-board/daemon/protocol';
import { AGENT_TILE_SIZE } from '@agent-board/daemon/board-layout';
import { HybridTile } from '../board/HybridTile';
import { galleryAgent } from '../board/TileGallery';
import { FixedNow } from '../inbox/use-now';
import { chatItems } from './chat';
import { CHAT_LOOKS } from './chat-looks';
import { ChatSettingContext, type ChatSetting } from './chat-parts';
import { CHAT_STYLES, type ChatStyle } from './chat-style';
import { LookStream } from './ChatView';
import { MIN_DETAILS_WIDTH } from './details-width';
import { Composer } from './Composer';
import { AgentShelves, type ShelfActions } from './AgentShelves';
import type { RecordDeletes } from './RecordList';
import { ShelfShells, ShellTray } from './ShellTray';
import type { ShelfId } from './shelves';
import { chatShells, type SeenShell } from './shells';
import { CLOSED_CARD, openShellOf, type ShellCardState } from './shell-card';
import { useShellFocus } from './use-shell-focus';
import type { ShellOutputs, WorkflowRuns } from './use-shell-output';
import { cardPlace, nextTray } from './use-shell-tray';

const at = (time: string) => `2026-01-01T${time}.000Z`;
const NOW = Date.parse(at('10:12:04'));

/** A command left running in the background: its call, and the result that says so. */
const started = (id: string, command: string, time: string): ChatEntry[] => [
  { kind: 'tool-call', id, name: 'Bash', input: { command, run_in_background: true }, at: at(time) },
  { kind: 'tool-result', id, output: 'Command running in background', isError: false, background: { taskId: id }, at: at(time) },
];
const ran = (id: string, command: string, output: string, time: string): ChatEntry[] => [
  { kind: 'tool-call', id, name: 'Bash', input: { command }, at: at(time) },
  { kind: 'tool-result', id, output, isError: false, at: at(time) },
];
const ended = (toolUseId: string, outcome: ShellEnd['outcome'], time: string, exitCode?: number): ChatEntry => ({
  kind: 'notified',
  shell: { toolUseId, outcome, ...(exitCode === undefined ? {} : { exitCode }) },
  at: at(time),
});
const asked = (text: string, time: string): ChatEntry => ({ kind: 'user', text, at: at(time) });
const replied = (text: string, time: string): ChatEntry => ({ kind: 'assistant', text, at: at(time) });
const running = (toolUseId: string, command: string, time: string): SeenShell => ({ toolUseId, command, startedAt: at(time), running: true });

const DEV = 'pnpm dev';
const TESTS = 'pnpm test --watch';
const MAIL = 'pnpm mail:preview';
const SEED = 'pnpm seed:orders --count 200';
const LONG = 'DATABASE_URL=postgres://localhost:5432/shop_dev REDIS_URL=redis://localhost:6379/2 pnpm --filter @shop/api exec tsx watch --clear-screen=false --env-file=.env.local src/server/index.ts --port 4010 --verbose';

const OUTPUT: ReadonlyMap<string, ShellOutput> = new Map([
  [
    'dev',
    {
      status: 'ok',
      lines: [
        '> shop@0.0.0 dev',
        '> vite',
        '  VITE v7.1.2  ready in 412 ms',
        '  ➜  Local:   http://localhost:5173/',
        '  ➜  Network: use --host to expose',
        '10:04:11 [vite] hmr update /src/checkout/Discount.tsx',
        '10:09:37 [vite] hmr update /src/checkout/Total.tsx',
      ],
    },
  ],
  ['tests', { status: 'ok', lines: [' Test Files  12 passed (12)', '      Tests  84 passed (84)', ' PASS  Waiting for file changes...'] }],
  ['mail', { status: 'ok', lines: ['Mail preview on http://localhost:3030'] }],
  ['seed', { status: 'ok', lines: ['Seeded 150 of 200 orders', 'Seeded 200 of 200 orders', 'Done.'] }],
  ['failed', { status: 'ok', lines: ['> shop@0.0.0 dev', '> vite', 'Error: Port 5173 is already in use'] }],
  ['long', { status: 'ok', lines: [] }],
  ['gone', { status: 'gone' }],
]);
/** The same lines every time, and nothing read. */
const OUTPUTS: ShellOutputs = { lastOf: (id) => OUTPUT.get(id), subscribe: () => () => {}, watch: () => () => {} };

/** A workflow launched: its call, and the result that names it. */
const launched = (id: string, name: string, time: string): ChatEntry[] => [
  { kind: 'tool-call', id, name: 'Workflow', input: { script: 'export const meta = {}' }, at: at(time) },
  { kind: 'tool-result', id, output: 'Workflow launched', isError: false, workflow: { taskId: id, name }, at: at(time) },
];
const over = (toolUseId: string, time: string, end: Omit<WorkflowEnd, 'toolUseId'>): ChatEntry => ({ kind: 'notified', workflow: { toolUseId, ...end }, at: at(time) });
const runs = (toolUseId: string, name: string, time: string): SeenShell => ({ toolUseId, name, startedAt: at(time), running: true });
const phase = (title: string, running: number, done: number, unfinished = 0): WorkflowPhase => ({ title, running, done, unfinished });
const agentAt = (label: string, time: string, name: string, input: Record<string, string>): WorkflowAgent => ({ label, done: false, startedAt: at(time), call: { name, input } });
const agentDone = (label: string): WorkflowAgent => ({ label, done: true, startedAt: null, call: null });

const REVIEW = 'review-checkout';
const DOCS = 'write-docs';
const LONG_NAME = 'review-every-change-to-the-checkout-and-the-basket-since-the-last-release-and-write-up-what-is-worth-fixing-first';
const FOUND = ['Prices', 'Discounts', 'Stock', 'Addresses', 'Payments', 'Check: rounding', 'Check: stock race'].map(agentDone);
const CHECKING: WorkflowRun = {
  status: 'ok',
  phases: [phase('Find', 0, 5), phase('Check', 3, 2), phase('Write up', 0, 0)],
  agents: [
    agentAt('Check: discount', '10:09:30', 'Read', { file_path: '/shop/src/cart/discount.ts' }),
    agentAt('Check: totals', '10:10:12', 'Bash', { command: 'pnpm vitest run src/checkout/total.test.ts' }),
    agentAt('Check: address', '10:11:40', 'Grep', { pattern: 'validatePostcode' }),
    ...FOUND,
  ],
};
const RUNS: ReadonlyMap<string, WorkflowRun> = new Map<string, WorkflowRun>([
  ['review', CHECKING],
  ['docs', { status: 'ok', phases: [phase('Read', 4, 0), phase('Write', 0, 0)], agents: ['Cart', 'Checkout', 'Orders', 'Refunds'].map((label) => agentAt(label, '10:11:20', 'Read', { file_path: `/shop/src/${label.toLowerCase()}/index.ts` })) }],
  [
    'long-name',
    {
      status: 'ok',
      phases: [phase('Find what changed since the last release', 0, 5), phase('Check each finding against the code as it is now', 1, 2), phase('Write up', 0, 0)],
      agents: [agentAt('Check whether a discount can be used twice on one basket when two tabs are open', '10:09:30', 'Read', { file_path: '/shop/src/checkout/discounts/apply-discount-to-basket.ts' }), ...FOUND],
    },
  ],
  ['finished', { status: 'ok', phases: [phase('Find', 0, 5), phase('Check', 0, 5), phase('Write up', 0, 1)], agents: [] }],
  ['broke', { status: 'ok', phases: [phase('Find', 0, 5), phase('Check', 0, 3, 2), phase('Write up', 0, 0)], agents: [] }],
  ['cut', { status: 'ok', phases: [phase('Find', 0, 5), phase('Check', 0, 2, 3), phase('Write up', 0, 0)], agents: [] }],
  ['odd', { status: 'unreadable' }],
]);
const WORKFLOW_RUNS: WorkflowRuns = { lastOf: (id) => RUNS.get(id), subscribe: () => () => {}, watch: () => () => {} };

interface Said {
  entries: ChatEntry[];
  seen: SeenShell[];
}

/** One running, one done, one that failed and one that was stopped, in one run of steps. */
const EACH_STATE: Said = {
  entries: [
    asked('Start the shop and fill it with some orders.', '10:00:00'),
    ...started('seed', SEED, '10:00:02'),
    ...started('failed', DEV, '10:00:04'),
    ended('failed', 'failed', '10:00:06', 1),
    ...ran('port', 'lsof -ti :5173', '', '10:00:10'),
    ended('seed', 'finished', '10:01:54', 0),
    ...started('mail', MAIL, '10:02:00'),
    ended('mail', 'stopped', '10:02:20'),
    ...started('tests', TESTS, '10:02:26'),
    replied('The orders are in and the tests are watching. The shop could not take its port, so I am looking at what has it.', '10:03:00'),
  ],
  seen: [running('tests', TESTS, '10:02:26')],
};

const ONE: Said = {
  entries: [asked('Start the shop.', '10:00:00'), ...started('dev', DEV, '10:00:00'), replied('The shop is on http://localhost:5173.', '10:00:08')],
  seen: [running('dev', DEV, '10:00:00')],
};

const SEVERAL: Said = {
  entries: [
    asked('Start the shop, the tests and the mail preview.', '09:59:50'),
    ...started('dev', DEV, '10:00:00'),
    ...started('tests', TESTS, '10:02:26'),
    ...started('mail', MAIL, '10:08:52'),
    replied('All three are up. The mail preview is on http://localhost:3030.', '10:09:00'),
  ],
  seen: [running('dev', DEV, '10:00:00'), running('tests', TESTS, '10:02:26'), running('mail', MAIL, '10:08:52')],
};

const SOME_DONE: Said = {
  entries: [
    asked('Start the shop and fill it with some orders.', '09:59:50'),
    ...started('dev', DEV, '10:00:00'),
    ...started('seed', SEED, '10:00:10'),
    ended('seed', 'finished', '10:02:02', 0),
    ...started('mail', MAIL, '10:02:04'),
    ended('mail', 'stopped', '10:02:08'),
    replied('The orders are in.', '10:02:10'),
  ],
  seen: [running('dev', DEV, '10:00:00')],
};

const FAILED: Said = {
  entries: [asked('Start the shop.', '10:00:00'), ...started('failed', DEV, '10:00:04'), ended('failed', 'failed', '10:00:06', 1), replied('Another program has port 5173.', '10:00:12')],
  seen: [],
};

const LONG_COMMAND: Said = {
  entries: [asked('Run the API against the dev database.', '09:07:50'), ...started('long', LONG, '09:08:00'), replied('The API is starting.', '09:08:05')],
  seen: [running('long', LONG, '09:08:00')],
};

/** Two running, and one finished whose output has gone. */
const ONE_GONE: Said = {
  entries: [
    asked('Start the shop and the tests, and fill it with some orders.', '09:59:50'),
    ...started('dev', DEV, '10:00:00'),
    ...started('gone', SEED, '10:00:10'),
    ended('gone', 'finished', '10:02:02', 0),
    ...started('tests', TESTS, '10:02:26'),
    replied('The orders are in, and the tests are watching.', '10:02:40'),
  ],
  seen: [running('dev', DEV, '10:00:00'), running('tests', TESTS, '10:02:26')],
};

const LONG_AND_FAILED: Said = {
  entries: [
    asked('Run the API against the dev database, and start the shop.', '09:07:50'),
    ...started('long', LONG, '09:08:00'),
    ...started('failed', DEV, '09:08:04'),
    ended('failed', 'failed', '09:08:06', 1),
    replied('The API is starting. Another program has port 5173.', '09:08:12'),
  ],
  seen: [running('long', LONG, '09:08:00')],
};

/** More than a sidebar holds, a very long command among them. */
const MANY: Said = {
  entries: [
    asked('Start everything the shop needs.', '09:07:50'),
    ...started('dev', DEV, '09:08:00'),
    ...started('long', LONG, '09:08:02'),
    ...started('tests', TESTS, '09:08:04'),
    ...started('seed', SEED, '09:08:06'),
    ...started('mail', MAIL, '09:08:08'),
    replied('All five are up.', '09:09:00'),
  ],
  seen: [running('dev', DEV, '09:08:00'), running('long', LONG, '09:08:02'), running('tests', TESTS, '09:08:04'), running('seed', SEED, '09:08:06'), running('mail', MAIL, '09:08:08')],
};

const ASKED = asked('Review the checkout before we ship it.', '10:03:50');
const ONE_WORKFLOW: Said = {
  entries: [ASKED, ...launched('review', REVIEW, '10:04:00'), replied('The review is running. I will write it up when it is done.', '10:04:08')],
  seen: [runs('review', REVIEW, '10:04:00')],
};
const WITH_SHELLS: Said = {
  entries: [ASKED, ...started('dev', DEV, '10:00:00'), ...started('tests', TESTS, '10:02:26'), ...launched('review', REVIEW, '10:04:00'), replied('The review is running beside the shop and its tests.', '10:04:08')],
  seen: [running('dev', DEV, '10:00:00'), running('tests', TESTS, '10:02:26'), runs('review', REVIEW, '10:04:00')],
};
const TWO_WORKFLOWS: Said = {
  entries: [ASKED, ...launched('review', REVIEW, '10:04:00'), ...launched('docs', DOCS, '10:09:54'), replied('Both are running.', '10:10:00')],
  seen: [runs('review', REVIEW, '10:04:00'), runs('docs', DOCS, '10:09:54')],
};
const LONG_WORKFLOW: Said = {
  entries: [ASKED, ...launched('long-name', LONG_NAME, '10:04:00'), replied('The review is running.', '10:04:08')],
  seen: [runs('long-name', LONG_NAME, '10:04:00')],
};
const ODD_WORKFLOW: Said = { entries: [ASKED, ...launched('odd', REVIEW, '10:04:00'), replied('The review is running.', '10:04:08')], seen: [runs('odd', REVIEW, '10:04:00')] };
const endedWorkflow = (id: string, said: string, end: Omit<WorkflowEnd, 'toolUseId'>): Said => ({
  entries: [ASKED, ...launched(id, REVIEW, '10:01:00'), over(id, '10:10:40', end), replied(said, '10:10:50')],
  seen: [],
});
const FINISHED_WORKFLOW = endedWorkflow('finished', 'Four problems are real. I am fixing them now.', { outcome: 'finished', agents: 11, tokens: 1_240_000, ms: 580_000 });
const FAILED_WORKFLOW = endedWorkflow('broke', 'The review broke before its write-up.', { outcome: 'failed', agents: 10, failed: 2, tokens: 910_000, ms: 372_000 });
const STOPPED_WORKFLOW = endedWorkflow('cut', 'Stopped. Seven agents had finished.', { outcome: 'stopped' });

interface WindowProps {
  said: Said;
  caption: string;
  testId: string;
  style: ChatStyle;
  runs?: ChatSetting['runs'];
  card?: ShellCardState;
  /** The agent, where it is not the plain one. */
  agent?: Agent;
  height?: number;
  /** The sidebar beside the chat: its width, the shelf it is on, and whether it is collapsed to its rail. */
  sidebar?: { width?: number; shelf?: ShelfId; rail?: boolean };
  /** How wide the whole window is, with its sidebar. */
  width?: number;
}

/** A session window's chat and message box, with the agent's shells between them, or in the sidebar where it has one. */
function Window({ said, caption, testId, style, runs, card = CLOSED_CARD, agent = AGENT, height = 420, sidebar, width }: WindowProps) {
  const [shelf, setShelf] = useState<ShelfId>(sidebar?.shelf ?? 'page');
  const [collapsed, setCollapsed] = useState(sidebar?.rail ?? false);
  const place = cardPlace(sidebar && { beside: !collapsed, shelf });
  const { focus, follow } = useShellFocus();
  const items = useMemo(() => chatItems(said.entries), [said]);
  const [tray, step] = useReducer(nextTray, { shells: chatShells(said.entries, said.seen).list, card });
  const press = (next: { kind: 'bar' } | { kind: 'badge'; id: string }) => {
    follow(next.kind);
    step({ ...next, unseen: place === 'other-shelf' });
    setShelf('page');
  };
  // Its runs open as `runs` has them, but each call's own command and result closed until pressed.
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(() => new Map(said.entries.flatMap((entry) => (entry.kind === 'tool-call' ? [[entry.id, false]] : []))));
  const setting: ChatSetting = {
    style,
    runs,
    toggled,
    onToggle: (key, open) => setToggled((last) => new Map(last).set(key, open)),
    harness: 'claude',
    sessionId: AGENT.sessionId,
    onOpenLink: () => {},
    atWork: false,
    shells: {
      byCall: new Map(tray.shells.map((shell) => [shell.id, shell])),
      at: place === 'other-shelf' ? undefined : openShellOf(tray.card, tray.shells),
      onPress: (id) => press({ kind: 'badge', id }),
    },
  };
  // At its end, as a chat is.
  const log = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => log.current?.scrollTo({ top: log.current.scrollHeight }), []);
  const shells = {
    outputs: OUTPUTS,
    runs: WORKFLOW_RUNS,
    shells: tray.shells,
    card: tray.card,
    place,
    focus,
    onBar: () => press({ kind: 'bar' }),
    onRow: (id: string) => step({ kind: 'row', id }),
    onClose: () => step({ kind: 'close' }),
    onShow: () => {},
  };
  const chat = (
    <div className="shells-gallery-window" data-surface="window" style={{ height }}>
      <div className="session-panes">
        <div className="session-own-view">
          <div className="session-chat-view" data-page-theme="match">
            <div className="chat-frame" data-style={style}>
              <div ref={log} className="chat-view" data-style={style}>
                <ChatSettingContext.Provider value={setting}><LookStream work={CHAT_LOOKS[style].work} items={items} /></ChatSettingContext.Provider>
              </div>
            </div>
          </div>
          <ShellTray {...shells} chatTheme="match" />
          <Composer agent={agent} chatTheme="match" look={style} onShowTerminal={undefined} />
        </div>
      </div>
    </div>
  );
  return (
    <figure className="shelves-gallery-frame" data-testid={testId}>
      <figcaption>{caption}</figcaption>
      {sidebar ? (
        <div className="shells-gallery-with-sidebar session-window-body" style={{ height, width }}>
          <AgentShelves
            agent={agent}
            agents={[agent]}
            shows="explicit"
            folder={agent.cwd}
            home={undefined}
            gate={null}
            now={new Date(NOW)}
            records={NO_RECORDS}
            actions={NO_ACTIONS}
            width={sidebar.width ?? 316}
            collapsed={collapsed}
            onCollapsed={setCollapsed}
            shelf={shelf}
            onShelf={setShelf}
            shells={<ShelfShells {...shells} />}
          />
          {chat}
        </div>
      ) : (
        chat
      )}
    </figure>
  );
}

const NO_RECORDS: RecordDeletes = { fading: new Set(), remove: () => {}, restore: () => {} };
const NO_ACTIONS: ShelfActions = { openLink: () => {}, openPullRequest: () => {}, openWeb: () => {}, revealFile: () => {}, copyFolder: () => {}, revealFolder: () => {} };
const AGENT: Agent = { ...galleryAgent('idle'), harness: 'claude' };
/** One that wrote a page of its own, which the card sits above. */
const WITH_PAGE: Agent = {
  ...AGENT,
  page: { name: 'Checkout', icon: 'rocket', writtenAt: at('10:09:00'), blocks: [{ kind: 'note', title: 'Test logins', icon: 'key-round', tone: 'teal', text: 'ann, bob and cy\npassword: demo' }] },
};
const openAt = (id: string): ShellCardState => ({ open: true, at: id });

const min = (minutes: number) => new Date(NOW - (minutes + 0.5) * 60_000).toISOString();
const workflowTile = (sessionId: string, workflows: Agent['workflows'], commands: Agent['commands'] = []): Agent => ({
  ...galleryAgent(workflows.length > 0 ? 'on-command' : 'idle'),
  sessionId,
  name: 'Review the checkout',
  commands,
  workflows,
});
const reviewing = { toolUseId: 'review', name: REVIEW, startedAt: min(8) };
/** Agents' tiles with a workflow running: alone, with another, with a shell, with a very long name, and once it has ended. */
const TILES: Agent[] = [
  workflowTile('workflow-one', [reviewing]),
  workflowTile('workflow-two', [reviewing, { toolUseId: 'docs', name: DOCS, startedAt: min(2) }]),
  workflowTile('workflow-shell', [reviewing], [{ command: DEV, startedAt: min(12) }]),
  workflowTile('workflow-long', [{ toolUseId: 'long', name: LONG_NAME, startedAt: min(8) }]),
  workflowTile('workflow-ended', []),
];

export function ShellsGallery() {
  return (
    <FixedNow.Provider value={NOW}>
      <section className="shelves-gallery" data-testid="shells-gallery" aria-label="Background shells">
        <h2>Background shells</h2>
        <div className="shelves-gallery-row" data-testid="shells-gallery-looks">
          {CHAT_STYLES.map((style) => (
            <Window key={style} testId={`shells-look-${style}`} caption={`${CHAT_LOOKS[style].name}, its steps open`} said={EACH_STATE} style={style} runs="expanded" height={520} />
          ))}
        </div>
        <div className="shelves-gallery-row" data-testid="shells-gallery-closed">
          <Window testId="shells-closed-column" caption="Column, its steps closed: a chip for each" said={EACH_STATE} style="column" runs="collapsed" />
          <Window testId="shells-closed-folded" caption="Folded, its steps closed: a chip for each" said={EACH_STATE} style="folded" runs="collapsed" />
        </div>
        <div className="shelves-gallery-row" data-testid="shells-gallery-bar">
          <Window testId="shells-bar-one" caption="One running" said={ONE} style="folded" />
          <Window testId="shells-bar-several" caption="Several running" said={SEVERAL} style="folded" />
          <Window testId="shells-bar-failed" caption="One failed" said={FAILED} style="folded" />
          <Window testId="shells-bar-cards" caption="One running, in Cards" said={ONE} style="cards" />
        </div>
        <div className="shelves-gallery-row" data-testid="shells-gallery-card">
          <Window testId="shells-card-one" caption="The card, one shell" said={ONE} style="folded" card={openAt('dev')} height={520} />
          <Window testId="shells-card-several" caption="The card, several" said={SEVERAL} style="folded" card={openAt('tests')} height={520} />
          <Window testId="shells-card-done" caption="The card, one finished and one stopped" said={SOME_DONE} style="folded" card={openAt('seed')} height={520} />
          <Window testId="shells-card-failed" caption="The card, one failed" said={FAILED} style="folded" card={openAt('failed')} height={520} />
          <Window testId="shells-card-long" caption="The card, a long command and no line yet" said={LONG_COMMAND} style="folded" card={openAt('long')} height={520} />
          <Window testId="shells-card-short" caption="The card in a short window: its list scrolls" said={SEVERAL} style="folded" card={openAt('tests')} height={340} />
          <Window testId="shells-card-cards" caption="The card, in Cards" said={ONE} style="cards" card={openAt('dev')} height={520} />
        </div>
        <div className="shelves-gallery-row" data-testid="shells-gallery-sidebar">
          <Window testId="shells-sidebar-one" caption="The sidebar open: the card in its Now, one shell" said={ONE} style="folded" card={openAt('dev')} height={520} sidebar={{}} />
          <Window testId="shells-sidebar-several" caption="Several, the output of one gone, over a page the agent wrote" said={ONE_GONE} style="folded" agent={WITH_PAGE} card={openAt('dev')} height={640} sidebar={{}} />
          <Window testId="shells-sidebar-narrow" caption="The narrowest sidebar: a long command, and one that failed" said={LONG_AND_FAILED} style="folded" card={openAt('long')} height={520} sidebar={{ width: MIN_DETAILS_WIDTH }} />
          <Window testId="shells-sidebar-closed" caption="The sidebar open, the card closed" said={SEVERAL} style="folded" height={520} sidebar={{}} />
          <Window testId="shells-sidebar-other" caption="Another shelf on: the bar shows the card again" said={SEVERAL} style="folded" card={openAt('dev')} height={520} sidebar={{ shelf: 'setup' }} />
          <Window testId="shells-sidebar-rail" caption="The sidebar collapsed: the card above the bar" said={SEVERAL} style="folded" card={openAt('tests')} height={520} sidebar={{ rail: true }} />
          <Window testId="shells-sidebar-many" caption="A narrow window, more shells than fit: Now scrolls" said={MANY} style="folded" runs="expanded" agent={WITH_PAGE} card={openAt('dev')} height={480} sidebar={{ width: 240 }} width={600} />
        </div>
        <div className="shelves-gallery-row" data-testid="shells-gallery-workflows">
          <Window testId="workflows-bar-one" caption="One workflow: the bar names its phase" said={ONE_WORKFLOW} style="folded" />
          <Window testId="workflows-bar-shells" caption="A workflow and two shells" said={WITH_SHELLS} style="folded" runs="collapsed" />
          <Window testId="workflows-bar-failed" caption="One failed" said={FAILED_WORKFLOW} style="folded" />
          <Window testId="workflows-bar-long" caption="A very long name" said={LONG_WORKFLOW} style="folded" runs="collapsed" />
          <Window testId="workflows-card-one" caption="The card, one workflow" said={ONE_WORKFLOW} style="folded" card={openAt('review')} height={520} />
          <Window testId="workflows-card-shells" caption="The card, a workflow and two shells" said={WITH_SHELLS} style="folded" card={openAt('review')} height={640} />
          <Window testId="workflows-card-two" caption="The card, two workflows" said={TWO_WORKFLOWS} style="folded" card={openAt('review')} height={600} />
          <Window testId="workflows-card-long" caption="The card, a very long name" said={LONG_WORKFLOW} style="folded" card={openAt('long-name')} height={600} />
          <Window testId="workflows-card-finished" caption="The card, one finished" said={FINISHED_WORKFLOW} style="folded" card={openAt('finished')} height={480} />
          <Window testId="workflows-card-failed" caption="The card, one failed" said={FAILED_WORKFLOW} style="folded" card={openAt('broke')} height={480} />
          <Window testId="workflows-card-stopped" caption="The card, one stopped" said={STOPPED_WORKFLOW} style="folded" card={openAt('cut')} height={480} />
          <Window testId="workflows-card-odd" caption="The card, one whose files can't be read" said={ODD_WORKFLOW} style="folded" card={openAt('odd')} height={480} />
          <Window testId="workflows-sidebar" caption="The sidebar open: phases, agents and output" said={WITH_SHELLS} style="folded" card={openAt('review')} height={700} sidebar={{}} />
          <Window testId="workflows-sidebar-narrow" caption="The narrowest sidebar: a very long name" said={LONG_WORKFLOW} style="folded" card={openAt('long-name')} height={640} sidebar={{ width: MIN_DETAILS_WIDTH }} />
        </div>
        <div className="shelves-gallery-row" data-testid="shells-gallery-tiles">
          {TILES.map((agent) => (
            <div key={agent.sessionId} style={AGENT_TILE_SIZE}>
              <HybridTile id={agent.sessionId} tile={{ label: agent.name, harness: agent.harness, agent }} />
            </div>
          ))}
        </div>
      </section>
    </FixedNow.Provider>
  );
}
