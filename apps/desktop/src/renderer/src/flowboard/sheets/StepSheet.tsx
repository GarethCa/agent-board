// A flow step opened in place: what the step draws while it is open, wider where it stands, to set a limit's caps, a
// router's rows, a rule's tests or a quick agent's question, with what the step has done lately, where each of its
// lines goes, and Delete and Done. Each change saves a new version of the step's flow through the board's edit path,
// as the toolbar's do.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, Gauge, Signpost, Sparkles, Split, Trash2, type LucideIcon } from 'lucide-react';
import type { IntakeFlow, IntakeGraph } from '@agent-board/daemon/protocol';
import { Button, ErrorText, Select } from '../../ui';
import { inOverlay } from '../../keys';
import { isTyping } from '../../keys/typing';
import { OPEN_FOOT, OPEN_ROW, stepName, type FlowOut } from '../flow-board-layout';
import { AgentRuleSheet } from './AgentRuleSheet';
import { LimitSheet } from './LimitSheet';
import { RouterSheet, RuleSheet } from './RuleSheets';
import { goesToChoices, goTo, mayWaitForYourOk } from './sheet-edits';
import { stoppedStep } from '../FlowsMenu';
import type { SheetReads } from './sheet-parts';


/** How many of its last answers a quick agent's sheet shows. */
const LAST_ANSWERS = 10;

/** The window's intake calls, as a sheet reads them. */
export const intakeReads = (): SheetReads => {
  const { intake } = window.agentBoard;
  return {
    limits: async (flowId) => (await intake.get(flowId)).limits,
    replay: (flowId, graph, nodeId) => intake.replay(flowId, graph, nodeId),
    answers: async (flowId, nodeId) => (await intake.answers(flowId, nodeId, LAST_ANSWERS)).answers,
    trail: (itemId) => intake.trail(itemId),
    testFire: (flowId, itemId) => intake.testFire(flowId, itemId),
    stoppedAt: async (itemId) => stoppedStep((await intake.trail(itemId)).steps),
    sendNow: (itemId) => intake.sendNow(itemId),
    ok: (itemId, heldAt, version) => intake.ok(itemId, heldAt, version),
    done: (itemId, heldAt, version) => intake.done(itemId, heldAt, version),
    drop: (itemId) => intake.drop(itemId),
    onMoved: (listener) => {
      const offFlows = intake.onChanged((change) => listener(change.flowId));
      const offItems = intake.onItem(({ item }) => listener(item.flowId));
      return () => {
        offFlows();
        offItems();
      };
    },
  };
};

/** The steps that open in place, by kind: its mark and what it is called open. */
const SHEET_KINDS: Record<string, { icon: LucideIcon; label: string }> = {
  limit: { icon: Gauge, label: 'Limit' },
  router: { icon: Signpost, label: 'Router' },
  rule: { icon: Split, label: 'Rule · plain text' },
  quickAgent: { icon: Sparkles, label: 'Quick agent' },
};

/** Whether a step opens in place to edit: a limit, a router, a rule or a quick agent. */
export const opensSheet = (node: { kind: string }) => node.kind in SHEET_KINDS;


interface StepSheetProps {
  /** The step's flow as the board draws it: with a change that wasn't saved, if it has one. */
  flow: IntakeFlow;
  stepId: string;
  /** Its lines out as the board draws them, each with the step it goes to. */
  outs: readonly FlowOut[];
  change(flowId: string, make: (graph: IntakeGraph) => IntakeGraph | null): void;
  onClose(): void;
  onDelete(): void;
  reads: SheetReads;
  now?: number;
  /** Told how tall it needs to be, its fields at their own height: the board lays the step out that tall. */
  onHeight(height: number): void;
  /** Why its last change wasn't saved, over its fields. */
  problem?: ReactNode;
}

/** Tells `onHeight` how tall the open step needs to be, again whenever its fields grow or shrink. */
function useNeededHeight(onHeight: (height: number) => void) {
  const sheet = useRef<HTMLDivElement>(null);
  const fields = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const whole = sheet.current;
    const own = fields.current;
    if (whole === null || own === null) return;
    // Down to its fields' bottom, then the rows under them, and the step's own border round it all. Never from a height
    // that follows the step's, as the body's does: each is rounded to a whole pixel, so the step would be laid out a
    // pixel taller, then shorter, without end.
    const measure = () => {
      const step = whole.parentElement;
      let height = (step === null ? 0 : step.offsetHeight - step.clientHeight) + own.offsetTop - whole.offsetTop + own.offsetHeight;
      for (let row = own.parentElement?.nextElementSibling; row instanceof HTMLElement; row = row.nextElementSibling) height += row.offsetHeight;
      onHeight(height);
    };
    if (typeof ResizeObserver === 'undefined') {
      measure();
      return;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(whole);
    observer.observe(own);
    return () => observer.disconnect();
  }, [onHeight]);
  return { sheet, fields };
}

/**
 * An open step's insides: its head, the body for its kind, a row for each line out with where it goes, and Delete and
 * Done. Nothing when the flow has no such step (it was deleted).
 */
export function StepSheet({ flow, stepId, outs, change, onClose, onDelete, reads, now, onHeight, problem }: StepSheetProps) {
  const { sheet, fields } = useNeededHeight(onHeight);
  const [shownNow, setNow] = useState(() => now ?? Date.now());
  useEffect(() => {
    if (now !== undefined) return;
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [now]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // A field's Esc is its own: it puts back what the field had.
      if (event.key !== 'Escape' || event.defaultPrevented || isTyping(event) || inOverlay()) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const [refused, setRefused] = useState<string | null>(null);
  const step = flow.graph.nodes.find((node) => node.id === stepId);
  const kind = step === undefined ? undefined : SHEET_KINDS[step.kind];
  if (step === undefined || step.kind === 'outcome' || kind === undefined) return null;
  const { icon: Icon, label } = kind;
  const save = (make: (graph: IntakeGraph) => IntakeGraph | null) => {
    setRefused(null);
    change(flow.id, make);
  };
  // Given the menu's value, not its event: the edit is made after the ones before it, by when React has put the menu back.
  const send = (answer: string | null, to: string) => save((graph) => goTo(graph, step.id, answer, to === '' ? null : to));
  const props = {
    flow,
    change: save,
    refuse: (why: string) => {
      setRefused(why);
      return false as const;
    },
    reads,
    now: shownNow,
  };
  const choices = goesToChoices(flow.graph, step.id);
  const waits = (answer: string | null) => mayWaitForYourOk(flow.graph, step.id, answer);
  return (
    // A click inside is the step's own: kept from the board, where it would pick and open the step again (from a menu's
    // list, drawn elsewhere, too).
    <div ref={sheet} className="flow-sheet" data-kind={step.kind} role="group" aria-label={`${step.name}, ${label}`} data-testid="flow-sheet" onClick={(event) => event.stopPropagation()}>
      <div className="flow-sheet-head">
        <Icon aria-hidden />
        <span className="flow-sheet-kind">{label}</span>
      </div>
      <span className="flow-sheet-name">{step.name}</span>
      {problem}
      <div className="flow-sheet-body nodrag nowheel">
        <div ref={fields} className="flow-sheet-fields">
          {refused !== null && <ErrorText>{refused}</ErrorText>}
          {step.kind === 'limit' ? (
            <LimitSheet {...props} step={step} />
          ) : step.kind === 'router' ? (
            <RouterSheet {...props} step={step} />
          ) : step.kind === 'rule' ? (
            <RuleSheet {...props} step={step} />
          ) : (
            <AgentRuleSheet {...props} step={step} />
          )}
        </div>
      </div>
      <div className="flow-sheet-goes nodrag" role="list" aria-label="Where each line goes">
        {outs.map((out) => (
          <div key={out.answer ?? ''} role="listitem" className="flow-sheet-goes-row" style={{ height: OPEN_ROW }}>
            <span className="flow-sheet-goes-answer">{out.answer ?? 'Next'}</span>
            <ArrowRight aria-hidden />
            <Select size="sm" aria-label={out.answer === null ? 'Where its items go' : `Where ${out.answer} goes`} value={out.to ?? ''} onChange={(event) => send(out.answer, event.target.value)}>
              {(waits(out.answer) || out.to === null) && (
                <option value="" disabled={!waits(out.answer)}>
                  {waits(out.answer) ? 'Your approval, until joined' : 'No step yet'}
                </option>
              )}
              {[...flow.graph.nodes.filter((node) => node.id === out.to && !choices.includes(node)), ...choices].map((node) => (
                <option key={node.id} value={node.id}>
                  {stepName(node.name)}
                </option>
              ))}
            </Select>
          </div>
        ))}
      </div>
      <div className="flow-sheet-fin nodrag" style={{ height: OPEN_FOOT }}>
        <Button variant="ghost" size="sm" icon={<Trash2 />} onClick={onDelete}>
          Delete
        </Button>
        <Button variant="primary" size="sm" onClick={onClose}>
          Done
        </Button>
      </div>
    </div>
  );
}
