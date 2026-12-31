import { Fragment, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ArrowUpRight, Columns2, Plus } from 'lucide-react';
import { binding, chordText } from '../keys/registry';
import { Button, CloseButton, IconButton, scrollIntoTrack, useRovingTabs } from '../ui';
import { NewTabMenu, NewTabTooltip, type PaneOffers } from './NewTabMenu';
import { SplitMenu } from './split-menu';
import type { TabName } from './tab-name';
import { TabMenu, TabNameField, useSaveTabName } from './TabRename';
import type { AttachState } from './TerminalPane';
import type { ShellState } from './tabs';

/** A Gate tab's dot: spinning while its run runs, then green or red; idle with none, or stopped. */
export type GateDot = 'gate-running' | 'gate-passed' | 'gate-failed';
import { dragKey, dropTaken, endDrag, tabDrag, startDrag, useTabDrag, type TabDrag } from './shell-moves';

export interface StripTab {
  id: string;
  label: string;
  /** Its dot: how an agent's own pane is attached, how its shells are doing, or how a gate's run is. */
  dot?: AttachState | ShellState | GateDot;
  /** An icon in place of its dot, for a tab that shows no session: a pull request's. */
  icon?: ReactNode;
  /** What its tooltip says, where its label alone doesn't say it: a pull request's `owner/repo#N`, an agent's status and since when. */
  title?: string;
  /** A tab can be closed (its ×, a middle-click, ⌘W): every one but an agent's own. */
  closable: boolean;
  /** What its × says it does. */
  closeHint: string;
  /** What leads it, before its label, in place of its dot: an agent's character. */
  lead?: ReactNode;
  /** A word in a pill after its label: a huddle's chat's "chat", or the side of a split it shows on. */
  pill?: string;
  /** A dot after its label, for a simulator that is on. */
  live?: boolean;
  /** What it shows is on the board: a simulator's tab, dimmed until that is brought back, which drags nowhere. */
  away?: boolean;
  /** On as well as the tab that is, in the other pane of a split. */
  beside?: boolean;
  /** What ends it, after its label: an agent's ⋯, or a whiteboard's mark. */
  mark?: ReactNode;
  /** Whether its agent asks for the user, which colours it as an ask. */
  ask?: boolean;
  /** What stands in place of its label while it is renamed in place: its name field. */
  editing?: ReactNode;
  /** What Rename in its menu changes: undefined for one that keeps its name, or has a menu of its own (`onContextMenu`). */
  rename?: TabName | undefined;
  /** Whether its menu closes it, where its × shows only while it is on; `closable` without. */
  closes?: boolean;
}

interface TabStripProps {
  tabs: StripTab[];
  active: string;
  /** Whether its pane has the keyboard, of several. */
  focused?: boolean;
  onSelect(id: string): void;
  onClose(id: string): void;
  /** The id of the panel that shows a tab, for its `aria-controls`. */
  panelId(tabId: string): string;
  /** What the tab drags as; undefined for one that stays put, and for every tab where nothing drags. */
  dragOf?(tabId: string): TabDrag | undefined;
  /** What the strip does with a tab or pane dropped on it at `index` among its tabs, if it would take it. */
  drop?: { accepts(drag: TabDrag): boolean; onDrop(drag: TabDrag, index: number): void };
  /** What ⌥-click on a tab does in place of picking it: opens its agent in a window of its own. */
  onAltSelect?(id: string): void;
  /** What the tab list is named, for a screen reader. */
  label?: string;
  /**
   * What + (⌘T) offers, and Split (⌘D): new shells, scripts, other sessions. Undefined for a strip of a fixed set of
   * tabs, a huddle's pop-up's, which has neither, and whose tabs name no ⌘1–9.
   */
  adds?: TabAdds;
  /** Whatever sits at the strip's right end, after Split: the agent's Terminal / Chat switch. */
  trailing?: ReactNode;
  /**
   * Given, every tab drags along the strip, and only along it: dropped at `index` (as `drop` counts it, the tab still in
   * place), it moves there. Dropped anywhere else it stays put. A tab `dragOf` gives a drag for drags as that instead,
   * out of the strip or along it (where `drop` takes it): an agent view's row has all three, its shells dragging so.
   */
  reorder?(id: string, index: number): void;
  /** The tab the user came from, marked with a quiet line so one click (or ⌘[) goes back to it. */
  from?: string | undefined;
  /** A double-click on the strip where it has no tab and no button. */
  onEmptyDoubleClick?: (() => void) | undefined;
  /** Opens a tab's own menu at the pointer, for a right-click on it: false for a tab with none, which gets the strip's (Rename, Close). */
  onContextMenu?(id: string, at: { x: number; y: number }): boolean;
  /** Names web tab `id`, in its window's layout: a blank name takes its name off. */
  nameWeb?(id: string, name: string): void;
}

/**
 * What a tab dragged along a strip that reorders carries: its id, with its own type, so nothing else (the board, a
 * window) takes it.
 */
const ROW_TAB_TYPE = 'application/x-agent-board-row-tab';

/** Whether a tab drags along its strip, one that reorders: not one that drags as itself (a shell, out of an agent view's row). */
export const movesAlong = (reorders: boolean, drag: TabDrag | undefined): boolean => reorders && drag === undefined;

/** What a session window's strip adds: its + menu, and Split. */
export interface TabAdds extends PaneOffers {
  /** Named "Shell", not just +, while the window has no tab but its own, so the way to one is plain to see. */
  named: boolean;
  /** Splits the pane, a new shell beside it (⌘D, the split icon's first row). */
  onSplit(): void;
}

/**
 * One pane's strip of tabs in a session window, with + (⌘T) for a new shell, at
 * a folder, running a package script, or showing another session, and Split (⌘D) for a new pane beside it. ⌘1–9
 * switch. A tab closes by its ×, shown on hover and on the tab showing, or a middle-click. A tab dragged along the
 * strip, from another, or from another window lands where a slot shows.
 */
export function TabStrip({ tabs, active, focused = false, onSelect, onAltSelect, onClose, label = 'Terminal tabs', adds, panelId, dragOf, drop, trailing, reorder, from, onContextMenu, onEmptyDoubleClick, nameWeb }: TabStripProps) {
  const list = useRef<HTMLDivElement>(null);
  /** The tab whose menu the strip has open, and the one it is renaming in place. */
  const [menu, setMenu] = useState<{ id: string; at: { x: number; y: number } }>();
  const [renaming, setRenaming] = useState<string>();
  const saveName = useSaveTabName(nameWeb);
  const menuTab = menu && tabs.find((tab) => tab.id === menu.id);
  const editingOf = (tab: StripTab): ReactNode =>
    tab.editing ?? (tab.id === renaming && tab.rename !== undefined ? <TabNameField name={tab.rename} save={(name) => saveName(tab.rename!.target, name)} onDone={() => setRenaming(undefined)} /> : undefined);
  useFocusAfterRename(list, tabs.find((tab) => editingOf(tab) !== undefined)?.id);
  // A tab or pane held over the strip that would land here shows a slot where it would go.
  const dragging = useTabDrag();
  /** The tab dragged along the strip to move it, where its tabs reorder (`reorder`). */
  const [moving, setMoving] = useState<string>();
  const accepting = moving !== undefined || (dragging !== undefined && drop?.accepts(dragging) === true);
  /** Where among the tabs a drag held over the strip would land, if one is. */
  const [over, setOver] = useState<number>();
  useEffect(() => {
    if (dragging === undefined && moving === undefined) setOver(undefined);
  }, [dragging, moving]);
  /** The index the pointer is at among the tabs: before the first whose middle is right of it. */
  const indexAt = (clientX: number) => {
    const placed = [...(list.current?.querySelectorAll<HTMLElement>('[data-testid="session-tab"]') ?? [])];
    const at = placed.findIndex((tab) => {
      const box = tab.getBoundingClientRect();
      return clientX < box.left + box.width / 2;
    });
    return at === -1 ? placed.length : at;
  };
  // The tab showing is scrolled into view, however it was picked (⌘9, a chip's row): in the list only. scrollIntoView
  // would scroll the boxes round it too, `overflow: hidden` ones as well, and push a pop-up's body out of view.
  useEffect(() => {
    if (list.current !== null) scrollIntoTrack(list.current, list.current.querySelector('[data-active]'));
  }, [active]);
  /** ← → Home End move between the tabs, picking each, as a tab list's keys do; one tab is a Tab stop. */
  const move = useRovingTabs({ list, ids: tabs.map((tab) => tab.id), value: active, onChange: onSelect });
  const slot = over !== undefined && accepting ? <span className="session-tab-slot" data-testid="session-tab-slot" aria-hidden /> : null;
  return (
    <div
      className="session-tabs"
      data-testid="session-tabs"
      data-focused={focused || undefined}
      data-drop-over={(over !== undefined && accepting) || undefined}
      // Else the double-click also selects the first word of what is under the strip.
      onMouseDown={onEmptyDoubleClick && ((event) => event.detail > 1 && (event.target === event.currentTarget || event.target === list.current) && event.preventDefault())}
      onDoubleClick={
        onEmptyDoubleClick &&
        ((event) => {
          if (event.target === event.currentTarget || event.target === list.current) onEmptyDoubleClick();
        })
      }
      onDragOver={(event) => {
        if (!accepting) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        setOver(indexAt(event.clientX));
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(undefined);
      }}
      onDrop={(event) => {
        if (moving !== undefined && reorder !== undefined) {
          event.preventDefault();
          event.stopPropagation();
          setOver(undefined);
          setMoving(undefined);
          reorder(moving, indexAt(event.clientX));
          return;
        }
        const drag = tabDrag();
        if (drag === undefined || drop === undefined || !drop.accepts(drag)) return;
        // The strip's, not the board's under it.
        event.preventDefault();
        event.stopPropagation();
        setOver(undefined);
        dropTaken();
        drop.onDrop(drag, indexAt(event.clientX));
      }}
    >
      <div ref={list} className="session-tabs-list" role="tablist" aria-label={label} onKeyDown={move}>
        {tabs.map((tab, index) => {
          const drag = dragOf?.(tab.id);
          const moves = movesAlong(reorder !== undefined, drag);
          const editing = editingOf(tab);
          return (
            <Fragment key={tab.id}>
              {over === index && slot}
              <span
                className={drag === undefined && !moves ? 'session-tab' : 'session-tab nodrag'}
                data-active={tab.id === active || undefined}
                data-beside={(tab.beside && tab.id !== active) || undefined}
                data-from={(tab.id === from && tab.id !== active) || undefined}
                data-ask={tab.ask || undefined}
                data-away={tab.away || undefined}
                data-testid="session-tab"
                data-tab={tab.id}
                data-dragging={(drag !== undefined && dragging !== undefined && dragKey(dragging) === dragKey(drag)) || moving === tab.id || undefined}
                // Not while it is renamed: a drag across its field selects the text.
                draggable={editing === undefined && (drag !== undefined || moves)}
                onDragStart={
                  moves
                    ? (event) => {
                        event.dataTransfer.effectAllowed = 'move';
                        event.dataTransfer.setData(ROW_TAB_TYPE, tab.id);
                        setMoving(tab.id);
                      }
                    : drag === undefined
                      ? undefined
                      : (event) => startDrag(event, drag, tab.label)
                }
                onDragEnd={moves ? () => setMoving(undefined) : drag === undefined ? undefined : (event) => endDrag(event, drag)}
                // A middle-click closes a shell tab, as in a browser; held down, it neither scrolls nor pastes.
                onMouseDown={tab.closable ? (event) => event.button === 1 && event.preventDefault() : undefined}
                onContextMenu={(event) => {
                  if (editing !== undefined) return;
                  const at = { x: event.clientX, y: event.clientY };
                  if (onContextMenu?.(tab.id, at) !== true) setMenu({ id: tab.id, at });
                  event.preventDefault();
                  event.stopPropagation();
                }}
                onAuxClick={
                  tab.closable
                    ? (event) => {
                        if (event.button !== 1) return;
                        event.preventDefault();
                        onClose(tab.id);
                      }
                    : undefined
                }
              >
                {editing ?? (
                <button
                  type="button"
                  role="tab"
                  className="session-tab-button"
                  aria-selected={tab.id === active}
                  aria-controls={panelId(tab.id)}
                  tabIndex={tab.id === active ? 0 : -1}
                  title={adds !== undefined && index < 9 ? `${tab.title ?? tab.label} (${chordText({ ...binding('window.tab').keys[0]!, text: String(index + 1) })})` : (tab.title ?? tab.label)}
                  onClick={(event) => (event.altKey && onAltSelect !== undefined ? onAltSelect(tab.id) : onSelect(tab.id))}
                >
                  {tab.lead !== undefined ? (
                    <span className="session-tab-lead" aria-hidden>
                      {tab.lead}
                    </span>
                  ) : tab.icon === undefined ? (
                    <span className="session-window-pane-dot" data-state={tab.dot} aria-hidden />
                  ) : (
                    <span className="session-tab-icon" aria-hidden>
                      {tab.icon}
                    </span>
                  )}
                  <span className="session-tab-label">{tab.label}</span>
                  {tab.pill !== undefined && <span className="session-tab-pill">{tab.pill}</span>}
                  {tab.away === true && <ArrowUpRight className="session-tab-away" role="img" aria-label="On the board" />}
                  {tab.live === true && <span className="session-tab-live" role="img" aria-label="On" />}
                </button>
                )}
                {tab.mark}
                {tab.closable && (
                  <CloseButton
                    className="session-tab-close"
                    size="xs"
                    aria-label={`Close ${tab.label}`}
                    tooltip={tab.closeHint}
                    onClick={() => onClose(tab.id)}
                  />
                )}
              </span>
            </Fragment>
          );
        })}
        {over !== undefined && over >= tabs.length && slot}
      </div>
      {adds !== undefined && <AddTabs {...adds} />}
      {trailing}
      {menu !== undefined && menuTab !== undefined && (
        <TabMenu
          id={menuTab.id}
          label={menuTab.label}
          at={menu.at}
          onRename={menuTab.rename && (() => setRenaming(menuTab.id))}
          onCloseTab={(menuTab.closes ?? menuTab.closable) ? () => onClose(menuTab.id) : undefined}
          onClose={() => setMenu(undefined)}
        />
      )}
    </div>
  );
}

/** Gives the keyboard back to the tab `renamed` once its name field closes, unless a click has put it somewhere else. */
function useFocusAfterRename(list: RefObject<HTMLElement | null>, renamed: string | undefined): void {
  const was = useRef(renamed);
  useEffect(() => {
    const last = was.current;
    was.current = renamed;
    if (last === undefined || renamed !== undefined) return;
    // After the click that closed it has moved the focus, if one did.
    const timer = setTimeout(() => {
      if (document.activeElement !== null && document.activeElement !== document.body) return;
      list.current?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(last)}"] [role="tab"]`)?.focus({ preventScroll: true });
    });
    return () => clearTimeout(timer);
  }, [list, renamed]);
}

/** A session window's + (⌘T), named Shell while it has no tab but its own, and the split icon's menu, whose new shell is ⌘D. */
function AddTabs({ named, onSplit, ...offers }: TabAdds) {
  const shells = offers.shell !== undefined;
  return (
    <>
      <NewTabMenu offers={() => offers}>
        {/* Named while the window has no shell tabs yet, so the way to one is plain to see. */}
        <Button size="xs" variant="ghost" className="session-tab-new" icon={<Plus />} aria-label="New tab" tooltip={<NewTabTooltip />}>
          {named ? 'Shell' : undefined}
        </Button>
      </NewTabMenu>
      {shells && (
        <SplitMenu newShell={onSplit} sessions={offers.sessions.map(({ key, label, open }) => ({ key, label, open: () => open(true) }))}>
          <IconButton className="session-tab-split" icon={<Columns2 />} size="xs" variant="ghost" aria-label="Split" tooltip="Split: a new shell or another session beside this pane" />
        </SplitMenu>
      )}
    </>
  );
}
