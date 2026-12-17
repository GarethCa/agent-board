import { Fieldset, Hint, Switch } from '../ui';
import { useSimplified } from '../design';
import { UsageDetails, useUsageMeters } from './UsagePill';
import { useUsageOnBoard } from './usage-on-board';

/** Settings › Usage › Plan usage: the figures the pill shows, and the switch for showing it on the board. */
export function UsagePlanSetting() {
  const meters = useUsageMeters();
  const [usageOnBoard, setUsageOnBoard] = useUsageOnBoard();
  const simplified = useSimplified();
  return (
    <>
      <Fieldset legend="Used so far">
        {meters.length === 0 ? <Hint>No reading yet: one comes as a Claude or Codex agent runs.</Hint> : <UsageDetails meters={meters} />}
      </Fieldset>
      <Switch label="Show usage on the board" checked={usageOnBoard} onChange={(event) => setUsageOnBoard(event.target.checked)} />
      <Hint>{usageOnBoard ? 'On' : 'Off'} · shows the figures {simplified ? 'in the toolbar, before Needs you' : 'beside the zoom controls, bottom right'}, when there’s room</Hint>
    </>
  );
}
