import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { Agent } from '@agent-board/daemon/protocol';
import { HUMAN_STATUS_LABELS, humanStatus } from '@agent-board/daemon/human-status';
import { lookShown } from '@agent-board/daemon/character';
import { ChevronDown, MessageSquare, SquareTerminal } from 'lucide-react';
import type { PaneRow } from '../../session/SessionBody';
import { SidesContext } from '../../session/side-entries';
import { NOTHING_TO_REOPEN, ReopenContext } from '../../session/reopen-entry';
import { agentTabName, hasOwnName } from '../../session/tab-name';
import { TabNameField, useSaveTabName } from '../../session/TabRename';
import type { TabDrag } from '../../session/shell-moves';
import { TabStrip, type StripTab } from '../../session/TabStrip';
import { agentOfDrag, simulatorDrag } from '../../session/window-drags';
import { useNeedsYouShows } from '../../needs-you-setting';
import { agentPill } from '../../states';
import { Menu, type MenuEntry } from '../../ui';
import { alwaysOpen, BOARD_TAB, whiteboardOfTab, type PopUpRowTab, type PopUpView } from '../agent-popup';
import { foldRow, loneShell, rowDragOf, rowShellIndex, SIMULATOR_KEY } from '../popup-tab-row';
import { useCharacterStyle } from '../characters';
import { useMinute } from '../../inbox/use-minute';
import { HarnessMark } from '../HarnessMark';
import type { BesideChoice } from '../menu-model';
import { poseOfPill } from '../tile-pose';
import { sinceLabel } from '../tile-shows';
import { TileCharacter } from '../TileCharacter';
import { PopupPlus } from './AgentViewHeader';
import { type PopUpMenuHooks, NO_MENU_HOOKS, TabMoreMenu, TabContextMenu } from './AgentViewMenu';
import { WhiteboardTabContextMenu, WhiteboardTabMore, WhiteboardTabRename } from '../../whiteboard/WhiteboardMoves';
import { WritingDot, type WhiteboardAdds } from '../../whiteboard/whiteboards';
import { viewIcon } from './view-icon';

/** The height of an agent's character on its tab, in px. */
const TAB_CHARACTER_HEIGHT = 18;

export const PANEL_ID = 'agent-popup-panel';

/** How wide "+n ▾" is taken to be, in px, before it has been drawn to measure. */
const MORE_GUESS = 56;

/** How wide a tab is taken to be, in px, before it has been drawn to measure. */
const TAB_GUESS = 140;

/** A body showing one agent. */
const NO_SIDES: readonly string[] = [];

/** The room a tab's ⋯ or × takes, kept on each tab that isn't on, so the row holds still as the tab that is on moves. */
const TabEndSlot = () => <span className="agent-popup-tab-end-slot" aria-hidden />;

/** A whiteboard's tab's, which holds its dot while an agent writes on it. */
const WhiteboardMark = ({ id }: { id: string }) => (
  <span className="agent-popup-tab-end-slot">
    <WritingDot ids={[id]} />
  </span>
);
/** On the one that is on: its ⋯, after the dot. */
const WhiteboardMarkOn = ({ id, title, onRename }: { id: string; title: string; onRename(): void }) => (
  <>
    <WritingDot ids={[id]} />
    <WhiteboardTabMore id={id} title={title} onRename={onRename} />
  </>
);

/** What a view's tab says in the strip of a side: its icon, and a whiteboard's dot, ⋯ and name field as in the row. */
export function viewTabInSide(id: string, label: string, { on, renaming, rename }: { on: boolean; renaming: boolean; rename(on: boolean): void }): Partial<StripTab> {
  const whiteboard = whiteboardOfTab(id);
  const icon = viewIcon(id as PopUpView['key']);
  if (whiteboard === undefined) return { icon };
  return {
    icon,
    mark: on ? <WhiteboardMarkOn id={whiteboard} title={label} onRename={() => rename(true)} /> : <WhiteboardMark id={whiteboard} />,
    ...(renaming ? { editing: <WhiteboardTabRename id={whiteboard} title={label} onDone={() => rename(false)} /> } : {}),
  };
}

/**
 * The row of tabs: the Board, then each agent with its character, its name, "chat" on the chat's, and a tooltip
 * with its status and since when, then the simulators, then the shown agent's shells. The tab that is on ends in ⋯ (its agent's menu, which a
 * right-click on any agent's tab opens too) or, on a view or a shell, ×. The views and agents drag along it into any
 * order. What doesn't fit folds into "+n ▾", from the right, the tabs that ask last and never the tab that is on; + ends the
 * row: a new shell, the views to open, and Open beside….
 */
export function AgentViewTabs({
  row,
  simulators = [],
  shells = [],
  active,
  ownId,
  from,
  views,
  open,
  whiteboards,
  ownLabel,
  paneRow,
  menuOf = NO_MENU_HOOKS,
  sides = NO_SIDES,
  rowTabDragOf,
  viewOfDrag,
  beside = [],
  renaming,
  onRenamed,
  label,
  onSelect,
  onClose,
  onMove,
  onOpenWindow,
  panelId = PANEL_ID,
}: {
  row: readonly PopUpRowTab[];
  /** The id of the panel its tabs control: one per expanded tile, as several can be on the board at once. */
  panelId?: string;
  /** The agent whose pop-up it is, by its session id, whose simulators drag out onto the board; none in a gallery. */
  ownId?: string | undefined;
  /** The simulators its window shows, after the agents and before the shells. */
  simulators?: readonly StripTab[];
  /** The shown agent's shell tabs (and what else its body opened), after the agents. */
  shells?: readonly StripTab[];
  /** What its shells do: undefined until its body has drawn, and in a gallery. */
  paneRow?: PaneRow | undefined;
  /** What an agent's menu does that only the pop-up can. */
  menuOf?(agent: Agent): PopUpMenuHooks;
  /** While the body shows several agents, which: each one's tab is on. */
  sides?: readonly string[] | undefined;
  /** What an agent's or a view's tab drags as, onto an edge of the body or out of the app; none in a gallery. */
  rowTabDragOf?: ((key: string) => TabDrag | undefined) | undefined;
  /** The view a drag carries, by its key here: a tab of the row, or one out of a side of the body. */
  viewOfDrag?: ((drag: TabDrag) => string | undefined) | undefined;
  /** The agents its + offers to open beside the one shown. */
  beside?: readonly BesideChoice[];
  /** The agent whose tab is renamed in place, if one is. */
  renaming?: string | undefined;
  onRenamed?(): void;
  active: string;
  from: string | undefined;
  /** The views it has, which + offers: opening one, or going to its tab when it is open (`open`). */
  views: readonly PopUpView[];
  open: readonly string[];
  /** What its + offers for a huddle's whiteboards. */
  whiteboards?: WhiteboardAdds | undefined;
  /** What one agent alone calls its own tab ("Chat" or "Terminal"), with no ⋯ of its own: its header's is the same menu. */
  ownLabel?: string | undefined;
  /** What the row is, as a screen reader says it. */
  label: string;
  onSelect(key: string): void;
  onClose(key: string): void;
  /** Moves a tab to `index` in the whole row, as the strip counts it. */
  onMove(key: string, index: number): void;
  onOpenWindow(agent: Agent): void;
}) {
  const shows = useNeedsYouShows();
  const style = useCharacterStyle();
  // For the day a tab's tooltip says its status is since.
  const now = useMinute().getTime();
  /** The whiteboard whose tab is renamed in place, if one is. */
  const [renamingWhiteboard, setRenamingWhiteboard] = useState<string>();
  const tabs: StripTab[] = row.map(({ key, agent, view, chat: isChat, helper, kept }) => {
    if (agent === undefined) {
      const whiteboard = whiteboardOfTab(key);
      return {
        id: key,
        label: view?.label ?? key,
        icon: viewIcon(view?.key ?? BOARD_TAB),
        // A huddle's Board stays, as its helpers are opened from it, and so do its whiteboards.
        closable: key === active && !alwaysOpen(key),
        closes: !alwaysOpen(key),
        closeHint: `Close ${view?.label ?? key}`,
        // Its slot exactly while no × is drawn.
        ...(whiteboard !== undefined ? { mark: key === active ? <WhiteboardMarkOn id={whiteboard} title={view?.label ?? key} onRename={() => setRenamingWhiteboard(whiteboard)} /> : <WhiteboardMark id={whiteboard} /> } : key === active && !alwaysOpen(key) ? {} : { mark: <TabEndSlot /> }),
        ...(whiteboard !== undefined && whiteboard === renamingWhiteboard ? { editing: <WhiteboardTabRename id={whiteboard} title={view?.label ?? key} onDone={() => setRenamingWhiteboard(undefined)} /> } : {}),
      };
    }
    // Its own tab is named for its view, under one agent alone and in a huddle's row; a helper's keeps its name.
    if (ownLabel !== undefined && !helper)
      return { id: key, label: ownLabel, icon: ownLabel === 'Chat' ? <MessageSquare /> : <SquareTerminal />, title: agent.name, closable: false, closeHint: '' };
    const status = humanStatus(agent, shows).status;
    const inBody = sides.includes(key);
    return {
      id: key,
      label: agent.name,
      title: `${agent.name}: ${HUMAN_STATUS_LABELS[status]} ${sinceLabel(agent.stateSince, now)}`,
      beside: inBody,
      // A huddle's helper, opened from its Board, closes again with × while it is on; one kept in the row has none.
      closable: helper && kept !== true && key === active,
      closeHint: helper && kept !== true ? `Close ${agent.name}` : '',
      lead:
        style === 'off' ? (
          <HarnessMark harness={agent.harness} />
        ) : (
          <TileCharacter harness={agent.harness} {...lookShown(poseOfPill(agentPill(agent, shows).state), agent)} style={style} height={TAB_CHARACTER_HEIGHT} />
        ),
      ...(isChat ? { pill: 'chat' } : {}),
      mark: (
        <>
          {key === active || inBody ? <TabMoreMenu agent={agent} menu={menuOf(agent)} /> : <TabEndSlot />}
          {/* A helper's × slot while it is off, so turning it on moves no tab. */}
          {helper && kept !== true && key !== active ? <TabEndSlot /> : null}
        </>
      ),
      ask: status === 'needs-you',
      ...(renaming === agent.sessionId ? { editing: <AgentTabRename agent={agent} onDone={() => onRenamed?.()} /> } : {}),
    };
  });
  for (const simulator of simulators) {
    const closable = simulator.id === active && simulator.closable;
    tabs.push({ ...simulator, closable, closes: simulator.closable, ...(closable ? {} : { mark: <TabEndSlot /> }) });
  }
  // The shells: "Shell" with a terminal icon in words under one agent alone, until it is given a name; × on the one on.
  const lone = ownLabel !== undefined ? loneShell(shells.map((shell) => shell.id)) : undefined;
  for (const shell of shells)
    tabs.push({
      ...shell,
      ...(shell.id === lone && !(shell.rename !== undefined && hasOwnName(shell.rename)) ? { label: 'Shell', title: shell.title ?? shell.label } : {}),
      icon: shell.icon ?? <SquareTerminal />,
      closable: shell.id === active && shell.closable,
      closes: shell.closable,
      // Its slot exactly while no × is drawn, so one that can't be closed keeps its width too.
      ...(shell.id === active && shell.closable ? {} : { mark: <TabEndSlot /> }),
    });
  const [context, setContext] = useState<({ agent: Agent } | { whiteboard: string; title: string }) & { tab: string; at: { x: number; y: number } }>();
  const box = useRef<HTMLDivElement>(null);
  const { folded, asking: moreAsks } = useFold(box, tabs, active);
  const showing = tabs.filter((tab) => !folded.includes(tab.id));
  const order = tabs.map((tab) => tab.id);
  const showingIds = showing.map((tab) => tab.id);
  // A drop among the tabs showing, at the place of the tab there in the whole row, or after the last one showing.
  const placeOf = (index: number) => {
    const at = showing[index];
    return at !== undefined ? order.indexOf(at.id) : order.indexOf(showing.at(-1)!.id) + 1;
  };
  const agentOf = (key: string) => row.find((each) => each.key === key)?.agent;
  const more: MenuEntry[] = tabs
    .filter((tab) => folded.includes(tab.id))
    .map((tab) => ({ label: tab.label, onSelect: () => onSelect(tab.id), ...(tab.ask ? { detail: 'asks' } : {}) }));
  const rowKeys = new Set(row.map((each) => each.key));
  // Shells stay after the agents: only the views and agents move.
  const moveInRow = (key: string, index: number) => onMove(key, Math.min(placeOf(index), row.length));
  return (
    <ReopenContext.Provider value={paneRow?.reopen ?? NOTHING_TO_REOPEN}>
      <SidesContext.Provider value={(key) => paneRow?.sidesFor(key)}>
        <div
          ref={box}
          className="agent-popup-tabs"
          data-testid="agent-popup-tabs"
          data-split={sides.length > 0 || undefined}
        >
          <TabStrip
            tabs={showing}
            active={active}
            from={from}
            label={label}
            onSelect={onSelect}
            onAltSelect={(key) => {
              const agent = agentOf(key);
              if (agent !== undefined) onOpenWindow(agent);
            }}
            onClose={onClose}
            nameWeb={paneRow?.nameWeb}
            panelId={() => panelId}
            dragOf={rowDragOf(
              shells.map((shell) => shell.id),
              paneRow?.dragOf,
              (key) => (rowKeys.has(key) ? rowTabDragOf?.(key) : ownId !== undefined && simulators.some((each) => each.id === key && each.away !== true) ? simulatorDrag(key.slice(SIMULATOR_KEY.length), ownId) : undefined),
            )}
            // An agent's or a view's tab moves along the row, and a view's comes back to it out of a side. A shell tab, dropped from another window or the board, or along the row,
            // lands among the shells in the body.
            drop={{
              accepts: (drag) => rowKeys.has(agentOfDrag(drag) ?? '') || viewOfDrag?.(drag) !== undefined || paneRow?.accepts(drag) === true,
              onDrop: (drag, index) => {
                const agent = agentOfDrag(drag);
                const view = viewOfDrag?.(drag);
                if (agent !== undefined && rowKeys.has(agent)) moveInRow(agent, index);
                else if (view !== undefined) moveInRow(view, index);
                else paneRow?.drop(drag, rowShellIndex(order, showingIds, shells.length, index));
              },
            }}
            reorder={(key, index) => rowKeys.has(key) && moveInRow(key, index)}
            onContextMenu={(key, at) => {
              const agent = agentOf(key);
              const whiteboard = whiteboardOfTab(key);
              if (agent !== undefined) setContext({ tab: key, agent, at });
              else if (whiteboard !== undefined) setContext({ tab: key, whiteboard, title: tabs.find((tab) => tab.id === key)?.label ?? key, at });
              else return false;
              return true;
            }}
            trailing={
              <span className="agent-popup-row-end">
                {more.length > 0 && (
                  <Menu align="end" entries={more}>
                    <button
                      type="button"
                      className="agent-popup-more"
                      data-testid="agent-popup-more"
                      data-ask={moreAsks || undefined}
                      title={moreAsks ? "The tabs that don't fit; some ask for you" : "The tabs that don't fit"}
                    >
                      {moreAsks && <span className="agent-popup-more-ask" data-testid="agent-popup-more-ask" aria-hidden />}+{more.length}
                      <ChevronDown aria-hidden />
                    </button>
                  </Menu>
                )}
                <PopupPlus paneRow={paneRow} views={views} open={open} whiteboards={whiteboards} beside={beside} onSelect={onSelect} />
              </span>
            }
          />
          {context !== undefined && 'whiteboard' in context && <WhiteboardTabContextMenu tab={context.tab} id={context.whiteboard} title={context.title} at={context.at} onRename={() => setRenamingWhiteboard(context.whiteboard)} onClose={() => setContext(undefined)} />}
          {context !== undefined && 'agent' in context && <TabContextMenu id={context.tab} agent={context.agent} menu={menuOf(context.agent)} at={context.at} onClose={() => setContext(undefined)} />}
        </div>
      </SidesContext.Provider>
    </ReopenContext.Provider>
  );
}

/**
 * Which of the row's tabs fold into "+n ▾": each tab measured as drawn (a folded one keeps the width it had), against
 * the room the row has beside its end, measured again as the pop-up is resized; and whether a folded tab asks.
 */
function useFold(row: RefObject<HTMLElement | null>, tabs: readonly StripTab[], active: string): { folded: string[]; asking: boolean } {
  const [fold, setFold] = useState<{ folded: string[]; asking: boolean }>({ folded: [], asking: false });
  const widths = useRef(new Map<string, number>());
  const [, remeasure] = useState(0);
  useEffect(() => {
    const box = row.current;
    if (box === null) return;
    const observer = new ResizeObserver(() => remeasure((n) => n + 1));
    observer.observe(box);
    return () => observer.disconnect();
  }, [row]);
  useLayoutEffect(() => {
    const box = row.current;
    if (box === null) return;
    // Each container's own gap: between the tabs (a tab counts the one after it, the last one's spare), between the
    // tabs and the row's end, and between "+n" and +.
    const gapOf = (selector: string) => {
      const element = box.querySelector(selector);
      return element === null ? 0 : parseFloat(getComputedStyle(element).columnGap) || 0;
    };
    const tabGap = gapOf('.session-tabs-list');
    // A tab being renamed keeps the width its name had, so its field never folds it away.
    for (const tab of box.querySelectorAll<HTMLElement>('[data-testid="session-tab"]:not(:has(.session-tab-rename))')) widths.current.set(tab.dataset.tab ?? '', tab.getBoundingClientRect().width + tabGap);
    const plus = box.querySelector('.agent-popup-plus')?.getBoundingClientRect().width ?? 0;
    const more = box.querySelector('.agent-popup-more')?.getBoundingClientRect().width ?? MORE_GUESS;
    const inner = box.clientWidth - parseFloat(getComputedStyle(box).paddingLeft) - parseFloat(getComputedStyle(box).paddingRight);
    const asks = new Set(tabs.filter((tab) => tab.ask).map((tab) => tab.id));
    const next = foldRow(
      tabs.map((tab) => ({ key: tab.id, width: widths.current.get(tab.id) ?? TAB_GUESS })),
      { room: inner - plus - gapOf('.session-tabs'), more: more + gapOf('.agent-popup-row-end'), on: active, asks },
    );
    if (next.folded.join('\n') !== fold.folded.join('\n') || next.asking !== fold.asking) setFold({ folded: next.folded, asking: next.asking });
  });
  return fold;
}

/** An agent's name, in place of its tab's label while it is renamed from its menu; `onDone` once the field closes. */
function AgentTabRename({ agent, onDone }: { agent: Agent; onDone(): void }) {
  const save = useSaveTabName();
  const name = agentTabName(agent);
  return <TabNameField name={name} save={(next) => save(name.target, next)} onDone={onDone} />;
}
