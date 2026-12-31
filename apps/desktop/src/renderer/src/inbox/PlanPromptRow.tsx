// Claude's plan approval (its plan tool's permission prompt) in Needs you and the Captain's panel, in
// Claude's own words (P1). Each button answers its held hook as the same choice in Claude's dialog would.
import { useState } from 'react';
import { SquareArrowOutUpRight } from 'lucide-react';
import type { Agent, PermissionDecision, PermissionPrompt, PlanSent } from '@agent-board/daemon/protocol';
import { Button, ErrorText } from '../ui';
import { Markdown } from '../session/Markdown';
import { keepPlanning, planChoices, planGlimpse, planTitle } from '../../../shared/claude-plan';
import { useAction } from '../use-action';
import { AnswerGroup } from './AnswerGroup';

const openLink = (url: string) => void window.agentBoard.trackers.openLink(url).catch(() => undefined);

/**
 * What became of a plan answered from the board (`PermissionPrompt.planSent`): sent, while Claude takes it; or kept
 * open, when Claude hasn't moved on from its dialog, which its terminal must answer then.
 */
function PlanSentNote({ sent, onOpen }: { sent: PlanSent; onOpen: (() => void) | undefined }) {
  if (!sent.keptOpen) {
    return (
      <p className="quick-ask-note" data-testid="plan-sent">
        Sent to its dialog. Waiting for Claude to take it.
      </p>
    );
  }
  return (
    <p className="quick-ask-note" data-testid="plan-kept-open" data-bad>
      Claude kept its dialog open. Answer it in its terminal.
      {onOpen !== undefined && (
        <Button size="xs" variant="ghost" icon={<SquareArrowOutUpRight />} onClick={onOpen}>
          Open
        </Button>
      )}
    </p>
  );
}

/**
 * "‹agent› has a plan for you": its title and first lines, Read the plan to show it all, read only, and Claude's
 * choices. No, keep planning… opens a field for what to change. `onOpen` opens the agent, where its terminal has the
 * choices the hook can't give. `read` shows the whole plan from the start, as Read the plan does.
 */
export function PlanPromptRow({ agent, prompt, plan, onOpen, read = false }: { agent: Agent; prompt: PermissionPrompt; plan: string; onOpen?(): void; read?: boolean }) {
  const { busy, error, run } = useAction();
  const decide = (decision: PermissionDecision) => run(() => window.agentBoard.agents.decidePermission(agent.sessionId, prompt.id, decision));
  const [all, setAll] = useState(read);
  const [changing, setChanging] = useState(false);
  const [words, setWords] = useState('');
  const title = planTitle(plan);
  const glimpse = planGlimpse(plan);
  return (
    <div className="inbox-prompt inbox-plan" data-testid="inbox-plan" data-held={prompt.heldUntil !== null}>
      <p className="inbox-row-what">
        {prompt.subagent ? `Its ${prompt.subagent.type} subagent has a plan for you` : `${agent.name} has a plan for you`}
      </p>
      <div className="inbox-plan-text" data-testid="inbox-plan-text" data-open={all || undefined}>
        {all ? (
          <Markdown text={plan} onOpenLink={openLink} />
        ) : (
          <>
            {title !== '' && <p className="inbox-plan-title">{title}</p>}
            {glimpse !== '' && <Markdown text={glimpse} onOpenLink={openLink} />}
          </>
        )}
      </div>
      <Button size="sm" variant="ghost" className="inbox-item-expand" aria-expanded={all} onClick={() => setAll(!all)}>
        {all ? 'Show less' : 'Read the plan'}
      </Button>
      {prompt.planSent !== undefined ? (
        <PlanSentNote sent={prompt.planSent} onOpen={onOpen} />
      ) : prompt.heldUntil === null ? (
        <p className="inbox-item-note">Asking in its terminal now: open it to answer.</p>
      ) : changing ? (
        <>
          <textarea
            className="inbox-plan-change"
            aria-label="What to change"
            placeholder="What to change"
            rows={2}
            autoFocus
            value={words}
            onChange={(event) => setWords(event.target.value)}
          />
          <AnswerGroup key="changing" className="inbox-item-actions">
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => setChanging(false)}>
              Cancel
            </Button>
            <Button size="sm" variant="primary" disabled={busy} onClick={() => decide(keepPlanning(words))}>
              Keep planning
            </Button>
          </AnswerGroup>
        </>
      ) : (
        <>
          <AnswerGroup key="choices" className="inbox-item-actions">
            {planChoices(prompt.sessionGrant).map((choice) => (
              <Button key={choice.label} size="sm" variant={choice.primary ? 'primary' : 'secondary'} disabled={busy} onClick={() => decide(choice.decision)}>
                {choice.label}
              </Button>
            ))}
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => setChanging(true)}>
              No, keep planning…
            </Button>
          </AnswerGroup>
          <p className="quick-ask-where" data-testid="plan-where">
            Clear context or bypass permissions:{' '}
            {onOpen !== undefined ? (
              <button type="button" className="quick-ask-link" onClick={onOpen}>
                in its terminal
              </button>
            ) : (
              'in its terminal'
            )}
          </p>
        </>
      )}
      {error !== undefined && <ErrorText>{error}</ErrorText>}
    </div>
  );
}
