// The gallery of an agent's subagents on its message box (`#gallery-subagents`, a page of the dev gallery's own): one,
// several, more than fit, one that needs you, under a bar of shells, in each chat look and on a huddle's tile. Fixed data
// and no daemon, so its shots are the same every run; the robots can be pointed at and focused.
import { useLayoutEffect, useMemo, useRef } from 'react';
import type { Agent, ChatEntry, PermissionPrompt, Subagent, TranscriptChunk } from '@agent-board/daemon/protocol';
import { galleryAgent } from '../board/TileGallery';
import { FixedNow } from '../inbox/use-now';
import { chatItems } from './chat';
import { CHAT_LOOKS } from './chat-looks';
import { ChatSettingContext, type ChatSetting } from './chat-parts';
import { CHAT_STYLES, type ChatStyle } from './chat-style';
import { LookStream } from './ChatView';
import { Composer } from './Composer';
import { CLOSED_CARD } from './shell-card';
import { ShellTray } from './ShellTray';
import { chatShells, type Shell } from './shells';
import { ReadOutputContext } from './SubagentOpen';
import { useShellFocus } from './use-shell-focus';

const at = (time: string) => `2026-01-01T${time}.000Z`;
const NOW = Date.parse(at('10:12:04'));

const working = (id: string, description: string, startedAt: string, doing: Subagent['doing'], more: Partial<Subagent> = {}): Subagent => ({
  id,
  type: 'general-purpose',
  state: 'running',
  startedAt: at(startedAt),
  endedAt: null,
  result: null,
  description,
  doing,
  ...more,
});
const MAP = working('map', 'Map the checkout', '10:09:20', { tool: 'Read', detail: 'src/checkout/Total.tsx' });
const CALLERS = working('callers', 'Update the callers', '10:08:02', { tool: 'Edit', detail: 'src/cart/Cart.tsx' });
const TESTS = working('tests', 'Write the tests', '10:11:40', { tool: 'Bash', detail: 'pnpm vitest run src/checkout/Discount.test.ts' });
const PLAN = working('plan', 'Plan the emails', '10:11:58', undefined);
const REMOVE = working('remove', 'Remove the old build', '10:10:30', { tool: 'Bash', detail: 'rm -rf build' }, { state: 'needs-permission' });
const LONG = working('long', 'Check every page that shows a price, with and without a discount code, in each currency', '09:02:10', {
  tool: 'Bash',
  detail: 'DATABASE_URL=postgres://localhost:5432/shop_dev REDIS_URL=redis://localhost:6379/2 pnpm --filter @shop/api exec tsx scripts/check-prices.ts --currency all --discount SPRING --verbose',
});
const many = (count: number): Subagent[] => Array.from({ length: count }, (_, index) => working(`page-${index}`, `Check page ${index + 1}`, '10:07:00', { tool: 'Grep', detail: 'discount' }));

const SAID: ChatEntry[] = [
  { kind: 'user', text: 'Add discount codes to the checkout.', at: at('10:07:00') },
  { kind: 'assistant', text: 'I will split this up. One maps the checkout, one updates what calls it and one writes the tests.\n\nThe code goes in under the order total, and a wrong one says why it was refused. Once they are back I will put their work together, run every test and open the page to look at it myself.\n\nNothing else about the order changes: gift cards, delivery and tax stay as they are, and a total is never less than zero.', at: at('10:07:20') },
];
const SHELL = chatShells(
  [
    { kind: 'tool-call', id: 'dev', name: 'Bash', input: { command: 'pnpm dev', run_in_background: true }, at: at('10:00:00') },
    { kind: 'tool-result', id: 'dev', output: 'Command running in background', isError: false, background: { taskId: 'dev' }, at: at('10:00:00') },
  ],
  [{ toolUseId: 'dev', command: 'pnpm dev', startedAt: at('10:00:00'), running: true }],
).list;

/** What each has said and done, for its open box. */
const OUTPUT: ChatEntry[] = [
  { kind: 'user', text: 'Map the checkout: which files show the total, and what works it out?', at: at('10:09:20') },
  { kind: 'assistant', text: 'I will start from the page and follow the total back.', at: at('10:09:24') },
  { kind: 'tool-call', id: 'grep', name: 'Grep', input: { pattern: 'orderTotal' }, at: at('10:09:26') },
  { kind: 'tool-result', id: 'grep', output: 'src/checkout/Total.tsx\nsrc/cart/Cart.tsx\nsrc/api/orders.ts', isError: false, at: at('10:09:27') },
  { kind: 'assistant', text: 'Three files use it. `orders.ts` works it out; the other two only show it.', at: at('10:09:40') },
  { kind: 'tool-call', id: 'read', name: 'Read', input: { file_path: 'src/checkout/Total.tsx' }, at: at('10:12:01') },
];
const readOutput = (_session: string, _subagent: Subagent, since: number): Promise<TranscriptChunk> => Promise.resolve({ status: 'ok', generation: 1, from: since, earlier: false, entries: OUTPUT.slice(since) });
const ASKS: PermissionPrompt = { ...galleryAgent('needs-permission').permissions[0]!, id: 'ask-remove', toolInput: { command: 'rm -rf build' }, subagent: { id: 'remove', type: 'general-purpose' }, heldUntil: at('10:20:00') };

/** The card stays closed, so no shell's lines are read. */
const NOT_READ = { lastOf: () => undefined, watch: () => () => {}, subscribe: () => () => {} };

interface WindowProps {
  subagents: Subagent[];
  caption: string;
  testId: string;
  style?: ChatStyle;
  shells?: Shell[];
  /** How wide it is: a side of a split window can be narrow. */
  width?: number;
  /** Taller, with room for a robot's open box. */
  tall?: boolean;
}

/** A script of a dozen lines: what it asks scrolls, and its answers stay in sight. */
const SCRIPT = ['set -e', ...['build', 'dist', 'coverage', '.cache', '.turbo', 'out', 'tmp', 'logs', 'reports', '.next', '.vite'].map((folder) => `rm -rf ${folder}`)].join('\n');

const agentWith = (sessionId: string, subagents: Subagent[]): Agent => ({
  ...galleryAgent('running'),
  harness: 'claude',
  sessionId,
  subagents,
  permissions: subagents.includes(REMOVE) ? [sessionId === 'subagents-open-long' ? { ...ASKS, toolInput: { command: SCRIPT, description: 'Remove everything a build leaves' } } : ASKS] : [],
});

/** A session window's chat and message box, with the agent's subagents on the box. */
function Window({ subagents, caption, testId, style = 'folded', shells = [], width, tall = false }: WindowProps) {
  const agent = useMemo(() => agentWith(testId, subagents), [testId, subagents]);
  const items = useMemo(() => chatItems(SAID), []);
  const { focus } = useShellFocus();
  const setting: ChatSetting = { style, runs: undefined, toggled: new Map(), onToggle: () => {}, harness: 'claude', sessionId: testId, onOpenLink: () => {}, atWork: false };
  // At its end, as a chat is.
  const log = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => log.current?.scrollTo({ top: log.current.scrollHeight }), []);
  return (
    <figure className="shelves-gallery-frame" data-testid={testId}>
      <figcaption>{caption}</figcaption>
      <div className="shells-gallery-window" data-surface="window" style={{ height: tall ? 460 : 300, width }}>
        <div className="session-panes">
          <div className="session-own-view">
            <div className="session-chat-view" data-chat-theme="match">
              <div className="chat-frame" data-style={style}>
                <div ref={log} className="chat-view" data-style={style}>
                  <ChatSettingContext.Provider value={setting}>
                    <LookStream work={CHAT_LOOKS[style].work} items={items} />
                  </ChatSettingContext.Provider>
                </div>
              </div>
            </div>
            <ShellTray outputs={NOT_READ} runs={NOT_READ} shells={shells} card={CLOSED_CARD} place="above-bar" focus={focus} onBar={() => {}} onRow={() => {}} onClose={() => {}} onShow={() => {}} chatTheme="match" />
            <Composer agent={agent} chatTheme="match" look={style} onShowTerminal={undefined} onAnswerInTerminal={() => {}} />
          </div>
        </div>
      </div>
    </figure>
  );
}

const ON_TILE = agentWith('subagents-tile', [REMOVE, MAP, CALLERS]);

export function SubagentsGallery() {
  return (
    <ReadOutputContext.Provider value={readOutput}>
    <FixedNow.Provider value={NOW}>
      <section className="shelves-gallery" data-testid="subagents-gallery" aria-label="Subagents on a message box">
        <h2>Subagents on a message box</h2>
        <div className="shelves-gallery-row" data-testid="subagents-gallery-row">
          <Window testId="subagents-one" caption="One" subagents={[MAP]} />
          <Window testId="subagents-several" caption="Several" subagents={[MAP, CALLERS, TESTS, PLAN]} />
          <Window testId="subagents-many" caption="More than fit" subagents={[...many(13), REMOVE]} />
          <Window testId="subagents-needs" caption="One needs you" subagents={[MAP, REMOVE, TESTS]} />
          <Window testId="subagents-bar" caption="Under the bar of shells" subagents={[REMOVE, MAP, TESTS]} shells={SHELL} />
          <Window testId="subagents-bar-cards" caption="Under the bar of shells, in Cards" subagents={[REMOVE, MAP, TESTS]} shells={SHELL} style="cards" />
          <Window testId="subagents-narrow" caption="A narrow side" subagents={many(9)} width={300} />
          <Window testId="subagents-long" caption="A long task and command" subagents={[LONG]} />
        </div>
        <div className="shelves-gallery-row" data-testid="subagents-gallery-looks">
          {CHAT_STYLES.map((style) => (
            <Window key={style} testId={`subagents-look-${style}`} caption={CHAT_LOOKS[style].name} subagents={[MAP, REMOVE, TESTS]} style={style} />
          ))}
        </div>
        <div className="shelves-gallery-row" data-testid="subagents-gallery-tile">
          <figure className="shelves-gallery-frame">
            <figcaption>On a huddle's tile</figcaption>
            {/* The markup of a huddle's chat tile (HuddleBoard.tsx), which needs its board. */}
            <div className="subagents-gallery-tile">
              <div className="huddle-board-tile huddle-board-chat">
                <span className="huddle-board-tile-head">
                  <b>Huddle chat</b>
                </span>
                <span className="huddle-board-tile-line">Add discount codes</span>
                <div className="huddle-board-composer">
                  <Composer agent={ON_TILE} placeholder="Message the huddle…" compact onShowTerminal={undefined} onAnswerInTerminal={() => {}} />
                </div>
              </div>
            </div>
          </figure>
        </div>
        {/* Room over each for the box a press of a robot opens. */}
        <div className="shelves-gallery-row" data-testid="subagents-gallery-open">
          <Window testId="subagents-open" caption="Press one for its output" subagents={[MAP, CALLERS, TESTS]} tall />
          <Window testId="subagents-open-needs" caption="Press the one that needs you" subagents={[MAP, REMOVE, TESTS]} tall />
          <Window testId="subagents-open-long" caption="One that asks to run a long command" subagents={[MAP, REMOVE, TESTS]} tall />
          <Window testId="subagents-open-more" caption="Press the +N for all of them" subagents={[...many(13), REMOVE]} tall />
        </div>
      </section>
    </FixedNow.Provider>
    </ReadOutputContext.Provider>
  );
}
