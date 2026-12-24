// A flow board with nothing on it: what a flow is, in a line, then what can start one and whole flows ready-made. It
// steps aside once the board has a flow or a loose step.
import { Fragment, useState } from 'react';
import { ArrowRight, Bot, CircleDot, Gauge, GitPullRequest, Plus, ShieldAlert, Siren, Sparkles, Split, Ticket, Users, Webhook, type LucideIcon } from 'lucide-react';
import { Button, Island } from '../ui';
import { FLOW_STARTERS, SOURCE_STARTS, type FlowStart } from './flow-starters';
import { TrackerProblem, useAsked, useTrackerProblem, type TrackerReads } from './flow-trackers';

const IDEA: { icon: LucideIcon; words: string }[] = [
  { icon: CircleDot, words: 'Something comes in' },
  { icon: Split, words: 'You sort it' },
  { icon: Users, words: 'An agent starts on it' },
];

/** Each start's marks, by its id: a source's one, or a whole flow's steps in turn. */
const MARKS: Record<string, LucideIcon[]> = {
  github: [CircleDot],
  linear: [Ticket],
  changes: [GitPullRequest],
  webhook: [Webhook],
  'issues-to-agents': [CircleDot, ShieldAlert, Sparkles, Gauge, Users],
  'fix-changes': [GitPullRequest, ShieldAlert, Split, Bot],
  incidents: [Siren, ShieldAlert, Split, Gauge, Users],
  empty: [Plus],
};

export interface FlowBoardBlankProps {
  /** Makes a flow of what was picked, resolving once it is made or couldn't be; none on a board that can't be edited. */
  onStart?(start: FlowStart): Promise<unknown>;
  trackers: TrackerReads;
  /** How many times Getting started has closed: the trackers are asked again after each. */
  setUps: number;
  onConnect?(): void;
}

export function FlowBoardBlank({ onStart, trackers, setUps, onConnect }: FlowBoardBlankProps) {
  return (
    <div className="flow-board-blank" data-testid="flow-board-blank">
      <Island className="flow-blank-idea" role="group" aria-label="What a flow is">
        {IDEA.map(({ icon: Icon, words }, index) => (
          <Fragment key={words}>
            {index > 0 && <ArrowRight className="flow-blank-arrow" aria-hidden />}
            <span className="flow-blank-idea-step">
              <Icon aria-hidden />
              {words}
            </span>
          </Fragment>
        ))}
      </Island>
      {onStart === undefined ? <p className="flow-blank-ask">Ask an agent for one: each flow shows here under its name.</p> : <Starts onStart={onStart} trackers={trackers} setUps={setUps} onConnect={onConnect} />}
    </div>
  );
}

function Starts({ onStart, trackers, setUps, onConnect }: Required<Pick<FlowBoardBlankProps, 'onStart' | 'trackers' | 'setUps'>> & Pick<FlowBoardBlankProps, 'onConnect'>) {
  const [making, setMaking] = useState<string | null>(null);
  const asked = useAsked(setUps);
  const problems = { github: useTrackerProblem(trackers, 'github', asked), linear: useTrackerProblem(trackers, 'linear', asked) };
  const card = (start: FlowStart) => {
    const problem = start.tracker === undefined ? undefined : problems[start.tracker];
    return (
      <li key={start.id} className="flow-blank-start">
        <Button
          className="flow-blank-card"
          disabled={making !== null}
          aria-busy={making === start.id || undefined}
          onClick={() => {
            setMaking(start.id);
            void onStart(start).finally(() => setMaking(null));
          }}
        >
          <span className="flow-blank-marks" aria-hidden>
            {MARKS[start.id]?.map((Icon, index) => <Icon key={index} />)}
          </span>
          <span className="flow-blank-name">{start.name}</span>
          <span className="flow-blank-line">{start.line}</span>
        </Button>
        {problem !== undefined && <TrackerProblem problem={problem} onConnect={onConnect} />}
      </li>
    );
  };
  return (
    <div className="flow-blank-starts">
      <section aria-labelledby="flow-blank-sources">
        <h2 id="flow-blank-sources">What should start this flow?</h2>
        <ul className="flow-blank-sources">{SOURCE_STARTS.map(card)}</ul>
      </section>
      <section aria-labelledby="flow-blank-whole">
        <h2 id="flow-blank-whole">Or start with a whole one</h2>
        <ul className="flow-blank-whole">{FLOW_STARTERS.map(card)}</ul>
      </section>
    </div>
  );
}
