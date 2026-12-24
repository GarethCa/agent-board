import { Hint, Switch } from '../ui';
import { useDaemonSettings } from '../followed-setting';

type OnError = (action: string) => (error: unknown) => void;

/** Whether a push to a pull request whose last review asked for changes starts its next review round. On by default. */
export function ReviewRoundsSetting({ onError }: { onError: OnError }) {
  const on = useDaemonSettings(onError, 'read the review rounds setting')?.nextReviewRounds;

  return (
    <>
      <Switch
        label="Start the next review round on a push"
        checked={on ?? false}
        disabled={on === undefined}
        data-testid="next-review-rounds"
        onChange={(event) =>
          void window.agentBoard.flowEdges
            .setSettings({ nextReviewRounds: event.target.checked })
            .catch(onError('change the review rounds setting'))
        }
      />
      <Hint>
        When an agent pushes to a pull request whose last review asked for changes, its reviewer is woken with that review, or a new one starts in its
        huddle. A huddle&apos;s Watches can turn its own off. Every review is kept either way.
      </Hint>
    </>
  );
}
