import { Fieldset, Hint, Switch } from '../ui';
import { UsageDetails, useUsageMeters } from './UsagePill';
import { setPart, usePart } from '../board/board-parts';

/** Settings › Usage › Plan usage: the figures the pill shows, and the switch for showing it on the board. */
export function UsagePlanSetting() {
  const meters = useUsageMeters();
  const usageOnBoard = usePart('usage');
  return (
    <>
      <Fieldset legend="Used so far">
        {meters.length === 0 ? <Hint>No reading yet: one comes as a Claude or Codex agent runs.</Hint> : <UsageDetails meters={meters} />}
      </Fieldset>
      <Switch label="Show usage on the board" checked={usageOnBoard} onChange={(event) => setPart('usage', event.target.checked)} />
      <Hint>{usageOnBoard ? 'On' : 'Off'} · shows the figures beside the zoom controls, bottom right, when there’s room</Hint>
    </>
  );
}
