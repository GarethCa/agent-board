import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactElement, type ReactNode, type RefObject } from 'react';
import { createPortal, flushSync } from 'react-dom';
import * as RadixMenu from '@radix-ui/react-dropdown-menu';
import { ChevronRight, Circle, CircleDot, GripHorizontal } from 'lucide-react';
import { Swatch } from './Field';
import { Kbd } from './Label';
import { rowAt, rowTyped } from './menu-keys';
import { placementProps } from './placement';
import { useScrollFade } from './scroll-fade';
import { Truncate } from './Truncate';
import { useFitInWindow } from './use-fit-in-window';

/** A row that does something. */
export interface MenuAction {
  label: string;
  /** Tells it from another row with the same label. */
  id?: string;
  onSelect(): void;
  /** An icon before the label, from lucide-react. */
  icon?: ReactNode;
  /** The key that does the same from the board, shown at the row's end. */
  shortcut?: string;
  /** Destroys or stops something: drawn in the danger colour. */
  danger?: boolean;
  disabled?: boolean;
  /** A line under the row saying what it leaves alone, such as "Agents stay running". */
  hint?: string;
  /** One choice of the rows beside it: drawn as a radio button, picked when true, in place of an icon. */
  checked?: boolean;
  /** Leaves the menu open as it is picked, for a choice the rows below it follow. */
  keepsOpen?: boolean;
  /** A few muted words at the row's end, such as the gaps a spacing keeps. */
  detail?: string;
  /** A word marked beside the label, such as "new". */
  badge?: string;
  /**
   * A second thing to do with what the row names, as an icon button at its end, shown as the row is hovered or focused,
   * such as opening a prefab to change it: a row of the menu's own, so the arrow keys reach it too. `shown` keeps it in
   * sight at rest. With an `id`, the menu bar, which has no such button, lists it as a row after this one.
   */
  aside?: { id?: string; label: string; icon: ReactNode; shown?: boolean; onSelect(): void };
}

/** A choice's radio button, picked or not; nothing for a row that is no choice. */
const radioOf = (checked: boolean | undefined) => (checked === undefined ? undefined : checked ? <CircleDot aria-hidden="true" /> : <Circle aria-hidden="true" />);

/** A row that opens a menu of its own beside it. */
export interface Submenu {
  label: string;
  icon?: ReactNode;
  entries: MenuEntry[];
  disabled?: boolean;
  /** A line under the row, such as why it is greyed. */
  hint?: string;
  /** A few muted words before its chevron, such as what is picked inside it. */
  detail?: string;
}

/** A labelled row of colours to pick from. */
export interface SwatchRow {
  label: string;
  /** Each colour to pick: its stored `value`, and the `color` it is drawn in (the value, unless the theme redraws it). */
  swatches: readonly { name: string; value: string; color?: string; pressed: boolean }[];
  onPick(value: string): void;
}

/**
 * A labelled slider of whole steps. `onChange` is called on every tick of a drag, for a preview; `onCommit` once the
 * drag (or a key press) is done and the value differs from the last committed, so a drag is one change to save;
 * `onCancel` instead if nothing is to be saved after a preview.
 */
export interface SliderRow {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  /** The value as shown beside the slider, such as `8%`. */
  format(value: number): string;
  onChange(value: number): void;
  onCommit(value: number): void;
  /** Called when what `onChange` previewed is not to be saved: the drag ended where it began, or the menu closed mid-drag. */
  onCancel(): void;
}

/** A label over the rows after it, naming them as a group, such as "Run a script". */
export interface MenuHeading {
  heading: string;
}

export type MenuEntry = MenuAction | Submenu | SwatchRow | SliderRow | MenuHeading | 'separator';

const isSubmenu = (entry: MenuEntry): entry is Submenu => typeof entry === 'object' && 'entries' in entry;
const isSwatchRow = (entry: MenuEntry): entry is SwatchRow => typeof entry === 'object' && 'swatches' in entry;
const isSliderRow = (entry: MenuEntry): entry is SliderRow => typeof entry === 'object' && 'onCommit' in entry;
const isHeading = (entry: MenuEntry): entry is MenuHeading => typeof entry === 'object' && 'heading' in entry;

/**
 * A slider in a menu, as a row the menu's own arrow keys reach (Up and Down move on, as for any row). Left and Right
 * step it, Home and End go to its ends, and each key press is saved as it is let go. Its range input is for the
 * pointer only: dragging it previews every tick and saves once, on release.
 */
function MenuSlider({ entry }: { entry: SliderRow }) {
  const [value, setValue] = useState(entry.value);
  const shown = useRef(entry.value);
  const committed = useRef(entry.value);
  // Whether the entry has been told of a preview that is neither saved nor taken back yet.
  const previewing = useRef(false);
  const item = useRef<HTMLDivElement>(null);
  const latest = useRef(entry);
  latest.current = entry;
  const show = (next: number) => {
    shown.current = next;
    previewing.current = true;
    setValue(next);
    entry.onChange(next);
  };
  const commit = () => {
    const next = shown.current;
    if (next !== committed.current) {
      committed.current = next;
      previewing.current = false;
      entry.onCommit(next);
    } else if (previewing.current) {
      // Dragged and put back where it began: nothing to save, and the preview goes.
      previewing.current = false;
      entry.onCancel();
    }
  };
  // The menu closed mid-drag (Escape): what was previewed is not saved, so it is taken back.
  useEffect(
    () => () => {
      if (previewing.current) latest.current.onCancel();
    },
    [],
  );
  const stepFrom = (key: string): number | undefined => {
    const { min, max, step: by } = entry;
    return key === 'ArrowRight' ? shown.current + by : key === 'ArrowLeft' ? shown.current - by : key === 'Home' ? min : key === 'End' ? max : undefined;
  };
  const step = (event: KeyboardEvent) => {
    const { min, max } = entry;
    const next = stepFrom(event.key);
    if (next === undefined) return;
    // Handled here: the menu must not take Left and Right for its submenus, nor the board the key as its own.
    event.preventDefault();
    event.stopPropagation();
    show(Math.min(max, Math.max(min, next)));
  };
  return (
    <RadixMenu.Item
      ref={item}
      className="ui-menu-slider"
      role="slider"
      aria-label={entry.label}
      aria-valuemin={entry.min}
      aria-valuemax={entry.max}
      aria-valuenow={value}
      aria-valuetext={entry.format(value)}
      aria-orientation="horizontal"
      // Not a choice: a click on the row, or Enter on it, keeps the menu open.
      onSelect={(event) => event.preventDefault()}
      onKeyDown={step}
      // Only a step key's release saves. Escape's own release can arrive before the menu is gone, and must not save a drag it just abandoned.
      onKeyUp={(event) => stepFrom(event.key) !== undefined && commit()}
    >
      <span className="ui-menu-label" aria-hidden="true">
        {entry.label}
      </span>
      <div className="ui-menu-slider-row">
        <input
          type="range"
          tabIndex={-1}
          aria-hidden="true"
          min={entry.min}
          max={entry.max}
          step={entry.step}
          value={value}
          onChange={(event) => show(event.target.valueAsNumber)}
          onPointerUp={commit}
          // A click may focus it; the row is what the keys belong to.
          onFocus={() => item.current?.focus()}
          onKeyDown={(event) => event.preventDefault()}
        />
        <output aria-hidden="true">{entry.format(value)}</output>
      </div>
    </RadixMenu.Item>
  );
}

interface MenuProps {
  /** The button that opens it: one element that takes a ref and DOM props, such as a Button. */
  children: ReactElement;
  entries: MenuEntry[];
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'right' | 'bottom' | 'left';
  /** Whether it is open, for a menu opened from elsewhere too; it opens and closes itself without. */
  open?: boolean;
  onOpenChange?(open: boolean): void;
  /** Called as the menu closes, before focus goes back to its button; `preventDefault()` keeps focus where the pick put it. */
  onCloseFocus?(event: Event): void;
  /** A head above its rows naming what it is for, such as a zone's name, that drags the menu round the window. */
  head?: string;
  /** Rows kept in view at its foot, under a line, while those above them scroll. */
  foot?: MenuEntry[];
}

/** The rows of a menu, its submenus' too. */
function Entries({ entries }: { entries: MenuEntry[] }) {
  // A label is a row's key, under its heading's: two headings may each have a Default.
  let under = '';
  return entries.map((entry, index) => {
    if (entry === 'separator') return <RadixMenu.Separator key={`separator-${index}`} className="ui-menu-separator" />;
    if (isHeading(entry)) {
      under = `${entry.heading}/`;
      return (
        <RadixMenu.Label key={`heading-${entry.heading}`} className="ui-menu-heading">
          {entry.heading}
        </RadixMenu.Label>
      );
    }
    if (isSwatchRow(entry)) {
      return (
        <RadixMenu.Group key={entry.label} className="ui-menu-swatches" aria-label={entry.label}>
          <RadixMenu.Label className="ui-menu-label">{entry.label}</RadixMenu.Label>
          <div className="ui-menu-swatch-row">
            {entry.swatches.map((swatch) => (
              <RadixMenu.Item key={swatch.value} asChild onSelect={() => entry.onPick(swatch.value)}>
                <Swatch color={swatch.color ?? swatch.value} pressed={swatch.pressed} aria-label={swatch.name} onClick={() => {}} />
              </RadixMenu.Item>
            ))}
          </div>
        </RadixMenu.Group>
      );
    }
    if (isSliderRow(entry)) return <MenuSlider key={entry.label} entry={entry} />;
    if (isSubmenu(entry)) {
      return (
        <RadixMenu.Sub key={entry.label}>
          <RadixMenu.SubTrigger className="ui-menu-item" data-hinted={entry.hint === undefined ? undefined : true} disabled={entry.disabled}>
            {entry.icon}
            <Truncate text={entry.label} className="ui-menu-text" />
            {entry.detail !== undefined && <span className="ui-menu-detail" title={entry.detail}>{entry.detail}</span>}
            <ChevronRight className="ui-menu-chevron" />
            {entry.hint !== undefined && <span className="ui-menu-hint">{entry.hint}</span>}
          </RadixMenu.SubTrigger>
          <RadixMenu.Portal>
            <SubCard entries={entry.entries} />
          </RadixMenu.Portal>
        </RadixMenu.Sub>
      );
    }
    const item = (
      <RadixMenu.Item
        key={`${under}${entry.id ?? entry.label}`}
        className="ui-menu-item"
        data-danger={entry.danger || undefined}
        data-hinted={entry.hint === undefined ? undefined : true}
        disabled={entry.disabled}
        onSelect={(event) => {
          if (entry.keepsOpen === true) event.preventDefault();
          entry.onSelect();
        }}
        {...(entry.checked === undefined ? {} : { role: 'menuitemradio', 'aria-checked': entry.checked })}
      >
        {entry.icon ?? radioOf(entry.checked)}
        <Truncate text={entry.label} className="ui-menu-text" />
        {entry.badge !== undefined && <span className="ui-menu-badge">{entry.badge}</span>}
        {entry.detail !== undefined && <span className="ui-menu-detail" title={entry.detail}>{entry.detail}</span>}
        {entry.shortcut !== undefined && <Kbd>{entry.shortcut}</Kbd>}
        {entry.hint !== undefined && <span className="ui-menu-hint">{entry.hint}</span>}
      </RadixMenu.Item>
    );
    if (entry.aside === undefined) return item;
    return (
      <div key={entry.label} className="ui-menu-pair">
        {item}
        <RadixMenu.Item className="ui-menu-aside" data-shown={entry.aside.shown || undefined} aria-label={entry.aside.label} title={entry.aside.label} onSelect={entry.aside.onSelect}>
          {entry.aside.icon}
        </RadixMenu.Item>
      </div>
    );
  });
}

/** What a menu too tall for its space may be cut after: a row, not a line or a heading over the rows past the cut. */
const ENDS_ON = ':not(.ui-menu-separator, .ui-menu-heading)';

/** The rows of a menu's foot, as the page has them. */
const footRows = (foot: HTMLElement | null): HTMLElement[] => [...(foot?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];

/**
 * A menu's rows in its card, scrolling between its head and its foot when they are too many for the window: they fade out
 * at each edge with more past it, and open cut after a whole row, its hint with it. In a window too short to show a row
 * whole above the foot, the foot scrolls with them.
 */
function Rows({ entries, foot }: { entries: MenuEntry[]; foot?: MenuEntry[] | undefined }) {
  const [footScrolls, setFootScrolls] = useState(false);
  const footBox = useRef<HTMLDivElement>(null);
  // Which of the foot's rows the keys are on as it moves: moving draws it anew, and the focus would be lost.
  const focused = useRef(-1);
  const onScrolls = useCallback((scrolls: boolean) => {
    // Before the page is next painted, and not inside React's own commit, where the list may be measured.
    queueMicrotask(() => {
      focused.current = footRows(footBox.current).findIndex((row) => row === document.activeElement);
      flushSync(() => setFootScrolls(scrolls));
    });
  }, []);
  useLayoutEffect(() => {
    if (focused.current >= 0) footRows(footBox.current)[focused.current]?.focus();
    focused.current = -1;
  }, [footScrolls]);
  const fade = useScrollFade<HTMLDivElement>({ whole: ENDS_ON, roomForRow: true, ...(foot !== undefined && { foot: { box: '.ui-menu-foot', onScrolls } }) });
  const footRowsBox = foot !== undefined && (
    <div className="ui-menu-foot" role="none" ref={footBox}>
      <RadixMenu.Separator className="ui-menu-separator" />
      <Entries entries={foot} />
    </div>
  );
  return (
    <>
      <div className="ui-menu-rows" role="none" ref={fade}>
        <Entries entries={entries} />
        {footScrolls && footRowsBox}
      </div>
      {!footScrolls && footRowsBox}
    </>
  );
}

/** The rows of a menu the keys go to: not a disabled one, nor a submenu's, which is a card of its own. */
const KEYED_ROWS = ':is([role^="menuitem"], [role="slider"]):not([data-disabled])';

/** How long after a letter the next one still adds to it, as Radix has it. */
const TYPING_MS = 1000;
/** What was last typed in each card, and when. */
const typing = new WeakMap<Element, { text: string; at: number }>();

/** What `event` makes the text typed in its card, or undefined for a key that types nothing: a Space does only after a letter, and else picks the row. */
function typedWith({ key, timeStamp, currentTarget: card }: KeyboardEvent<HTMLElement>): string | undefined {
  if (key.length !== 1) return undefined;
  const last = typing.get(card);
  const before = last !== undefined && timeStamp - last.at < TYPING_MS ? last.text : '';
  if (key === ' ' && before === '') return undefined;
  typing.set(card, { text: before + key, at: timeStamp });
  return before + key;
}

/**
 * Moves the focus as an arrow key, or a letter of a row's name, is pressed. Radix moves it a moment later, by a timer, and
 * a key that gets in before that acts on the row it was on: Enter picks it, and a second letter looks on from it. Taken
 * first, as the event comes down, so Radix leaves the key alone.
 */
function moveAtOnce(event: KeyboardEvent<HTMLElement>): void {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const target = event.target as Element;
  // A submenu's keys come through here too, for its own card to take. What was typed before it opened is over.
  if (target.closest('[role="menu"]') !== event.currentTarget) return void typing.delete(event.currentTarget);
  const row = target.closest<HTMLElement>(KEYED_ROWS);
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(KEYED_ROWS)];
  const at = row === null ? -1 : rows.indexOf(row);
  const typed = typedWith(event);
  if (typed !== undefined) {
    event.preventDefault();
    const to = rowTyped(typed, at, rows.map((each) => each.textContent.trim()));
    if (to !== undefined) rows[to]!.focus();
    return;
  }
  // On the card itself Radix moves it at once.
  if (row === null || event.shiftKey) return;
  // They are the slider's own.
  if (row.role === 'slider' && (event.key === 'Home' || event.key === 'End')) return;
  const to = rowAt(event.key, at, rows.length);
  if (to === undefined) return;
  event.preventDefault();
  rows[to]!.focus();
}

/** Keeps a card's keys from what drew it. */
const keepKeys = (event: KeyboardEvent<HTMLElement>): void => event.stopPropagation();

/** An open submenu's card, kept inside the window as a menu's is. */
function SubCard({ entries }: { entries: MenuEntry[] }) {
  const content = useRef<HTMLDivElement>(null);
  const fit = useFitInWindow(content);
  return (
    <RadixMenu.SubContent className="ui-card ui-menu" sideOffset={6} {...placementProps({ fitted: true })} loop onKeyDownCapture={moveAtOnce} onKeyDown={keepKeys} ref={content} style={fit.style}>
      <Rows entries={entries} />
    </RadixMenu.SubContent>
  );
}

const contentProps = {
  className: 'ui-card ui-menu',
  sideOffset: 6,
  // The arrow keys wrap round from the last row to the first.
  loop: true,
  onKeyDownCapture: moveAtOnce,
  // The board must not see the menu's keys as its own.
  onKeyDown: keepKeys,
  // Nor a right-click in it, which React hands on through the portal to whatever drew the menu: it does nothing.
  onContextMenu: (event: { preventDefault(): void; stopPropagation(): void }) => {
    event.preventDefault();
    event.stopPropagation();
  },
};

/**
 * A button that drops down a menu of actions, as the WAI-ARIA menu button pattern has it: the arrow keys, Home, End
 * and typing a label's first letters move between rows, wrapping round; Enter or a click picks one; Esc or a click elsewhere closes it
 * and gives focus back to the button.
 */
export function Menu({ children, entries, align = 'start', side = 'bottom', open, onOpenChange, onCloseFocus, head, foot }: MenuProps) {
  const button = useRef<HTMLButtonElement>(null);
  return (
    <RadixMenu.Root modal={false} open={open} onOpenChange={onOpenChange}>
      <RadixMenu.Trigger ref={button} asChild>
        {children}
      </RadixMenu.Trigger>
      <RadixMenu.Portal>
        <MenuCard entries={entries} align={align} side={side} onCloseFocus={onCloseFocus} head={head} foot={foot} button={button} />
      </RadixMenu.Portal>
    </RadixMenu.Root>
  );
}

/**
 * An open menu's card, kept inside the window wherever its button is. It is drawn only while it is open, so a menu
 * dragged by its head opens beside its button again.
 */
function MenuCard({ entries, align, side, onCloseFocus, head, foot, button }: Pick<MenuProps, 'entries' | 'align' | 'side' | 'onCloseFocus' | 'head' | 'foot'> & { button: RefObject<HTMLButtonElement | null> }) {
  const content = useRef<HTMLDivElement>(null);
  const fit = useFitInWindow(content);
  return (
    <RadixMenu.Content
      {...contentProps}
      {...placementProps({ fitted: true })}
      align={align}
      side={side}
      onCloseAutoFocus={onCloseFocus}
      // A menu closed just before this one opened gives focus back to the button a moment later. That is not focus
      // leaving this menu, which would close it under the pointer and keep it from giving focus back as it closes:
      // the menu keeps open and takes the focus back, as an ordinary open leaves it.
      onInteractOutside={(event) => {
        if (event.type !== 'dismissableLayer.focusOutside' || !button.current?.contains(event.target as Node)) return;
        event.preventDefault();
        content.current?.focus({ preventScroll: true });
      }}
      ref={content}
      style={fit.style}
      data-headed={head === undefined ? undefined : true}
    >
      <MenuHead head={head} fit={fit} />
      <Rows entries={entries} foot={foot} />
    </RadixMenu.Content>
  );
}

/**
 * A menu's head, naming what it is the menu of, to drag it about by: a pointer's handle only, hidden from a screen
 * reader, which has the menu's own name and moves through its rows with the keys.
 */
function MenuHead({ head, fit }: { head: string | undefined; fit: ReturnType<typeof useFitInWindow> }) {
  if (head === undefined) return null;
  return (
    <div className="ui-menu-head" aria-hidden="true" data-dragging={fit.dragging || undefined} title="Drag to move this menu" {...fit.handle}>
      <GripHorizontal className="ui-menu-grip" aria-hidden="true" />
      <Truncate text={head} className="ui-menu-head-text" />
    </div>
  );
}

/**
 * A menu opened at a point on the screen, as a right-click opens one, with the keys of `Menu`. It closes on Esc, a
 * click elsewhere or a pick, calling `onClose`, then `onCloseFocus` once it has let go of the focus, which it gives to nothing itself.
 *
 * Its anchor is drawn in the body: inside anything on the board, the board's zoom would place and scale the point.
 */
export function ContextMenu({ at, entries, label, head, onClose, onCloseFocus }: { at: { x: number; y: number }; entries: MenuEntry[]; label: string; head?: string; onClose(): void; onCloseFocus?: (() => void) | undefined }) {
  return (
    <RadixMenu.Root modal={false} open onOpenChange={(open) => !open && onClose()}>
      {createPortal(
        <RadixMenu.Trigger asChild>
          <span className="ui-context-anchor" aria-hidden="true" style={{ '--anchor-x': `${at.x}px`, '--anchor-y': `${at.y}px` } as CSSProperties} />
        </RadixMenu.Trigger>,
        document.body,
      )}
      <RadixMenu.Portal>
        <ContextCard entries={entries} label={label} head={head} onCloseFocus={onCloseFocus} />
      </RadixMenu.Portal>
    </RadixMenu.Root>
  );
}

/** An open right-click menu's card, kept inside the window, with a head to drag it by if it has one. */
function ContextCard({ entries, label, head, onCloseFocus }: { entries: MenuEntry[]; label: string; head: string | undefined; onCloseFocus: (() => void) | undefined }) {
  const content = useRef<HTMLDivElement>(null);
  const fit = useFitInWindow(content);
  return (
    <RadixMenu.Content {...contentProps} {...placementProps({ fitted: true })} sideOffset={0} align="start" side="bottom" aria-label={label} onCloseAutoFocus={onCloseFocus} ref={content} style={fit.style} data-headed={head === undefined ? undefined : true}>
      <MenuHead head={head} fit={fit} />
      <Rows entries={entries} />
    </RadixMenu.Content>
  );
}

/** A menu's rows drawn open in place, for the component gallery; `active` marks the row under the pointer. */
export function MenuPreview({ entries, active }: { entries: MenuEntry[]; active?: string }) {
  return (
    <div className="ui-card ui-menu" role="menu" aria-label="Menu preview">
      {entries.map((entry, index) => {
        if (entry === 'separator') return <div key={`separator-${index}`} role="separator" className="ui-menu-separator" />;
        if (isHeading(entry)) {
          return (
            <div key={`heading-${entry.heading}`} className="ui-menu-heading">
              {entry.heading}
            </div>
          );
        }
        if (isSwatchRow(entry)) {
          return (
            <div key={entry.label} role="group" className="ui-menu-swatches" aria-label={entry.label}>
              <div className="ui-menu-label">{entry.label}</div>
              <div className="ui-menu-swatch-row">
                {entry.swatches.map((swatch) => (
                  <Swatch key={swatch.value} color={swatch.color ?? swatch.value} pressed={swatch.pressed} aria-label={swatch.name} onClick={() => {}} />
                ))}
              </div>
            </div>
          );
        }
        if (isSliderRow(entry)) return null;
        const submenu = isSubmenu(entry);
        return (
          <div
            key={entry.label}
            role={!submenu && entry.checked !== undefined ? 'menuitemradio' : 'menuitem'}
            aria-checked={submenu ? undefined : entry.checked}
            className="ui-menu-item"
            aria-haspopup={submenu ? 'menu' : undefined}
            data-danger={(!submenu && entry.danger) || undefined}
            data-hinted={entry.hint === undefined ? undefined : true}
            data-active={entry.label === active || undefined}
            data-disabled={entry.disabled ? '' : undefined}
            aria-disabled={entry.disabled || undefined}
          >
            {entry.icon ?? (submenu ? undefined : radioOf(entry.checked))}
            <Truncate text={entry.label} className="ui-menu-text" />
            {entry.detail !== undefined && <span className="ui-menu-detail" title={entry.detail}>{entry.detail}</span>}
            {submenu && <ChevronRight className="ui-menu-chevron" />}
            {!submenu && entry.shortcut !== undefined && <Kbd>{entry.shortcut}</Kbd>}
            {entry.hint !== undefined && <span className="ui-menu-hint">{entry.hint}</span>}
          </div>
        );
      })}
    </div>
  );
}
