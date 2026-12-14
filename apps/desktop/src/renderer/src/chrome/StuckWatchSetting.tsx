import { useEffect, useState } from 'react';
import { STUCK_MINUTES_RANGE, type StuckKind, type StuckWatchSettings } from '@agent-board/daemon/protocol';
import { Field, Hint, Input, Switch } from '../ui';
import { minutesFrom, STUCK_ROWS, withStuckKind, type StuckRow } from './stuck-watch-setting';

type OnError = (action: string) => (error: unknown) => void;

/**
 * The kinds of stall the board flags, each switched on or off, and how many minutes each waits. A flag goes to the
 * agent's lead, or to Needs you when it has none; the board never acts on the agent itself.
 */
export function StuckWatchSetting({ onError }: { onError: OnError }) {
  const [saved, setSaved] = useState<StuckWatchSettings>();

  useEffect(() => {
    window.agentBoard.flowEdges.settings().then((settings) => setSaved(settings.stuckWatch), onError('read the stuck agents settings'));
    return window.agentBoard.flowEdges.onSettingsChanged((event) => setSaved(event.settings.stuckWatch));
  }, [onError]);

  const save = (kind: StuckKind, change: { on?: boolean; minutes?: number }) => {
    if (saved === undefined) return;
    window.agentBoard.flowEdges
      .setSettings({ stuckWatch: withStuckKind(saved, kind, change) })
      .then((settings) => setSaved(settings.stuckWatch), onError('change the stuck agents settings'));
  };

  return (
    <>
      <Hint>
        The board flags stuck agents to their lead, or to Needs you when they have none, once for each stall. The flag says what kind of stall it is and for
        how long. The board never nudges, answers or restarts the agent.
      </Hint>
      {STUCK_ROWS.map((row) => (
        <StuckRowSetting key={row.kind} row={row} saved={saved} save={save} onError={onError} />
      ))}
    </>
  );
}

function StuckRowSetting({
  row,
  saved,
  save,
  onError,
}: {
  row: StuckRow;
  saved: StuckWatchSettings | undefined;
  save: (kind: StuckKind, change: { on?: boolean; minutes?: number }) => void;
  onError: OnError;
}) {
  const setting = saved?.[row.kind];
  const minutes = setting?.minutes;
  const [text, setText] = useState('');
  useEffect(() => setText(minutes === undefined ? '' : String(minutes)), [minutes]);

  const saveMinutes = () => {
    if (minutes === undefined) return;
    const typed = minutesFrom(text);
    if (typed === minutes) return;
    if (typed === undefined) {
      setText(String(minutes));
      onError('change the stuck agents settings')(new Error(`Use a whole number of minutes from ${STUCK_MINUTES_RANGE.min} to ${STUCK_MINUTES_RANGE.max}.`));
      return;
    }
    save(row.kind, { minutes: typed });
  };

  return (
    <>
      <Switch
        label={row.label}
        checked={setting?.on ?? true}
        disabled={setting === undefined}
        onChange={(event) => save(row.kind, { on: event.target.checked })}
      />
      <Field label="Flag after, in minutes">
        <Input
          size="sm"
          inputMode="numeric"
          value={text}
          spellCheck={false}
          disabled={setting === undefined || !setting.on}
          onChange={(event) => setText(event.target.value)}
          onBlur={saveMinutes}
          onKeyDown={(event) => {
            if (event.key === 'Enter') saveMinutes();
          }}
        />
      </Field>
      <Hint>{row.hint}</Hint>
    </>
  );
}
