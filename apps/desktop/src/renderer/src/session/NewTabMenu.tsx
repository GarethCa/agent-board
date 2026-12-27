import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';
import type { PackageScripts } from '@agent-board/daemon/protocol';
import { ChevronRight, Columns2, Ellipsis, EyeOff, FileCheck, FolderOpen, GitPullRequest, Globe, PanelsTopLeft, Play, Presentation, Search, SquareCheckBig, SquareTerminal } from 'lucide-react';
import { viewIcon } from '../board/agent-view/view-icon';
import { keyText } from '../keys/registry';
import { Input, Kbd, Popover, Truncate } from '../ui';
import { noFolderAt } from './folder-path';
import { afterKey, EDGE, GAP, intoList, isFolderPath, makeRoomAside, OPENED, shownMenu, type MenuState, type NewTabIcon, type NewTabItem, type NewTabOffers, type NewTabRow } from './new-tab-menu';
import { useScriptsRun } from './recent-scripts';

/** What a pane's + offers, its scripts looked up as the menu opens. */
export type PaneOffers = Pick<NewTabOffers, 'shell' | 'page' | 'sessions' | 'pullRequests' | 'servers' | 'todo'> & {
  /** `folder` is what the scripts run last are kept by. */
  scripts?: { folder: string | undefined; look(): Promise<PackageScripts> } | undefined;
};
type MenuOffers = PaneOffers & Partial<Pick<NewTabOffers, 'views' | 'whiteboards' | 'beside'>>;

/** What a + offers before the body has drawn its panes: nothing of theirs. */
export const NOTHING_TO_ADD: PaneOffers = { sessions: [], pullRequests: [], servers: [] };

/** How long a pick waits to leave a row whose list is open, so the pointer can cross other rows on its way to the list. */
const CROSSING_MS = 150;
/** How long a typed path rests before its folder is looked for. */
const TYPING_MS = 150;

const ICONS: Record<Exclude<NewTabIcon, object>, ReactNode> = {
  shell: <SquareTerminal />,
  folder: <FolderOpen />,
  page: <Globe />,
  private: <EyeOff />,
  script: <Play />,
  session: <PanelsTopLeft />,
  'pull-request': <GitPullRequest />,
  views: <FileCheck />,
  whiteboard: <Presentation />,
  todo: <SquareCheckBig />,
  beside: <Columns2 />,
  more: <Ellipsis />,
};
const iconOf = (icon: NewTabIcon | undefined) => (icon === undefined ? undefined : typeof icon === 'object' ? viewIcon(icon.view) : ICONS[icon]);

/** What a + says of itself. */
export function NewTabTooltip() {
  return (
    <>
      New tab<Kbd>{keyText('window.newTab')}</Kbd>
    </>
  );
}

/**
 * The menu a + opens, the same in a pop-up, an expanded tile and a session window: a field over a short list, whose
 * longer lists open at its side. `children` is the +; `offers` is read as the menu is drawn.
 */
export function NewTabMenu({ offers, align = 'start', children }: { offers(): MenuOffers; align?: 'start' | 'end'; children: ReactElement }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align={align}
      alignOffset={(button) => makeRoomAside(button, align, window.innerWidth, { menu: sizeOf('--size-new-tab'), side: sizeOf('--size-new-tab-side') })}
      aria-label="New tab"
      className="new-tab-menu"
      // The field's own Esc goes back a step at a time.
      onEscapeKeyDown={(event) => event.target instanceof HTMLInputElement && event.preventDefault()}
      // This comes a moment after the menu has gone: what was picked may be open by then, with the keys its own.
      onCloseAutoFocus={(event) => document.activeElement !== document.body && event.preventDefault()}
      content={<MenuBody offers={offers()} onClose={() => setOpen(false)} />}
    >
      {children}
    </Popover>
  );
}

/** A size the stylesheet sets, px. */
const sizeOf = (token: string) => Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue(token)) || 0;

function MenuBody({ offers: { scripts, ...rest }, onClose }: { offers: MenuOffers; onClose(): void }) {
  const [state, setState] = useState<MenuState>(OPENED);
  const [found, setFound] = useState<PackageScripts | 'looking' | 'failed'>('looking');
  const lately = useScriptsRun(scripts?.folder);
  // Looked up as the menu opens, or once there are panes to ask, and again only for another folder's.
  const scriptsOf = scripts && (scripts.folder ?? '');
  useEffect(() => {
    if (scripts === undefined) return;
    let current = true;
    setFound('looking');
    scripts.look().then(
      (all) => current && setFound(all),
      () => current && setFound('failed'),
    );
    return () => {
      current = false;
    };
  }, [scriptsOf]);
  const noFolder = useNoFolder(state.query);
  const offers: NewTabOffers = { views: [], beside: [], ...rest, scripts: scripts && { found, lately } };
  const { items, side, picked, inside, none } = shownMenu(offers, state, noFolder);

  const id = useId();
  const idOf = (row: NewTabRow) => `${id}-${row.id}`;
  const card = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  /** The card's height while something is typed, where it opened above its +: shorter, it would drop away from the pointer and the eye. */
  const [held, setHeld] = useState<number>();
  const typing = state.query.trim() !== '';
  const crossing = useRef<{ to: string; timer: ReturnType<typeof setTimeout> }>(undefined);
  const stay = () => {
    clearTimeout(crossing.current?.timer);
    crossing.current = undefined;
  };
  useEffect(() => stay, []);
  // The row a key picked is scrolled to; one under the pointer is in sight.
  const byKey = useRef(false);
  useEffect(() => {
    if (byKey.current && picked !== undefined) document.getElementById(idOf(picked))?.scrollIntoView({ block: 'nearest' });
    byKey.current = false;
  });
  // The list at the side starts level with its row, moved up or to the other side where the window ends.
  useLayoutEffect(() => {
    const row = side && document.getElementById(idOf(side));
    if (card.current !== null && list.current !== null && row) placeBeside(list.current, card.current, row);
  });

  const open = (row: NewTabRow, beside: boolean) => {
    row.open?.(beside);
    onClose();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    // Nothing else in the menu takes the keyboard.
    if (event.key === 'Tab') return event.preventDefault();
    const next = afterKey(offers, state, event.key, event.shiftKey, noFolder);
    if (next === undefined) return;
    event.preventDefault();
    stay();
    if (next === 'close') return onClose();
    if ('open' in next) return open(next.open, next.beside);
    byKey.current = true;
    setState(next.state);
  };
  const onHover = (row: NewTabRow, inside: boolean) => {
    if (row.disabled === true || crossing.current?.to === row.id) return;
    stay();
    const to = inside ? side?.id : row.list && row.id;
    if (picked?.id === row.id && side?.id === to) return;
    const pick = () => {
      crossing.current = undefined;
      setState(({ query }) => ({ query, pick: row.id, ...(to !== undefined && { list: to }) }));
    };
    if (inside || side === undefined || side.id === row.id) pick();
    else crossing.current = { to: row.id, timer: setTimeout(pick, CROSSING_MS) };
  };
  const onPick = (row: NewTabRow) => {
    stay();
    if (row.list === undefined) return open(row, false);
    byKey.current = true;
    setState(intoList(row));
  };
  const rows = { idOf, picked, side, onHover, onPick };

  return (
    // A press on a row leaves the keyboard in the field.
    <div ref={card} className="new-tab-card" style={typing ? { height: held } : undefined} onPointerDown={(event) => !(event.target instanceof HTMLInputElement) && event.preventDefault()} onMouseDown={(event) => !(event.target instanceof HTMLInputElement) && event.preventDefault()}>
      <div className="new-tab-find">
        <Input
          size="sm"
          icon={<Search />}
          autoFocus
          aria-label="Script, session, page or folder"
          placeholder="Script, session, page or folder"
          role="combobox"
          aria-autocomplete="list"
          aria-haspopup="menu"
          aria-expanded={none === undefined}
          aria-controls={none !== undefined ? undefined : inside ? `${id}-side` : id}
          aria-activedescendant={picked && idOf(picked)}
          spellCheck={false}
          autoComplete="off"
          value={state.query}
          onChange={(event) => {
            stay();
            if (!typing) setHeld(card.current?.closest('[data-side="top"]') ? card.current.offsetHeight : undefined);
            setState({ query: event.target.value });
          }}
          onKeyDown={onKeyDown}
        />
      </div>
      {none === undefined ? <Rows id={id} label="New tab" items={items} {...rows} /> : <p className="new-tab-none" role="status">{none}</p>}
      {typing && (
        <>
          <div className="ui-menu-separator" />
          <div className="new-tab-foot">
            {picked === undefined ? (
              <>
                <Kbd>{keyText('dialog.close')}</Kbd> clear
              </>
            ) : (
              <>
                <Kbd>{keyText('dialog.pick')}</Kbd> open
                {picked.besides === true && (
                  <>
                    <Kbd>{keyText('dialog.openBeside')}</Kbd> open beside
                  </>
                )}
              </>
            )}
          </div>
        </>
      )}
      {side !== undefined && (
        <div key={side.id} ref={list} className="ui-card new-tab-side" data-testid="new-tab-side">
          <Rows id={`${id}-side`} label={side.label} items={side.list ?? []} inside {...rows} />
        </div>
      )}
    </div>
  );
}

interface RowsProps {
  id: string;
  label: string;
  items: readonly NewTabItem[];
  /** Whether it is the list at the side. */
  inside?: boolean;
  idOf(row: NewTabRow): string;
  picked: NewTabRow | undefined;
  side: NewTabRow | undefined;
  onHover(row: NewTabRow, inside: boolean): void;
  onPick(row: NewTabRow): void;
}

/** A list of the menu's rows, faded at its foot while it has more below. */
function Rows({ id, label, items, inside = false, idOf, picked, side, onHover, onPick }: RowsProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const measure = () => {
    const box = scroller.current;
    if (box !== null) setMore(box.scrollHeight - box.scrollTop - box.clientHeight > 1);
  };
  useLayoutEffect(measure);
  return (
    <div className="new-tab-rows" data-more={more || undefined}>
      <div ref={scroller} className="new-tab-scroll" id={id} role="menu" aria-label={label} onScroll={measure}>
        {items.map((item, index) =>
          item === 'separator' ? (
            <div key={index} className="ui-menu-separator" role="separator" />
          ) : 'heading' in item ? (
            <div key={index} className="ui-menu-heading">
              {item.heading}
            </div>
          ) : (
            <Row key={item.id} row={item} id={idOf(item)} active={picked?.id === item.id || side?.id === item.id} expanded={side?.id === item.id} onMove={() => onHover(item, inside)} onPick={() => onPick(item)} />
          ),
        )}
      </div>
    </div>
  );
}

function Row({ row, id, active, expanded, onMove, onPick }: { row: NewTabRow; id: string; active: boolean; expanded: boolean; onMove(): void; onPick(): void }) {
  const { label, icon, detail, hint, shortcut, disabled = false, whole, list } = row;
  return (
    <div
      id={id}
      role="menuitem"
      className="ui-menu-item"
      data-active={active}
      data-whole={whole}
      data-hinted={hint === undefined ? undefined : true}
      data-disabled={disabled || undefined}
      aria-disabled={disabled || undefined}
      {...(list !== undefined && { 'aria-haspopup': 'menu' as const, 'aria-expanded': expanded })}
      onPointerMove={onMove}
      onClick={disabled ? undefined : onPick}
    >
      {iconOf(icon)}
      <Truncate text={label} className="ui-menu-text" />
      {detail !== undefined && (
        <span className="ui-menu-detail" title={detail}>
          {detail}
        </span>
      )}
      {shortcut !== undefined && <Kbd>{shortcut}</Kbd>}
      {list !== undefined && <ChevronRight className="ui-menu-chevron" />}
      {hint !== undefined && <span className="ui-menu-hint">{hint}</span>}
    </div>
  );
}

/** Whether the path typed has no folder, once it is known; the folder may exist until then. */
function useNoFolder(query: string): boolean {
  const path = query.trim();
  const [missing, setMissing] = useState<string>();
  useEffect(() => {
    if (!isFolderPath(path)) return;
    let current = true;
    const timer = setTimeout(() => {
      // Not told, the row stays: opening the shell says what is wrong.
      noFolderAt(path).then(
        (none) => current && setMissing(none ? path : undefined),
        () => {},
      );
    }, TYPING_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [path]);
  return missing === path;
}

/** Puts the list beside the card, its first row level with `row`: on the right, or the left where only that has room. */
function placeBeside(list: HTMLElement, card: HTMLElement, row: HTMLElement): void {
  const box = card.getBoundingClientRect();
  const { width, height } = list.getBoundingClientRect();
  const { paddingTop } = getComputedStyle(list.querySelector('.new-tab-scroll') ?? list);
  const level = row.getBoundingClientRect().top - (Number.parseFloat(paddingTop) || 0) - 1;
  const top = Math.max(EDGE, Math.min(level, window.innerHeight - EDGE - height));
  const right = box.right + GAP;
  const left = box.left - GAP - width;
  const x = right + width > window.innerWidth - EDGE && left >= EDGE ? left : Math.max(EDGE, Math.min(right, window.innerWidth - EDGE - width));
  list.style.top = `${top - box.top}px`;
  list.style.left = `${x - box.left}px`;
}
