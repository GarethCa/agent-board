import type { Agent, PermissionPrompt, PromptQuestion } from '@agent-board/daemon/protocol';
import { Clock, SquareArrowOutUpRight } from 'lucide-react';
import { Button, ErrorText } from '../ui';
import { useAction } from '../use-action';
import { useSimplified } from '../design';
import { permissionWaitLine, secondsLeft, waitsOnBoard } from '../../../shared/needs-you';
import { permissionSentence } from '../../../shared/permission-sentence';
import { GrantRule, PermissionButtons, lowerFirst, usePermissionDecision } from './permission-decision';
import { DialogQuickAsk } from '../board/DialogQuickAsk';
import { dialogStatus, isDialogPrompt } from '../board/quick-ask';
import { PlanPromptRow } from './PlanPromptRow';
import { popUpViewKey, setChosenView } from '../session/session-view';
import { AskedRowInput, NoInput, useAskedLine } from './AskedInput';
import { AnswerKey } from './answer-key';

interface PermissionRowProps {
  agent: Agent;
  prompt: PermissionPrompt;
  now: number;
  /** Shows the agent, where the harness asks once Review… lets it; without it a destructive call has Deny alone. */
  onReview?(): void;
  /** Opens the agent's window, where Claude's question dialog takes the answers; `onReview` where this isn't given. */
  onOpen?(): void;
}

/**
 * One permission prompt of the agent's, with Allow and Deny while the daemon holds its hook, counting down to the
 * terminal taking over where the terminal waits on a short hold (not where it asks at the same time, as Claude does, nor
 * where only the board asks, which offers the terminal instead). The tool input is clamped
 * to a line so the buttons stay in view, and opens in place; drawn by the inbox and the Captain's panel alike. Under
 * the Simplified design it reads as the pane's card does (`SimplifiedPermissionRow`).
 */
export function PermissionRow(props: PermissionRowProps) {
  const simplified = useSimplified();
  const { agent, prompt } = props;
  const open = props.onOpen ?? props.onReview;
  // Claude's question dialog: answered here while the board can, else read only (a subagent's, or unreadable).
  if (isDialogPrompt(prompt) && dialogStatus(prompt) !== 'terminal') return <DialogQuickAsk sessionId={agent.sessionId} name={agent.name} prompt={prompt} onOpen={open} />;
  if (prompt.questions !== null) return <QuestionsRow agent={agent} questions={prompt.questions} onOpen={open} />;
  if (prompt.plan !== null) return <PlanPromptRow agent={agent} prompt={prompt} plan={prompt.plan} onOpen={open} />;
  return simplified ? <SimplifiedPermissionRow {...props} /> : <ClassicPermissionRow {...props} />;
}

/**
 * Claude's question tool's call the board can't answer, under either design: its questions, each with its options and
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

function ClassicPermissionRow({ agent, prompt, now, onReview, onOpen }: PermissionRowProps) {
  const { busy, error, run } = useAction();
  const line = useAskedLine(permissionSentence(prompt));
  const decide = (behavior: 'allow' | 'deny') =>
    run(() => window.agentBoard.agents.decidePermission(agent.sessionId, prompt.id, { behavior }));
  const show = onReview ?? onOpen;
  const answerInTerminal = () =>
    run(
      () => window.agentBoard.agents.releasePermission(agent.sessionId, prompt.id),
      () => {
        // Its window opens on the terminal, not on a chat view picked before: its own, and its huddle's pop-up.
        setChosenView(agent.sessionId, 'terminal');
        if (agent.huddleChat || agent.huddle !== null) setChosenView(popUpViewKey({ sessionId: agent.huddle ?? agent.sessionId }, true), 'terminal');
        show?.();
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
        <div className="inbox-item-actions">
          {waitsOnBoard(prompt) && show !== undefined && (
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
        </div>
      ) : (
        <p className="inbox-item-note">Asking in its terminal now: open it to answer.</p>
      )}
      {error && <ErrorText>{error}</ErrorText>}
    </div>
  );
}

/**
 * The Simplified design's row for a prompt: the plain sentence from the pane's table, what it acts on in mono, clamped
 * to a line with Show command, or Show change, to open it, and the pane's own buttons (`PermissionButtons`), with one
 * timer line under them. A destructive call has Deny and Review… only. Return never answers it: every button needs a
 * click, or Tab and Space.
 */
function SimplifiedPermissionRow({ agent, prompt, now, onReview }: PermissionRowProps) {
  const state = usePermissionDecision(agent, prompt);
  const { call, error } = state;
  const line = useAskedLine(call);
  const who = prompt.subagent ? `Its ${prompt.subagent.type} subagent asks` : 'Asks';
  return (
    <div className="inbox-prompt" data-testid="inbox-prompt" data-held={prompt.heldUntil !== null} data-destructive={call.destructive || undefined}>
      <p className="inbox-row-what" data-testid="inbox-permission-sentence">
        {who} permission to {lowerFirst(call.sentence)}
        {call.detail === '' ? '.' : call.sentence.includes(':') ? '' : ':'}
      </p>
      {line.text === '' ? <NoInput /> : <AskedRowInput line={line} />}
      {prompt.heldUntil !== null ? (
        <>
          <GrantRule prompt={prompt} state={state} />
          <div className="inbox-item-actions">
            <PermissionButtons agent={agent} prompt={prompt} state={state} onReview={onReview} compact />
            {line.long && (
              <Button size="sm" variant="ghost" className="inbox-item-expand" aria-expanded={line.open} onClick={line.toggle}>
                {line.open ? 'Show less' : line.change === undefined ? 'Show command' : 'Show change'}
              </Button>
            )}
          </div>
          {call.destructive && (
            <p className="inbox-row-warning" data-testid="permission-warning">
              This can’t be undone.
            </p>
          )}
          <p className="inbox-row-meta" data-testid="permission-wait">
            {/* The clock only where the line counts down: a prompt its terminal asks too, or never asks by itself, has no time on it. */}
            {!prompt.asksInTerminal && !waitsOnBoard(prompt) && secondsLeft(prompt, now) > 0 && <Clock aria-hidden />}
            {permissionWaitLine(prompt, agent.name, now)}
          </p>
        </>
      ) : (
        <p className="inbox-item-note">Asking in its terminal now: open it to answer.</p>
      )}
      {error && <ErrorText>{error}</ErrorText>}
    </div>
  );
}
