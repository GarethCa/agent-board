import { useEffect, useState } from 'react';
import type { UsageReading } from '@agent-board/daemon/protocol';
import { IslandSeparator, Tooltip } from '../ui';
import { cx } from '../ui/cx';
import { usageMeters, usagePillLabel, type UsageMeter, type UsageMeterWindow } from './usage-view';

/** How often the pill's "read N min ago" is worked out again. */
const TICK_MS = 30_000;

/** The newest plan usage as a meter per harness, kept up to date, its ages worked out again every `TICK_MS`. */
export function useUsageMeters(): UsageMeter[] {
  const [reading, setReading] = useState<UsageReading>();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let live = true;
    window.agentBoard.orchestrators.usage().then(
      (first) => live && setReading(first),
      () => {},
    );
    const off = window.agentBoard.orchestrators.onUsage((event) => {
      setReading(event.usage);
      setNow(Date.now());
    });
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => {
      live = false;
      off();
      clearInterval(timer);
    };
  }, []);
  return reading === undefined ? [] : usageMeters(reading, now);
}

/**
 * The plan usage beside the zoom controls, when Settings › Usage turns it on: a small meter for each window, with when
 * each resets and how old the reading is on hover. Claude and Codex sit side by side, named, once both have a reading;
 * nothing shows before either has. A nearly full window's figure is coloured, a full one says `full · 14:00`, when it resets, and a
 * ring goes round that harness's. A stale one is hatched and says so, only on hover while it is full, as that holds until
 * the reset. `separated` draws the island's divider after it,
 * only when it draws itself.
 */
export function UsagePill({ separated = false }: { separated?: boolean }) {
  const meters = useUsageMeters();
  if (meters.length === 0) return null;
  const allStale = meters.every((meter) => meter.stale);
  return (
    <>
      <Tooltip content={<UsageDetails meters={meters} />} side="top">
        <button
          type="button"
          className={cx('usage-pill', meters.length === 1 && meters[0]!.hot && 'is-hot', allStale && 'is-stale')}
          aria-label={usagePillLabel(meters)}
          data-testid="usage-pill"
        >
          {meters.map((meter) => (
            <span key={meter.harness} className={cx('usage-pill-harness', meters.length > 1 && meter.hot && 'is-hot', meter.full && 'is-full', meter.stale && 'is-stale')}>
              {meter.name !== undefined && <span className="usage-harness-name">{meter.name}</span>}
              {meter.windows.map((window) => (
                <span key={window.short} className={cx('usage-pill-window', windowMarks(window))}>
                  <em>{window.short}</em>
                  {!window.full && <UsageBar used={window.used} window={window.short} />}
                  <UsageFigure window={window} />
                </span>
              ))}
              {meter.stale && !meter.full && <span className="usage-pill-stale">stale</span>}
            </span>
          ))}
        </button>
      </Tooltip>
      {separated && <IslandSeparator />}
    </>
  );
}

const windowMarks = (window: UsageMeterWindow) => cx(window.hot && 'is-hot', window.lesser && 'is-lesser', window.hottest && 'is-hottest');

/** How much of a window is used, `86%` or `full · 14:00`, with when a full one resets apart, as that gives way. */
function UsageFigure({ window }: { window: UsageMeterWindow }) {
  if (!window.full) return <span>{window.used}%</span>;
  return (
    <span>
      full{window.fullUntil !== '' && <span className="usage-full-until"> · {window.fullUntil}</span>}
    </span>
  );
}

/** Every harness's figures, one under the other. */
export function UsageDetails({ meters }: { meters: readonly UsageMeter[] }) {
  return (
    <span className="usage-details">
      {meters.map((meter) => (
        <UsageDetail key={meter.harness} meter={meter} />
      ))}
    </span>
  );
}

/** One meter's figures: each window's use, what is left and when it resets, and how old the reading is. */
function UsageDetail({ meter }: { meter: UsageMeter }) {
  return (
    <span className={cx('usage-detail', meter.stale && 'is-stale')}>
      {meter.name !== undefined && <span className="usage-harness-name">{meter.name}</span>}
      {meter.windows.map((window) => (
        <span key={window.short} className="usage-detail-window">
          <span className="usage-detail-head">
            {window.label} <span>{window.used}%</span>
          </span>
          {!meter.stale && <UsageBar used={window.used} window={window.short} wide />}
          <span className="usage-detail-foot">
            <span>{window.left}% left</span>
            <span>{window.resets}</span>
          </span>
        </span>
      ))}
      <span className="usage-detail-fresh">{meter.fresh}</span>
    </span>
  );
}

function UsageBar({ used, window, wide = false }: { used: number; window: string; wide?: boolean }) {
  return (
    <span className={cx('usage-bar', `usage-bar-${window}`, wide && 'is-wide')} aria-hidden>
      <i style={{ width: `${Math.min(100, used)}%` }} />
    </span>
  );
}
