// An agent's subagents as robots standing on its message box, and what each is doing in a box over the one pointed at or
// focused. Who stands there, and in what words and pose, is `subagent-row.ts`; what a press opens is `SubagentOpen.tsx`.
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type RefObject } from 'react';
import type { Agent, Harness, Subagent } from '@agent-board/daemon/protocol';
import { Character } from '../board/Character';
import { useCharacterStyle } from '../board/characters';
import { LEAVE_MS } from '../board/perch';
import { FixedNow, useNow } from '../inbox/use-now';
import { InfoBox } from '../ui';
import { DoingLine, iconOf, toneOf } from './subagent-parts';
import { followRow, listed, nameOf, needsYou, places, placesIn, reachOf, robotPose, robotWords, timeOf, type Standing } from './subagent-row';
import { SubagentOpen, type Opened } from './SubagentOpen';

/** How tall each is drawn, in px: `--size-robot`. */
const HEIGHT = 22;
/** How long the pointer rests on a robot before its box shows, on the next one once a box shows, and off it before it goes. */
const OPEN_MS = 120;
const NEXT_MS = 40;
const CLOSE_MS = 160;
/** The most the "+N" names. */
const NAMED = 8;
/** The "+N" among the robots' ids. */
const MORE = '+';

interface SubagentRowProps {
  agent: Agent;
  /** What its message box holds. */
  text: string;
  /** Whether the list of skills is open over it, where a robot's box opens too. */
  skillsOpen: boolean;
  chatTheme: string | undefined;
  /** It stands on a huddle's tile. */
  onTile: boolean;
  /** Shows the agent's terminal, for a prompt of a subagent's that only it can answer. */
  onShowTerminal: (() => void) | undefined;
}

/** The keyboard back to the message, or to a robot while the message box takes none. */
function keysBack(row: HTMLElement | null): void {
  const message = row?.closest('.composer')?.querySelector('textarea');
  (message?.disabled === false ? message : row?.querySelector<HTMLElement>('[data-robot][tabindex="0"]'))?.focus({ preventScroll: true });
}

/** The row for `agent`, and the box open over it. */
export function SubagentRow({ agent, text, skillsOpen, chatTheme, onTile, onShowTerminal }: SubagentRowProps) {
  // Told of them as it is made, so they are in the first picture.
  const [row] = useState(() => {
    const made = followRow();
    made.list(agent.subagents);
    return made;
  });
  const { standing, still } = useSyncExternalStore(row.subscribe, row.get, row.get);
  useLayoutEffect(() => row.list(agent.subagents), [row, agent.subagents]);
  useLayoutEffect(() => row.skills(skillsOpen), [row, skillsOpen]);
  const typed = useRef(text);
  useLayoutEffect(() => {
    if (typed.current === text) return;
    typed.current = text;
    row.typed(text);
  }, [row, text]);
  useEffect(() => () => row.stop(), [row]);
  const [asked, setOpened] = useState<Opened>();
  // Shut once the one it is of is going, or all of them are, and while the list of skills has its place.
  const there = listed(standing);
  const opened = skillsOpen || there.length === 0 || (asked?.id !== undefined && !there.some(({ id }) => id === asked.id)) ? undefined : asked;
  useLayoutEffect(() => {
    if (asked !== opened) setOpened(undefined);
  }, [asked, opened]);
  const group = useRef<HTMLDivElement>(null);
  const close = useCallback(() => {
    setOpened(undefined);
    keysBack(group.current);
  }, []);
  const leave = useCallback(() => setOpened(undefined), []);
  /** The robot its box is open from: the "+N" for the list and one opened from it. */
  const from = opened === undefined ? undefined : opened.fromList ? MORE : opened.id;
  const press = useCallback((id: string) => (id === from ? close() : setOpened(id === MORE ? { fromList: true } : { id, fromList: false })), [from, close]);
  if (standing.length === 0) return null;
  return (
    <>
      <Robots group={group} harness={agent.harness} standing={standing} still={still} open={from} onPress={press} onHold={row.hold} />
      {opened !== undefined && (
        <SubagentOpen agent={agent} standing={standing} opened={opened} chatTheme={chatTheme} onTile={onTile} onOpen={setOpened} onClose={close} onLeave={leave} onShowTerminal={onShowTerminal} />
      )}
    </>
  );
}

interface RobotsProps {
  group: RefObject<HTMLDivElement | null>;
  harness: Harness;
  standing: readonly Standing[];
  still: boolean;
  /** The one whose box is open, or the "+N". */
  open: string | undefined;
  onPress(id: string): void;
  onHold(held: boolean): void;
}

/** Drawn again as they change, not with each key typed. */
const Robots = memo(function Robots({ group, harness, standing, still, open, onPress, onHold }: RobotsProps) {
  const picked = useCharacterStyle();
  const now = useContext(FixedNow) ?? Date.now();
  const [most, setMost] = useState(() => placesIn(0));
  useLayoutEffect(() => {
    // On a huddle's tile they stand on the tile, not on its small box.
    const under = group.current?.closest<HTMLElement>('.composer-field, .huddle-board-tile');
    if (!under) return;
    const measure = () => setMost(placesIn(under.offsetWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(under);
    return () => observer.disconnect();
  }, [group]);

  const [over, setOver] = useState(false);
  const [pointedAt, setPointed] = useState<string>();
  const [focusedOn, setFocused] = useState<string>();
  /** Esc shut the box of the one with the keyboard, which may stay on it: it holds the row all the same. */
  const [shut, setShut] = useState(false);
  /** The one Tab comes to: the last focused. */
  const [stop, setStop] = useState<string>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const point = (id: string | undefined) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setPointed(id), id === undefined ? CLOSE_MS : pointed === undefined ? OPEN_MS : NEXT_MS);
  };
  useEffect(() => {
    if (!still) return;
    clearTimeout(timer.current);
    setPointed(undefined);
  }, [still]);
  // Heard from the row itself: React tells of no leave once the robot the pointer came over is gone.
  useEffect(() => {
    const row = group.current!;
    const enter = () => setOver(true);
    const leave = () => {
      setOver(false);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setPointed(undefined), CLOSE_MS);
    };
    row.addEventListener('pointerenter', enter);
    row.addEventListener('pointerleave', leave);
    return () => {
      row.removeEventListener('pointerenter', enter);
      row.removeEventListener('pointerleave', leave);
      clearTimeout(timer.current);
    };
  }, [group]);

  const { shown, hidden } = places(standing, most, { focused: focusedOn, pointed: pointedAt, open });
  const stops = [...shown.filter((one) => one.leavingAt === undefined).map((one) => one.latest.id), ...(hidden.length > 0 ? [MORE] : [])];
  const { pointed, focused, held } = reachOf({ over, pointed: pointedAt, focused: focusedOn }, stops);
  useEffect(() => onHold(held || open !== undefined), [onHold, held, open]);
  useEffect(() => () => onHold(false), [onHold]);
  useLayoutEffect(() => {
    if (pointedAt !== pointed) setPointed(undefined);
    if (focusedOn === focused) return;
    setFocused(undefined);
    // The keyboard went with its robot: to the message, or to another robot while the message box takes none.
    const { activeElement, body } = document;
    if (activeElement === null || activeElement === body) keysBack(group.current);
  });
  // The open box shut, which may leave the keyboard on its robot, no smaller one takes its place.
  const wasOpen = useRef(open);
  useLayoutEffect(() => {
    if (wasOpen.current !== undefined && open === undefined) setShut(true);
    wasOpen.current = open;
  }, [open]);
  const tabStop = stop !== undefined && stops.includes(stop) ? stop : stops[0];
  // One box at a time: none over a robot while one is open.
  const lit = still || open !== undefined ? undefined : (pointed ?? (shut ? undefined : focused));
  const close = () => {
    clearTimeout(timer.current);
    setPointed(undefined);
    setShut(true);
  };
  const props = (id: string) => ({
    type: 'button' as const,
    'data-robot': id,
    'data-lit': lit === id || open === id || undefined,
    'aria-haspopup': 'dialog' as const,
    'aria-expanded': open === id,
    tabIndex: tabStop === id ? 0 : -1,
    onPointerEnter: () => !still && point(id),
    onPointerLeave: () => point(undefined),
    onFocus: () => {
      setFocused(id);
      setShut(false);
      setStop(id);
    },
    onBlur: () => setFocused(undefined),
    onClick: () => {
      clearTimeout(timer.current);
      setPointed(undefined);
      onPress(id);
    },
  });
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      // With no box to shut (the box itself may have taken the press just now), it is for what the chat is in.
      if (lit === undefined && !event.defaultPrevented) return;
      event.preventDefault();
      close();
      event.currentTarget.closest('.composer')?.querySelector('textarea')?.focus();
      return;
    }
    // By where the keyboard is: Esc leaves it here while the message box takes no message.
    const at = stops.indexOf((event.target as HTMLElement).dataset.robot ?? '');
    const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: stops.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const id = stops[Math.max(0, Math.min(stops.length - 1, to))];
    [...event.currentTarget.querySelectorAll<HTMLElement>('[data-robot]')].find((robot) => robot.dataset.robot === id)?.focus();
  };

  return (
    <div
      ref={group}
      // nokey: the arrows here don't move the huddle's tile they stand on. Its title is not theirs either.
      className="subagent-row nokey"
      title=""
      data-testid="subagent-row"
      role="group"
      aria-label="Subagents"
      style={{ '--leave-ms': `${LEAVE_MS}ms` } as CSSProperties}
      onKeyDown={onKeyDown}
    >
      {shown.map((one) => {
        const { subagent, latest, leavingAt } = one;
        const { pose, prop } = robotPose(one);
        const leaving = leavingAt !== undefined;
        // Its time is as of when the row last changed: one that ticked would be read out again and again.
        const label = `${nameOf(subagent)}: ${robotWords(subagent)}, ${timeOf(subagent, now)}`;
        return (
          <button key={latest.id} className="subagent-robot" data-testid="subagent-robot" data-needs={needsYou(subagent) || undefined} aria-label={label} {...props(latest.id)} {...(leaving && { 'data-leaving': true, tabIndex: -1, 'aria-hidden': true })}>
            <Character harness={harness} pose={pose} {...(prop && { prop })} style={picked === 'off' ? 'bean' : picked} height={HEIGHT} decorative />
            {needsYou(subagent) && <i className="subagent-robot-ask" aria-hidden>!</i>}
            <InfoBox open={lit === latest.id && !leaving} onClose={close} label={label} className="subagent-box">
              <RobotBox subagent={subagent} />
            </InfoBox>
          </button>
        );
      })}
      {hidden.length > 0 && (
        <button className="subagent-row-more" data-testid="subagent-row-more" aria-label={`${hidden.length} more subagents`} {...props(MORE)}>
          +{hidden.length}
          <InfoBox open={lit === MORE} onClose={close} label={`${hidden.length} more subagents`} className="subagent-box">
            <MoreBox subagents={hidden.map((one) => one.subagent)} />
          </InfoBox>
        </button>
      )}
    </div>
  );
});

/** What the box over a robot says: its task and time, over what it is doing. */
function RobotBox({ subagent }: { subagent: Subagent }) {
  const now = useNow(subagent.endedAt === null);
  return (
    <span className="subagent-box-card" data-testid="subagent-box" data-tone={toneOf(subagent)}>
      <span className="subagent-box-line">
        <b>{nameOf(subagent)}</b>
        <time>{timeOf(subagent, now)}</time>
      </span>
      <DoingLine subagent={subagent} />
    </span>
  );
}

/** What the box over the "+N" says: who is behind it. */
function MoreBox({ subagents }: { subagents: readonly Subagent[] }) {
  const now = useNow(subagents.some((subagent) => subagent.endedAt === null));
  return (
    <span className="subagent-box-card" data-testid="subagent-box">
      {subagents.slice(0, NAMED).map((subagent) => (
        <span key={subagent.id} className="subagent-box-line subagent-box-doing" data-tone={toneOf(subagent)}>
          {iconOf(subagent)}
          <span>{nameOf(subagent)}</span>
          <time>{timeOf(subagent, now)}</time>
        </span>
      ))}
      {subagents.length > NAMED && <span className="subagent-box-line subagent-box-doing">and {subagents.length - NAMED} more</span>}
    </span>
  );
}
