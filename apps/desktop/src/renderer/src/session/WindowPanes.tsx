import { useEffect, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from 'react';
import { surfaceKey, type Placement, type Surface, type WindowPane } from '@agent-board/daemon/window-layout';
import { keyText } from '../keys/registry';
import type { NewTabChoice } from './new-tab-menu';
import { splitSurfaces, sideOf } from './open-beside';
import { ReopenContext } from './reopen-entry';
import { boxStyle, dropZoneAt, percent, type Divider, type DropZone, type Rect } from './pane-geometry';
import { dividerStops, nextStop, snapRatio, type SplitSides } from './split-room';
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
}

/**
 * A session window's panes: each with its strip of tabs over the surface it shows. Every
 * surface is laid out flat and keyed by itself, so moving a tab to another pane, or splitting one, never re-mounts a
 * terminal; those not showing stay attached behind the one that is. A tab dragged over a pane shows where it would
 * land: in its strip from the middle, or in a new pane at an edge.
 */
export function WindowPanes({ panes, stripTab, renderSurface, here, panelId, inlineStrip, trailingOf }: WindowPanesProps) {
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
      return sides === undefined ? ratio : snapRatio(ratio, sides);
    },
    onStep: (divider) => {
      const sides = sidesAt(divider);
      if (sides !== undefined) void panes.resize(divider.splitId, nextStop(divider.ratio, dividerStops(sides)));
    },
  });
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
            data-focused={(several && pane.id === panes.focusedPane.id) || undefined}
            style={boxStyle(pane.rect)}
            onMouseDownCapture={() => panes.focusPane(pane.id)}
          >
            <PaneStrip panes={panes} pane={pane} stripTab={stripTab} here={here} panelId={panelId} focused={several && pane.id === panes.focusedPane.id} trailing={trailingOf?.(pane)} />
          </div>
        ))}
      {panes.surfaces.map((surface) => {
        const pane = panes.panes.find((each) => each.surfaces.includes(surface));
        if (pane === undefined) return null;
        const visible = pane.active.key === surface.key;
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
            data-focused={(visible && pane.id === panes.focusedPane.id) || undefined}
            hidden={!visible}
            style={surfaceStyle(pane.rect)}
            onMouseDownCapture={() => panes.focusPane(pane.id)}
          >
            {renderSurface(surface, visible)}
          </div>
        );
      })}
      {accepting && panes.panes.map((pane) => <PaneDrop key={pane.id} panes={panes} pane={pane} />)}
      <Dividers {...dividers} className="shell-divider window-divider" testId="window-divider" />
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
  return (
    <ReopenContext.Provider value={panes.reopen}>
      <TabStrip
        tabs={pane.surfaces.map(stripTab)}
        active={pane.active.key}
        focused={focused}
        panelId={panelId}
        onSelect={panes.select}
        onClose={panes.close}
        nameWeb={panes.nameWeb}
        adds={paneAdds(panes, pane, here)}
        dragOf={(key) => {
          const surface = pane.surfaces.find((each) => each.key === key);
          return surface === undefined ? undefined : panes.dragOf(surface);
        }}
        drop={{ accepts: panes.accepts, onDrop: (drag, index) => panes.drop(drag, { pane: pane.id, index }) }}
        trailing={trailing}
      />
    </ReopenContext.Provider>
  );
}

/**
 * Over a pane's body while a tab that would land in the window is dragged: shows where it would go, its strip or a new
 * pane at the edge nearest the pointer, and lands it there.
 */
function PaneDrop({ panes, pane }: { panes: WindowPanesControl; pane: PaneView }) {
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
  return (
    <div
      className="window-pane-drop"
      data-testid="window-pane-drop"
      data-pane={pane.id}
      data-zone={zone}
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
    />
  );
}
