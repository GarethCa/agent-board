import { Maximize2 } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from 'react';
import { surfaceKey, type Placement, type Surface, type WindowPane } from '@agent-board/daemon/window-layout';
import { keyText } from '../keys/registry';
import { Button } from '../ui';
import type { NewTabChoice } from './new-tab-menu';
import { splitSurfaces, sideOf } from './open-beside';
import type { ChatTheme } from './chat-theme';
import { SidesContext } from './side-entries';
import { ReopenContext } from './reopen-entry';
import { boxStyle, dropZoneAt, percent, type Divider, type DropZone, type Rect } from './pane-geometry';
import type { SessionView } from './session-view';
import { dividerStops, evenRatio, nextStop, snapRatio, type SplitSides } from './split-room';
import { chosenFontSize, DEFAULT_FONT_SIZE } from './terminal-size';
import { dropTaken, tabDrag, useTabDrag } from './shell-moves';
import { TabStrip, type StripTab, type TabAdds } from './TabStrip';
import type { WindowSurface } from './tabs';
import { Dividers, useDividerDrag } from './use-divider-drag';
import type { PaneView, WindowPanesControl } from './use-window-panes';

const paneId = (pane: WindowPane) => pane.id;

/** A surface's box: its pane's, under the pane's strip (which CSS sizes). */
const surfaceStyle = ({ x, y, width, height }: Rect) => ({ left: percent(x), width: percent(width), '--pane-top': percent(y), '--pane-height': percent(height) }) as CSSProperties;

interface WindowPanesProps {
  panes: WindowPanesControl;
  /** How a surface's tab shows in its strip. */
  stripTab(surface: WindowSurface): StripTab;
  /** What a surface shows; `visible` while its pane shows it. */
  renderSurface(surface: WindowSurface, visible: boolean): ReactNode;
  /** Where a new shell starts, as the + menu says: "this worktree", "this folder". */
  here: string;
  /** The id of the panel that shows a surface, for its tab's `aria-controls`. */
  panelId(key: string): string;
  /** The one pane's strip is drawn by the window, in its own strip: only panes of a split have strips of their own. */
  inlineStrip: boolean;
  /** What ends a pane's own strip (only a split's panes have one), if anything: the Terminal / Chat switch, in the agent's pane. */
  trailingOf?(pane: PaneView): ReactNode;
  /** In an agent's screen, the view its agents show: each half of a pane then says what a drop would leave in it. */
  dropView?: SessionView | undefined;
  /** The theme of the chat or document a pane shows, for its strip to match; undefined over anything else, which has the window's dark one. */
  pageThemeOf?(pane: PaneView): ChatTheme | undefined;
}

/**
 * A session window's panes: each with its strip of tabs over the surface it shows. Every
 * surface is laid out flat and keyed by itself, so moving a tab to another pane, or splitting one, never re-mounts a
 * terminal; those not showing stay attached behind the one that is. A tab dragged over a pane shows where it would
 * land: in its strip from the middle, or in a new pane at an edge.
 */
export function WindowPanes({ panes, stripTab, renderSurface, here, panelId, inlineStrip, trailingOf, dropView, pageThemeOf }: WindowPanesProps) {
  const container = useRef<HTMLDivElement>(null);
  /** A side-by-side divider's sides, to snap it to, and step it through, 120 columns for a terminal beside a page. */
  const sidesAt = (divider: Divider): SplitSides | undefined => {
    const shown = divider.direction === 'horizontal' ? splitSurfaces(panes.layout, divider.splitId) : undefined;
    const width = (container.current?.getBoundingClientRect().width ?? 0) * divider.region.width;
    if (shown === undefined || width === 0) return undefined;
    return { width, fontSize: chosenFontSize() ?? DEFAULT_FONT_SIZE, first: sideOf(shown.first), second: sideOf(shown.second) };
  };
  const { dividers } = useDividerDrag(container, panes.layout, paneId, panes.resize, {
    snap: (divider, ratio) => {
      const sides = sidesAt(divider);
      const snapped = sides === undefined ? ratio : snapRatio(ratio, sides);
      if (panes.bigger === undefined || snapped !== ratio) return snapped;
      const box = container.current?.getBoundingClientRect();
      const length = divider.direction === 'horizontal' ? (box?.width ?? 0) * divider.region.width : (box?.height ?? 0) * divider.region.height;
      return length === 0 ? ratio : evenRatio(ratio, length);
    },
    onStep: (divider) => {
      const sides = sidesAt(divider);
      if (sides !== undefined) void panes.resize(divider.splitId, nextStop(divider.ratio, dividerStops(sides)));
    },
  });
  const several = panes.panes.length > 1;
  return (
    <div className="window-panes" ref={container} data-testid="window-panes" data-panes={panes.panes.length} data-inline-strip={inlineStrip || undefined}>
      {!inlineStrip &&
        panes.panes.map((pane) => (
          <div
            key={pane.id}
            className="window-pane"
            data-testid="window-pane"
            data-pane={pane.id}
            data-top={pane.rect.y === 0 || undefined}
            data-page-theme={pageThemeOf?.(pane)}
            data-focused={(several && pane.active.key === panes.keysIn) || undefined}
            hidden={pane.behind}
            style={boxStyle(pane.rect)}
            onMouseDownCapture={() => panes.focusPane(pane.id)}
          >
            <PaneStrip panes={panes} pane={pane} stripTab={stripTab} here={here} panelId={panelId} focused={several && pane.active.key === panes.keysIn} trailing={trailingOf?.(pane)} />
          </div>
        ))}
      {panes.surfaces.map((surface) => {
        const pane = panes.panes.find((each) => each.surfaces.includes(surface));
        if (pane === undefined) return null;
        const visible = pane.active.key === surface.key && pane.behind !== true;
        return (
          <div
            key={surface.key}
            id={panelId(surface.key)}
            role="tabpanel"
            // Takes the keyboard as a view over it goes, where it has no terminal (`useCoverFocus`).
            tabIndex={-1}
            aria-label={surface.label}
            className="window-surface session-tab-view"
            data-testid="session-tab-view"
            data-tab={surface.kind === 'tab' ? surface.tab.id : surface.key}
            data-pane={pane.id}
            data-lower={pane.rect.y !== 0 || undefined}
            data-focused={(visible && surface.key === panes.keysIn) || undefined}
            hidden={!visible}
            style={surfaceStyle(pane.rect)}
            onMouseDownCapture={() => panes.focusPane(pane.id)}
          >
            {renderSurface(surface, visible)}
          </div>
        );
      })}
      <PaneDrops panes={panes} view={dropView} />
      {panes.bigger?.side === undefined && <Dividers {...dividers} className="shell-divider window-divider" testId="window-divider" />}
    </div>
  );
}

/** What a pane's + offers, acting on that pane: `here` says where a new shell starts ("this worktree"). */
export function paneAdds(panes: WindowPanesControl, pane: PaneView, here: string): TabAdds {
  const { surface: shown } = pane.active;
  const choice = (surface: Surface, label: string, show: () => void): NewTabChoice => ({ key: surfaceKey(surface), label, besides: true, open: (beside) => (beside ? panes.openBeside(surface, shown) : show()) });
  const { todoChoice: todo } = panes;
  return {
    shell: panes.holdsShells
      ? { here, shortcut: keyText('window.newTab'), open: (options, beside) => panes.newTab(pane.id, options, beside), browse: (beside) => panes.newTabAt(pane.id, beside) }
      : undefined,
    scripts: panes.holdsShells ? { folder: panes.scriptsFolder, look: panes.scripts } : undefined,
    page: (options, beside) => panes.openWebTab(pane.id, options, beside),
    sessions: panes.sessionChoices.map(({ surface, label }) => choice(surface, label, () => panes.showSession(pane.id, surface))),
    pullRequests: panes.pullRequestChoices.map(({ surface, label }) => choice(surface, label, () => panes.open(surface, pane.id))),
    servers: panes.localServers.map(({ port, url, shell }) => ({ key: url, label: `localhost:${port}`, detail: shell, besides: true, open: (beside) => panes.openWebTab(pane.id, { url }, beside) })),
    todo: todo && { ...choice(todo, 'To-do list', () => panes.open(todo, pane.id)), key: 'todo' },
    named: panes.surfaces.length === 1,
    onSplit: () => panes.split('horizontal', pane.id),
  };
}

/** At the end of a side's strip, with others beside it: makes it bigger, and while it is, says how many there are to show again. */
function BiggerButton({ panes: { bigger, panes }, pane }: { panes: WindowPanesControl; pane: string }) {
  if (bigger === undefined || panes.length < 2) return null;
  const on = bigger.side === pane;
  return (
    <Button
      size="xs"
      variant="ghost"
      className="session-side-bigger"
      icon={on ? undefined : <Maximize2 />}
      aria-label={on ? undefined : 'Make this side bigger'}
      tooltip={`${on ? 'Show all sides' : 'Make this side bigger'} (${keyText('window.biggerSide')})`}
      onClick={() => bigger.toggle(pane)}
    >
      {on ? `Show all ${panes.length}` : undefined}
    </Button>
  );
}

/** One pane's strip: its tabs, + and Split acting on it. */
export function PaneStrip({
  panes,
  pane,
  stripTab,
  here,
  panelId,
  focused,
  trailing,
}: {
  panes: WindowPanesControl;
  pane: PaneView;
  stripTab(surface: WindowSurface): StripTab;
  here: string;
  panelId(key: string): string;
  focused: boolean;
  trailing?: ReactNode;
}) {
  const dragOf = (key: string) => {
    const surface = pane.surfaces.find((each) => each.key === key);
    return surface === undefined ? undefined : panes.dragOf(surface);
  };
  const sidesOf = (surface: WindowSurface | undefined) => surface && panes.sidesFor(surface.surface);
  return (
    <ReopenContext.Provider value={panes.reopen}>
      <SidesContext.Provider value={(key) => sidesOf(pane.surfaces.find((each) => each.key === key))}>
        <TabStrip
          tabs={pane.surfaces.map(stripTab)}
          active={pane.active.key}
          focused={focused}
          panelId={panelId}
          onSelect={panes.select}
          onClose={panes.close}
          nameWeb={panes.nameWeb}
          adds={paneAdds(panes, pane, here)}
          dragOf={dragOf}
          onEmptyDoubleClick={panes.bigger && (() => panes.bigger?.toggle(pane.id))}
          drop={{ accepts: panes.accepts, onDrop: (drag, index) => panes.drop(drag, { pane: pane.id, index }) }}
          trailing={
            <>
              {trailing}
              <BiggerButton panes={panes} pane={pane.id} />
            </>
          }
        />
      </SidesContext.Provider>
    </ReopenContext.Provider>
  );
}

/** Where a tab dragged over the panes would land, each half of each: over the panes, or over a view that covers them. */
export function PaneDrops({ panes, view }: { panes: WindowPanesControl; view: SessionView | undefined }) {
  const dragging = useTabDrag();
  // A frame after the drag starts: covering what is dragged (a pane's header) as it starts would end the drag at once.
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    setArmed(false);
    if (dragging === undefined) return;
    const frame = requestAnimationFrame(() => setArmed(true));
    return () => cancelAnimationFrame(frame);
  }, [dragging]);
  const accepting = armed && dragging !== undefined && panes.accepts(dragging);
  // Every side is there to drop on.
  useEffect(() => {
    if (accepting) panes.bigger?.showAll();
  }, [accepting]);
  return accepting && panes.panes.filter((pane) => pane.behind !== true).map((pane) => <PaneDrop key={pane.id} panes={panes} pane={pane} view={view} />);
}

/**
 * Over a pane's body while a tab that would land in the window is dragged: shows where it would go, its strip or a new
 * pane at the edge nearest the pointer, and lands it there.
 */
function PaneDrop({ panes, pane, view }: { panes: WindowPanesControl; pane: PaneView; view: SessionView | undefined }) {
  const [zone, setZone] = useState<DropZone>();
  const dragging = useTabDrag();
  useEffect(() => {
    if (dragging === undefined) setZone(undefined);
  }, [dragging]);
  const zoneOf = (event: DragEvent<HTMLElement>): DropZone => {
    const box = event.currentTarget.getBoundingClientRect();
    return dropZoneAt({ x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height });
  };
  const placement = (at: DropZone): Placement => (at === 'center' ? { pane: pane.id } : { pane: pane.id, edge: at });
  const asked = view === undefined || zone === undefined || dragging === undefined ? undefined : panes.dropWords(dragging, placement(zone), view);
  const refused = asked === undefined || zone === undefined || dragging === undefined ? undefined : panes.noRoomFor(dragging, placement(zone));
  const words = refused === undefined ? asked : undefined;
  return (
    <div
      className="window-pane-drop"
      data-testid="window-pane-drop"
      data-pane={pane.id}
      // In an agent's screen, a drop that would change nothing lights nothing.
      data-zone={view !== undefined && asked === undefined ? undefined : zone}
      data-words={words !== undefined || undefined}
      data-no-room={refused !== undefined || undefined}
      style={surfaceStyle(pane.rect)}
      onDragOver={(event) => {
        if (tabDrag() === undefined) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        setZone(zoneOf(event));
      }}
      onDragLeave={() => setZone(undefined)}
      onDrop={(event) => {
        const drag = tabDrag();
        if (drag === undefined || !panes.accepts(drag)) return;
        // The pane's, not the board's under it.
        event.preventDefault();
        event.stopPropagation();
        setZone(undefined);
        dropTaken();
        panes.drop(drag, placement(zoneOf(event)));
      }}
    >
      {refused !== undefined && <span className="window-pane-drop-dropped">{refused}</span>}
      {words?.stays !== undefined && <span className="window-pane-drop-stays">{words.stays}</span>}
      {words !== undefined && <span className="window-pane-drop-dropped">{words.dropped}</span>}
    </div>
  );
}
