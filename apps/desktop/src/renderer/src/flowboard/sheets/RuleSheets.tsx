// A rule's sheet, its tests in rows with a replay on the flow's last items; and a router's, the field it routes on and
// where each value goes. Both are plain text: free, instant, and the same answer every time.
import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { IntakeDeciderNode, IntakeGraph } from '@agent-board/daemon/protocol';
import { Button, ErrorText, Hint, IconButton, Input, Select } from '../../ui';
import { ruleLines, TEST_WORDS } from '../flow-board-words';
import {
  addRouterRow,
  addRuleTest,
  removeRouterRow,
  removeRuleTest,
  routerEnds,
  routerOf,
  RULE_TESTS,
  ruleGroups,
  setRouteOn,
  setRouterValues,
  setRuleJoin,
  setRuleTest,
  setStepLine,
  testChoice,
  testOfChoice,
  valuesOf,
  type FieldTest,
} from './sheet-edits';
import { SavedInput, SheetSection, stepNames, useRead, type SheetProps, type SheetReads } from './sheet-parts';

/** Each test the menu offers, and its not, by the choice it makes. */
const TEST_CHOICES = RULE_TESTS.flatMap((test) => [
  { choice: test, label: TEST_WORDS[test] ?? test },
  { choice: `not ${test}`, label: `not ${TEST_WORDS[test] ?? test}` },
]);
/** The tests whose value is a list, typed comma-separated. */
const LIST_TESTS = new Set(['isAnyOf', 'hasAnyOf']);
/** Fields an item from outside often has, offered as the user types one; any other is fine too. */
const FIELDS = ['title', 'body', 'labels', 'repo', 'author', 'path', 'team', 'severity', 'project', 'state'];

/** A step's answer, as a mention of where it goes. */
function AnswerChips({ step, graph }: { step: IntakeDeciderNode; graph: IntakeGraph }) {
  const names = stepNames(graph);
  return (
    <div className="flow-sheet-chips">
      {Object.entries(step.next).map(([answer, to]) => (
        <span key={answer} className="flow-sheet-chip">
          {answer} → {names.get(to) ?? to}
        </span>
      ))}
    </div>
  );
}

/** What the sheet says of a step it can't show as rows, and its card's words. */
function NotRows({ step }: { step: IntakeDeciderNode }) {
  return (
    <>
      <Hint>Its tests are nested deeper than this sheet shows: ask an agent to change them.</Hint>
      <ul className="flow-sheet-rows">
        {ruleLines(step).map((line) => (
          <li key={line.answer} className="flow-sheet-row">
            <code className="flow-sheet-code">{line.text}</code>
            <span className="flow-sheet-quiet">→ {line.answer}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

/** The value a test is typed as: a list comma-separated. */
const valueText = (test: FieldTest) => (Array.isArray(test.value) ? test.value.join(', ') : (test.value ?? ''));
/** `test` with the value the user typed. */
const withValue = (test: FieldTest, text: string): FieldTest => ({ ...test, value: LIST_TESTS.has(test.test) ? valuesOf(text) : text.trim() });

export function RuleSheet({ flow, step, change, refuse, reads }: SheetProps<IntakeDeciderNode>) {
  const groups = ruleGroups(step.config);
  return (
    <>
      {groups === null ? (
        <SheetSection label="Tests">
          <NotRows step={step} />
        </SheetSection>
      ) : (
        groups.map((group, index) => (
          <SheetSection key={group.answer} label={groups.length === 1 ? 'Tests' : `Answers ${group.answer} when`} testId="flow-sheet-tests">
            <div className="flow-sheet-when">
              When
              <Select size="sm" aria-label="All or any" value={group.join} onChange={(event) => change((graph) => setRuleJoin(graph, step.id, index, event.target.value as 'all' | 'any'))}>
                <option value="all">all</option>
                <option value="any">any</option>
              </Select>
              of these are true
            </div>
            {group.tests.map((test, at) => (
              <div key={at} className="flow-sheet-test">
                <SavedInput size="sm" className="flow-sheet-field" aria-label="Field" list="flow-sheet-fields" value={test.field} onSave={(field) => (field.trim() === '' ? refuse('A test needs a field to look at, such as title or labels.') : change((graph) => setRuleTest(graph, step.id, index, at, { ...test, field: field.trim() })))} />
                <Select size="sm" className="flow-sheet-test-kind" aria-label="Test" value={testChoice(test)} onChange={(event) => change((graph) => setRuleTest(graph, step.id, index, at, testOfChoice(test, event.target.value)))}>
                  {TEST_CHOICES.map(({ choice, label }) => (
                    <option key={choice} value={choice}>
                      {label}
                    </option>
                  ))}
                </Select>
                {test.test === 'exists' ? (
                  <span className="flow-sheet-value" />
                ) : (
                  <SavedInput size="sm" className="flow-sheet-value flow-sheet-mono" aria-label="Value" value={valueText(test)} onSave={(text) => change((graph) => setRuleTest(graph, step.id, index, at, withValue(test, text)))} />
                )}
                <IconButton size="sm" icon={<X />} aria-label="Take this test out" disabled={group.tests.length === 1} onClick={() => change((graph) => removeRuleTest(graph, step.id, index, at))} />
              </div>
            ))}
            <div className="flow-sheet-actions">
              <Button size="xs" variant="ghost" icon={<Plus />} onClick={() => change((graph) => addRuleTest(graph, step.id, index))}>
                Test
              </Button>
            </div>
          </SheetSection>
        ))
      )}
      <datalist id="flow-sheet-fields">
        {FIELDS.map((field) => (
          <option key={field} value={field} />
        ))}
      </datalist>
      <RuleReplay flowId={flow.id} graph={flow.graph} step={step} reads={reads} />
      <SheetSection label="Answers">
        <AnswerChips step={step} graph={flow.graph} />
      </SheetSection>
      <p className="flow-sheet-foot">Plain text: label, repo, author, path, title, body, or any field. Free, instant, and the same answer every time.</p>
    </>
  );
}

/** The rule as it stands, replayed on the flow's last items, nothing done: how many each answer gets. */
function RuleReplay({ flowId, graph, step, reads }: { flowId: string; graph: IntakeGraph; step: IntakeDeciderNode; reads: SheetReads }) {
  const { value, problem } = useRead(`${flowId}:${JSON.stringify(step)}`, () => reads.replay(flowId, graph, step.id));
  const answers = Object.entries(value?.answers ?? {}).filter(([, count]) => count > 0);
  const total = answers.reduce((sum, [, count]) => sum + count, 0);
  const label = value === undefined ? 'Against the last items' : `Against the last ${value.items} item${value.items === 1 ? '' : 's'}`;
  return (
    <SheetSection label={label} end="replay, no side effects" testId="flow-sheet-replay">
      {problem !== undefined ? (
        <ErrorText>{problem}</ErrorText>
      ) : value === undefined ? (
        <Hint>Replaying…</Hint>
      ) : value.items === 0 ? (
        <Hint>No items yet to replay it on.</Hint>
      ) : total === 0 ? (
        <Hint>None of them reached {step.name}.</Hint>
      ) : (
        <>
          <div className="flow-sheet-bar" aria-hidden>
            {answers.map(([answer, count], index) => (
              <span key={answer} className="flow-sheet-bar-part" data-part={index % 4} style={{ flexGrow: count }} />
            ))}
          </div>
          <div className="flow-sheet-tally">
            {answers.map(([answer, count], index) => (
              <span key={answer} className="flow-sheet-tally-part" data-part={index % 4}>
                <strong>{count}</strong> {answer}
              </span>
            ))}
          </div>
        </>
      )}
    </SheetSection>
  );
}

export function RouterSheet({ flow, step, change, refuse }: SheetProps<IntakeDeciderNode>) {
  const router = routerOf(step.config);
  const [field, setField] = useState(router?.field ?? '');
  const [adding, setAdding] = useState('');
  if (router === null) {
    return (
      <SheetSection label="Rows">
        <NotRows step={step} />
      </SheetSection>
    );
  }
  const routeOn = router.rows.length > 0 ? router.field : field;
  const ends = routerEnds(flow.graph, step.id);
  const destination = (answer: string) => (
    <Select size="sm" className="flow-sheet-to" aria-label={`Where ${answer} goes`} value={step.next[answer] ?? ''} onChange={(event) => change((graph) => setStepLine(graph, step.id, answer, event.target.value))}>
      {step.next[answer] === undefined && <option value="">Nowhere yet</option>}
      {ends.map((node) => (
        <option key={node.id} value={node.id}>
          {node.name}
        </option>
      ))}
    </Select>
  );
  const add = () => {
    if (adding.trim() === '' || routeOn.trim() === '') return;
    change((graph) => addRouterRow(graph, step.id, routeOn, adding));
    setAdding('');
  };
  return (
    <>
      <SheetSection label="Route on" end="first match wins, top to bottom">
        <SavedInput
          size="sm"
          className="flow-sheet-mono"
          aria-label="Field to route on"
          list="flow-sheet-route-fields"
          placeholder="team"
          value={routeOn}
          onSave={(text) => (text.trim() === '' ? refuse('A router needs a field to route on.') : router.rows.length > 0 ? change((graph) => setRouteOn(graph, step.id, text)) : setField(text.trim()))}
        />
        <datalist id="flow-sheet-route-fields">
          {FIELDS.map((each) => (
            <option key={each} value={each} />
          ))}
        </datalist>
      </SheetSection>
      <SheetSection label="Destinations · set for this flow" testId="flow-sheet-destinations">
        <ul className="flow-sheet-rows">
          {router.rows.map((row) => (
            <li key={row.answer} className="flow-sheet-route">
              <SavedInput size="sm" className="flow-sheet-route-value flow-sheet-mono" aria-label={`Values for ${row.answer}`} value={row.values.join(', ')} onSave={(text) => (valuesOf(text).length === 0 ? refuse(`A row needs at least one value; take it out with its ✕ instead.`) : change((graph) => setRouterValues(graph, step.id, row.answer, valuesOf(text))))} />
              <span aria-hidden>→</span>
              {destination(row.answer)}
              <IconButton size="sm" icon={<X />} aria-label={`Take ${row.answer} out`} onClick={() => change((graph) => removeRouterRow(graph, step.id, row.answer))} />
            </li>
          ))}
          {router.otherwise !== undefined && (
            <li className="flow-sheet-route">
              <span className="flow-sheet-route-value flow-sheet-quiet">otherwise</span>
              <span aria-hidden>→</span>
              {destination(router.otherwise)}
              <span className="flow-sheet-route-gap" />
            </li>
          )}
        </ul>
        <div className="flow-sheet-route flow-sheet-route-add">
          <Input
            size="sm"
            className="flow-sheet-route-value flow-sheet-mono"
            aria-label="New value"
            placeholder={routeOn === '' ? 'Name the field first' : `A ${routeOn}`}
            disabled={routeOn === ''}
            value={adding}
            onChange={(event) => setAdding(event.target.value)}
            onKeyDown={(event) => event.key === 'Enter' && add()}
          />
          <Button size="xs" variant="ghost" icon={<Plus />} disabled={routeOn === '' || adding.trim() === ''} onClick={add}>
            Row
          </Button>
        </div>
        <Hint>A new row goes where otherwise goes, until you send it somewhere else.</Hint>
      </SheetSection>
    </>
  );
}
