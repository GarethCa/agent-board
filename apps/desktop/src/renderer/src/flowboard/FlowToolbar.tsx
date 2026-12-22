// A flow board's toolbar: the main board's creation toolbar, in its place and made of its parts, with the flow tools
// where that has New agent and Shell. How a drag acts, then the steps to add, then a new flow.
import { Ban, Bot, ChevronDown, CirclePlus, Gauge, Hand, ListChecks, Plus, Signpost, Spline, Sparkles, Split, Webhook, type LucideIcon } from 'lucide-react';
import { useSimplified } from '../design';
import { PointerTools, type PointerMode } from '../chrome/toolbar-parts';
import { Button, Island, IslandSeparator, Menu, ToolButton, type MenuEntry } from '../ui';
import { ADD_HINTS, ADD_NAMES, type AddKind } from './flow-board-edit';

/** What the toolbar adds, in its order, each by the mark the legend gives it. */
const ADDS: readonly { kind: AddKind; icon: LucideIcon }[] = [
  { kind: 'source', icon: Webhook },
  { kind: 'rule', icon: Split },
  { kind: 'quickAgent', icon: Sparkles },
  { kind: 'router', icon: Signpost },
  { kind: 'limit', icon: Gauge },
  { kind: 'queue', icon: ListChecks },
  { kind: 'agent', icon: Bot },
  { kind: 'hold', icon: Hand },
  { kind: 'drop', icon: Ban },
];
/** Those with a button of their own in Classic: where items come from and what decides. Where they end is in More to add. */
const OWN_BUTTONS = 5;

/** What the toolbar adds, and to where. */
export interface FlowAdds {
  /** The name of the flow a step is added to; none when it is added in no flow. */
  into: string | undefined;
  /** Whether no step can be added now, as what is on the board isn't read. */
  blocked: boolean;
  /** Why the steps in no flow could not be read, if they could not. */
  problem: string | null;
  onAdd(kind: AddKind): void;
  onNewFlow(): void;
}

const placeOf = (into: string | undefined) => (into === undefined ? 'in no flow, until you join it to one' : `to ${into}`);

/** What adding a `kind` does now and what the step is for, or why it can't. */
export function addHint(kind: AddKind, { into, problem }: Pick<FlowAdds, 'into' | 'problem'>): string {
  if (into === undefined && problem !== null) return `Could not read the steps in no flow: ${problem}`;
  return `Add ${ADD_NAMES[kind]} ${placeOf(into)}. ${ADD_HINTS[kind]}.`.replace('….', '…');
}

/** The steps to add, as a menu's rows: all of them, or those from `first` on. */
export const addEntries = ({ blocked, onAdd }: FlowAdds, first = 0): MenuEntry[] =>
  ADDS.slice(first).map(({ kind, icon: Icon }) => ({ label: ADD_NAMES[kind], icon: <Icon />, hint: ADD_HINTS[kind], disabled: blocked, onSelect: () => onAdd(kind) }));

/** The steps that decide, which no line from a router may go to. */
const DECIDERS: ReadonlySet<AddKind> = new Set(['rule', 'quickAgent', 'router']);

/**
 * What can come after a line out that goes nowhere yet, its menu's rows: `likely` first, then every other kind of step
 * (a source never comes after one, nor another decider after a router), then joining it to a step the flow has.
 */
export function nextEntries(likely: AddKind, onAdd: (kind: AddKind) => void, onJoin: () => void, afterRouter = false): MenuEntry[] {
  const row = ({ kind, icon: Icon }: (typeof ADDS)[number]): MenuEntry => ({ label: ADD_NAMES[kind], icon: <Icon />, hint: ADD_HINTS[kind], onSelect: () => onAdd(kind) });
  const likelyRow = ADDS.find((each) => each.kind === likely)!;
  return [
    { heading: 'Likely next' },
    row(likelyRow),
    { heading: 'Or add' },
    ...ADDS.filter((each) => each.kind !== 'source' && each !== likelyRow && !(afterRouter && DECIDERS.has(each.kind))).map(row),
    'separator',
    { label: 'or join to a step already here', icon: <Spline />, onSelect: onJoin },
  ];
}

/** Every step to add in one menu: the Simplified design's, and Classic's where the top row is too narrow for the buttons. */
function AddMenu({ adds }: { adds: FlowAdds }) {
  return (
    <span className="create-toolbar-draw">
      <Menu entries={addEntries(adds)}>
        <Button variant="ghost" icon={<CirclePlus />} trailingIcon={<ChevronDown aria-hidden />} aria-label="Add" tooltip={adds.into === undefined && adds.problem !== null ? addHint('source', adds) : `Add a step ${placeOf(adds.into)}`}>
          <span className="create-toolbar-draw-word">Add</span>
        </Button>
      </Menu>
    </span>
  );
}

/** Classic's buttons for the steps, the last joined to More to add. */
function AddButtons({ adds }: { adds: FlowAdds }) {
  const tools = ADDS.slice(0, OWN_BUTTONS).map(({ kind, icon: Icon }) => (
    <ToolButton key={kind} label={ADD_NAMES[kind]} icon={<Icon />} hint={addHint(kind, adds)} disabled={adds.blocked} onClick={() => adds.onAdd(kind)} />
  ));
  return (
    <>
      {tools.slice(0, -1)}
      <div className="create-toolbar-add">
        {tools.at(-1)}
        <Menu entries={addEntries(adds, OWN_BUTTONS)} align="end">
          <ToolButton label="More to add" className="create-toolbar-add-more" icon={<ChevronDown />} hint="Add a queue, an agent, your OK or a drop" />
        </Menu>
      </div>
    </>
  );
}

interface FlowToolbarProps {
  /** How a drag acts, as on the main board. A flow board has no box select, as one thing is picked at a time: it is Select here. */
  mode: PointerMode;
  onMode(mode: PointerMode): void;
  /** What it adds; none where the flows can't be edited. */
  adds: FlowAdds | undefined;
}

export function FlowToolbar({ mode, onMode, adds }: FlowToolbarProps) {
  const simplified = useSimplified();
  return (
    <Island className="create-toolbar island-top-centre" data-testid="flow-board-tools" role="toolbar" aria-label="Edit flows">
      <PointerTools mode={mode === 'hand' ? 'hand' : 'select'} onMode={onMode} box={false} />
      {adds !== undefined && (
        <>
          <IslandSeparator />
          {simplified ? (
            <AddMenu adds={adds} />
          ) : (
            <>
              <span className="create-toolbar-drawing">
                <AddButtons adds={adds} />
              </span>
              <span className="create-toolbar-drawing-folded">
                <AddMenu adds={adds} />
              </span>
            </>
          )}
          <IslandSeparator />
          <Button variant="primary" icon={<Plus />} aria-label="New flow" tooltip="Add a flow: a lane of its own" onClick={adds.onNewFlow}>
            <span className="create-toolbar-word">New flow</span>
          </Button>
        </>
      )}
    </Island>
  );
}
