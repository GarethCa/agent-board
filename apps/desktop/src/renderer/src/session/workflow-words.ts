import type { WorkflowAgent, WorkflowPhase, WorkflowRun } from '@agent-board/daemon/protocol';
import { duration, toolLine } from './chat';
import { plural } from '@agent-board/daemon/text-words';
import type { Workflow } from './shells';

/** One phase in the card's line of them. */
export interface PhaseWords {
  title: string;
  /** Under way, over, or cut off by a stop; none for one with no agent yet, or that never had one. */
  mark?: 'now' | 'done' | 'cut';
  words: string;
}

/** Its agents with no result. The daemon and the chat may see a run's end a moment apart, so which of the two counts holds them doesn't matter here. */
const notDone = (phase: WorkflowPhase) => phase.running + phase.unfinished;

const reached = (phase: WorkflowPhase) => notDone(phase) + phase.done > 0;

/** `3 running, 2 done`, without what there is none of. */
const both = (first: number, firstWord: string, second: number, secondWord: string) =>
  [first > 0 && `${first} ${firstWord}`, second > 0 && `${second} ${secondWord}`].filter(Boolean).join(', ');

/** How each phase of a run stands. Never of how many: nobody knows how many agents a phase will run. */
export function phaseWords(phases: readonly WorkflowPhase[], state: Workflow['state']): PhaseWords[] {
  const last = phases.findLastIndex(reached);
  return phases.map((phase, index) => {
    const { title, done } = phase;
    const left = notDone(phase);
    if (!reached(phase)) return { title, words: state === 'running' ? 'planned' : 'never ran' };
    if (state === 'running') {
      // Between two agents the last one reached has none running, and may still start more.
      return { title, mark: left > 0 || index === last ? 'now' : 'done', words: both(left, 'running', done, 'done') };
    }
    if (state === 'stopped' && left > 0) return { title, mark: 'cut', words: both(done, 'done', left, 'cut off') };
    return { title, mark: 'done', words: String(left + done) };
  });
}

/** The phase a run is at, for the bar: the last with an agent running, else the last reached. */
export function phaseNow(run: WorkflowRun | undefined): string | undefined {
  if (run?.status !== 'ok') return undefined;
  return (run.phases.findLast((phase) => notDone(phase) > 0) ?? run.phases.findLast(reached))?.title;
}

/** How many agents of a run are done. Its phases count them all, where its list has only so many; one in no phase is only in the list. */
export function doneCount(phases: readonly WorkflowPhase[], agents: readonly WorkflowAgent[]): number {
  const inPhases = phases.reduce((sum, phase) => sum + phase.done, 0);
  return Math.max(inPhases, agents.filter((agent) => agent.done).length);
}

/** What an ended workflow came to. `failed` is told apart, as only it is in red. */
export interface WorkflowTotal {
  agents?: string;
  failed?: string;
  rest: string[];
}

/** The counts Claude's notice of its end gave, if any; the time only where the row has a word in its place. A stopped one has none. */
export function workflowTotal({ state, agents, failed, tokens, ms }: Workflow): WorkflowTotal | undefined {
  if (state === 'running' || state === 'stopped' || (agents === undefined && !failed && tokens === undefined)) return undefined;
  return {
    ...(agents === undefined ? {} : { agents: plural(agents, 'agent') }),
    ...(failed ? { failed: `${failed} failed` } : {}),
    rest: [...(state === 'finished' || ms === undefined ? [] : [duration(ms)]), ...(tokens === undefined ? [] : [`${short(tokens)} tokens`])],
  };
}

/** A count to two figures or so: `950`, `49k`, `1.2M`. */
function short(count: number): string {
  if (count < 1_000) return String(count);
  const thousands = Math.round(count / 1_000);
  if (thousands < 1_000) return `${thousands}k`;
  const millions = count / 1_000_000;
  return `${millions < 9.95 ? Number(millions.toFixed(1)) : Math.round(millions)}M`;
}

/** An agent's latest call, in the words the chat's own line of it has. */
export function callWords(call: WorkflowAgent['call']): string {
  if (call === null) return '';
  const { label, detail } = toolLine({ kind: 'call', id: '', name: call.name, input: call.input });
  return [label, detail].filter(Boolean).join(' ');
}
