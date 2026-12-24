import { useEffect, useState } from 'react';
import { USAGE_LEVEL_RANGE, type Board, type UsageLevels, type UsagePacingChange } from '@agent-board/daemon/protocol';
import { Button, Field, Fieldset, Hint, Input, Select } from '../ui';
import { levelFrom } from './usage-pacing-setting';
import { useDaemonSettings } from '../followed-setting';

type OnError = (action: string) => (error: unknown) => void;

/**
 * Settings › Usage › Pacing: the level of the 5-hour window, and of the week, past which queues, flows and review
 * rounds start no new work until it resets; for every board, and for a board with levels of its own.
 */
export function UsagePacingSetting({ onError }: { onError: OnError }) {
  const saved = useDaemonSettings(onError, 'read the usage pacing settings')?.usagePacing;
  const [boards, setBoards] = useState<readonly Board[]>([]);
  useEffect(() => {
    window.agentBoard.boards.list().then(setBoards, onError('list the boards'));
    return window.agentBoard.boards.onChanged((change) => setBoards(change.boards));
  }, [onError]);

  const save = (usagePacing: UsagePacingChange) => {
    window.agentBoard.flowEdges.setSettings({ usagePacing }).catch(onError('change the usage pacing settings'));
  };
  const own = boards.filter((board) => saved?.boards[board.id] !== undefined);
  const others = boards.filter((board) => saved?.boards[board.id] === undefined);

  return (
    <>
      <Hint>
        Past a level, queues, the crews they feed, flows and review rounds start no new work, and pick up again by themselves when the window resets.
        Claude and Codex are each held by their own usage. Agents already running carry on. Leave a level empty to turn it off.
        Crews and review rounds also wait at a weekly hold, 90% by default, with or without a level here.
      </Hint>
      <Fieldset legend="Every board">
        <LevelFields levels={saved} save={save} onError={onError} />
      </Fieldset>
      {own.map((board) => (
        <Fieldset key={board.id} legend={board.name}>
          <LevelFields levels={saved?.boards[board.id]} save={(change) => save({ boards: { [board.id]: change } })} onError={onError} />
          <Button size="sm" variant="ghost" onClick={() => save({ boards: { [board.id]: null } })}>
            Use every board’s levels
          </Button>
        </Fieldset>
      ))}
      {others.length > 0 && (
        <Field label="A board with its own levels">
          <Select size="sm" value="" disabled={saved === undefined} onChange={(event) => save({ boards: { [event.target.value]: {} } })}>
            <option value="" disabled>
              Pick a board…
            </option>
            {others.map((board) => (
              <option key={board.id} value={board.id}>
                {board.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
    </>
  );
}

function LevelFields({ levels, save, onError }: { levels: UsageLevels | undefined; save(change: Partial<UsageLevels>): void; onError: OnError }) {
  return (
    <>
      <LevelField label="Pause at, % of the 5-hour window" level={levels?.fiveHour} save={(fiveHour) => save({ fiveHour })} onError={onError} />
      <LevelField label="Pause at, % of the week" level={levels?.week} save={(week) => save({ week })} onError={onError} />
    </>
  );
}

/** One level: undefined until Settings has read it, null while it is off. */
function LevelField({ label, level, save, onError }: { label: string; level: number | null | undefined; save(level: number | null): void; onError: OnError }) {
  const [text, setText] = useState('');
  const shown = level == null ? '' : String(level);
  useEffect(() => setText(shown), [shown]);

  const saveLevel = () => {
    if (level === undefined) return;
    const typed = levelFrom(text);
    if (typed === undefined) {
      setText(shown);
      onError('change the usage pacing settings')(new Error(`Use a whole percent from ${USAGE_LEVEL_RANGE.min} to ${USAGE_LEVEL_RANGE.max}, or leave it empty.`));
      return;
    }
    if (typed === level) setText(shown);
    else save(typed);
  };

  return (
    <Field label={label}>
      <Input
        size="sm"
        inputMode="numeric"
        placeholder="Off"
        value={text}
        spellCheck={false}
        disabled={level === undefined}
        onChange={(event) => setText(event.target.value)}
        onBlur={saveLevel}
        onKeyDown={(event) => {
          if (event.key === 'Enter') saveLevel();
        }}
      />
    </Field>
  );
}
