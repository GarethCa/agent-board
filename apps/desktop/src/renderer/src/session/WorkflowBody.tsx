import { useContext, useRef, useState } from 'react';
import { ChevronRight, CircleCheck, Square } from 'lucide-react';
import type { WorkflowAgent, WorkflowRun } from '@agent-board/daemon/protocol';
import { FixedNow } from '../inbox/use-now';
import { LiveTime } from './chat-parts';
import type { Workflow } from './shells';
import { useLastRead, type WorkflowRuns } from './use-shell-output';
import { callWords, doneCount, phaseWords, workflowTotal, type PhaseWords } from './workflow-words';

/** What a workflow is at, read only while it is in view: its phases, and `open` its agents, or what it came to. */
export function WorkflowBody({ runs, workflow, open }: { runs: WorkflowRuns; workflow: Workflow; open: boolean }) {
  const place = useRef<HTMLDivElement>(null);
  const run = useLastRead(runs, workflow.toolUseId, workflow.state === 'running', place);
  return (
    <div ref={place} className="shell-card-tail">
      <WorkflowState run={run} workflow={workflow} open={open} />
    </div>
  );
}

/** A run as it was last read. Its words are all its script's and its agents' own: plain text, never a link or markup. */
function WorkflowState({ run, workflow, open }: { run: WorkflowRun | undefined; workflow: Workflow; open: boolean }) {
  const running = workflow.state === 'running';
  const phases = run?.status === 'ok' ? run.phases : [];
  const agents = running && open && run?.status === 'ok' ? run.agents : [];
  const total = open ? workflowTotal(workflow) : undefined;
  if (phases.length === 0 && agents.length === 0 && total === undefined) {
    if (!open) return null;
    return (
      <p className="shell-card-none" data-testid="workflow-run">
        {run && (run.status === 'unreadable' ? "What it did can't be shown" : running ? 'No agent has started yet' : 'No agent ran')}
      </p>
    );
  }
  return (
    <div className="shell-card-out workflow-run" data-testid="workflow-run">
      {phases.length > 0 && <Phases phases={phaseWords(phases, workflow.state)} />}
      {agents.length > 0 && <Agents agents={agents} doneInAll={doneCount(phases, agents)} />}
      {total && (
        <p className="workflow-total">
          {total.agents}
          {total.agents && total.failed && ', '}
          {total.failed && <em>{total.failed}</em>}
          {(total.agents ?? total.failed) !== undefined && total.rest.length > 0 && ' · '}
          {total.rest.join(' · ')}
        </p>
      )}
    </div>
  );
}

const PHASE_MARKS = { done: CircleCheck, cut: Square };

function Phases({ phases }: { phases: PhaseWords[] }) {
  return (
    <ol className="workflow-phases" aria-label="Phases">
      {phases.map(({ title, mark, words }, index) => {
        const Mark = mark === undefined || mark === 'now' ? undefined : PHASE_MARKS[mark];
        return (
          <li key={title} data-mark={mark}>
            {index > 0 && <ChevronRight className="workflow-next" aria-hidden />}
            {mark === 'now' && <span className="chat-pulse" aria-hidden />}
            {Mark && <Mark className="workflow-mark" aria-hidden />}
            <span className="workflow-phase">
              <b>{title}</b> <span>{words}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** The agents running now, each with its latest call, and those done, folded: `doneInAll` of them, of which `agents` may have only the latest. */
function Agents({ agents, doneInAll }: { agents: WorkflowAgent[]; doneInAll: number }) {
  const now = useContext(FixedNow) ?? undefined;
  const [shown, setShown] = useState(false);
  const running = agents.filter((agent) => !agent.done);
  const done = agents.filter((agent) => agent.done);
  return (
    <ul className="workflow-agents" aria-label="Agents">
      {running.map((agent, index) => {
        const call = callWords(agent.call);
        return (
          <li key={index} className="workflow-agent">
            <span className="chat-pulse" aria-hidden />
            <b title={agent.label}>{agent.label}</b>
            <code title={call || undefined}>{call}</code>
            {agent.startedAt !== null && (
              <span className="shell-time">
                <LiveTime since={agent.startedAt} now={now} />
              </span>
            )}
          </li>
        );
      })}
      {doneInAll > 0 && (
        <li>
          <button type="button" className="workflow-done" aria-expanded={shown} onClick={() => setShown(!shown)}>
            <ChevronRight aria-hidden />
            {doneInAll} done
          </button>
          {shown && <p className="workflow-done-list">{[...(doneInAll > done.length ? [`${doneInAll - done.length} earlier`] : []), ...done.map((agent) => agent.label)].join(', ')}</p>}
        </li>
      )}
    </ul>
  );
}
