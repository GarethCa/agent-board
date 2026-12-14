import { memo, useContext, useId, useState, type CSSProperties, type ReactNode } from 'react';
import { usePrefabs } from '../crews/prefab-store';
import { useSimulators } from './items/use-simulators';
import { NodeResizeControl, ResizeControlVariant, type ControlPosition, type Node, type NodeProps } from '@xyflow/react';
import { Broom, ChevronDown, CircleDot, Ellipsis, GitBranch, Link2, ListPlus, Plus, X } from 'lucide-react';
import { Chip, EditableName, Menu, useRenaming } from '../ui';
import { folderLabel } from './folders';
import { bindEntries, cleanUpHint, newAgentMenu, tidyBlocked, tidyMenu, zoneMenu, zoneTabEntries, type ModelEntry, type ZoneBindingActions, type ZoneTabChip } from './menu-model';
import { zoneResizeMin } from './zone-resize-min';
import { useSavedOnRelease } from './use-saved-on-release';
import { tokenNumber } from '../theme';
import { useZoneTabFold } from './zone-tab-fold';
import { useSimplified } from '../design';
import { FoldButton, FoldedZone } from './FoldedZone';
import { ProjectWell } from './ProjectWell';
import {
  AddIssueContext,
  BindZoneContext,
  CancelCloneContext,
  DropTargetContext,
  NewAgentContext,
  NewShellContext,
  whyNoAgents,
  ZoneBindingContext,
  ZoneResizeContext,
  ZoneTrackerContext,
} from './zone-contexts';
import type { ClusterView, ShelfView } from './shelves';
import { ClustersView, ShelvesView } from './ShelvesView';
import { ClustersTidyChip } from './ClustersTidyChip';
import { LanesArea } from './LanesArea';
import { ZoneTodoBadge } from './items/ZoneTodoBadge';
import { useMenuBarSection } from '../keys/menu-bar-bridge';
import { MoveToBoardContext } from './use-move-to-board';
import {
  TRACKER_PROVIDERS,
  type ArrangeSpacing,
  type Zone,
  type ZoneLayout,
} from '@agent-board/daemon/protocol';

/**
 * The part of the board, in board coordinates, a zone must cover to hold its tiles with room round them, and to be
 * at least its least size: left and top are Infinity with no tiles.
 */
export interface ZoneCovers {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * `covers` says what the zone must cover to hold the tiles the board has put in it where they are, and `tileCount`
 * how many there are: shrinking it past them packs them inward. `resizeMin` is how far the resize under way can go,
 * once a step of it found the tiles can be packed no tighter. `grown` marks a zone drawn bigger than it is stored.
 */
export type ZoneNodeType = Node<
  {
    zone: Zone;
    covers?: ZoneCovers;
    tileCount?: number;
    resizeMin?: { width?: number; height?: number };
    /** Grown for now round an expanded tile and the tiles it pushed aside: no snap target meanwhile. */
    grown?: true;
    /** While it is resized, the least size that holds the tiles expanded in it (`displaced`): its handles go no smaller. */
    holds?: { width: number; height: number };
    /** A shelved zone's shelves, as drawn (`withShelves`): it is drawn at least big enough for them. */
    shelves?: ShelfView;
    /** A zone in clusters' outlines and labels, as drawn (`withShelves`). */
    clusters?: ClusterView;
    /**
     * On shelves or in clusters, the least size what it holds is laid out in (`withShelves`): as narrow as it goes, and
     * as tall as it is at the zone's width; only while it is selected or being resized. Resized by hand, it goes no
     * smaller.
     */
    fits?: { width: number; height: number };
    /**
     * On shelves or in clusters, the size it is fitted to (`withShelves`): what its layout draws and what stays where it
     * was put, with its padding. Saved bigger and not sized by hand, it shrinks to it (`overgrownZones`).
     */
    fit?: { width: number; height: number };
    /**
     * On shelves or in clusters, while it is selected or being resized (`withShelves`): its lanes area as drawn, relative
     * to it, and the least size its lanes need, which its corner handles go no smaller than.
     */
    lanesArea?: { area: ZoneLayout; fits: { width: number; height: number } };
    /** Whether it holds its stage board, as drawn (`withStageBoards`). */
    stageBoard?: true;
  },
  'zone'
>;

/** The fill opacity each look (theme and design) gives a zone, read once: a look's tokens never change while the app runs. */
const themeFills = new Map<string, number>();

/** The fill opacity the theme gives a zone that has none of its own, in percent: no style lookup in a zone's render. */
function themeFillOpacity(): number {
  const { theme = '', design = '' } = document.documentElement.dataset;
  const look = `${theme}|${design}`;
  const known = themeFills.get(look);
  if (known !== undefined) return known;
  const fill = tokenNumber('--zone-fill-default');
  themeFills.set(look, fill);
  return fill;
}

/**
 * The tab's Clean up button, and the ▾ beside it: a menu of Clean up now, the zone's spacing, and where the spacing for new zones
 * is set (named as it is now, read as the menu opens).
 */
function TidyChips({ zone, binding, clusters }: { zone: Zone; binding: ZoneBindingActions; clusters: ClusterView | undefined }) {
  const [newZones, setNewZones] = useState<ArrangeSpacing>();
  const readNewZones = (open: boolean) => {
    if (open) window.agentBoard.flowEdges.settings().then((settings) => setNewZones(settings.arrangeSpacing), () => {});
  };
  const blocked = tidyBlocked(zone);
  return (
    <span className="zone-tab-split">
      <ClustersTidyChip zone={zone} view={clusters} className="zone-tab-control" />
      <Chip
        className="zone-tab-control nodrag"
        icon={<Broom />}
        aria-label="Clean up zone"
        // Not `disabled`, which would hide the tooltip saying why.
        aria-disabled={blocked.disabled}
        title={blocked.hint ?? `Clean up: ${cleanUpHint(zone).toLowerCase()}`}
        onClick={() => blocked.disabled === undefined && binding.tidy(zone)}
      />
      <Menu
        onOpenChange={readNewZones}
        entries={tidyMenu(zone, newZones, binding)}
      >
        <Chip className="zone-tab-control nodrag" icon={<ChevronDown />} aria-label="Clean up and spacing" title="Clean up now, or pick this zone's spacing" />
      </Menu>
    </span>
  );
}

/** The tab's chips, the first to fold into ⋯ first when the zone is too narrow for them all. */
const FOLD_ORDER: readonly ZoneTabChip[] = ['fold', 'tidy', 'issue', 'tracker', 'bind', 'default-repo', 'shell', 'agent', 'cancel-clone'];

/** A chip on the tab now, and what ⋯ offers in its place once it folds: nothing when ⋯ has it already. */
interface TabChip {
  key: ZoneTabChip;
  chip: ReactNode;
  entry: ModelEntry | undefined;
}

export function zoneNode(zone: Zone): ZoneNodeType {
  return {
    id: zone.id,
    type: 'zone',
    position: { x: zone.x, y: zone.y },
    width: zone.width,
    height: zone.height,
    data: { zone },
    // Moved by its tab or its bare body: its tiles and items are nodes of their own, drawn over it, so a press
    // on one moves only that, and its tab's buttons are `nodrag`. A marquee inside it starts with Shift held, or in box
    // select, where its body lets presses through to the board.
    zIndex: 0,
  };
}

/**
 * A zone's resize controls, as React Flow's own resizer draws them (its four sides as lines, then its four corners as
 * handles), with the left and top edges each one moves.
 */
const ZONE_RESIZE_CONTROLS: readonly { position: ControlPosition; variant: ResizeControlVariant; moves: { left?: boolean; top?: boolean } }[] = [
  { position: 'top', variant: ResizeControlVariant.Line, moves: { top: true } },
  { position: 'right', variant: ResizeControlVariant.Line, moves: {} },
  { position: 'bottom', variant: ResizeControlVariant.Line, moves: {} },
  { position: 'left', variant: ResizeControlVariant.Line, moves: { left: true } },
  { position: 'top-left', variant: ResizeControlVariant.Handle, moves: { left: true, top: true } },
  { position: 'top-right', variant: ResizeControlVariant.Handle, moves: { top: true } },
  { position: 'bottom-left', variant: ResizeControlVariant.Handle, moves: { left: true } },
  { position: 'bottom-right', variant: ResizeControlVariant.Handle, moves: {} },
];

/** A zone under Classic: a tinted region with a labelled tab. */
function ClassicZone({
  data, data: { zone, shelves, clusters, lanesArea, stageBoard },
  selected,
  positionAbsoluteX,
  positionAbsoluteY,
  width,
  height,
}: NodeProps<ZoneNodeType>) {
  const onResizeEnd = useSavedOnRelease(zone.id);
  const resize = useContext(ZoneResizeContext);
  const drawn = { width: width ?? 0, height: height ?? 0 };
  const newAgent = useContext(NewAgentContext);
  const newShell = useContext(NewShellContext);
  const pickTracker = useContext(ZoneTrackerContext);
  const bind = useContext(BindZoneContext);
  const binding = useContext(ZoneBindingContext);
  const cancelClone = useContext(CancelCloneContext);
  const addIssue = useContext(AddIssueContext);
  const dropTarget = useContext(DropTargetContext) === zone.id;
  const toBoard = useContext(MoveToBoardContext);
  const unbound = zone.repoRoot === null;
  const { clone } = zone;
  // A group starts agents too: in its default repo, or one picked for each. Only a clone holds them back.
  const noAgents = clone === null ? undefined : whyNoAgents(zone);
  const whyNoAgentsId = useId();
  const renaming = useRenaming(zone.name, (name) => binding.rename(zone, name));
  const path =
    clone !== null
      ? `Cloning ${clone.repo} into ${clone.path}`
      : zone.repoRoot === null
      ? zone.userFolder
        ? `${zone.groupFolder}, outside git: its agents share it`
        : 'A group: bound to no repo'
      : zone.folder === ''
        ? zone.repoRoot
        : `${zone.repoRoot}/${zone.folder}`;
  const tracker = zone.tracker && { ...TRACKER_PROVIDERS[zone.tracker.provider], scope: zone.tracker.scope };
  const tabEntries = zoneTabEntries(zone, noAgents, { newAgent, newShell, pickTracker, bind, cancelClone, addIssue, pickDefaultRepo: binding.pickDefaultRepo, tidy: binding.tidy });
  // The chips on the tab now, in the order drawn, each with what ⋯ offers in its place once it folds. A chip is
  // drawn under the same rule `zoneTabEntries` gives it a row by: change one, change the other.
  const chips: TabChip[] = [
    ...(zone.defaultRepo === null
      ? []
      : [
          {
            key: 'default-repo' as const,
            chip: (
              <Chip
                className="zone-tab-control zone-default-repo nodrag"
                icon={<GitBranch />}
                aria-label="Default repo"
                title={`New agents here start in ${zone.defaultRepo}`}
                onClick={() => binding.pickDefaultRepo(zone)}
              >
                {folderLabel(zone.defaultRepo, undefined)}
              </Chip>
            ),
            entry: tabEntries['default-repo'],
          },
        ]),
    ...(clone === null
      ? []
      : [
          {
            key: 'cancel-clone' as const,
            chip: (
              <Chip className="zone-tab-control nodrag" icon={<X />} aria-label="Cancel clone" onClick={() => cancelClone(zone)}>
                Cancel
              </Chip>
            ),
            entry: tabEntries['cancel-clone'],
          },
        ]),
    {
      key: 'tracker',
      chip: (
        <Chip
          className="zone-tab-control nodrag"
          icon={<CircleDot />}
          aria-label="Zone tracker"
          title={tracker === null ? 'Pick where issues come from' : `Issues from ${tracker.name} ${tracker.scopeName} ${tracker.scope}`}
          onClick={() => pickTracker(zone)}
        >
          {zone.tracker === null ? 'issues' : zone.tracker.scope}
        </Chip>
      ),
      entry: tabEntries.tracker,
    },
    ...(zone.tracker === null
      ? []
      : [
          {
            key: 'issue' as const,
            chip: (
              <Chip
                className="zone-tab-control nodrag"
                icon={<ListPlus />}
                aria-label="Add issue"
                title={`Pick an issue from ${zone.tracker.scope}`}
                onClick={() => addIssue(zone)}
              >
                issue
              </Chip>
            ),
            entry: tabEntries.issue,
          },
        ]),
    ...(unbound && clone === null
      ? [
          {
            key: 'bind' as const,
            chip: (
              <Menu entries={bindEntries(zone, { bind, pickTracker })}>
                <Chip className="zone-tab-control nodrag" icon={<Link2 />} aria-label="Bind zone" title="Bind this zone to a repo, or to a new project">
                  Bind…
                </Chip>
              </Menu>
            ),
            entry: tabEntries.bind,
          },
        ]
      : []),
    {
      key: 'agent',
      chip: (
        <>
          <span className="zone-tab-split">
            <Chip
              className="zone-tab-control nodrag"
              icon={<Plus />}
              aria-label="New agent"
              // Not `disabled`, which would take it out of the tab order and hide the tooltip saying why.
              aria-disabled={noAgents !== undefined}
              aria-describedby={noAgents === undefined ? undefined : whyNoAgentsId}
              title={noAgents}
              onClick={() => noAgents === undefined && newAgent(zone)}
            >
              agent
            </Chip>
            {/* A blank huddle first, then the library's prefabs: this zone draws again when the library changes. */}
            <Menu entries={newAgentMenu(zone, noAgents, { ...binding, newAgent })}>
              <Chip className="zone-tab-control nodrag" icon={<ChevronDown />} aria-label="Blank huddle or prefab" title="A blank huddle, or a crew from a prefab" />
            </Menu>
          </span>
          {noAgents !== undefined && (
            // The tooltip is for the mouse; this says the same to the keyboard and screen readers.
            <span id={whyNoAgentsId} className="visually-hidden">
              {noAgents}
            </span>
          )}
        </>
      ),
      entry: tabEntries.agent,
    },
    {
      key: 'shell',
      chip: (
        <Chip className="zone-tab-control nodrag" icon={<Plus />} aria-label="New shell in zone" onClick={() => newShell(zone)}>
          shell
        </Chip>
      ),
      entry: tabEntries.shell,
    },
    {
      key: 'tidy',
      chip: <TidyChips zone={zone} binding={binding} clusters={clusters} />,
      entry: tabEntries.tidy,
    },
    // The first to give way: ⋯ folds the zone too, so a narrow zone keeps its + agent.
    ...(clone === null
      ? [
          {
            key: 'fold' as const,
            chip: <FoldButton className="zone-tab-control" noun="zone" onFold={() => binding.fold(zone)} />,
            entry: tabEntries.fold,
          },
        ]
      : []),
  ];
  const foldable = FOLD_ORDER.filter((key) => chips.some((chip) => chip.key === key));
  // What changes the tab's width without changing the zone's.
  const content = [zone.name, zone.tracker?.scope, zone.defaultRepo, clone?.phase, clone?.percent].join('\n');
  const { stripRef, tabRef, folded } = useZoneTabFold(foldable, content);
  // Each folded chip's action, at the head of ⋯, the most needed first.
  const foldedEntries = FOLD_ORDER.toReversed().flatMap((key) => {
    const entry = folded.has(key) ? chips.find((chip) => chip.key === key)?.entry : undefined;
    return entry === undefined ? [] : [entry];
  });
  // Its New crew lists the library as it is now, and this zone is drawn only when something of its own changes.
  usePrefabs();
  // And its New simulator lists Xcode's devices as they are now.
  const simulators = useSimulators();
  const menu = zoneMenu({
    zone,
    simulators,
    folded: foldedEntries,
    themeFill: themeFillOpacity(),
    rename: renaming.startSoon,
    stageBoard,
    ...(toBoard === undefined ? {} : { moveToBoard: toBoard.row({ zones: [zone.id], name: zone.name }) }),
    actions: binding,
  });
  useMenuBarSection('project', selected === true, menu);
  return (
    <div
      className="zone"
      data-testid="zone"
      data-kind={zone.kind}
      data-cloning={clone !== null || undefined}
      data-drop-target={dropTarget || undefined}
      data-x={positionAbsoluteX}
      data-y={positionAbsoluteY}
      data-width={width}
      data-height={height}
      data-fill={zone.fillOpacity ?? undefined}
      style={{ '--zone-color': zone.color, '--zone-fill-pct': zone.fillOpacity ?? undefined } as CSSProperties}
    >
      {shelves !== undefined && <ShelvesView zoneId={zone.id} view={shelves} />}
      {clusters !== undefined && <ClustersView zoneId={zone.id} view={clusters} />}
      {selected && lanesArea !== undefined && <LanesArea zoneId={zone.id} lanes={lanesArea} zone={{ width: width ?? zone.width, height: height ?? zone.height }} />}
      {selected &&
        ZONE_RESIZE_CONTROLS.map(({ position, variant, moves }) => {
          const least = zoneResizeMin(data, drawn, moves);
          return (
            <NodeResizeControl
              // Grown round an expanded tile, it resizes from the size it is drawn at, and saves the size it is let go at. On
              // shelves or in clusters, what it holds reflows as it goes, and it goes no smaller than that fits. Holding an
              // expanded tile, it goes no smaller than that holds, and saves no smaller than it is drawn: the tiles pushed
              // aside of it may grow it past the pointer. Each control has its own least size: a left or top edge goes in
              // till the expanded tiles stop it.
              key={position}
              position={position}
              variant={variant}
              color={zone.color}
              minWidth={least.width}
              minHeight={least.height}
              onResizeStart={() => resize.start(zone.id)}
              // Shrinking past its tiles packs them inward as it goes, and stops once they fit no tighter.
              shouldResize={(_event, next) => resize.resize(zone.id, next)}
              onResizeEnd={onResizeEnd}
            />
          );
        })}
      <div className="zone-tab-strip" ref={stripRef}>
        <div className="zone-tab" data-testid="zone-tab" title={path} ref={tabRef}>
          {unbound && clone === null && <span className="zone-tab-dot" aria-hidden="true" />}
          <span className="zone-tab-kind">{clone !== null ? 'clone' : unbound ? 'group' : zone.kind}</span>
          <EditableName className="zone-tab-name" value={zone.name} renaming={renaming} label="Zone name" />
          <ZoneTodoBadge zoneId={zone.id} />
          {clone !== null && (
            <span className="zone-clone" data-testid="zone-clone" role="status" aria-label={`Cloning ${clone.repo}`}>
              <span className="zone-clone-bar" aria-hidden="true">
                <span className="zone-clone-fill" style={{ width: `${clone.percent ?? 0}%` }} />
              </span>
              <span className="zone-clone-text">
                {clone.percent === null ? 'Cloning…' : `${clone.phase ?? 'Cloning'} · ${clone.percent}%`}
              </span>
            </span>
          )}
          {chips
            .filter(({ key }) => !folded.has(key))
            .map(({ key, chip }) => (
              <span key={key} className="zone-tab-slot" data-fold={key}>
                {chip}
              </span>
            ))}
          {clone !== null && foldedEntries.length > 0 && (
            <Menu entries={menu} head={zone.name}>
              <Chip className="zone-tab-control nodrag" icon={<Ellipsis />} aria-label="Zone options" title="What doesn't fit on the tab" />
            </Menu>
          )}
          {clone === null && (
            <Menu entries={menu} head={zone.name}>
              <Chip className="zone-tab-control nodrag" icon={<Ellipsis />} aria-label="Zone options" title="Clean up, spacing, rename, colour, default repo, unbind, trusting its folder, board MCP, orchestrating, gate command, role templates, move to board, delete" />
            </Menu>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * A zone, drawn as the design has it: under Classic a tinted region with a labelled tab, under the Simplified design a
 * project's neutral well (`ProjectWell`). Resizable from its edges once selected.
 */
export const ZoneNode = memo(function ZoneNode(props: NodeProps<ZoneNodeType>) {
  const simplified = useSimplified();
  // Folded, it is one chip in either design.
  if (props.data.zone.folded) return <FoldedZone {...props} />;
  return simplified ? <ProjectWell {...props} /> : <ClassicZone {...props} />;
});
