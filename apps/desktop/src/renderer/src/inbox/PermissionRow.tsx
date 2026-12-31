import type { Agent, PermissionPrompt, PromptQuestion } from '@agent-board/daemon/protocol';
import { SquareArrowOutUpRight } from 'lucide-react';
import { Button, ErrorText } from '../ui';
import { useAction } from '../use-action';
import { secondsLeft, waitsOnBoard } from '../../../shared/needs-you';
import { permissionSentence } from '../../../shared/permission-sentence';
import { DialogQuickAsk } from '../board/DialogQuickAsk';
import { dialogStatus, isDialogPrompt } from '../board/quick-ask';
import { PlanPromptRow } from './PlanPromptRow';
import { popUpViewKey, setChosenView } from '../session/session-view';
import { AskedRowInput, NoInput, useAskedLine } from './AskedInput';
import { AnswerGroup } from './AnswerGroup';
import { AnswerKey } from './answer-key';

interface PermissionRowProps {
  agent: Agent;
  prompt: PermissionPrompt;
  now: number;
  /** Opens the agent's window, where Claude's question dialog takes the answers. */
  onOpen?(): void;
}

/**
 * One permission prompt of the agent's, with Allow and Deny while the daemon holds its hook, counting down to the
 * terminal taking over where the terminal waits on a short hold (not where it asks at the same time, as Claude does, nor
 * where only the board asks, which offers the terminal instead). The tool input is clamped
 * to a line so the buttons stay in view, and opens in place; drawn by the inbox and the Captain's panel alike.
 */
export function PermissionRow(props: PermissionRowProps) {
  const { agent, prompt, onOpen } = props;
  // Claude's question dialog: answered here while the board can, else read only (a subagent's, or unreadable).
  if (isDialogPrompt(prompt) && dialogStatus(prompt) !== 'terminal') return <DialogQuickAsk sessionId={agent.sessionId} name={agent.name} prompt={prompt} onOpen={onOpen} />;
  if (prompt.questions !== null) return <QuestionsRow agent={agent} questions={prompt.questions} onOpen={onOpen} />;
  if (prompt.plan !== null) return <PlanPromptRow agent={agent} prompt={prompt} plan={prompt.plan} onOpen={onOpen} />;
  return <ToolPermissionRow {...props} />;
}

/**
 * Claude's question tool's call the board can't answer: its questions, each with its options and
 * the "Other" answer the dialog always offers, to read. Only the agent's own dialog answers them (a subagent's, one
 * whose questions can't all be read, or its hold over), so the row has no Allow: it opens the agent.
 */
function QuestionsRow({ agent, questions, onOpen }: { agent: Agent; questions: PromptQuestion[]; onOpen?(): void }) {
  return (
    <div className="inbox-prompt inbox-questions" data-testid="inbox-questions">
      {questions.map(({ question, header, options, multiSelect }, index) => (
        <div key={index} className="inbox-question" data-testid="inbox-question">
          <p className="inbox-ask-question">
            {header !== '' && <span className="inbox-question-header">{header}</span>}
            {question}
          </p>
          <ul className="inbox-question-options" aria-label={multiSelect ? 'Its options: pick any' : 'Its options: pick one'}>
            {options.map((option) => (
              <li key={option.label} data-testid="inbox-question-option" title={option.description || undefined}>
                {option.label}
              </li>
            ))}
            <li className="inbox-question-other">Other: in your own words</li>
          </ul>
        </div>
      ))}
      <div className="inbox-item-actions">
        {onOpen !== undefined ? (
          <Button size="sm" variant="primary" icon={<SquareArrowOutUpRight />} aria-label={`Open ${agent.name} to answer its questions`} onClick={onOpen}>
            Open the agent to answer
          </Button>
        ) : (
          <p className="inbox-item-note">Open the agent to answer its questions.</p>
        )}
      </div>
    </div>
  );
}

function ToolPermissionRow({ agent, prompt, now, onOpen }: PermissionRowProps) {
  const { busy, error, run } = useAction();
  const line = useAskedLine(permissionSentence(prompt));
  const decide = (behavior: 'allow' | 'deny') =>
    run(() => window.agentBoard.agents.decidePermission(agent.sessionId, prompt.id, { behavior }));
  const answerInTerminal = () =>
    run(
      () => window.agentBoard.agents.releasePermission(agent.sessionId, prompt.id),
      () => {
        // Its window opens on the terminal, not on a chat view picked before: its own, and its huddle's pop-up.
        setChosenView(agent.sessionId, 'terminal');
        if (agent.huddleChat || agent.huddle !== null) setChosenView(popUpViewKey({ sessionId: agent.huddle ?? agent.sessionId }, true), 'terminal');
        onOpen?.();
      },
    );
  return (
    <div className="inbox-prompt" data-testid="inbox-prompt" data-held={prompt.heldUntil !== null}>
      <p className="inbox-item-tool">
        {prompt.subagent ? `Its ${prompt.subagent.type} subagent wants` : 'Wants'} to use <strong>{prompt.toolName}</strong>
      </p>
      {line.text === '' ? <NoInput /> : <AskedRowInput line={line} />}
      {line.long && (
        <Button size="sm" variant="ghost" className="inbox-item-expand" aria-expanded={line.open} onClick={line.toggle}>
          {line.open ? 'Show less' : 'Show all'}
        </Button>
      )}
      {prompt.heldUntil !== null ? (
        <AnswerGroup className="inbox-item-actions">
          {waitsOnBoard(prompt) && onOpen !== undefined && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={answerInTerminal}>
              Answer in the terminal
            </Button>
          )}
          {!prompt.asksInTerminal && !waitsOnBoard(prompt) && (
            <span className="inbox-prompt-countdown" title="Then its terminal asks instead">
              {secondsLeft(prompt, now)} s
            </span>
          )}
          <Button size="sm" variant="danger" disabled={busy} aria-label={`Deny ${prompt.toolName} for ${agent.name}`} data-answer="2" onClick={() => decide('deny')}>
            Deny
            <AnswerKey n={2} />
          </Button>
          <Button size="sm" variant="primary" disabled={busy} aria-label={`Allow ${prompt.toolName} for ${agent.name}`} data-answer="1" onClick={() => decide('allow')}>
            Allow
            <AnswerKey n={1} />
          </Button>
        </AnswerGroup>
      ) : (
        <p className="inbox-item-note">Asking in its terminal now: open it to answer.</p>
      )}
      {error && <ErrorText>{error}</ErrorText>}
    </div>
  );
}
