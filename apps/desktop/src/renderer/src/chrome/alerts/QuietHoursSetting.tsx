import { useEffect, useState } from 'react';
import { QUIET_DAYS, type QuietDays, type QuietHours } from '@agent-board/daemon/protocol';
import { Field, Hint, Input, Select, Switch } from '../../ui';
import { QUIET_DAY_NAMES, quietNote } from './routes';
import { useNotices } from './use-notices';

type OnError = (action: string) => (error: unknown) => void;

/** Settings › Alerts › Quiet hours: whether notifications wait overnight, from when until when, and on which days. */
export function QuietHoursSetting({ onError }: { onError: OnError }) {
  const notices = useNotices(onError);
  if (notices === undefined) return <Hint>Reading the quiet hours…</Hint>;
  const { quietHours } = notices;
  const change = (changed: Partial<QuietHours>) => void window.agentBoard.notices.setQuietHours(changed).catch(onError('change the quiet hours'));
  return (
    <>
      <Switch label="Quiet hours" checked={quietHours.on} onChange={({ target }) => change({ on: target.checked })} />
      {quietHours.on && (
        <div className="alerts-quiet">
          <TimeField label="From" saved={quietHours.from} onSave={(from) => change({ from })} />
          <TimeField label="Until" saved={quietHours.until} onSave={(until) => change({ until })} />
          <Field label="On">
            <Select size="sm" value={quietHours.days} onChange={({ target }) => change({ days: target.value as QuietDays })}>
              {QUIET_DAYS.map((days) => (
                <option key={days} value={days}>
                  {QUIET_DAY_NAMES[days]}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      )}
      <Hint>{quietNote(quietHours)}</Hint>
    </>
  );
}

/** A time of day, saved as it is left: one half typed would let go of what waits. Left empty, it goes back to the saved one. */
function TimeField({ label, saved, onSave }: { label: string; saved: string; onSave(time: string): void }) {
  const [time, setTime] = useState(saved);
  useEffect(() => setTime(saved), [saved]);
  const leave = () => {
    if (time === '') setTime(saved);
    else if (time !== saved) onSave(time);
  };
  return (
    <Field label={label}>
      <Input
        size="sm"
        type="time"
        value={time}
        onChange={({ target }) => setTime(target.value)}
        onBlur={leave}
        onKeyDown={({ key }) => {
          if (key === 'Enter') leave();
        }}
      />
    </Field>
  );
}
