import type { DragEvent, ReactNode } from 'react';
import { cx } from './cx';
import { Tooltip } from './Tooltip';

export interface SegmentedOption<T extends string> {
  id: T;
  label: string;
  icon?: ReactNode;
  /** A hint shown in a Tooltip on hover and focus: what picking it does. */
  tooltip?: ReactNode;
  /** Holds it in a pointer or focus state, for the component gallery. */
  preview?: 'hover' | 'focus';
  /** What dragging it does, for one that can be dragged somewhere: hears its drag start and end. */
  drag?: { start(event: DragEvent): void; end(event: DragEvent): void } | undefined;
}

interface SegmentedProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  /** The one pressed; undefined for none. */
  value: T | undefined;
  onChange(value: T): void;
  'aria-label': string;
  className?: string;
  /** Not yet usable, such as while the setting it shows is being read. */
  disabled?: boolean;
}

/**
 * A few toggle buttons side by side on a sunken track, one of them pressed: how something is shown, or which kind it
 * is, such as an edge's payload or a session window's terminal or chat view.
 */
export function Segmented<T extends string>({ options, value, onChange, className, disabled, 'aria-label': label }: SegmentedProps<T>) {
  return (
    <div className={cx('ui-segmented', className)} role="group" aria-label={label}>
      {options.map((option) => {
        const button = (
          <button
            key={option.id}
            type="button"
            disabled={disabled}
            aria-pressed={option.id === value}
            data-preview={option.preview}
            draggable={option.drag !== undefined}
            onDragStart={option.drag?.start}
            onDragEnd={option.drag?.end}
            onClick={() => option.id !== value && onChange(option.id)}
          >
            {option.icon}
            <span className="ui-segmented-label">{option.label}</span>
          </button>
        );
        return option.tooltip === undefined ? (
          button
        ) : (
          <Tooltip key={option.id} content={option.tooltip}>
            {button}
          </Tooltip>
        );
      })}
    </div>
  );
}
