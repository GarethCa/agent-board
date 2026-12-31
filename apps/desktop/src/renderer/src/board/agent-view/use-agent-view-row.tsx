import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { Agent } from '@agent-board/daemon/protocol';
import { OWN_SURFACE, surfaceKey } from '@agent-board/daemon/window-layout';
import { VIEW_KEYS } from '../../../../shared/view-saver';
import { useReviews } from '../../review/ReviewsProvider';
import { reviewedOf } from '../../review/reviews';
import { ReviewViewer } from '../../review/ReviewViewer';
import { ActivityLog, useActivity } from '../../orchestrators/ActivityLog';
import type { ShelfViews } from '../../session/AgentShelves';
import type { PaneRow } from '../../session/SessionBody';
import { noteClosedTab } from '../../session/closed-tabs';
import { agentSurface } from '../../session/dropped-layout';
import { dropKey, type TabDrag } from '../../session/shell-moves';
import { requestTab } from '../../session/tab-request';
import { tabAtDigit } from '../../session/tabs';
import type { AgentRow } from '../../session/use-window-panes';
import { rowAgentDrag, rowViewDrag } from '../../session/window-drags';
import { stepsSections } from '../../whiteboard/section-keys';
import { ACTIVITY_TAB, alwaysOpen, BOARD_TAB, helpersKeptKey, helpersOpenAtFirst, isViewKey, leaveView, sidebarViews, popUpRow, popUpRowOwner, popUpTabOn, popUpTabShown, popUpViews, REVIEW_TAB, whiteboardOfTab, type PopUpView } from '../agent-popup';
import { afterClose, closedView, keptBeside, keptOrders, leftUnder, openedView, placedTab, popUpRowKey, rowOrder, steppedTab, viewRow, withKeptOrder, SIMULATOR_KEY, type KeptOrders, type RowKey } from '../popup-tab-row';
import { besideCandidates } from '../beside-candidates';
import type { BesideChoice } from '../menu-model';
import { endedAs } from '../paused';
import type { PopUpMenuHooks } from './AgentViewMenu';
import { viewIcon } from './view-icon';

/**
 * A pop-up's row as its tabs act on it: the agents' and views' tabs from `row`, the shown agent's shell tabs from its
 * body. A shell tab on covers the agent's own pane; a view on covers both. Picking an agent brings its own pane forward.
 * A simulator's tab is of the row's own agent, `ownId`: picked while another agent's body shows, that agent's comes back on it.
 * A tab of the row's closed here is kept, to reopen; the body keeps its own. An agent's closes its side of the split too.
 */
export function usePaneTabs(row: ReturnType<typeof usePopUpRow>, paneRow: PaneRow | undefined, ownId: string) {
  const shell = row.view === undefined ? paneRow?.active : undefined;
  const isShell = (key: string) => paneRow?.tabs.some((tab) => tab.id === key) === true;
  const select = (key: string) => {
    if (isShell(key)) {
      // Off a view, back to the agent the shell is of, and on to its shell.
      leaveView(row);
      paneRow?.select(key);
      return;
    }
    if (key.startsWith(SIMULATOR_KEY)) {
      row.pick(ownId);
      requestTab(ownId, { kind: 'simulator', udid: key.slice(SIMULATOR_KEY.length) });
      return;
    }
    // Its own tab again brings its own pane forward; another agent's leaves this one's layout as it was.
    if (key === row.shown.sessionId && row.view === undefined) paneRow?.select(OWN_SURFACE);
    row.pick(key);
  };
  const close = (key: string) => {
    if (isShell(key)) return paneRow?.close(key);
    if (paneRow?.of === row.shown.sessionId && paneRow.agents.includes(key)) paneRow.close(agentKey(key));
    const window = dropKey({ kind: 'agent', id: ownId });
    if (row.close(key)) noteClosedTab(window, { owner: window, at: undefined, tab: { kind: 'row', key } });
  };
  return { active: row.view ?? shell ?? row.active, agentOn: row.view === undefined && shell === undefined, select, close };
}

const NO_KEYS: readonly string[] = [];
const sameKeys = (one: readonly string[], other: readonly string[]) => one.length === other.length && one.every((key, at) => key === other[at]);

/** What the row's keys step along and pick with: the row's own, or a split's while it is open. */
interface RowKeysTarget {
  order: readonly string[];
  active: string;
  pick(key: string): void;
}

/** What a view offers to open beside its agent, and hears of its split. */
export interface PopUpSplitting {
  /** Every agent on the board: Open beside… offers the zone's. */
  agents: readonly Agent[];
  /** Every other session popped out into a window of its own: Open beside… leaves it out, and no side shows it. */
  popped?: readonly string[] | undefined;
  /** Whether it has no split: an expanded tile's. It opens no agent beside its own, and draws none its saved layout has. */
  none?: boolean | undefined;
  /** Told as another agent comes to be shown beside, and as the last goes: the pop-up grows for it. */
  onSplit?: ((split: boolean) => void) | undefined;
}

/** The key of agent `id`'s tab in another agent's panes. */
const agentKey = (id: string) => surfaceKey(agentSurface(id));

/**
 * The row over a body that shows other agents beside its own, in the panes of its saved layout (`paneRow`). A tab picks
 * into the pane with the focus, or gives the keyboard to the one its agent is in already.
 */
export function usePopUpSplit({ agents, popped = [], none = false, onSplit }: PopUpSplitting, row: ReturnType<typeof usePopUpRow>, tabs: ReturnType<typeof usePaneTabs>, paneRow: PaneRow | undefined, tabOf: (view: string) => string = (view) => view) {
  const rowAgents = row.row.flatMap((each) => (each.agent === undefined ? [] : [each.agent]));
  const members = new Set(rowAgents.map((agent) => agent.sessionId));
  const own = row.shown.sessionId;
  // The row hears of a body a moment after it is drawn: until then it is the last agent's.
  const here = paneRow?.of === own ? paneRow : undefined;
  const inPanes = here?.agents ?? [];
  // One behind another tab of its pane isn't beside anything.
  const sides = inPanes.filter((id) => here?.showing?.includes(agentKey(id)));
  const live = sides.length > 0;
  const tellSplit = useRef(onSplit);
  tellSplit.current = onSplit;
  // Told once the layout is read, so a pop-up opened at its split size isn't drawn in and out again as it is.
  const known = here?.read === true;
  useEffect(() => {
    if (known) tellSplit.current?.(live);
  }, [live, known]);
  const beside: BesideChoice[] =
    none || live || here === undefined
      ? []
      : besideCandidates({ shown: row.shown, row: rowAgents, agents, popped, inPanes }).map((agent) => ({
          id: agent.sessionId,
          label: agent.name,
          onSelect: () => {
            leaveView(row);
            here.openBeside(agent.sessionId);
          },
        }));
  const select = (key: string) => {
    if (here === undefined || !(live || inPanes.includes(key)) || !members.has(key) || popped.includes(key)) return tabs.select(key);
    leaveView(row);
    if (key === own) here.select(OWN_SURFACE);
    else if (inPanes.includes(key)) here.select(agentKey(key));
    else here.openHere(key);
  };
  const agentOn = live && row.view === undefined ? here?.agentOn : undefined;
  const active = agentOn !== undefined && members.has(agentOn) ? agentOn : tabs.active;
  const { keysRef } = row;
  useLayoutEffect(() => {
    keysRef.current = live ? { order: row.order, active, pick: select } : undefined;
  });
  const others = rowAgents.map((agent) => agent.sessionId).filter((id) => id !== own && !popped.includes(id));
  const chat = rowAgents.find((agent) => agent.sessionId !== own && !popped.includes(agent.sessionId))?.sessionId;
  /** The row as its body's panes need it. */
  const agentRow: AgentRow = {
    agents: others,
    popped,
    // The side a lone tab leaves shows the agent on before it, or the row's first.
    fill: row.from !== undefined && others.includes(row.from) ? row.from : chat,
    pick: row.pick,
  };
  const menuOf = (agent: Agent, hooks: PopUpMenuHooks): PopUpMenuHooks => ({
    ...hooks,
    openBeside: agent.sessionId === own ? beside : undefined,
    openBesideThis: beside.find((each) => each.id === agent.sessionId)?.onSelect,
    closeSide: inPanes.includes(agent.sessionId) ? () => here?.close(agentKey(agent.sessionId)) : undefined,
  });
  return {
    live,
    /** The agents its body shows, its own and those in its sides. */
    shown: [own, ...sides],
    beside,
    select,
    menuOf,
    agentRow,
    /** The tab on: the one in the pane with the focus. */
    active,
    /** What an agent's or a view's tab in the row drags as: out of its pane, or into one. One in a window of its own stays put. */
    dragOf: (id: string): TabDrag | undefined => (isViewKey(id) ? rowViewDrag(own, tabOf(id)) : popped.includes(id) ? undefined : inPanes.includes(id) ? here?.dragOf(agentKey(id)) : rowAgentDrag(id)),
    end: () => {
      for (const id of inPanes) here?.close(agentKey(id));
    },
  };
}

/** The views the shown body has in its sides, by their keys in the row, which then leaves them out. */
export interface AsideViews {
  /** The agent the body is of. */
  of: string;
  keys: readonly string[];
  /** Goes to the side with one. */
  select(key: string): void;
}

/** A huddle's whiteboards, and how each is drawn on its tab. */
interface HuddleSheets {
  list: readonly { id: string; title: string }[];
  draw(id: string, onOpenAgent: (agent: Agent) => void, inSide: boolean): ReactNode;
}

/**
 * The views a pop-up has for its agents, `who` (its chat first) and `owner` (whose activity it shows), and how each is
 * drawn: Activity while the agent has an activity log, Review while one of them has a review round, its latest dismissed
 * too (`reviewedOf`: the one `asked` for from its tile first); a huddle's Board comes from `board`,
 * and its whiteboards from `sheets`. A side of the body names a view by whose it is (`tabOf`, back with `keyOf`): the row's
 * one Review is of the agent reviewed last.
 */
export function useViewKit(who: readonly Agent[], owner: Agent, asked: string | undefined, board?: (onOpenAgent: (agent: Agent) => void, inSide: boolean) => ReactNode, sheets?: HuddleSheets) {
  const reviewed = reviewedOf(who, useReviews(), asked);
  const activity = useActivity(owner.sessionId);
  const hasActivity = activity.lines.length > 0 || activity.error !== undefined;
  const views = popUpViews({ board: board !== undefined, activity: hasActivity, reviewRound: reviewed?.rounds.at(-1)?.round, whiteboards: sheets?.list });
  const render = (key: PopUpView['key'], { onDismissed = () => {}, onOpenAgent = () => {}, inSide = false }: { onDismissed?(): void; onOpenAgent?(agent: Agent): void; inSide?: boolean }): ReactNode => {
    const whiteboard = whiteboardOfTab(key);
    if (whiteboard !== undefined) return sheets?.draw(whiteboard, onOpenAgent, inSide);
    return key === BOARD_TAB ? (
      board?.(onOpenAgent, inSide)
    ) : key === ACTIVITY_TAB ? (
      <ActivityLog orchestrator={owner} activity={activity} titled={false} />
    ) : reviewed !== undefined ? (
      <ReviewViewer implementer={reviewed.agent} rounds={reviewed.rounds} onDismissed={onDismissed} />
    ) : null;
  };
  const reviewTab = reviewed === undefined ? REVIEW_TAB : surfaceKey({ kind: 'review', sessionId: reviewed.agent.sessionId });
  return {
    views,
    activityRead: activity.read,
    render,
    tabOf: (key: string) => (key === REVIEW_TAB ? reviewTab : key),
    keyOf: (id: string) => (id === reviewTab ? REVIEW_TAB : id),
  };
}

/**
 * A pop-up's row: its views open as tabs, then its own agent and its helpers, in the order they were dragged into; which
 * tab is on, the one it came from (⌘[ goes back to it) and the agent shown under a view that is on. A view opens from the
 * sidebar or +, or goes to its tab when it is open already; its × closes it. ⌃Tab and ⌃⇧Tab step along the row, ⌘1–⌘9
 * pick a place in it.
 */
export function usePopUpRow({
  own,
  helpers,
  views,
  popped,
  on,
  openAtFirst,
  huddle,
  everyHelper = false,
  onPopped,
  aside,
  root,
}: {
  own: Agent;
  helpers: readonly Agent[];
  views: readonly PopUpView[];
  popped: readonly string[];
  on: string | undefined;
  openAtFirst: readonly string[];
  huddle: boolean;
  /** A huddle's full view: every helper has a tab, a live one's with no ×, and none is kept between opens. */
  everyHelper?: boolean;
  /** Brings forward a helper popped out into a window of its own, never drawn here as well. */
  onPopped(agent: Agent): void;
  aside?: AsideViews | undefined;
  root: RefObject<HTMLElement | null>;
}) {
  const [tab, setTab] = useState(on ?? own.sessionId);
  // The agent tab on last: the one shown, out of view, under a view that is on.
  const [agentTab, setAgentTab] = useState(on ?? own.sessionId);
  // The agent to show once the view that is on goes: not before, as the view is drawn afresh with the agent under it.
  const [under, setUnder] = useState<string>();
  const [from, setFrom] = useState<string>();
  /** How many times the user has left a view for an agent: one that goes by itself isn't counted. */
  const [viewsLeft, setViewsLeft] = useState(0);
  const leaves = (to: string) => {
    if (view !== undefined && !isViewKey(to)) setViewsLeft((times) => times + 1);
  };
  // The views open, and a huddle's helpers with a tab: only the one it was opened on, at first; the rest open on demand.
  const [opened, setOpened] = useState<readonly string[]>(() => [...openAtFirst, ...helpersOpenAtFirst(on, helpers)]);
  const [kept, keep] = useKeptOrders();
  // In a huddle's full view, the ended helpers whose tabs were closed: only their tabs go.
  const [closedEnded, setClosedEnded] = useState<readonly string[]>([]);
  // A closed helper that runs again is no longer closed: should it end again, its tab is back.
  const runningAgain = closedEnded.filter((key) => helpers.some((each) => each.sessionId === key && endedAs(each) === undefined));
  if (runningAgain.length > 0) setClosedEnded((before) => before.filter((key) => !runningAgain.includes(key)));
  const owner = huddle ? popUpRowOwner(own) : `agent:${own.sessionId}`;
  // A huddle's helpers open last time open again, kept beside its row's order; one closed since has no tab.
  const helpersKey = huddle && !everyHelper ? helpersKeptKey(own) : undefined;
  const keptHelpers = helpersKey === undefined ? [] : helpersOpenAtFirst(undefined, helpers, kept[helpersKey]);
  const keepHelpers = (next: readonly string[]) => {
    if (helpersKey !== undefined) keep(helpersKey, next);
  };
  // The agent whose body is under the row, whatever view is on: one in a side of it is there, and not in the row too.
  const body = popUpTabOn(tab, under ?? agentTab, own, helpers, popped, views.map((each) => each.key));
  const bodyId = typeof body === 'string' ? popUpTabShown(agentTab, own, helpers, popped).sessionId : body.sessionId;
  const asideKeys = aside !== undefined && aside.of === bodyId ? aside.keys : NO_KEYS;
  const [wasAside, setWasAside] = useState(asideKeys);
  if (!sameKeys(wasAside, asideKeys)) {
    setWasAside(asideKeys);
    // One that closes with its tab leaves the row's as it goes to a side, so its × there closes it for good.
    const taken = asideKeys.filter((key) => !wasAside.includes(key));
    if (taken.some((key) => opened.includes(key) && !alwaysOpen(key))) setOpened(opened.filter((key) => alwaysOpen(key) || !taken.includes(key)));
  }
  // Views on their way back from a side: the body has let go of them, but the row hears of that a moment later.
  const returning = useRef<readonly string[]>(NO_KEYS);
  const asideNow = asideKeys.join(' ');
  useEffect(() => {
    returning.current = NO_KEYS;
    // Asked for as it opened, before its body was read: its side has it.
    if (isViewKey(tab) && asideKeys.includes(tab)) {
      setTab(under ?? agentTab);
      aside?.select(tab);
    }
    // Only as what is aside changes.
  }, [asideNow]);
  // Only views it has now: one it no longer has (a review dismissed) leaves the row.
  const openViews = views.filter((view) => (opened.includes(view.key) || whiteboardOfTab(view.key) !== undefined) && !asideKeys.includes(view.key));
  const open = openViews.map((view) => view.key);
  const openHelpers = [...opened, ...keptHelpers.filter((key) => !opened.includes(key))];
  const row = rowOrder(popUpRow(own, helpers, openViews, { huddle, opened: openHelpers, everyHelper, closed: closedEnded }), kept[owner]);
  const order = row.map((each) => each.key);
  const showing = popUpTabOn(tab, under ?? agentTab, own, helpers, popped, open);
  const view = typeof showing === 'string' ? showing : undefined;
  const shown = typeof showing === 'string' ? popUpTabShown(agentTab, own, helpers, popped) : showing;
  const active = view ?? shown.sessionId;
  const pick = (key: string) => {
    const helper = helpers.find((each) => each.sessionId === key);
    if (helper !== undefined && popped.includes(helper.sessionId)) return onPopped(helper);
    // A closed ended helper opened again (from Answer or Needs you) has its tab back.
    if (closedEnded.includes(key)) setClosedEnded((before) => before.filter((each) => each !== key));
    if (asideKeys.includes(key) && !returning.current.includes(key)) {
      if (view !== undefined) pick(shown.sessionId);
      return aside?.select(key);
    }
    if (key === active) return;
    // By its key, not `views`: a whiteboard just made may not have come in yet.
    const isView = isViewKey(key);
    if (isView || helper !== undefined) setOpened((before) => openedView(before, key));
    if (helper !== undefined && !keptHelpers.includes(key)) keepHelpers([...keptHelpers, key]);
    leaves(key);
    if (!isView) {
      setAgentTab(key);
      setUnder(undefined);
    }
    setFrom(active);
    setTab(key);
  };
  const back = () => pick(from !== undefined && order.includes(from) && from !== active ? from : own.sessionId);
  // Closing the tab that is on goes back to the one it came from, or its own; that one is on now, so nothing is
  // marked as come from, and a closed tab is never the one ⌘[ goes back to. Returns whether the tab closed.
  const close = (key: string): boolean => {
    // In a huddle's full view a live helper's tab stays; an ended one's closes, and only its tab goes.
    const helper = helpers.find((each) => each.sessionId === key);
    if (everyHelper && helper !== undefined) {
      if (endedAs(helper) === undefined) return false;
      setClosedEnded((before) => [...before, key]);
    }
    if (key === active) {
      // A helper closed goes back to the chat under it, not to itself.
      const next = shown.sessionId === key ? own.sessionId : (under ?? shown.sessionId);
      const to = afterClose(key, { active, from, order, under: next });
      setTab(to);
      leaves(to);
      if (!isViewKey(to)) {
        setAgentTab(to);
        setUnder(undefined);
      }
    }
    if (key === active || key === from) setFrom(undefined);
    // A helper closed under a view that is on leaves the chat under it.
    if (key !== active && key === agentTab) setAgentTab(own.sessionId);
    if (key === under) setUnder(undefined);
    setOpened((before) => closedView(before, key));
    if (keptHelpers.includes(key)) keepHelpers(keptHelpers.filter((each) => each !== key));
    return order.includes(key);
  };
  /** Takes back views that sides had: each has its tab again. */
  const takeBack = (keys: readonly string[]) => {
    returning.current = [...returning.current, ...keys];
    setOpened((before) => keys.reduce(openedView, [...before]));
  };
  /** Puts a tab at `index` of the row; a view dragged there out of a side is back in it, and on. */
  const move = (key: string, index: number) => {
    keep(owner, keptBeside(kept[owner], placedTab(order, key, index), [BOARD_TAB]));
    if (!asideKeys.includes(key)) return;
    takeBack([key]);
    setFrom(active);
    setTab(key);
  };
  /** Has the view that is on leave `key` showing as it goes: the last side left under it has the screen. */
  const leaveUnder = (key: string) => {
    const next = leftUnder(key, { from, shown: shown.sessionId });
    setUnder(next.under);
    setFrom(next.from);
  };
  // A split routes the keys as it routes a click (`usePopUpSplit`): its row, its tab on and its pick, while it is open.
  const keysRef = useRef<RowKeysTarget>(undefined);
  useRowKeys(root, (press) => {
    const keys = keysRef.current ?? { order, active, pick };
    // One agent alone, with no row, leaves its keys to its terminal.
    if (keys.order.length < 2) return false;
    if (press.kind === 'back') return from !== undefined && keys.order.includes(from) && from !== keys.active ? (keys.pick(from), true) : false;
    const to = press.kind === 'step' ? steppedTab(keys.order, keys.active, press.step, new Set(popped)) : tabAtDigit(keys.order, press.digit);
    if (to !== undefined) keys.pick(to);
    return to !== undefined;
  });
  // What the sidebar and + call open: a side's too.
  const openAnywhere = [...open, ...asideKeys];
  const shelfViews: ShelfViews = {
    views: sidebarViews(views).map((each) => ({ key: each.key, label: each.label, icon: viewIcon(each.key), state: viewRow(each.key, openAnywhere, active) })),
    onOpen: pick,
  };
  // A tile's Open review: its Review view as a tab, or on to its tab when it is open already.
  const openReview = () => {
    if (views.some((each) => each.key === REVIEW_TAB)) pick(REVIEW_TAB);
  };
  return { row, order, open: openAnywhere, aside: asideKeys, view, shown, active, from, viewsLeft, pick, takeBack, leaveUnder, back, close, openReview, move, shelfViews, keysRef };
}

/**
 * Each pop-up row's kept order, read from the view state as it opens and saved there as a tab is dragged. A save reads
 * what is saved first and adds to it, one after another, so a drag before the load (or after it failed) keeps the
 * other owners' orders; when the read fails, nothing is written.
 */
function useKeptOrders(): [KeptOrders, (owner: string, order: readonly string[]) => void] {
  const [orders, setOrders] = useState<KeptOrders>({});
  const saving = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    window.agentBoard.view.get(VIEW_KEYS.popUpTabOrder).then(
      // A drag made before the saved orders came in stays over theirs.
      (saved) => setOrders((dragged) => ({ ...keptOrders(saved), ...dragged })),
      () => {},
    );
  }, []);
  const keep = (owner: string, order: readonly string[]) => {
    setOrders((before) => withKeptOrder(before, owner, order));
    saving.current = saving.current
      .then(() => window.agentBoard.view.get(VIEW_KEYS.popUpTabOrder))
      .then((saved) => window.agentBoard.view.set(VIEW_KEYS.popUpTabOrder, withKeptOrder(keptOrders(saved), owner, order)))
      .then(
        () => {},
        () => {},
      );
  };
  return [orders, keep];
}

/**
 * The row's keys, wherever the focus is in the pop-up, its terminal too: caught on the window on the way in, as React's
 * own capture handlers (its panes', whose ⌘1–9 pick a shell tab) sit on the page's root, above the pop-up, and would
 * have them first. `run` says whether the row took the press.
 */
function useRowKeys(root: RefObject<HTMLElement | null>, run: (press: RowKey) => boolean): void {
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || !(event.target instanceof Node) || root.current?.contains(event.target) !== true) return;
      const press = popUpRowKey(event);
      if (press === undefined || (press.kind === 'back' && stepsSections(event.target)) || !latest.current(press)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [root]);
}
