import { Hint, Switch } from '../ui';
import { useDaemonSettings } from '../followed-setting';

type OnError = (action: string) => (error: unknown) => void;

/** Whether the clocks, queues and to-do lists along the top of zones are folded, so the row stays short. Off by default. */
export function FoldRowCardsSetting({ onError }: { onError: OnError }) {
  const on = useDaemonSettings(onError, 'read the top row setting')?.foldRowCards;

  return (
    <>
      <Switch
        label="Fold cards along the top of zones"
        checked={on ?? false}
        disabled={on === undefined}
        data-testid="fold-row-cards"
        onChange={(event) => void window.agentBoard.flowEdges.setSettings({ foldRowCards: event.target.checked }).catch(onError('change the top row setting'))}
      />
      <Hint>Folds the clocks, queues and to-do lists there now, and those agents add later; one you open stays open until you fold it.</Hint>
    </>
  );
}
