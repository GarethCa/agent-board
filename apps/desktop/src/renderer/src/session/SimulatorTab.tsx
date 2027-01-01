import { useContext, useId, useRef } from 'react';
import { Columns2, LayoutDashboard, PanelTopOpen, Smartphone } from 'lucide-react';
import type { SimulatorDevice } from '@agent-board/daemon/protocol';
import { footText, simulatorFace } from '../board/items/simulator-tile';
import { focusedFoot, SimulatorScreen, SimulatorStatus, useSimulatorScreen, type SimulatorScreenView } from '../board/items/SimulatorScreen';
import { useSimulatorsAway } from '../board/items/simulators-on-board';
import { useOnScreen, useSimulators } from '../board/items/use-simulators';
import { MoreMenu } from '../board/MoreMenu';
import { TileActionsContext } from '../board/tile';
import { errorMessage } from '../../../shared/errors';
import { Button, useToast } from '../ui';
import { useTabDrag } from './shell-moves';
import type { StripTab } from './TabStrip';
import { isDeviceOn } from './tabs';

/** A simulator's tab in a strip or a pop-up's row: its device's name, with a dot while that is on; dimmed while it is on the board (`away`). */
export function simulatorStripTab(id: string, label: string, device: SimulatorDevice | undefined, away = false): StripTab {
  return {
    id,
    label,
    icon: <Smartphone />,
    live: device?.state === 'booted' && !away,
    away,
    title: away ? `${label} is on the board` : device === undefined ? label : `${device.name} · ${device.runtime}`,
    closable: true,
    closeHint: 'Close the tab; the simulator stays on',
  };
}

interface SimulatorPaneProps {
  /** The device's name, for before it is listed. */
  label: string;
  /** The name of the agent that drove it last, if one has. */
  driver: string | undefined;
  /** Whether it is in a pane beside the chat, not a tab over it. */
  split: boolean;
  /** Whether its pane is the one with the keyboard. */
  focused: boolean;
  onSplit(): void;
  onUnsplit(): void;
  /** Puts it on the board beside its huddle, as dragging its tab there does; undefined where it has no huddle to come back to. */
  onPutOnBoard?: (() => void) | undefined;
}

/** A simulator's tab as it is drawn: what it is doing, its iOS version and who drove it last (while it takes taps, where those go), Split or Unsplit, and the phone with its controls beside it. */
export function SimulatorPane({ label, driver, split, focused, onSplit, onUnsplit, onPutOnBoard, view }: SimulatorPaneProps & { view: SimulatorScreenView }) {
  const face = simulatorFace(view.state, label, driver);
  // Its version tells two phones of one name apart. Starting, its first step says it.
  const runtime = 'device' in view.state && view.state.kind !== 'starting' ? view.state.device.runtime : '';
  const about = footText({ foot: runtime, driver: face.driver });
  const using = view.phone?.focused === true && view.state.kind === 'live';
  return (
    <div className="simulator-tab" data-page-theme="match" data-split={split || undefined} data-focused={(split && focused) || undefined} data-using={using || undefined}>
      <div className="simulator-tab-head">
        <SimulatorStatus kind={view.state.kind} status={face.status} />
        <span className="simulator-tab-note" title={about || undefined}>
          {using && view.phone !== undefined ? focusedFoot(view.phone) : about}
        </span>
        <Button size="sm" icon={<Columns2 />} title={split ? 'Put the phone back in a tab of its own' : 'Show the phone beside the chat'} onClick={split ? onUnsplit : onSplit}>
          {split ? 'Unsplit' : 'Split'}
        </Button>
        {onPutOnBoard !== undefined && (
          <MoreMenu size="sm" variant="ghost" aria-label={`More for ${label}`} title="More" entries={[{ label: 'Put on the board', icon: <LayoutDashboard />, onSelect: onPutOnBoard }]} />
        )}
      </div>
      <SimulatorScreen state={view.state} actions={view.actions} screen={view.screen} phone={view.phone} beside />
    </div>
  );
}

/** The pane of a simulator that is on the board, in place of its screen, which only one place shows at a time. */
export function SimulatorAwayPane({ name, off = false, onShow, onBringBack }: { name: string; /** Its device is off, and a window keeps no tab of one that is. */ off?: boolean; onShow(): void; onBringBack(): void }) {
  return (
    <div className="simulator-tab simulator-tab-away" data-page-theme="match" data-testid="simulator-away">
      <Smartphone aria-hidden />
      <b>{name} is on the board</b>
      <span>{off ? 'It is off: boot it there to bring it back.' : 'Agents in the huddle still drive it.'}</span>
      <div className="simulator-tab-away-actions">
        <Button size="sm" onClick={onShow}>
          Show it
        </Button>
        <Button size="sm" icon={<PanelTopOpen />} disabled={off} onClick={onBringBack}>
          Bring back
        </Button>
      </div>
    </div>
  );
}

/** The pane while its tab is dragged. */
function SimulatorWaitingPane() {
  return (
    <div className="simulator-tab simulator-tab-waiting" data-page-theme="match" data-testid="simulator-waiting">
      The tab waits here while you drag
    </div>
  );
}

type SimulatorTabProps = Omit<SimulatorPaneProps, 'onPutOnBoard'> & {
  udid: string;
  visible: boolean;
  /** The agent whose window it is a tab of, by its session id. */
  owner: string | undefined;
};

/** Device `udid` as a tab of its huddle's window, or, while a huddle has it on the board, where it went. */
export function SimulatorTab(props: SimulatorTabProps) {
  const { owner, ...tab } = props;
  const { udid, label } = tab;
  const { showItem } = useContext(TileActionsContext);
  const toast = useToast();
  const away = useSimulatorsAway(owner).find((each) => each.udid === udid);
  const simulators = useSimulators();
  const off = simulators !== null && !isDeviceOn(simulators.devices.find((each) => each.udid === udid));
  const failed = (doing: string) => (error: unknown) => toast.show({ tone: 'error', id: `simulator-move-${udid}`, message: `Could not ${doing} ${label}: ${errorMessage(error)}` });
  if (owner !== undefined && away !== undefined) {
    return <SimulatorAwayPane name={away.deviceName} off={off} onShow={() => showItem(away.itemId)} onBringBack={() => void window.agentBoard.simulators.bringBack(udid, owner).catch(failed('bring back'))} />;
  }
  return <LiveSimulatorTab {...tab} onPutOnBoard={owner === undefined ? undefined : () => void window.agentBoard.simulators.putOnBoard(udid, owner).catch(failed('put on the board'))} />;
}

/** The simulator's screen in its tab, streamed while the tab can be seen. */
function LiveSimulatorTab({ udid, visible, ...pane }: Omit<SimulatorTabProps, 'owner'> & Pick<SimulatorPaneProps, 'onPutOnBoard'>) {
  const root = useRef<HTMLDivElement>(null);
  const holder = `tab-${useId()}`;
  const onScreen = useOnScreen(root);
  const drag = useTabDrag();
  const dragged = drag?.kind === 'surface' && drag.surface.kind === 'simulator' && drag.surface.udid === udid;
  const view = useSimulatorScreen({ udid, holder, seen: { onScreen: onScreen && visible, folded: false, full: false }, home: () => root.current });
  return (
    <div ref={root} className="simulator-tab-root" data-simulator={udid} tabIndex={-1}>
      {dragged ? <SimulatorWaitingPane /> : <SimulatorPane {...pane} view={view} />}
    </div>
  );
}
