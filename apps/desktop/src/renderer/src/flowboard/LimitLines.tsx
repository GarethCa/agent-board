// What a limit's card says under its name.
import type { IntakeLimitConfig, IntakeLimitState } from '@agent-board/daemon/protocol';
import { limitLines, limitNow } from './flow-board-words';

/** What a limit lets through; and while it holds items, how many are running and what waits. `state` is undefined until it is read. */
export function LimitLines({ config, state }: { config: IntakeLimitConfig; state: IntakeLimitState | undefined }) {
  const { counts, frees } = limitLines(config);
  const now = limitNow(state);
  return (
    <>
      {now === null ? (
        <span className="flow-board-card-line">{counts}</span>
      ) : (
        <span className="flow-board-limit-now">
          <strong>{now.running}</strong> · {counts}
        </span>
      )}
      {now === null || now.waiting === null ? (
        <span className="flow-board-pill-line">{frees}</span>
      ) : (
        <span className="flow-board-card-line" title={now.waiting}>
          {now.waiting}
        </span>
      )}
    </>
  );
}
