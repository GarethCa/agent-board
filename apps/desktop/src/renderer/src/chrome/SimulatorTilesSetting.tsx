import { Hint, Switch } from '../ui';
import { useDaemonSettings } from '../followed-setting';

type OnError = (action: string) => (error: unknown) => void;

/** Whether a simulator an agent boots, installs on or launches on is shown beside its tile by itself. On by default. */
export function SimulatorTilesSetting({ onError }: { onError: OnError }) {
  const on = useDaemonSettings(onError, 'read the simulator tiles setting')?.placeSimulatorTiles;

  return (
    <>
      <Switch
        label="Show simulators agents start"
        checked={on ?? true}
        disabled={on === undefined}
        data-testid="place-simulator-tiles"
        onChange={(event) =>
          void window.agentBoard.flowEdges.setSettings({ placeSimulatorTiles: event.target.checked }).catch(onError('change the simulator tiles setting'))
        }
      />
      <Hint>
        On, a simulator an agent boots, installs an app on or launches one on gets a tile beside that agent, which says who drove it last. Off, you add
        simulators to the board yourself.
      </Hint>
    </>
  );
}
