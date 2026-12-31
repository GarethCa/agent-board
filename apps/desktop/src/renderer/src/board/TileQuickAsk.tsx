// The quick ask on an agent's tile: its chip, and the ask it opens beside the tile. Only a click on the chip opens it,
// never the ask arriving; esc or a click elsewhere closes it, and the answers so far stay on the ask, in the daemon.
import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AgentAsk, AskAnswer } from '@agent-board/daemon/protocol';
import { AnchoredPopover, ErrorText, type Measured } from '../ui';
import { useAction } from '../use-action';
import { AskChip, QuickAsk, type QuickAskActions, type QuickAskDrafts } from './QuickAsk';
import { firstOpen, type QuickAskData } from './quick-ask';

/** What the quick ask of the agent's ask `askId` does, through the daemon, and the last error; `onCard` once it is put on the board. */
export function useQuickAskActions(sessionId: string, askId: string, onCard?: () => void): { actions: QuickAskActions; error: string | undefined; busy: boolean } {
  const { error, run, busy } = useAction();
  // Read as each is done, not as it draws: a tile is drawn with no app around it too (the gallery, a static render).
  const actions = useMemo<QuickAskActions>(() => {
    const asks = () => window.agentBoard.asks;
    return {
      answer: (index, answer, onDone) => run(() => asks().answer(sessionId, askId, answer as AskAnswer, index), onDone),
      send: () => run(() => asks().sendAsk(sessionId, askId)),
      skip: () => run(() => asks().answer(sessionId, askId, { skip: true })),
      toCard: () => run(() => asks().askToCard(sessionId, askId), onCard),
    };
  }, [run, sessionId, askId, onCard]);
  return { actions, error, busy };
}

export function TileQuickAsk({ sessionId, name, ask }: { sessionId: string; name: string; ask: AgentAsk }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const { actions, error, busy } = useQuickAskActions(sessionId, ask.id, close);
  return (
    <AskPopover name={name} askId={ask.id} ask={ask} open={open} onOpen={setOpen} error={error}>
      {(place) => <QuickAsk key={ask.id} name={name} ask={ask} {...place} actions={actions} busy={busy} />}
    </AskPopover>
  );
}

/**
 * An ask's chip on its tile, and the popover beside the tile that it opens; `children` draws the ask in it, at the
 * question it is on, with its drafts.
 */
export function AskPopover({
  name,
  askId,
  ask,
  open,
  onOpen,
  error,
  children,
}: {
  name: string;
  askId: string;
  ask: QuickAskData;
  open: boolean;
  onOpen(open: boolean): void;
  error: string | undefined;
  children(place: { at: number; onAt(at: number): void; drafts: QuickAskDrafts }): ReactNode;
}) {
  const [at, setAt] = useState(0);
  // What is typed but not given yet, kept as the ask closes and opens again; a new ask starts with none.
  const kept = useRef<{ askId: string; drafts: QuickAskDrafts }>({ askId, drafts: new Map() });
  if (kept.current.askId !== askId) kept.current = { askId, drafts: new Map() };
  const chip = useRef<HTMLButtonElement>(null);
  // It opens beside the tile, never over it: pointed at the tile's frame, whichever corner its chip is in.
  const frame = useRef<Measured>({ getBoundingClientRect: () => (chip.current?.closest('.hybrid-tile') ?? chip.current!).getBoundingClientRect() });
  const show = (next: boolean) => {
    // It opens where the user left off: their first unanswered question, else Send.
    if (next) setAt(firstOpen(ask));
    onOpen(next);
  };
  return (
    <>
      {/* A double-click on the chip is two clicks on it, not a double-click on the tile, which opens its window. */}
      <AskChip ref={chip} ask={ask} open={open} aria-haspopup="dialog" onClick={() => show(!open)} onDoubleClick={(event) => event.stopPropagation()} />
      <AnchoredPopover
        anchor={{ measured: frame }}
        aria-label={`${name} asks`}
        side="right"
        align="start"
        sideOffset={12}
        className="quick-ask-popover"
        open={open}
        onOpenChange={show}
        // A press on its chip is the chip's own: it toggles the ask, rather than closing it to open it again.
        onPointerDownOutside={(event) => {
          if (chip.current?.contains(event.target as Node) === true) event.preventDefault();
        }}
        // The ask puts focus on its question, or its words field, itself.
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        {children({ at: Math.min(at, ask.questions.length), onAt: setAt, drafts: kept.current.drafts })}
        {error !== undefined && <ErrorText>{error}</ErrorText>}
      </AnchoredPopover>
    </>
  );
}
