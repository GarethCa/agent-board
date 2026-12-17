import type { TileTimes } from './tile-shows';

/**
 * A glance tile's times, at its foot's end: how long it has been in its state, always whole, then its next run, which
 * shortens as the row fills and drops away when there is no useful room for it. Its tooltip has both.
 */
export function GlanceTimes({ times, className, hides }: { times: TileTimes; className: string; /** Its action takes its place on hover. */ hides: boolean }) {
  const { age, nextRun, text } = times;
  return (
    <span className={`glance-times ${className}`} data-testid="tile-times" data-hides={hides || undefined} title={text}>
      {age !== undefined && <span className="glance-age">{age}</span>}
      {nextRun !== undefined && <span className="glance-next-run">{age === undefined ? nextRun : ` · ${nextRun}`}</span>}
    </span>
  );
}
