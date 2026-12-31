// The list of skills and commands a / opens over a message box, beside what the one picked out is. Its rules are
// `skill-list.ts`; `use-skill-list.ts` holds it. What a skill's file says is drawn as plain text, never as Markdown.
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Folder, Package, Puzzle, SquareSlash, SquareTerminal, User, type LucideIcon } from 'lucide-react';
import { AnchoredPopover, Button, Spinner, type Measured } from '../ui';
import { cx } from '../ui/cx';
import { ownStart, RUNNERS, SIGNS, sourceWords, type SkillEntry, type SkillRow, type SkillSource } from './skill-list';
import type { SkillListView } from './use-skill-list';

/** How long the first read may take before the list says it is reading: most are done sooner. */
const READING_SHOWS_MS = 150;

const ICONS: Record<SkillSource, LucideIcon> = { project: Folder, yours: User, plugin: Puzzle, 'built-in': Package, command: SquareSlash, terminal: SquareTerminal };

const listId = (id: string) => `${id}-list`;
const rowId = (id: string, row: number) => `${id}-row-${row}`;

/** What makes a box say to a screen reader that it has the list, and which row is picked out. */
export const listBoxProps = (view: SkillListView | undefined) => {
  const rows = view !== undefined && view.rows.length > 0;
  return {
    role: 'combobox',
    'aria-autocomplete': 'list',
    'aria-expanded': view !== undefined,
    'aria-controls': rows ? listId(view.id) : undefined,
    'aria-activedescendant': rows ? rowId(view.id, view.selected) : undefined,
  } as const;
};

/** Where the list goes in the New agent card, from the edges of its task: under its first line. */
const IN_TASK = { top: 42, side: 8 };

/**
 * The list over the message box `field`, or under it where there is more room; `inTask`, within the New agent card's
 * task `box`, under the line typed on.
 */
export function SkillList({ view, field, box, compact = false, inTask = false }: { view: SkillListView; field: RefObject<HTMLElement | null>; box: RefObject<HTMLElement | null>; compact?: boolean; inTask?: boolean }) {
  const [side, setSide] = useState<'top' | 'bottom'>();
  /** How far the robots on the box stand over it, px. */
  const [robots, setRobots] = useState(0);
  const [late, setLate] = useState(false);
  useLayoutEffect(() => {
    const at = field.current?.getBoundingClientRect();
    setSide(at !== undefined && window.innerHeight - at.bottom > at.top ? 'bottom' : 'top');
  }, [field]);
  useLayoutEffect(() => {
    const row = field.current?.querySelector('.subagent-row')?.getBoundingClientRect();
    setRobots(row === undefined ? 0 : field.current!.getBoundingClientRect().top - row.top);
  });
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), READING_SHOWS_MS);
    return () => clearTimeout(timer);
  }, []);
  const [line] = useState<Measured>(() => ({
    getBoundingClientRect: () => {
      const at = box.current?.getBoundingClientRect() ?? new DOMRect();
      return new DOMRect(at.x + IN_TASK.side, at.y + IN_TASK.top, at.width - 2 * IN_TASK.side, 0);
    },
  }));
  const lineRef = useRef<Measured | null>(line);
  if (side === undefined || (view.state === 'loading' && !late)) return null;
  const stay = (event: Event) => event.preventDefault();
  return (
    <AnchoredPopover
      anchor={{ measured: inTask ? lineRef : field }}
      open
      onOpenChange={(open) => !open && view.onClose()}
      side={inTask ? 'bottom' : side}
      sideOffset={inTask ? 0 : side === 'top' && robots > 0 ? robots + 8 : 7}
      className={cx('skill-pop', compact && 'skill-pop-compact', inTask && 'skill-pop-task')}
      aria-label="Skills and commands"
      // The keyboard stays in the message box throughout.
      onOpenAutoFocus={stay}
      onCloseAutoFocus={stay}
      onPointerDownOutside={(event) => {
        if (field.current?.contains(event.target as Node | null) || pressedIn(event, field.current)) event.preventDefault();
      }}
      onEscapeKeyDown={(event) => {
        // The box hears Esc itself, and leaves an input method its own.
        event.preventDefault();
        if (document.activeElement !== box.current) view.onClose();
      }}
    >
      <SkillListCard view={view} />
    </AnchoredPopover>
  );
}

/** Whether a press outside the list, as Radix tells of one, was inside `element`. */
function pressedIn(event: Event, element: HTMLElement | null): boolean {
  const pressed = (event as CustomEvent<{ originalEvent?: Event } | null>).detail?.originalEvent?.target;
  return pressed instanceof Node && element !== null && element.contains(pressed);
}

/** What the list says in place of rows, for a screen reader; '' while it has some, or is shut. */
export function listSays(view: SkillListView | undefined): string {
  if (view === undefined) return '';
  if (view.state === 'loading') return 'Reading this agent’s skills…';
  const claude = view.harness === 'claude';
  if (view.state === 'failed') return `Couldn’t read the skills. Type ${claude ? '' : `${SIGNS.codex} and `}the whole name and it still works.`;
  if (view.state === 'empty' && view.typed === '') return `No skills in this project yet.${claude ? ' Claude Code’s own commands still work.' : ''}`;
  return view.rows.length === 0 ? `No skill or command matches /${view.typed}. ${view.sends ? 'Enter sends it as it is.' : 'It would go as plain text.'}` : '';
}

/** Reads out what the list says. It is there before the list is: words that come with their region often go unread. */
export const SkillListSays = ({ view }: { view: SkillListView | undefined }) => (
  <span className="visually-hidden" role="status">
    {listSays(view)}
  </span>
);

/** What the list's card holds: its rows and the panel, or why there are none. */
export function SkillListCard({ view }: { view: SkillListView }) {
  const { id, harness, sends, state, rows, selected, typed } = view;
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!view.byKey || list.current === null) return;
    // The heading shows again with the first row.
    if (selected === 0) list.current.scrollTop = 0;
    else list.current.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [selected, view.byKey, typed]);
  const entry = rows[selected]?.entry;
  return (
    // A press in it leaves the keyboard in the box, and is not one on the tile the box may sit in.
    <div className="skill-card" onMouseDown={(event) => event.preventDefault()} onClick={(event) => event.stopPropagation()}>
      {state === 'loading' && (
        <p className="skill-note">
          <Spinner /> Reading this agent’s skills…
        </p>
      )}
      {state === 'failed' && (
        <div className="skill-note">
          <span>
            <b>Couldn’t read the skills.</b> Type {harness === 'codex' && `${SIGNS.codex} and `}the whole name and it still works.
          </span>
          <Button size="xs" variant="secondary" onClick={view.onRetry}>
            Try again
          </Button>
        </div>
      )}
      {state === 'empty' && typed === '' && (
        <p className="skill-note">
          <span>
            <b>No skills in this project yet.</b>{harness === 'claude' && ' Claude Code’s own commands still work.'}
          </span>
        </p>
      )}
      {(state === 'ready' || (state === 'empty' && typed !== '')) && entry === undefined && (
        <p className="skill-note">
          <span>
            No skill or command matches <b>/{typed}</b>. {sends ? 'Enter sends it as it is.' : 'It would go as plain text.'}
          </span>
        </p>
      )}
      {entry !== undefined && (
        <div className="skill-cols">
          <div ref={list} className="skill-rows" role="listbox" id={listId(id)} aria-label="Skills and commands">
            {rows.map((row, at) => (
              // Two of a Codex agent's may share a name.
              <Fragment key={at}>
                {row.group !== undefined && row.group !== rows[at - 1]?.group && (
                  <div className="skill-heading" role="presentation">
                    {row.group}
                  </div>
                )}
                <Row id={rowId(id, at)} row={row} selected={at === selected} about={at === selected ? aboutIds(id, entry) : undefined} onSelect={() => view.onSelect(at)} onPick={() => view.onPick(at)} />
              </Fragment>
            ))}
          </div>
          <Panel id={id} entry={entry} harness={RUNNERS[harness]} uses={view.uses.get(entry.name) ?? 0} />
        </div>
      )}
    </div>
  );
}

/** The parts of the panel a screen reader reads with the row picked out: what it does, and that it hides another. */
const aboutId = (id: string) => `${id}-about`;
const warningId = (id: string) => `${id}-warning`;
const aboutIds = (id: string, entry: SkillEntry) => [entry.description !== null && aboutId(id), entry.hidesProject && warningId(id)].filter(Boolean).join(' ') || undefined;

function Row({ id, row: { entry, mark }, selected, about, onSelect, onPick }: { id: string; row: SkillRow; selected: boolean; about?: string; onSelect(): void; onPick(): void }) {
  const Icon = ICONS[entry.source];
  const split = ownStart(entry.name);
  return (
    <div id={id} className="skill-row" role="option" aria-selected={selected} aria-describedby={about} onPointerMove={selected ? undefined : onSelect} onClick={onPick}>
      <span className="skill-name">
        {split > 0 && (
          <span className="skill-plugin">
            <Marked text={entry.name} from={0} to={split} mark={mark} />
          </span>
        )}
        <span className="skill-own">
          <Marked text={entry.name} from={split} to={entry.name.length} mark={mark} />
        </span>
      </span>
      <span className="skill-source" title={sourceWords(entry)}>
        <Icon aria-hidden />
      </span>
    </div>
  );
}

/** The letters of `text` from one place to another, those of them that were typed marked. */
function Marked({ text, from, to, mark }: { text: string; from: number; to: number; mark: SkillRow['mark'] }) {
  const start = Math.min(to, Math.max(from, mark?.start ?? to));
  const end = Math.min(to, Math.max(start, mark?.end ?? to));
  return (
    <>
      {text.slice(from, start)}
      {end > start && <mark>{text.slice(start, end)}</mark>}
      {text.slice(end, to)}
    </>
  );
}

const sentence = (text: string) => (/[.!?…。]$/u.test(text) ? text : `${text}.`);

/** What the entry picked out is: its whole name, what it does, what it expects and whose it is. */
function Panel({ id, entry, harness, uses }: { id: string; entry: SkillEntry; harness: string; uses: number }) {
  const about = entry.source === 'terminal' ? 'Opens a screen that only Terminal has. Enter switches to Terminal and types it there for you.' : entry.description;
  const own = entry.name.slice(ownStart(entry.name));
  return (
    <div className="skill-panel">
      <div className="skill-full">
        {entry.sign}
        {entry.name}
      </div>
      {about !== null && (
        <p id={aboutId(id)} className="skill-about">
          {sentence(about)}
        </p>
      )}
      {entry.hidesProject && (
        <p id={warningId(id)} className="skill-warning">
          {harness} runs yours, so the project’s own {entry.sign}{own} can’t be reached. Rename one to have both.
        </p>
      )}
      <dl className="skill-facts">
        {entry.expects !== null && (
          <>
            <dt>Expects</dt>
            <dd>{entry.expects}</dd>
          </>
        )}
        <dt>From</dt>
        <dd>{sourceWords(entry)}</dd>
        {uses > 0 && (
          <>
            <dt>Used</dt>
            <dd>{uses === 1 ? 'Once' : `${uses} times`}</dd>
          </>
        )}
      </dl>
      {entry.expects !== null && (
        <div className="skill-example">
          {entry.sign}{entry.name} <span>{entry.expects}</span>
        </div>
      )}
      <div className="skill-keys" aria-hidden>
        <span>↑↓ move</span>
        <span>↵ pick</span>
        <span>esc close</span>
      </div>
    </div>
  );
}

/** The box's words laid under it, in the box's own classes so that each letter is where the box has it: the name they start with coloured, and what it expects until that is typed. */
export function SkillInk({ text, led, className, ref }: { text: string; led: SkillEntry; className: string; ref: RefObject<HTMLDivElement | null> }) {
  const length = led.name.length + 1;
  const rest = text.slice(length);
  return (
    <div ref={ref} aria-hidden className={cx('ui-input composer-ink', className)}>
      <span className="composer-skill">{text.slice(0, length)}</span>
      {rest}
      {rest.trim() === '' && led.expects !== null && (
        <span className="composer-expects">
          {rest === '' && ' '}
          {led.expects}
        </span>
      )}
      {/* A line just begun is as tall here as in the box. */}
      {rest.endsWith('\n') && '\n'}
    </div>
  );
}
