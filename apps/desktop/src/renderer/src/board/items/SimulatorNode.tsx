import { memo, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { useStore, type NodeProps } from '@xyflow/react';
import { Expand, PanelTopOpen, Power, Smartphone, Trash2 } from 'lucide-react';
import { SIMULATOR_PILL_SIZE, SIMULATOR_TILE_MIN_SIZE, SIMULATOR_TILE_SIZE, type SimulatorDevice } from '@agent-board/daemon/protocol';
import type { MenuEntry } from '../../ui';
import { TileButton, TileMenu } from '../tile-parts';
import { CardResizer, FoldedPicture } from './CardSizing';
import { foldTo } from './card-size';
import { ItemActionsContext, isItemNode, useOnlySelected, type ItemNodeType } from './items';
import { ListCardToolbar, useFullKey } from './ListCardNodeParts';
import { FullScreen } from './FullScreen';
import { SimulatorCardView, SimulatorPillView, SimulatorWell } from './SimulatorCard';
import { useSimulatorScreen } from './SimulatorScreen';
import { footText, fromFace, hasDeviceOn, simulatorData, simulatorFace, simulatorItemData, simulatorsElsewhere } from './simulator-tile';
import { useOnScreen, useSimulators } from './use-simulators';

/** The devices the board's other simulator tiles show, kept as one string so the board's other changes don't redraw it. */
function useTaken(id: string): readonly string[] {
  const taken = useStore((store) => simulatorsElsewhere(store.nodes.filter(isItemNode).map((node) => node.data.item), id).join('\n'));
  return useMemo(() => (taken === '' ? [] : taken.split('\n')), [taken]);
}

const nodeElement = (nodeId: string) => document.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(nodeId)}"]`);

/** The menu's way back into the huddle's pop-up: not while the device is off (`on` false), when no window keeps its tab. */
export const bringBackEntry = (huddle: string, on: boolean, onSelect: () => void) => ({
  label: 'Bring back',
  detail: on ? `Into ${huddle}'s pop-up` : 'Boot it first',
  icon: <PanelTopOpen />,
  disabled: !on,
  onSelect,
});

/**
 * An Xcode simulator on the board: its live screen in a tile, scaled to fit. Its screen streams only while the tile can
 * be seen: open, on the screen, in a shown window and on the board in view (another board unmounts it). With its device
 * shut down it offers a picker and Boot; while it boots, its steps. Its hover corner has Expand (full screen) and ⋯ (Shut
 * down, Pick another device, Remove), and it folds to a pill from its toolbar. Clicking its live screen gives it the
 * keyboard: then it takes taps, swipes and typing (see `usePhone`), and Esc gives the keyboard back to the board.
 */
export const SimulatorNode = memo(function SimulatorNode({ id: nodeId, data, selected: picked, dragging, width, height }: NodeProps<ItemNodeType>) {
  const selected = useOnlySelected(picked);
  const { update, remove } = useContext(ItemActionsContext);
  const { item } = data;
  const { udid, deviceName, lastDriver, huddle } = simulatorItemData(item.data);
  const driver = lastDriver?.name;
  const folded = item.data.folded === true;
  const devices = useSimulators()?.devices ?? [];
  const taken = useTaken(item.id);

  const element = useRef<HTMLDivElement>(null);
  const onScreen = useOnScreen(element);
  const [full, setFull] = useState(false);

  const openFull = useCallback(() => setFull(true), []);
  useFullKey(selected, full, openFull);

  // A device is shown once on a board: one another tile shows can't be picked here (its entries are disabled). Who drove
  // the last device last says nothing of this one, nor does the huddle whose tab the last was, and a tile the user picked for stays on their pick.
  const show = useCallback(
    (device: Pick<SimulatorDevice, 'udid' | 'name'>) => {
      if (!taken.includes(device.udid)) update({ id: item.id, data: { ...simulatorData(device), ...(device.udid !== udid && { lastDriver: null, byItself: null, huddle: null }) } });
    },
    [item.id, taken, udid, update],
  );
  const fold = useCallback(
    (next: boolean) => {
      const { size, kept } = foldTo(item, next, { folded: SIMULATOR_PILL_SIZE, open: SIMULATOR_TILE_SIZE });
      update({ id: item.id, data: { folded: next, ...kept }, ...size });
    },
    [item, update],
  );

  const home = useCallback(() => nodeElement(nodeId), [nodeId]);
  const { failed, ...view } = useSimulatorScreen({ udid, holder: item.id, seen: { onScreen, folded, full }, rotation: full ? 0 : (item.rotation ?? 0), taken, show, home });
  const { state } = view;

  const face = fromFace(simulatorFace(state, deviceName, driver), huddle?.name);
  const { name } = face;
  const entries = useMemo<MenuEntry[]>(
    () => [
      {
        label: 'Shut down',
        icon: <Power />,
        disabled: !hasDeviceOn(state),
        onSelect: () => void window.agentBoard.simulators.shutdown(udid).catch(failed(`shut down ${name}`)),
      },
      {
        label: 'Pick another device',
        icon: <Smartphone />,
        disabled: !devices.some((device) => device.udid !== udid && !taken.includes(device.udid)),
        entries: devices.map((device) => {
          const elsewhere = taken.includes(device.udid);
          return { label: device.name, detail: elsewhere ? `${device.runtime} · On another tile` : device.runtime, checked: device.udid === udid, disabled: elsewhere, onSelect: () => show(device) };
        }),
      },
      ...(huddle == null
        ? []
        : [bringBackEntry(huddle.name, hasDeviceOn(state), () => void window.agentBoard.simulators.bringBack(udid, huddle.sessionId).catch(failed(`bring back ${name}`)))]),
      'separator',
      { label: 'Remove', icon: <Trash2 />, danger: true, onSelect: () => remove(item.id) },
    ],
    [devices, failed, huddle, item.id, name, remove, show, state, taken, udid],
  );

  const corner = (
    <span className="simulator-corner nodrag" data-testid="simulator-corner">
      <TileButton className="simulator-expand" icon={<Expand />} aria-label="Expand" title="Open it full screen" onClick={openFull} />
      <TileMenu entries={entries} />
    </span>
  );
  const toolbar = <ListCardToolbar visible={selected && !dragging} folded={folded} onFold={fold} noun="simulator" onDelete={() => remove(item.id)} />;

  return (
    <div ref={element} className="simulator-node" data-folded={folded || undefined} onDoubleClick={folded ? undefined : openFull}>
      <CardResizer visible={selected} least={SIMULATOR_TILE_MIN_SIZE} picture={folded ? SIMULATOR_PILL_SIZE : undefined} onResized={(frame) => update({ id: item.id, ...frame })} />
      {folded ? (
        <FoldedPicture picture={SIMULATOR_PILL_SIZE} width={width} height={height} item={item}>
          <SimulatorPillView state={state} deviceName={deviceName} onFull={openFull} onUnfold={() => fold(false)}>
            {toolbar}
          </SimulatorPillView>
        </FoldedPicture>
      ) : (
        <>
          {toolbar}
          {/* Full screen draws the screen in its place: one stream pulled, not two. */}
          <SimulatorCardView deviceName={deviceName} driver={driver} from={huddle?.name} {...view} corner={corner} screen={view.screen && !full} />
        </>
      )}
      {full && (
        <FullScreen className="simulator-full" testId="simulator-full" title={name} face={<Smartphone />} sub={footText(face)} onClose={() => setFull(false)} object={() => nodeElement(nodeId)}>
          <SimulatorWell {...view} />
        </FullScreen>
      )}
    </div>
  );
});
