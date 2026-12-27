import { memo, useState } from 'react';
import { Asterisk, Bot, CircleX } from 'lucide-react';
import { toolKind, toolLine, type ChatItem, type SubagentMessage, type ToolCall } from './chat';
import { chipLabel, chipParts, openChip, openingChip, opens, type Chip, type WorkRun } from './chat-chips';
import { callName, callStatus, CallOutcome, ToolIcon, useChatSetting } from './chat-parts';
import { Beat, CallDetail, RunRow, thoughtFor, WorkRunStream } from './ChatStream';
import { ShellBadge, useCallShell } from './ShellBadge';

/**
 * The conversation in the Chips look: its words as in the stream, and each stretch of work between them a row of small
 * chips, one a thought, call or message between agents, that wraps. A chip opens what it did below its row.
 */
export const ChipsStream = memo(function ChipsStream({ items }: { items: ChatItem[] }) {
  return <WorkRunStream items={items} Run={ChipRun} />;
});

/** A stretch of work: its rows of chips, and its plans and questions each on its own line. The live call is left to the live state. */
function ChipRun({ run, going }: { run: WorkRun; going: boolean }) {
  const { liveCallId } = useChatSetting();
  // Only its newest calls can still be running: one left without a result before them stopped.
  const newest = run.items.at(-1);
  const running = going && newest?.kind === 'tools' ? newest.rows : [];
  return chipParts(run.items, liveCallId).map((part) =>
    part.kind === 'alone' ? (
      <Beat key={part.key} part="act">
        <RunRow row={part.call} going={running.includes(part.call)} />
      </Beat>
    ) : (
      <Beat key={part.key} part="act">
        <ChipRow chips={part.chips} running={running} />
      </Beat>
    ),
  );
}

/** A row of chips, one of them open at a time: opening one closes the one that was. */
function ChipRow({ chips, running }: { chips: Chip[]; running: readonly (ToolCall | SubagentMessage)[] }) {
  const { runs = 'auto', toggled, onToggle } = useChatSetting();
  // A subagent's own conversation keeps its clicks to itself.
  const [own, setOwn] = useState<ReadonlyMap<string, boolean>>(new Map());
  const clicked = (key: string) => (onToggle ? toggled : own)?.get(key);
  const keys = chips.filter(opens).map((chip) => chip.key);
  const shown = openChip(keys, runs, clicked);
  const onOpen = (key: string, open: boolean) => {
    const changes = open ? openingChip(keys, runs, clicked, key) : [[key, false] as [string, boolean]];
    if (onToggle) for (const [changed, to] of changes) onToggle(changed, to);
    else setOwn((current) => new Map([...current, ...changes]));
  };
  return (
    <div className="chat-chips" data-testid="chat-chips">
      {chips.map((chip) => (
        <ChipOf key={chip.key} chip={chip} going={chip.kind === 'call' && running.includes(chip.call)} open={chip.key === shown} setOpen={(open) => onOpen(chip.key, open)} />
      ))}
    </div>
  );
}

interface Opening {
  open: boolean;
  setOpen(open: boolean): void;
}

function ChipOf({ chip, going, ...opening }: { chip: Chip; going: boolean } & Opening) {
  switch (chip.kind) {
    case 'call':
      return <CallChip call={chip.call} going={going} {...opening} />;
    case 'thinking':
      return <ThinkingChip item={chip.item} {...opening} />;
    case 'message':
      return <MessageChip message={chip.message} {...opening} />;
  }
}

// What a chip opens to follows the whole row (`order` in `chat-looks.css`), so the row stays as it was.

function CallChip({ call, going, open, setOpen }: { call: ToolCall; going: boolean } & Opening) {
  const status = callStatus(call, going);
  const shell = useCallShell(call.id);
  const { detail, outcome } = toolLine(call);
  // Only what a chip has room for: a change's counts, and a call that is running or stopped short.
  const said = shell === undefined && (status !== 'done' || outcome.tone === 'diff');
  const chip = (
    <button
      type="button"
      className="chat-chip"
      data-testid="chat-chip"
      data-kind={toolKind(call.name)}
      data-status={status}
      data-call={call.id}
      data-at={call.at}
      aria-expanded={open}
      title={[callName(call), detail].filter(Boolean).join(' ')}
      onClick={() => setOpen(!open)}
    >
      {status === 'failed' ? <CircleX className="chat-tool-icon" aria-hidden /> : <ToolIcon name={call.name} />}
      <span className="chat-chip-label">{chipLabel(call)}</span>
      {said && <CallOutcome call={call} status={status} />}
    </button>
  );
  return (
    <>
      {shell === undefined ? (
        chip
      ) : (
        <span className="shell-chip-pair">
          {chip}
          <ShellBadge shell={shell} />
        </span>
      )}
      {open && (
        <div className="chat-chip-detail chat-call-body" data-opened={call.id}>
          <CallDetail call={call} />
        </div>
      )}
    </>
  );
}

function ThinkingChip({ item, open, setOpen }: { item: Extract<ChatItem, { kind: 'thinking' }> } & Opening) {
  const label = (
    <>
      <Asterisk className="chat-tool-icon" aria-hidden />
      <span className="chat-chip-label">{thoughtFor(item.ms)}</span>
    </>
  );
  if (item.text === '')
    return (
      <span className="chat-chip" data-testid="chat-thinking" data-kind="thinking" data-at={item.at}>
        {label}
      </span>
    );
  return (
    <>
      <button type="button" className="chat-chip" data-testid="chat-thinking" data-kind="thinking" data-at={item.at} aria-expanded={open} onClick={() => setOpen(!open)}>
        {label}
      </button>
      {open && <p className="chat-chip-detail chat-thought">{item.text}</p>}
    </>
  );
}

function MessageChip({ message, open, setOpen }: { message: SubagentMessage } & Opening) {
  const said = message.text === '' ? `handed a task to ${message.to}` : message.text;
  return (
    <>
      <button type="button" className="chat-chip" data-testid="chat-subagent-message" data-kind="subagent" aria-expanded={open} title={said} onClick={() => setOpen(!open)}>
        <Bot className="chat-tool-icon" aria-hidden />
        <span className="chat-chip-label">
          {message.from} → {message.to}
        </span>
      </button>
      {open && <p className="chat-chip-detail chat-thought">{said}</p>}
    </>
  );
}
