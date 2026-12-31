import { setPart, useListedParts } from '../board/board-parts';
import { PART_GROUPS } from '../board/parts-shown';
import { Fieldset, Hint, Switch } from '../ui';
import { DockSetting } from './DockSetting';

/** Settings › Board › What shows: each part of the board, to turn on or off, the same on every board and window. */
export function WhatShowsSettings({ onError }: { onError: (action: string) => (error: unknown) => void }) {
  const shown = useListedParts();
  return (
    <>
      <Hint>Turning a part off only takes it off the screen: its keys and menu items still work, but for the Captain’s. The eye at the bottom right of the board turns several off at once.</Hint>
      {PART_GROUPS.map(({ title, parts }) => (
        <Fieldset key={title} legend={title}>
          {parts.map(({ part, label, hint }) =>
            part === 'dock' ? (
              <DockSetting key={part} onError={onError} />
            ) : (
              <div key={part} className="what-shows-part">
                <Switch label={label} checked={shown[part]} onChange={(event) => setPart(part, event.currentTarget.checked)} />
                {hint !== undefined && <Hint>{hint}</Hint>}
              </div>
            ),
          )}
        </Fieldset>
      ))}
    </>
  );
}
