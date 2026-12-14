import { continuesOnCredits, pullRequestOfUrl, shortIssueId, type Agent, type PullRequestRef } from '@agent-board/daemon/protocol';
import { githubBlocked, isOpenPullRequest, mergeGateBlocked } from '@agent-board/daemon/gate-rules';
import { Coins, GitMerge, Play, Undo2 } from 'lucide-react';
import { Button, ErrorText, useToast } from '../ui';
import { useAction } from '../use-action';
import { problemKey, stillReadyToAccept } from '../../../shared/needs-you';
import { errorMessage } from '../../../shared/errors';
import { usePullRequest } from '../session/use-pull-request';
import { useGateRun } from '../gate/GatesProvider';
import { keptCleanup } from '../gate/GateControls';
import { mergedText, mergePlanText } from '../gate/gate-view';
import { useNeedsYouShows } from '../needs-you-setting';
import { useNow } from './use-now';
import { acceptLater, undoAccept, usePendingAccept } from './accept-later';
import { AnswerKey } from './answer-key';

/* The bodies of the Needs-you rows that aren't requests: changes ready to accept, and a crashed or stuck agent. */

/**
 * Changes ready to accept: its open pull request, and Accept changes, which squash-merges it at the commit shown with
 * the clean-up its zone's merges last used, `ACCEPT_AFTER_MS` after the click. Undo stops it before then; nothing ever
 * reverts a merge that has run. Accept waits for what Merge waits for (the gate, in a zone with one, and GitHub), and
 * isn't offered on someone else's pull request.
 */
export function AcceptBody({ agent, gated, onOpen }: { agent: Agent; gated: boolean; onOpen?(): void }) {
  const pr = agent.pullRequests.find(isOpenPullRequest)!;
  const ref = pullRequestOfUrl(pr.url);
  return (
    <>
      <p className="inbox-row-what" data-testid="inbox-accept-line">
        {/* The title only where it says more than the agent's name, which the row shows already. */}
        Pull request #{pr.number}
        {pr.title.trim() === agent.name.trim() ? '' : `, ${pr.title},`} is ready to merge.
      </p>
      {ref === undefined ? (
        onOpen && (
          <div className="inbox-item-actions">
            <OpenButton onOpen={onOpen} />
          </div>
        )
      ) : (
        <AcceptActions agent={agent} number={pr.number} pullRef={ref} gated={gated} onOpen={onOpen} />
      )}
    </>
  );
}

function AcceptActions({ agent, number, pullRef, gated, onOpen }: { agent: Agent; number: number; pullRef: PullRequestRef; gated: boolean; onOpen?(): void }) {
  const { details, error } = usePullRequest(pullRef, true);
  const run = useGateRun(agent.sessionId);
  const toast = useToast();
  const shows = useNeedsYouShows();
  const until = usePendingAccept(agent.sessionId);
  const now = useNow(until !== undefined);
  const head = details?.headCommit as string | null | undefined;
  const why =
    details === undefined
      ? (error ?? 'Reading it from GitHub…')
      : !details.byViewer
        ? 'It isn’t your pull request: approve it from its window.'
        : head == null
          ? 'GitHub gave no commit to merge at: open it to look again.'
          : (mergeGateBlocked({ run, pr: details, gated }) ?? githubBlocked(details));
  const issue = agent.issue === null ? undefined : shortIssueId(agent.issue);
  const cleanup = keptCleanup(agent.zoneId);
  const accept = () => {
    if (details === undefined || head == null) return;
    const clicked = agent;
    acceptLater(agent.sessionId, async () => {
      // The agent as it is now: a reply sent meanwhile, or anything it asks, means the user wants more, not the merge.
      let latest: Agent | undefined;
      try {
        latest = (await window.agentBoard.agents.list()).find((each) => each.sessionId === clicked.sessionId);
      } catch (failure: unknown) {
        toast.show({ tone: 'error', message: `Didn't merge #${number}: could not read ${clicked.name} to check it: ${errorMessage(failure)}` });
        return;
      }
      if (!stillReadyToAccept(clicked, latest, shows)) {
        toast.show({ tone: 'info', message: `Didn't merge #${number}: ${clicked.name} has moved on since you accepted it.` });
        return;
      }
      await window.agentBoard.gates.merge(agent.sessionId, number, head, { ...cleanup, comment: cleanup.comment && issue !== undefined }).then(
        (merged) =>
          toast.show({
            tone: merged.failed.length === 0 ? 'success' : 'error',
            message: mergedText(number, details.baseRefName, merged, { agent: agent.name, branch: agent.branch, issue }),
          }),
        (failure: unknown) => toast.show({ tone: 'error', message: `Could not merge #${number}: ${errorMessage(failure)}` }),
      );
    }, window.agentBoard.windows.acceptAfterMs);
  };
  if (until !== undefined) {
    const seconds = Math.max(1, Math.ceil((until - now) / 1000));
    return (
      <>
        <div className="inbox-item-actions">
          <Button size="sm" variant="primary" icon={<Undo2 />} aria-label={`Undo accepting ${agent.name}'s changes`} onClick={() => undoAccept(agent.sessionId)}>
            Undo
          </Button>
        </div>
        <p className="inbox-row-meta" data-testid="inbox-accept-wait">
          Merging in {seconds} second{seconds === 1 ? '' : 's'}. Undo stops it; nothing is merged until then.
        </p>
      </>
    );
  }
  return (
    <>
      <div className="inbox-item-actions">
        <Button size="sm" variant="primary" icon={<GitMerge />} disabled={why !== undefined} aria-label={`Accept ${agent.name}'s changes`} data-answer="1" onClick={accept}>
          Accept changes
          <AnswerKey n={1} />
        </Button>
        {onOpen && <OpenButton onOpen={onOpen} />}
      </div>
      <p className="inbox-row-meta" data-testid="inbox-accept-why">
        {why ?? mergePlanText({ ...cleanup, comment: cleanup.comment && issue !== undefined }, { agent: agent.name, branch: agent.branch, issue })}
      </p>
    </>
  );
}

/**
 * A crashed or stuck agent: what happened in a line, and the one thing that gets it going again, where there is one.
 * Given `onDismiss`, a failed agent's has Dismiss, as nothing here gets it going again; without, its row has its own.
 * Without `onOpen` there is no Open here either: the row's head has it.
 */
export function ProblemBody({ agent, onOpen, onDismiss }: { agent: Agent; onOpen?(): void; onDismiss?(key: string): void }) {
  const { busy, error, run } = useAction();
  const key = problemKey(agent);
  const line =
    agent.state === 'stopped-by-restart'
      ? 'It stopped when the app restarted.'
      : agent.state === 'rate-limited'
        ? 'It hit its usage limit and waits for it to reset.'
        : `It stopped with an error${agent.exitCode === null || agent.exitCode === 0 ? '' : ` (exit ${agent.exitCode})`}.`;
  const wakes = agent.state === 'stopped-by-restart' || continuesOnCredits(agent);
  const dismisses = key !== undefined && onDismiss !== undefined;
  if (!wakes && !onOpen && !dismisses)
    return (
      <p className="inbox-row-what" data-testid="inbox-problem-line">
        {line}
      </p>
    );
  return (
    <>
      <p className="inbox-row-what" data-testid="inbox-problem-line">
        {line}
      </p>
      <div className="inbox-item-actions">
        {agent.state === 'stopped-by-restart' ? (
          <Button size="sm" variant="primary" icon={<Play />} loading={busy} aria-label={`Wake ${agent.name}`} data-answer="1" onClick={() => run(() => window.agentBoard.agents.resume(agent.sessionId))}>
            Wake
            <AnswerKey n={1} />
          </Button>
        ) : (
          continuesOnCredits(agent) && (
            <Button size="sm" variant="primary" icon={<Coins />} loading={busy} data-answer="1" onClick={() => run(() => window.agentBoard.agents.continueOnCredits(agent.sessionId))}>
              Continue on credits
              <AnswerKey n={1} />
            </Button>
          )
        )}
        {onOpen && <OpenButton onOpen={onOpen} />}
        {dismisses && (
          <Button size="sm" variant="ghost" aria-label={`Dismiss ${agent.name}'s problem`} onClick={() => onDismiss(key)}>
            Dismiss
          </Button>
        )}
      </div>
      {error && <ErrorText>{error}</ErrorText>}
    </>
  );
}

function OpenButton({ onOpen }: { onOpen(): void }) {
  return (
    <Button size="sm" onClick={onOpen}>
      Open
    </Button>
  );
}
