import { useEffect, useState } from 'react';
import { surfaceKey, windowPanes, type SimulatorSurface, type WindowLayout } from '@agent-board/daemon/window-layout';
import type { SimulatorsState } from '@agent-board/daemon/protocol';
import type { PaneRow } from '../../session/SessionBody';
import { simulatorStripTab } from '../../session/SimulatorTab';
import { isDeviceOn, simulatorLabel } from '../../session/tabs';
import type { StripTab } from '../../session/TabStrip';
import { useSimulatorsAway } from '../items/simulators-on-board';
import { useSimulators } from '../items/use-simulators';
import { SIMULATOR_KEY } from '../popup-tab-row';

const simulatorsIn = (layout: WindowLayout | null): SimulatorSurface[] =>
  layout === null ? [] : windowPanes(layout).flatMap((pane) => pane.tabs.filter((tab) => tab.kind === 'simulator'));

/** The simulators in the agent's window, as the daemon keeps it: they stay in the row while another agent's body shows. */
function useKeptSimulators(sessionId: string): readonly SimulatorSurface[] {
  const [kept, setKept] = useState<readonly SimulatorSurface[]>([]);
  useEffect(() => {
    let heard = false;
    const stop = window.agentBoard.shells.onWindowLayout(({ owner, layout }) => {
      if (owner.kind !== 'agent' || owner.id !== sessionId) return;
      heard = true;
      setKept(simulatorsIn(layout));
    });
    window.agentBoard.shells.windowLayout({ kind: 'agent', id: sessionId }).then(
      (layout) => !heard && setKept(simulatorsIn(layout)),
      () => {},
    );
    return () => {
      heard = true;
      stop();
      setKept([]);
    };
  }, [sessionId]);
  return kept;
}

/**
 * A pop-up's simulator tabs and its shells', apart. While its own agent's body shows (`ownShown`) that body's tabs say
 * which simulators it has; while another's does, its window as kept (`kept`) does. One on the board (`onBoard`)
 * stays, dimmed, whether its device is on or off.
 */
export function simulatorTabs(bodyTabs: readonly StripTab[], ownShown: boolean, kept: readonly SimulatorSurface[], simulators: SimulatorsState | null, onBoard: readonly string[] = []): { simulators: StripTab[]; shells: StripTab[] } {
  const isSimulator = (tab: StripTab) => tab.id.startsWith(SIMULATOR_KEY);
  const drawn = bodyTabs.filter(isSimulator);
  const others = ownShown
    ? []
    : kept.flatMap((surface) => {
        const id = surfaceKey(surface);
        const device = simulators?.devices.find((each) => each.udid === surface.udid);
        const away = onBoard.includes(surface.udid);
        return (isDeviceOn(device) || away) && !drawn.some((tab) => tab.id === id) ? [simulatorStripTab(id, simulatorLabel(device, kept, simulators), device, away)] : [];
      });
  return { simulators: [...others, ...drawn], shells: bodyTabs.filter((tab) => !isSimulator(tab)) };
}

/** `simulatorTabs` for the pop-up of the agent `ownId`. */
export function useSimulatorTabs(ownId: string, shownId: string, paneRow: PaneRow | undefined): { simulators: StripTab[]; shells: StripTab[] } {
  const onBoard = useSimulatorsAway(ownId).map((each) => each.udid);
  return simulatorTabs(paneRow?.tabs ?? [], ownId === shownId, useKeptSimulators(ownId), useSimulators(), onBoard);
}
