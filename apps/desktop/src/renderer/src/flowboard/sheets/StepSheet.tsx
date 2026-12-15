// A flow step opened: its sheet at the flow board's right, to set a limit's caps, a router's rows, a rule's tests or an
// agent rule's question, with what the step has done lately. Each change saves a new version of the step's flow
// through the board's edit path, as the toolbar's do.
import { useEffect, useState } from 'react';
import { Gauge, Signpost, Sparkles, Split, type LucideIcon } from 'lucide-react';
import type { IntakeFlow, IntakeGraph } from '@agent-board/daemon/protocol';
import { CloseButton, ErrorText } from '../../ui';
import { inOverlay } from '../../keys';
import { isTyping } from '../../keys/typing';
import { AgentRuleSheet } from './AgentRuleSheet';
import { LimitSheet } from './LimitSheet';
import { RouterSheet, RuleSheet } from './RuleSheets';
import type { SheetReads } from './sheet-parts';


/** How many of its last answers an agent rule's sheet shows. */
const LAST_ANSWERS = 10;

/** The window's intake calls, as a sheet reads them. */
const intakeReads = (): SheetReads => {
  const { intake } = window.agentBoard;
  return {
    limits: async (flowId) => (await intake.get(flowId)).limits,
    replay: (flowId, graph, nodeId) => intake.replay(flowId, graph, nodeId),
    answers: async (flowId, nodeId) => (await intake.answers(flowId, nodeId, LAST_ANSWERS)).answers,
    sendNow: (itemId) => intake.sendNow(itemId),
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

/** The steps that open a sheet, by kind: its mark and what the sheet calls it. */
const SHEET_KINDS: Record<string, { icon: LucideIcon; label: string }> = {
  limit: { icon: Gauge, label: 'Limit' },
  router: { icon: Signpost, label: 'Router' },
  rule: { icon: Split, label: 'Rule · plain text' },
  quickAgent: { icon: Sparkles, label: 'Agent assesses' },
};

/** Whether a step opens a sheet: a limit, a router, a rule or an agent rule. */
export const opensSheet = (node: { kind: string }) => node.kind in SHEET_KINDS;


interface StepSheetProps {
  /** The step's flow as the board draws it: with a change that wasn't saved, if it has one. */
  flow: IntakeFlow;
  stepId: string;
  change(flowId: string, make: (graph: IntakeGraph) => IntakeGraph | null): void;
  onClose(): void;
  reads?: SheetReads;
  now?: number;
}

/** A step's sheet: its head, and the body for its kind. Nothing when the flow has no such step (it was deleted). */
export function StepSheet({ flow, stepId, change, onClose, reads, now }: StepSheetProps) {
  const [shownReads] = useState(() => reads ?? intakeReads());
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
  const props = {
    flow,
    change: (make: (graph: IntakeGraph) => IntakeGraph | null) => {
      setRefused(null);
      change(flow.id, make);
    },
    refuse: (why: string) => {
      setRefused(why);
      return false as const;
    },
    reads: shownReads,
    now: shownNow,
  };
  return (
    <aside className="flow-sheet" data-kind={step.kind} aria-label={`${step.name}, ${label}`} data-testid="flow-sheet">
      <header className="flow-sheet-head">
        <span className="flow-sheet-mark">
          <Icon aria-hidden />
        </span>
        <span className="flow-sheet-title">
          <span className="flow-sheet-kind">{label}</span>
          <span className="flow-sheet-name">{step.name}</span>
        </span>
        <span className="flow-sheet-flow">
          <span>in {flow.name}</span>
          <span>v{flow.version}</span>
        </span>
        <CloseButton esc onClick={onClose} />
      </header>
      <div className="flow-sheet-body">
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
    </aside>
  );
}
