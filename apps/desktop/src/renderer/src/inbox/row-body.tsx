import { useContext, useState, type FormEvent, type ReactNode } from 'react';
import { planPending, type Agent, type AgentAsk, type AgentFlag, type PlanSummary } from '@agent-board/daemon/protocol';
import { Check, ClipboardList, Copy, FolderCheck, GitPullRequest, SendHorizontal, Terminal, Timer, TriangleAlert } from 'lucide-react';
import { Button, ErrorText, IconButton, Input, Kbd, Truncate, useToast } from '../ui';
import { useAction } from '../use-action';
import { HARNESSES } from '../harness';
import { askAnsweredElsewhere, dismissal, needsYouEffort, sinceText, stepsWaitKey, waitLeft, type NeedsYouRowKind } from '../../../shared/needs-you';
import { errorMessage } from '../../../shared/errors';
import { PlanDecisionBar } from '../plan/PlanTab';
import { planSurfaceOf } from '../session/tabs';
import { requestTab } from '../session/tab-request';
import { InboxQuickAsk } from './InboxQuickAsk';
import { StepsWaitBody } from './StepsWaitBody';
import { PermissionRow } from './PermissionRow';
import { RemoveAskRow } from './RemoveAskRow';
import { KIND_TAGS } from './kind-tags';
import { useAskAnswer } from './use-ask-answer';
import { AcceptBody, ProblemBody } from './request-bodies';
import { AnswerKey, OnCard } from './answer-key';
import { AnswerGroup } from './AnswerGroup';
/**
 * What a Needs-you row says and answers, under its head: the request itself (a permission prompt, a question, a plan,
 * a steps card, changes to accept, a problem, a flag's reason) with its buttons, and a command to run outside the app.
 * The list's row and the triage card draw the same.
 */
export function RowBody({ agent, kind, lead, gated, now, onOpen }: { agent: Agent; kind: NeedsYouRowKind; lead: Agent | undefined; gated: boolean; now: number; onOpen(agent: Agent): void }) {
  const asking = agent.permissions.length > 0;
  const flag = agent.flag?.to === 'user' ? agent.flag : null;
  const open = () => onOpen(agent);
  const run = needsYouEffort({ agent, kind }) === 'out' ? agent.flag?.run : undefined;
  return (
    <>
      {kind === 'permission' && lead !== undefined && (
        <p className="inbox-item-meta">
          crew of <Truncate text={`◆ ${lead.name}`} title={lead.name} className="inbox-crew" /> · permission prompts always reach you
        </p>
      )}
      {/* A flag shows whatever else the agent asks, so a seen question never hides it. */}
      {flag !== null && kind !== 'problem' && <FlagRow agent={agent} flag={flag} now={now} />}
      {kind === 'accept' ? (
        <AcceptBody agent={agent} gated={gated} />
      ) : kind === 'problem' ? (
        <ProblemBody agent={agent} />
      ) : kind === 'flagged' ? null : asking ? (
        agent.permissions.map((prompt) => (
          // Keyed by request, so a new request never inherits an old one's error.
          <PermissionRow key={prompt.id} agent={agent} prompt={prompt} now={now} onOpen={open} />
        ))
      ) : agent.state === 'needs-permission' ? (
        <p className="inbox-item-note">Asking for permission in its terminal.</p>
      ) : agent.removeAsk ? (
        // Keyed by ask, so a new one never inherits an old one's ticks or error.
        <RemoveAskRow key={agent.removeAsk.id} agent={agent} ask={agent.removeAsk} now={now} />
      ) : agent.ask !== null ? (
        // Keyed by question, so a new one never inherits an old one's reply or error.
        agent.ask.questions.length > 1 && agent.ask.card === null ? (
          <InboxQuickAsk key={agent.ask.id} agent={agent} ask={agent.ask} />
        ) : (
          <AskRow key={agent.ask.id} agent={agent} ask={agent.ask} now={now} />
        )
      ) : planPending(agent) ? (
        <PlanRow
          key={agent.plan.id}
          agent={agent}
          plan={agent.plan}
          now={now}
          onShow={() => {
            requestTab(agent.sessionId, planSurfaceOf(agent.sessionId));
            onOpen(agent);
          }}
        />
      ) : agent.stepsWait !== null ? (
        // Keyed by its card (and a to-do's step), so a new one starts closed, and an answer keeps the stepper open.
        <StepsWaitBody key={stepsWaitKey(agent.stepsWait)} wait={agent.stepsWait} agents={[agent]} />
      ) : (
        <Answer agent={agent} />
      )}
      {run !== undefined && <OutsideCommand agent={agent} run={run} />}
    </>
  );
}

/** Each kind of row's tag: a request's as everywhere else, and the two rows only this list has. */
export const ROW_TAGS: Record<NeedsYouRowKind, { label: string; icon?: ReactNode }> = {
  ...KIND_TAGS,
  accept: { label: 'ready to accept', icon: <GitPullRequest aria-hidden /> },
  problem: { label: 'problem', icon: <TriangleAlert aria-hidden /> },
};

/**
 * I've done it: tells the agent the user ran its command, as the user's reply, then clears the flag it raised for it.
 * A reply that fails leaves the flag up.
 */
export async function reportDone(
  agent: Agent,
  run: string,
  agents: { answer(sessionId: string, text: string): Promise<unknown>; dismissFlag(sessionId: string, flagId: number): Promise<unknown> },
): Promise<void> {
  const flag = agent.flag;
  await agents.answer(agent.sessionId, `Done: ${run}`);
  if (flag !== null && dismissal({ agent, kind: 'flagged' }) === 'flag') await agents.dismissFlag(agent.sessionId, flag.id);
}

/**
 * The command a request asks the user to run outside the app, with Copy. On a triage card it is the card's answer:
 * Copy, then I've done it, which tells the agent so as the user's reply and clears its flag.
 */
function OutsideCommand({ agent, run }: { agent: Agent; run: string }) {
  const toast = useToast();
  const onCard = useContext(OnCard);
  const { busy, error, run: act } = useAction();
  const copy = () =>
    navigator.clipboard.writeText(run).then(
      () => toast.show({ tone: 'success', message: 'Copied the command.' }),
      (failure: unknown) => toast.show({ tone: 'error', message: `Could not copy the command: ${errorMessage(failure)}` }),
    );
  const done = () => act(() => reportDone(agent, run, window.agentBoard.agents));
  if (!onCard)
    return (
      <p className="inbox-item-input inbox-item-command" data-testid="inbox-command">
        <code title={run}>{run}</code>
        <IconButton size="xs" className="inbox-item-copy" icon={<Copy />} aria-label={`Copy ${agent.name}'s command`} onClick={copy} />
      </p>
    );
  return (
    <>
      <p className="inbox-item-input inbox-item-command" data-testid="inbox-command">
        <Terminal aria-hidden />
        <code title={run}>{run}</code>
      </p>
      <div className="inbox-item-actions">
        <Button size="sm" variant="secondary" icon={<Copy />} data-answer="1" aria-label={`Copy ${agent.name}'s command`} onClick={copy}>
          Copy
          <AnswerKey n={1} />
        </Button>
        <AnswerGroup key={run} label="I've done it">
          <Button size="sm" variant="primary" icon={<Check />} loading={busy} data-answer="2" data-testid="triage-done-it" title={`Tells ${agent.name}: Done: ${run}`} onClick={done}>
            I&apos;ve done it
            <AnswerKey n={2} />
          </Button>
        </AnswerGroup>
      </div>
      {error && <ErrorText>{error}</ErrorText>}
    </>
  );
}

/**
 * A question an agent asks through the board: each option a button that answers in one click (keys 1–9
 * while the card has focus), and with `freeText` a reply field and Send. A timer line says how long it waits, then
 * that it carries on without an answer, with Skip.
 */
function AskRow({ agent, ask, now }: { agent: Agent; ask: AgentAsk; now: number }) {
  const { text, setText, busy, error, answer, submit, pick } = useAskAnswer(agent.sessionId, ask);
  const elsewhere = askAnsweredElsewhere(ask);
  return (
    <form className="inbox-ask" data-testid="inbox-ask" onSubmit={submit} onKeyDown={elsewhere === undefined ? pick : undefined}>
      <p className="inbox-ask-question">{ask.question}</p>
      {elsewhere !== undefined && <p className="inbox-ask-timer">{elsewhere}</p>}
      {elsewhere === undefined && ask.options.length > 0 && (
        <AnswerGroup className="inbox-ask-options" label={`Answers for ${agent.name}`}>
          {ask.options.map((option, index) => (
            <Button key={index} size="sm" className="inbox-ask-option" disabled={busy} aria-keyshortcuts={index < 9 ? String(index + 1) : undefined} onClick={() => answer({ option: index })}>
              <Truncate text={option} />
              {index < 9 && <Kbd aria-hidden>{index + 1}</Kbd>}
            </Button>
          ))}
        </AnswerGroup>
      )}
      {ask.freeText && (
        <div className="inbox-item-actions">
          <Input
            size="sm"
            aria-label={`Reply to ${agent.name}`}
            placeholder={ask.options.length > 0 ? 'Or reply in your own words…' : 'Answer…'}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <Button type="submit" size="sm" variant="primary" loading={busy} disabled={text.trim() === ''} aria-label={`Send to ${agent.name}`}>
            Send
          </Button>
        </div>
      )}
      <p className="inbox-ask-timer">
        <Timer aria-hidden />
        <span>Waits {waitLeft(ask.expiresAt, now)}, then carries on without an answer</span>
        <span aria-hidden>·</span>
        <AnswerGroup label="Skip">
          <button type="button" className="inbox-ask-skip" disabled={busy} aria-label={`Skip ${agent.name}'s question`} onClick={() => answer({ skip: true })}>
            Skip
          </button>
        </AnswerGroup>
      </p>
      {error && <ErrorText>{error}</ErrorText>}
    </form>
  );
}

/**
 * A flag an agent raised for a look: its reason, and who it came through. It has nothing to answer: Open is the action,
 * but for Claude's trust screen, which Trust folder answers (`Agent.trustFolder`).
 */
function FlagRow({ agent, flag, now }: { agent: Agent; flag: AgentFlag; now: number }) {
  const { busy, error, run } = useAction();
  return (
    <>
      <blockquote className="inbox-item-message" data-testid="inbox-flag" title={flag.reason}>
        {flag.reason}
      </blockquote>
      <p className="inbox-item-meta">
        {flag.via !== null && (
          <>
            via <Truncate text={flag.via} className="inbox-crew" /> ·
          </>
        )}{' '}
        {HARNESSES[agent.harness].label} · {sinceText(flag.at, now)} · {agent.trustFolder !== null ? 'clears once its folder is trusted' : agent.undelivered.length > 0 ? 'clears once it is resent or cleared' : 'clears when you open it'}
      </p>
      {agent.undelivered.length > 0 && (
        <div className="inbox-item-actions">
          <Button
            size="sm"
            variant="primary"
            icon={<SendHorizontal />}
            loading={busy}
            aria-label={`Resend what was not delivered to ${agent.name}`}
            data-answer="1"
            onClick={() => run(() => window.agentBoard.agents.resendUndelivered(agent.sessionId))}
          >
            Resend
            <AnswerKey n={1} />
          </Button>
        </div>
      )}
      {agent.trustFolder !== null && (
        <AnswerGroup className="inbox-item-actions">
          <Button
            size="sm"
            variant="primary"
            icon={<FolderCheck />}
            loading={busy}
            aria-label={`Trust ${agent.name}'s folder`}
            data-answer="1"
            onClick={() => run(() => window.agentBoard.agents.trustFolder(agent.sessionId))}
          >
            Trust folder
            <AnswerKey n={1} />
          </Button>
        </AnswerGroup>
      )}
      {error && <ErrorText>{error}</ErrorText>}
    </>
  );
}

/** A plan an agent waits on: its title and version, Show plan, which opens its Plan tab, and the decision. */
function PlanRow({ agent, plan, now, onShow }: { agent: Agent; plan: PlanSummary; now: number; onShow(): void }) {
  return (
    <div className="inbox-plan" data-testid="inbox-plan">
      <div className="inbox-plan-head">
        <ClipboardList aria-hidden />
        <span className="inbox-plan-title" title={plan.title}>{plan.title}</span>
        <span className="inbox-plan-version">v{plan.version}</span>
        <Button size="sm" variant="ghost" aria-label={`Show ${agent.name}'s plan`} onClick={onShow}>
          Show plan
        </Button>
      </div>
      <PlanDecisionBar agent={agent} plan={plan} compact />
      <p className="inbox-ask-timer">
        <Timer aria-hidden />
        <span>{plan.expiresAt === null ? 'Waits for your decision' : `Waits ${waitLeft(plan.expiresAt, now)} for your decision`}</span>
      </p>
    </div>
  );
}

function Answer({ agent }: { agent: Agent }) {
  const [text, setText] = useState('');
  const { busy, error, run } = useAction();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (text.trim() !== '') run(() => window.agentBoard.agents.answer(agent.sessionId, text), () => setText(''));
  };
  return (
    <form className="inbox-item-answer" onSubmit={submit}>
      {agent.lastMessage && (
        <blockquote className="inbox-item-message" data-testid="inbox-last-message" title={agent.lastMessage}>
          {agent.lastMessage}
        </blockquote>
      )}
      <div className="inbox-item-actions">
        <Input size="sm" aria-label={`Answer ${agent.name}`} placeholder="Answer…" value={text} onChange={(event) => setText(event.target.value)} />
        <Button type="submit" size="sm" variant="primary" loading={busy} disabled={text.trim() === ''} aria-label={`Send to ${agent.name}`}>
          Send
        </Button>
      </div>
      {error && <ErrorText>{error}</ErrorText>}
    </form>
  );
}
