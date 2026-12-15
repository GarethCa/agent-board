// An agent rule's sheet: the question a quick agent answers of each item, its answers, its model and caps, and the
// answers it gave lately with what each cost.
import { useState } from 'react';
import type { IntakeDeciderNode } from '@agent-board/daemon/protocol';
import { QUICK_AGENT_CAPS, QUICK_AGENT_DEFAULTS, QUICK_AGENT_MODELS } from '@agent-board/daemon/protocol';
import { ErrorText, Field, Hint, Select, Textarea } from '../../ui';
import { quickAgentAnswers } from '../flow-board-words';
import { centsWords, changeStep, withQuickAgent, type QuickAgentPatch } from './sheet-edits';
import { SheetSection, useMoved, useRead, type SheetProps } from './sheet-parts';

/** The cost caps offered, in dollars an item, up to the most a quick agent may spend. */
const COSTS = [0.01, 0.02, 0.05, 0.1, 0.25, 0.5, 1].filter((cost) => cost <= QUICK_AGENT_CAPS.maxCost);
/** The timeouts offered, in seconds, up to the longest a quick agent may take. */
const TIMEOUTS = [10, 20, 30, 45, 60].filter((seconds) => seconds <= QUICK_AGENT_CAPS.timeoutSeconds);

/** A number of seconds as the menu says it: `30 s`, `1 min`. */
const secondsWords = (seconds: number) => (seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds} s`);
/** `list` with `value` in its place, if it is not among them: a cap an agent set by hand. */
const withOwn = (list: number[], value: number) => (list.includes(value) ? list : [...list, value].sort((a, b) => a - b));

export function AgentRuleSheet({ flow, step, change, refuse, reads }: SheetProps<IntakeDeciderNode>) {
  const { config } = step;
  const question = typeof config.question === 'string' ? config.question : '';
  const model = typeof config.model === 'string' ? config.model : QUICK_AGENT_DEFAULTS.model;
  const maxCost = typeof config.maxCost === 'number' ? config.maxCost : QUICK_AGENT_DEFAULTS.maxCost;
  const timeout = typeof config.timeoutSeconds === 'number' ? config.timeoutSeconds : QUICK_AGENT_DEFAULTS.timeoutSeconds;
  const patch = (made: QuickAgentPatch) => change((graph) => changeStep(graph, step.id, (was) => withQuickAgent(was, made)));
  const [text, setText] = useState(question);
  const [was, setWas] = useState(question);
  const [typing, setTyping] = useState(false);
  if (was !== question) {
    setWas(question);
    if (!typing) setText(question);
  }
  const [moved] = useMoved(reads, flow.id);
  const { value: answers, problem } = useRead(`${flow.id}:${step.id}:${moved}`, () => reads.answers(flow.id, step.id));

  return (
    <>
      <SheetSection label="Question">
        <Textarea
          className="flow-sheet-question"
          aria-label="Question"
          rows={3}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onFocus={() => setTyping(true)}
          onBlur={() => {
            setTyping(false);
            if (text === question) return;
            if (text.trim() !== '') patch({ question: text });
            else {
              refuse('The question can’t be blank: it is what the agent answers of each item.');
              setText(question);
            }
          }}
          onKeyDown={(event) => {
            // Esc puts the question back as it was, as a text box's does, and leaves the sheet open.
            if (event.key !== 'Escape') return;
            event.preventDefault();
            setText(question);
          }}
        />
      </SheetSection>
      <SheetSection label="Answers">
        <div className="flow-sheet-chips">
          {quickAgentAnswers(step).map((answer) => (
            <span key={answer} className="flow-sheet-chip" data-agent>
              {answer}
            </span>
          ))}
        </div>
      </SheetSection>
      <div className="flow-sheet-caps">
        <Field label="Model">
          <Select size="sm" value={model} onChange={(event) => patch({ model: event.target.value })}>
            {QUICK_AGENT_MODELS.map((each) => (
              <option key={each} value={each}>
                {each}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="At most">
          <Select size="sm" value={maxCost} onChange={(event) => patch({ maxCost: Number(event.target.value) })}>
            {withOwn(COSTS, maxCost).map((cost) => (
              <option key={cost} value={cost}>
                ≤ {centsWords(cost)} an item
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Gives up after" hint="then → Your OK">
          <Select size="sm" value={timeout} onChange={(event) => patch({ timeoutSeconds: Number(event.target.value) })}>
            {withOwn(TIMEOUTS, timeout).map((seconds) => (
              <option key={seconds} value={seconds}>
                {secondsWords(seconds)}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <SheetSection label="Last answers" testId="flow-sheet-answers">
        {problem !== undefined ? (
          <ErrorText>{problem}</ErrorText>
        ) : answers === undefined ? (
          <Hint>Reading…</Hint>
        ) : answers.length === 0 ? (
          <Hint>No answers yet: it answers each item that reaches it.</Hint>
        ) : (
          <ul className="flow-sheet-rows">
            {answers.map((answer) => (
              <li key={`${answer.itemId}:${answer.seq}`} className="flow-sheet-answer">
                <span className="flow-sheet-row-title">
                  {answer.title} · <strong>{answer.answer ?? 'failed'}</strong>
                </span>
                <span className="flow-sheet-quiet">
                  {answer.cost === null ? '' : `${centsWords(answer.cost)} · `}
                  {secondsWords(Math.max(1, Math.round(answer.ms / 1000)))}
                </span>
                {answer.reason !== '' && <span className="flow-sheet-reason">“{answer.reason}”</span>}
              </li>
            ))}
          </ul>
        )}
      </SheetSection>
    </>
  );
}
