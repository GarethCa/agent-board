import { useEffect, useState } from 'react';
import { DEFAULT_NEW_AGENTS_ON, NEW_AGENTS_ON, type NewAgentsOn } from '@agent-board/daemon/protocol';
import { Field, Select } from '../ui';

type OnError = (action: string) => (error: unknown) => void;

const LABELS: Record<NewAgentsOn, string> = { huddle: 'Inside the huddle', board: 'On the board' };

/** Where the agents a new huddle starts go, until its ⋯ menu's New agents go on says otherwise. */
export function NewAgentsOnSetting({ onError }: { onError: OnError }) {
  const [on, setOn] = useState<NewAgentsOn>();

  useEffect(() => {
    window.agentBoard.flowEdges.settings().then((settings) => setOn(settings.newAgentsOn), onError('read where new huddles put their agents'));
    return window.agentBoard.flowEdges.onSettingsChanged((event) => setOn(event.settings.newAgentsOn));
  }, [onError]);

  const save = (newAgentsOn: NewAgentsOn) =>
    window.agentBoard.flowEdges.setSettings({ newAgentsOn }).then((settings) => setOn(settings.newAgentsOn), onError('change where new huddles put their agents'));

  return (
    <Field
      label="Agents a huddle starts go"
      hint="Inside the huddle, each goes on its own board as a helper. On the board, each is a huddle of its own on the main board, as an orchestrator's are. This applies to huddles started from now on: change one huddle with New agents go on in its ⋯ menu."
    >
      <Select size="sm" aria-label="Agents a huddle starts go" value={on ?? DEFAULT_NEW_AGENTS_ON} disabled={on === undefined} onChange={(event) => void save(event.target.value as NewAgentsOn)}>
        {NEW_AGENTS_ON.map((each) => (
          <option key={each} value={each}>
            {LABELS[each]}
          </option>
        ))}
      </Select>
    </Field>
  );
}
