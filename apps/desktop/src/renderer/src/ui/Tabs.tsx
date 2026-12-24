import { Fragment, useEffect, useRef, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { cx } from './cx';
import { Tooltip } from './Tooltip';
import { scrollIntoTrack } from './scroll-into-track';

export interface Tab<T extends string> {
  id: T;
  label: string;
  icon?: ReactNode;
  /** A small figure after the label, such as how many there are. */
  count?: ReactNode;
  /** What it is named aloud, and its tooltip when only icons show, where its label alone leaves something out. */
  name?: string;
  /** More after its label and count: a dot, a mark. */
  marks?: ReactNode;
  /** `data-` attributes on its button, for its styles and tests. */
  data?: Record<`data-${string}`, string>;
}

/** Which way a row of tabs runs: across, moved along with ← →, or down, with ↑ ↓. */
export type TabsOrientation = 'horizontal' | 'vertical';

/**
 * Which tab a key moves to, from the one at `index` of `count`: the next or the one before (round the ends) by the
 * row's arrows, the first by Home, the last by End; none for any other key.
 */
export function rovingIndex(key: string, index: number, count: number, orientation: TabsOrientation = 'horizontal'): number | undefined {
  const [back, forward] = orientation === 'vertical' ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
  if (count === 0) return undefined;
  if (key === forward) return (index + 1) % count;
  if (key === back) return (index - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return undefined;
}

/**
 * A tab list's keys: the arrows, Home and End pick another tab and move the focus to it, so the picked one is the
 * row's one stop in the tab order. Put the returned handler on the element `list` holds, the one with role="tablist".
 * It calls no React hooks and keeps no state, and returns a new handler each render. Call it as a hook all the same
 * (once a render, never in a loop or a condition), so one can join it later without its callers changing.
 */
export function useRovingTabs<T extends string>({
  list,
  ids,
  value,
  onChange,
  orientation = 'horizontal',
}: {
  list: RefObject<HTMLElement | null>;
  ids: readonly T[];
  value: T;
  onChange(value: T): void;
  orientation?: TabsOrientation;
}): (event: KeyboardEvent) => void {
  return (event) => {
    const next = rovingIndex(event.key, ids.indexOf(value), ids.length, orientation);
    if (next === undefined) return;
    event.preventDefault();
    onChange(ids[next]!);
    list.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  };
}

/**
 * The class names a row of tabs draws with, in place of the shared look: its row's, each tab's, and a slot each tab
 * sits in. Given these, each tab's label is a `<tab>-label` span and its count a `<tab>-count` one; the shared look
 * draws its label as bare text and its count as `ui-tab-count`.
 */
export interface TabsClasses {
  list: string;
  tab: string;
  slot?: string;
}

interface TabsProps<T extends string> {
  tabs: readonly Tab<T>[];
  value: T;
  onChange(value: T): void;
  'aria-label': string;
  className?: string;
  orientation?: TabsOrientation;
  /** Only each tab's icon shows, its name the tooltip: for a narrow row. */
  iconsOnly?: boolean;
  /** Each tab's element id, and the panel every tab controls. */
  ids?: { tab(id: T): string; panel: string };
  /** Draws the row with its own classes, not the shared `ui-tabs` look (see `TabsClasses`). */
  classes?: TabsClasses;
}

/**
 * A row of tabs: one is picked, and shows its panel. The picked one is the row's one stop in the tab order; the
 * arrows, Home and End move to another and pick it.
 */
export function Tabs<T extends string>({ tabs, value, onChange, className, orientation = 'horizontal', iconsOnly = false, ids, classes, ...rest }: TabsProps<T>) {
  const list = useRef<HTMLDivElement>(null);
  // In a row that scrolls sideways, the picked tab is brought whole into view: focus alone can leave it cut off.
  useEffect(() => {
    if (orientation === 'horizontal' && list.current !== null) scrollIntoTrack(list.current, list.current.querySelector('[aria-selected="true"]'));
  }, [value, orientation]);
  const move = useRovingTabs({ list, ids: tabs.map((tab) => tab.id), value, onChange, orientation });
  return (
    <div
      ref={list}
      className={cx(classes?.list ?? 'ui-tabs', className)}
      role="tablist"
      aria-label={rest['aria-label']}
      aria-orientation={orientation === 'vertical' ? 'vertical' : undefined}
      onKeyDown={move}
    >
      {tabs.map((tab) => {
        const button = (
          <button
            type="button"
            role="tab"
            id={ids?.tab(tab.id)}
            aria-controls={ids?.panel}
            className={classes?.tab ?? 'ui-tab'}
            aria-selected={tab.id === value}
            aria-label={tab.name ?? (iconsOnly ? tab.label : undefined)}
            tabIndex={tab.id === value ? 0 : -1}
            {...tab.data}
            onClick={() => onChange(tab.id)}
          >
            {tab.icon}
            {!iconsOnly && (classes === undefined ? tab.label : <span className={`${classes.tab}-label`}>{tab.label}</span>)}
            {tab.count !== undefined && <span className={`${classes?.tab ?? 'ui-tab'}-count`}>{tab.count}</span>}
            {tab.marks}
          </button>
        );
        if (iconsOnly)
          return (
            <Tooltip key={tab.id} content={tab.name ?? tab.label}>
              {button}
            </Tooltip>
          );
        return classes?.slot === undefined ? (
          <Fragment key={tab.id}>{button}</Fragment>
        ) : (
          <span key={tab.id} className={classes.slot}>
            {button}
          </span>
        );
      })}
    </div>
  );
}
