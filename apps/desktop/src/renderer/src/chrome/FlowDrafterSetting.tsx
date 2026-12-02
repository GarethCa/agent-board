import { useEffect, useState } from 'react';
import { FLOW_DRAFTER_MODELS, type FlowDrafterModel } from '@agent-board/daemon/protocol';
import { Field, Select } from '../ui';

type OnError = (action: string) => (error: unknown) => void;

const MODEL_LABELS: Record<FlowDrafterModel, string> = { sonnet: 'Sonnet', opus: 'Opus', haiku: 'Haiku' };

/** The model a new flow drafter runs on, when Describe a flow… starts one rather than asking an agent on the board. */
export function FlowDrafterSetting({ onError }: { onError: OnError }) {
  const [model, setModel] = useState<FlowDrafterModel>();

  useEffect(() => {
    window.agentBoard.flowEdges.settings().then((settings) => setModel(settings.flowDrafterModel), onError('read the flow drafter setting'));
    return window.agentBoard.flowEdges.onSettingsChanged((event) => setModel(event.settings.flowDrafterModel));
  }, [onError]);

  const save = (flowDrafterModel: FlowDrafterModel) =>
    window.agentBoard.flowEdges.setSettings({ flowDrafterModel }).then((settings) => setModel(settings.flowDrafterModel), onError('change the flow drafter setting'));

  return (
    <Field
      label="New flow drafters run on"
      hint="Describe a flow… starts a new Claude agent to draft it, unless you pick an agent on the board. Its draft runs nothing until you keep it, and the drafter closes once you keep or discard it."
    >
      <Select size="sm" aria-label="New flow drafters run on" value={model ?? 'sonnet'} disabled={model === undefined} onChange={(event) => void save(event.target.value as FlowDrafterModel)}>
        {FLOW_DRAFTER_MODELS.map((each) => (
          <option key={each} value={each}>
            {MODEL_LABELS[each]}
          </option>
        ))}
      </Select>
    </Field>
  );
}
