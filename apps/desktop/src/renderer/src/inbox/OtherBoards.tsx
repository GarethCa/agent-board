import { useState } from 'react';
import { REQUEST_WORDS, type Agent, type Board } from '@agent-board/daemon/protocol';
import { BellOff, ChevronDown, ChevronRight } from 'lucide-react';
import type { BoardNeeds } from '../../../shared/needs-you-boards';
import { BoardDot } from '../chrome/BoardDot';
import { Badge, Button, Popover } from '../ui';

/** The inbox's heading: Needs you, with the board's name when there are boards to tell it from. */
export const inboxTitle = (boardName: string | undefined): string => (boardName === undefined ? 'Needs you' : `Needs you · ${boardName}`);

const needWords = (count: number): string => `${count} need${count === 1 ? 's' : ''} you`;

/** A board's count: in the waiting colour, or grey on a muted board, which reaches you no other way. */
function BoardCount({ board, count }: { board: Board; count: number }) {
  return (
    <Badge tone={board.muted ? 'neutral' : 'attention'} aria-label={needWords(count)}>
      {count}
    </Badge>
  );
}

/** A board's name, and on a muted one its bell crossed out. */
function BoardName({ board }: { board: Board }) {
  return (
    <>
      <BoardDot board={board} />
      <span className="ui-row-name">{board.muted ? `${board.name} · muted` : board.name}</span>
    </>
  );
}

/**
 * The other boards anyone waits on, as "+N elsewhere" opens them: each board that isn't muted with its count and,
 * under it, its waiting agents, which open on their board; then, apart and grey, the muted ones, with their counts only.
 */
export function ElsewhereList({ elsewhere, onOpen }: { elsewhere: readonly BoardNeeds[]; onOpen(agent: Agent): void }) {
  const loud = elsewhere.filter(({ board }) => !board.muted);
  const muted = elsewhere.filter(({ board }) => board.muted);
  return (
    <section className="elsewhere" data-testid="needs-you-elsewhere" aria-label="Other boards">
      <h2 className="ui-section-label elsewhere-head">Other boards</h2>
      <ul className="elsewhere-boards">
        {loud.map(({ board, waiting }) => (
          <li key={board.id} data-testid="elsewhere-board" data-id={board.id}>
            <div className="ui-row elsewhere-board">
              <BoardName board={board} />
              <span className="ui-row-end">
                <BoardCount board={board} count={waiting.length} />
              </span>
            </div>
            <ul className="elsewhere-agents" aria-label={`Waiting on ${board.name}`}>
              {waiting.map(({ agent, kind }) => (
                <li key={agent.sessionId}>
                  <button type="button" className="ui-row elsewhere-agent" data-testid="elsewhere-agent" title={`Open ${agent.name} on ${board.name}`} onClick={() => onOpen(agent)}>
                    <span className="ui-row-name">{agent.name}</span>
                    <span className="ui-row-meta">{REQUEST_WORDS[kind].says}</span>
                  </button>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      {muted.length > 0 && (
        <>
          {loud.length > 0 && <hr className="elsewhere-rule" />}
          <ul className="elsewhere-boards">
            {muted.map(({ board, waiting }) => (
              <li key={board.id} data-testid="elsewhere-board" data-id={board.id} data-muted>
                <div className="ui-row elsewhere-board">
                  <BoardName board={board} />
                  <span className="ui-row-end">
                    <BellOff className="elsewhere-muted" aria-label="Muted" />
                    <BoardCount board={board} count={waiting.length} />
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/**
 * "+N elsewhere", beside the Needs-you pill: how many wait on the other boards that aren't muted. It opens their list
 * (`ElsewhereList`). With none waiting there, or one board, it isn't there.
 */
export function ElsewhereButton({ elsewhere, count, onOpen }: { elsewhere: readonly BoardNeeds[]; count: number; onOpen(agent: Agent): void }) {
  const [open, setOpen] = useState(false);
  if (count === 0) return null;
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      aria-label="Needs you on other boards"
      align="end"
      className="elsewhere-popover"
      content={
        <ElsewhereList
          elsewhere={elsewhere}
          onOpen={(agent) => {
            setOpen(false);
            onOpen(agent);
          }}
        />
      }
    >
      <Button size="sm" variant="ghost" className="needs-you-elsewhere" data-testid="needs-you-elsewhere-count" data-count={count} aria-label={`${needWords(count)} on other boards`}>
        +{count} elsewhere
      </Button>
    </Popover>
  );
}

/**
 * The inbox's last group, folded at first: a line for each other board anyone waits on, with its count (grey on a muted
 * one), which shows that board. Its count is `count`, the boards' that aren't muted, as "+N elsewhere" counts.
 */
export function OtherBoardsGroup({ elsewhere, count, onOpenBoard, initiallyOpen = false }: { elsewhere: readonly BoardNeeds[]; count: number; onOpenBoard(board: Board): void; initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  if (elsewhere.length === 0) return null;
  return (
    <section className="inbox-group inbox-other-boards" data-testid="inbox-other-boards" aria-label="Other boards">
      <h3 className="inbox-group-head">
        <button type="button" className="inbox-other-boards-toggle" aria-expanded={open} onClick={() => setOpen((shown) => !shown)}>
          {open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
          <span className="inbox-group-name">Other boards</span>
          {count > 0 && (
            <span className="inbox-group-count" aria-label={`${count} waiting`}>
              {count}
            </span>
          )}
        </button>
      </h3>
      {open && (
        <ul className="inbox-other-boards-rows">
          {elsewhere.map(({ board, waiting }) => (
            <li key={board.id} data-muted={board.muted || undefined}>
              <button type="button" className="ui-row inbox-other-board" data-testid="inbox-other-board" data-id={board.id} title={`Show ${board.name}`} onClick={() => onOpenBoard(board)}>
                <BoardName board={board} />
                <span className="ui-row-end">
                  {board.muted && <BellOff className="elsewhere-muted" aria-label="Muted" />}
                  <BoardCount board={board} count={waiting.length} />
                  <ChevronRight aria-hidden />
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
