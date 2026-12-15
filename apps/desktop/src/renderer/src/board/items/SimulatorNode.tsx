import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useStore, type NodeProps } from '@xyflow/react';
import { Expand, FolderOpen, Power, Smartphone, Trash2 } from 'lucide-react';
import { SIMULATOR_PILL_SIZE, SIMULATOR_TILE_MIN_SIZE, SIMULATOR_TILE_SIZE, type SimulatorDevice } from '@agent-board/daemon/protocol';
import { useToast, type MenuEntry } from '../../ui';
import { TileButton, TileMenu } from '../tile-parts';
import { CardResizer, FoldedPicture } from './CardSizing';
import { foldTo } from './card-size';
import { ItemActionsContext, isItemNode, useOnlySelected, type ItemNodeType } from './items';
import { ListCardToolbar, useFullKey, why } from './ListCardNodeParts';
import { FullScreen } from './FullScreen';
import { SimulatorCardView, SimulatorPillView, SimulatorWell, type SimulatorCardActions } from './SimulatorCard';
import { simulatorData, simulatorFace, simulatorItemData, simulatorsElsewhere, simulatorTile, wantsScreen, type SimulatorTileState } from './simulator-tile';
import { useOnScreen, useSimulators } from './use-simulators';
import { usePhone } from './use-phone';

/**
 * Holds the device's screen while `wanted` (see `wantsScreen`), letting it go otherwise: the daemon streams a screen only
 * while some tile holds it. `tries` asks again, after a screen that couldn't be shown. Each ask and release waits for the
 * one before: the daemon lists the device before it holds, so a release sent meanwhile would find nothing to let go,
 * and the hold that came after would keep the screen streaming with no tile showing it.
 */
function useScreenWant(udid: string, holder: string, wanted: boolean, tries: number): void {
  const calls = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    if (!wanted || udid === '') return;
    const { simulators } = window.agentBoard;
    const next = (call: () => Promise<unknown>) => {
      calls.current = calls.current.then(call).catch(() => {});
    };
    next(() => simulators.stream(udid, holder));
    return () => next(() => simulators.release(udid, holder));
  }, [udid, holder, wanted, tries]);
}

/** The devices the board's other simulator tiles show, kept as one string so the board's other changes don't redraw it. */
function useTaken(id: string): readonly string[] {
  const taken = useStore((store) => simulatorsElsewhere(store.nodes.filter(isItemNode).map((node) => node.data.item), id).join('\n'));
  return useMemo(() => (taken === '' ? [] : taken.split('\n')), [taken]);
}

const booted = (state: SimulatorTileState) => state.kind === 'starting' || state.kind === 'live' || state.kind === 'broken';

const nodeElement = (nodeId: string) => document.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(nodeId)}"]`);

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
  const toast = useToast();
  const { item } = data;
  const { udid, deviceName } = simulatorItemData(item.data);
  const folded = item.data.folded === true;
  const simulators = useSimulators();
  const taken = useTaken(item.id);
  const state = simulatorTile({ simulators, udid, taken });
  const devices = simulators?.devices ?? [];

  const element = useRef<HTMLDivElement>(null);
  const onScreen = useOnScreen(element);
  const [full, setFull] = useState(false);
  const [tries, setTries] = useState(0);
  const wanted = wantsScreen(state, { onScreen, folded, full });
  useScreenWant(udid, item.id, wanted, tries);

  const openFull = useCallback(() => setFull(true), []);
  useFullKey(selected, full, openFull);

  const failed = useCallback(
    (doing: string) => (error: unknown) => toast.show({ tone: 'error', id: `simulator-${item.id}`, message: `Could not ${doing}: ${why(error)}` }),
    [item.id, toast],
  );
  // A device is shown once on a board: one another tile shows can't be picked here (its entries are disabled).
  const show = useCallback(
    (device: Pick<SimulatorDevice, 'udid' | 'name'>) => {
      if (!taken.includes(device.udid)) update({ id: item.id, data: { ...simulatorData(device) } });
    },
    [item.id, taken, update],
  );
  const fold = useCallback(
    (next: boolean) => {
      const { size, kept } = foldTo(item, next, { folded: SIMULATOR_PILL_SIZE, open: SIMULATOR_TILE_SIZE });
      update({ id: item.id, data: { folded: next, ...kept }, ...size });
    },
    [item, update],
  );

  const actions = useMemo<SimulatorCardActions>(
    () => ({
      pick: (picked) => {
        const device = devices.find((each) => each.udid === picked);
        if (device !== undefined) show(device);
      },
      boot: (picked) => {
        const device = devices.find((each) => each.udid === picked);
        if (device === undefined || taken.includes(device.udid)) return;
        if (device.udid !== udid) show(device);
        window.agentBoard.simulators.boot(device.udid).catch(failed(`boot ${device.name}`));
      },
      // Lets the screen go and asks again. The stream host starts afresh only once no tile holds any device's screen, so
      // while another device's tile streams, a screen that couldn't start stays so.
      retry: () => setTries((count) => count + 1),
    }),
    [devices, failed, show, taken, udid],
  );

  const saved = useCallback(
    (path: string) =>
      toast.show({
        tone: 'success',
        id: `simulator-shot-${item.id}`,
        message: `Saved to ${path}`,
        action: { label: 'Show in Finder', icon: <FolderOpen />, onClick: () => void window.agentBoard.sessions.revealFile(path).catch(failed('show the screenshot')) },
      }),
    [failed, item.id, toast],
  );
  const board = useCallback(() => nodeElement(nodeId), [nodeId]);
  const phone = usePhone({
    udid,
    rotation: full ? 0 : (item.rotation ?? 0),
    deviceHub: state.kind === 'live' && state.device.deviceHub === true,
    board,
    failed,
    saved,
  });

  const face = simulatorFace(state, deviceName);
  const { name } = face;
  const entries = useMemo<MenuEntry[]>(
    () => [
      {
        label: 'Shut down',
        icon: <Power />,
        disabled: !booted(state),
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
      'separator',
      { label: 'Remove', icon: <Trash2 />, danger: true, onSelect: () => remove(item.id) },
    ],
    [devices, failed, item.id, name, remove, show, state, taken, udid],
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
          <SimulatorCardView state={state} deviceName={deviceName} actions={actions} corner={corner} screen={wanted && !full} phone={phone} />
        </>
      )}
      {full && (
        <FullScreen className="simulator-full" testId="simulator-full" title={name} face={<Smartphone />} sub={face.foot} onClose={() => setFull(false)} object={() => nodeElement(nodeId)}>
          <SimulatorWell state={state} actions={actions} screen={wanted} phone={phone} />
        </FullScreen>
      )}
    </div>
  );
});
