import { useContext, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Check, Eye, GitMerge, Play, RotateCw, UserRound } from 'lucide-react';
import { HUDDLE_WATCH_EVERY_MINUTES, HUDDLE_WATCH_KINDS, type Agent, type HuddleWatch, type HuddleWatchChange, type HuddleWatchEvery, type KeptReviewRound } from '@agent-board/daemon/protocol';
import { AnchoredPopover, Button, Popover, Segmented, Switch, type Measured } from '../ui';
import { TileActionsContext } from './tile';
import { TileButton } from './tile-parts';
import { focusBackOnClose, LABELLED_WATCHES, roundWords, WATCH_ROWS, type WatchIcon } from './huddle-watch-view';

const WATCH_KIND_ICONS: Record<WatchIcon['kind'], ReactNode> = {
  rounds: <RotateCw aria-hidden />,
  reviews: <UserRound aria-hidden />,
  approvals: <Check aria-hidden />,
  merge: <GitMerge aria-hidden />,
  checks: <Play aria-hidden />,
};

const EVERY_OPTIONS = HUDDLE_WATCH_EVERY_MINUTES.map((minutes) => ({ id: String(minutes) as `${HuddleWatchEvery}`, label: `${minutes} min` }));

/**
 * The huddle's watches that are on, as icons at the right of its middle row: grey, blue with news, green or orange. Its
 * tooltip says it all; past two watches none has a word (`watchIcons`), and the row draws them tighter.
 */
export function WatchIcons({ icons }: { icons: readonly WatchIcon[] }) {
  if (icons.length === 0) return null;
  return (
    <span className="huddle-watches" data-testid="huddle-watches" data-crowded={icons.length > LABELLED_WATCHES || undefined}>
      {icons.map((icon) => (
        <span key={icon.kind} className="huddle-watch-icon" data-testid="huddle-watch-icon" data-kind={icon.kind} data-tone={icon.tone} role="img" title={icon.title} aria-label={icon.title}>
          {WATCH_KIND_ICONS[icon.kind]}
          {icon.label !== undefined && <span className="huddle-watch-label">{icon.label}</span>}
        </span>
      ))}
    </span>
  );
}

interface WatchesMenuProps {
  /** What it calls the huddle: its issue's short id, else its title. */
  name: string;
  watch: HuddleWatch;
  /** The review rounds of its branch, the first first. */
  rounds?: readonly KeptReviewRound[] | undefined;
  onChange(change: HuddleWatchChange): void;
  onRead(): void;
  /** Its eye's class, as the tile's corner sorts its buttons. */
  className?: string;
}

const anyOn = (watch: HuddleWatch) => HUDDLE_WATCH_KINDS.some((kind) => watch.settings[kind].tile || watch.settings[kind].chat);

/** The eye on a huddle's own board, beside its breadcrumb: its chat's Watches menu, changed and read through the tile's actions. */
export function HuddleWatchesMenu({ chat, rounds, name, className }: { chat: Agent; rounds: readonly KeptReviewRound[]; name: string; className?: string }) {
  const { setWatches, readWatches } = useContext(TileActionsContext);
  if (chat.watch === undefined) return null;
  return <WatchesMenu name={name} watch={chat.watch} rounds={rounds} className={className} onChange={(change) => setWatches(chat.sessionId, change)} onRead={() => readWatches(chat.sessionId)} />;
}

/**
 * The huddle's Watches sheet opened from its ⋯ menu's Watches…, while `open`. Given `at`, the ⋯ that opened it in an
 * open view's header, it hangs under it, as a header's menus do; else beside its tile, pointed at the tile's frame, as
 * the tile has no button of its own to point at.
 */
export function HuddleWatchesPopover({
  chat,
  rounds,
  name,
  open,
  onOpenChange,
  at,
}: {
  chat: Agent;
  rounds: readonly KeptReviewRound[];
  name: string;
  open: boolean;
  onOpenChange(open: boolean): void;
  at?: RefObject<HTMLElement | null> | undefined;
}) {
  const { setWatches, readWatches } = useContext(TileActionsContext);
  const frame = useRef<Measured>({
    getBoundingClientRect: () => document.querySelector(`.react-flow__node [data-huddle][data-session-id="${CSS.escape(chat.sessionId)}"]`)?.getBoundingClientRect() ?? new DOMRect(),
  });
  const pressedOutside = useRef(false);
  if (chat.watch === undefined) return null;
  return (
    <AnchoredPopover
      anchor={{ measured: at ?? frame }}
      open={open}
      onOpenChange={onOpenChange}
      aria-label={`What ${name} watches`}
      side={at === undefined ? 'right' : 'bottom'}
      align={at === undefined ? 'start' : 'end'}
      className="huddle-watches-popover"
      // It has no button of its own: the one it hangs from takes the focus back after Esc, as its eye did, and not
      // after a press outside, as the eye didn't.
      onPointerDownOutside={() => {
        pressedOutside.current = true;
      }}
      onCloseAutoFocus={
        at === undefined
          ? undefined
          : (event) => {
              event.preventDefault();
              const button = at.current;
              const back = button !== null && focusBackOnClose({ pressedOutside: pressedOutside.current, active: button.ownerDocument.activeElement, body: button.ownerDocument.body });
              pressedOutside.current = false;
              if (back) button.focus({ preventScroll: true });
            }
      }
    >
      <WatchesSheet name={name} watch={chat.watch} rounds={rounds} onChange={(change) => setWatches(chat.sessionId, change)} onRead={() => readWatches(chat.sessionId)} />
    </AnchoredPopover>
  );
}

/** The huddle's Watches menu, from its eye: `WatchesSheet` in a popover. */
function WatchesMenu(props: WatchesMenuProps) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen} content={<WatchesSheet {...props} />} aria-label={`What ${props.name} watches`} side="bottom" align="end" className="huddle-watches-popover">
      <TileButton className={props.className} icon={<Eye />} aria-label="Watches" title="What it watches on its pull request" />
    </Popover>
  );
}

/**
 * What the Watches menu shows: each watch with On tile and Tell chat, how often they read, the news not yet read with
 * Read, and what the watches may do. Nothing is on until the user turns it on.
 */
export function WatchesSheet({ name, watch, rounds = [], onChange, onRead }: WatchesMenuProps) {
  // All its unread news, told to its chat or not: Read here clears it all.
  const unread = watch.news;
  const on = anyOn(watch);
  return (
    <div className="huddle-watches-menu" data-testid="huddle-watches-menu">
      <p className="huddle-watches-title">What {name} watches</p>
      <div className="huddle-watches-rows" role="group" aria-label="Watches">
        <span className="huddle-watches-heads" aria-hidden>
          <span>On tile</span>
          <span>Tell chat</span>
        </span>
        {HUDDLE_WATCH_KINDS.map((kind) => {
          const row = WATCH_ROWS[kind];
          const now = watch.settings[kind];
          return (
            <div key={kind} className="huddle-watches-row" data-kind={kind} data-testid="huddle-watch-row">
              <span className="huddle-watches-icon">{WATCH_KIND_ICONS[kind]}</span>
              <span className="huddle-watches-name">
                {row.name}
                <span className="huddle-watches-detail">{row.detail}</span>
              </span>
              <Switch aria-label={`${row.name}: on tile`} checked={now.tile} onChange={(event) => onChange({ watches: { [kind]: { ...now, tile: event.currentTarget.checked } } })} />
              <Switch aria-label={`${row.name}: tell chat`} checked={now.chat} onChange={(event) => onChange({ watches: { [kind]: { ...now, chat: event.currentTarget.checked } } })} />
            </div>
          );
        })}
      </div>
      <div className="huddle-watches-every">
        <span>Check every · and after a push</span>
        <Segmented
          aria-label="Check every"
          options={EVERY_OPTIONS}
          value={String(watch.settings.everyMinutes) as `${HuddleWatchEvery}`}
          onChange={(minutes) => onChange({ everyMinutes: Number(minutes) as HuddleWatchEvery })}
        />
      </div>
      <div className="huddle-watches-rounds" role="group" aria-label="Review rounds">
        <Switch
          label="Start the next review round on a push"
          checked={watch.settings.nextRound}
          data-testid="huddle-next-round"
          onChange={(event) => onChange({ nextRound: event.currentTarget.checked })}
        />
        <span className="huddle-watches-detail">After a review that asked for changes: wakes its reviewer, or starts a new one</span>
        {rounds.length > 0 && (
          <ul data-testid="huddle-rounds">
            {rounds.map((each, index) => (
              <li key={index}>
                Round {each.round}: {roundWords(each)} <span className="huddle-watches-detail">{each.reviewer}, {each.head.slice(0, 7)}</span>
                {each.failedBecause !== null && <span className="huddle-watches-detail">: {each.failedBecause}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
      {watch.problem !== null && (
        <p className="huddle-watches-problem" role="status">
          {watch.problem}
        </p>
      )}
      {on && watch.pullRequest === null && watch.problem === null && <p className="huddle-watches-note">No pull request yet: they start once it has one.</p>}
      {unread.length > 0 && (
        <div className="huddle-watches-news" data-testid="huddle-watches-news">
          <ul>
            {unread.toReversed().map((news) => (
              <li key={`${news.kind}-${news.at}-${news.text}`}>{news.text}</li>
            ))}
          </ul>
          <Button size="xs" variant="secondary" onClick={onRead}>
            Read
          </Button>
        </div>
      )}
      <p className="huddle-watches-fine">
        It reads GitHub with your own gh sign-in. It never approves or merges. Tell chat gives the news to the huddle chat on its next turn, as one of its clocks would.
      </p>
    </div>
  );
}
