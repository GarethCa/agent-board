// What the boxes over a robot share: a subagent's icon, its colour and the line saying what it is doing.
import type { ReactNode } from 'react';
import { Bot, Check, CircleAlert, Hand, Hourglass, Square } from 'lucide-react';
import type { Subagent } from '@agent-board/daemon/protocol';
import { ToolIcon } from './chat-parts';
import { needsYou, robotWords } from './subagent-row';

export const toneOf = (subagent: Subagent) => (needsYou(subagent) ? 'needs' : subagent.state === 'failed' ? 'failed' : undefined);

export function iconOf(subagent: Subagent): ReactNode {
  if (subagent.stopped) return <Square aria-hidden />;
  if (subagent.state === 'failed') return <CircleAlert aria-hidden />;
  if (subagent.endedAt !== null) return <Check aria-hidden />;
  if (needsYou(subagent)) return <Hand aria-hidden />;
  if (subagent.state === 'rate-limited') return <Hourglass aria-hidden />;
  return subagent.doing === undefined ? <Bot aria-hidden /> : <ToolIcon name={subagent.doing.tool} />;
}

/** What it is doing, in a line. */
export function DoingLine({ subagent }: { subagent: Subagent }) {
  return (
    <span className="subagent-box-line subagent-box-doing" data-tone={toneOf(subagent)}>
      {iconOf(subagent)}
      <span>{robotWords(subagent)}</span>
    </span>
  );
}
