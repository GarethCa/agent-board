// A limit's sheet: its caps, what frees a slot, who holds one now and who waits, oldest first, each with Send now.
import { useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import type { IntakeLimitConfig, IntakeLimitNode, IntakeLimitSlot } from '@agent-board/daemon/protocol';
import { Button, Dialog, ErrorText, Hint, IconButton, Radio } from '../../ui';
import { changeStep, durationWords, LIMIT_CAPS, setCap, stepCap, type LimitCap } from './sheet-edits';
import { SheetSection, useMoved, useRead, type SheetProps } from './sheet-parts';
import { errorMessage } from '../../../../shared/errors';

const CAP_NAMES: Record<LimitCap, string> = { atATime: 'At a time', perHour: 'An hour', perDay: 'A day' };

/** What frees a slot, as the sheet offers it. */
const FREES: { value: NonNullable<IntakeLimitConfig['freesWhen']>; label: string; detail?: string }[] = [
  { value: 'finished', label: 'Its agent finishes the item', detail: 'opens its pull request, or marks its job done' },
  { value: 'huddleClosed', label: 'Its huddle closes' },
  { value: 'turnEnded', label: 'Its turn ends', detail: 'for quick checks only' },
];

/** Who holds a limit's slots, and under them each agent a restart cut off, with what frees its slot. */
export function RunningSlots({ slots, now }: { slots: IntakeLimitSlot[]; now: number }) {
  if (slots.length === 0) return <Hint>Nothing holds a slot now.</Hint>;
  return (
    <>
      <ul className="flow-sheet-rows">
        {slots.map((slot) => (
          <li key={slot.itemId} className="flow-sheet-row">
            <span className="flow-sheet-row-title">{slot.title}</span>
            <span className="flow-sheet-quiet">
              {slot.job !== null ? 'a queue job' : slot.agent !== null ? 'its huddle' : 'starting'} · {durationWords(slot.since, now)}
            </span>
          </li>
        ))}
      </ul>
      {slots.map((slot) => slot.cutOff !== null && <Hint key={slot.itemId}>{slot.cutOff}.</Hint>)}
    </>
  );
}

export function LimitSheet({ flow, step, change, reads, now }: SheetProps<IntakeLimitNode>) {
  const { config } = step;
  const [moved, readAgain] = useMoved(reads, flow.id);
  const { value: limits, problem } = useRead(`${flow.id}:${moved}`, () => reads.limits(flow.id));
  const state = limits?.find((limit) => limit.nodeId === step.id);
  const [sending, setSending] = useState<{ itemId: string; title: string } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const frees = config.freesWhen ?? 'finished';

  const send = () => {
    if (sending === null) return;
    const { itemId } = sending;
    setSending(null);
    setFailed(null);
    reads.sendNow(itemId).then(
      readAgain,
      (error: unknown) => setFailed(errorMessage(error)),
    );
  };

  return (
    <>
      <SheetSection label="Caps" testId="flow-sheet-caps">
        {LIMIT_CAPS.map((cap) => {
          const value = config[cap];
          return (
            <div key={cap} className="flow-sheet-cap">
              <span>{CAP_NAMES[cap]}</span>
              <span className="flow-sheet-stepper">
                <IconButton size="sm" icon={<Minus />} aria-label={`Fewer ${CAP_NAMES[cap].toLowerCase()}`} disabled={stepCap(config, cap, -1) === null} onClick={() => change((graph) => setCap(graph, step.id, cap, -1))} />
                <span className="flow-sheet-cap-value" data-off={value === undefined || undefined}>
                  {value ?? 'off'}
                </span>
                <IconButton size="sm" icon={<Plus />} aria-label={`More ${CAP_NAMES[cap].toLowerCase()}`} onClick={() => change((graph) => setCap(graph, step.id, cap, 1))} />
              </span>
            </div>
          );
        })}
      </SheetSection>
      <SheetSection label="A slot frees when">
        <div className="flow-sheet-radios" role="radiogroup" aria-label="A slot frees when">
          {FREES.map((each) => (
            <Radio
              key={each.value}
              name={`frees-${step.id}`}
              checked={frees === each.value}
              onChange={() => change((graph) => changeStep(graph, step.id, (was) => ({ ...was, freesWhen: each.value })))}
              label={
                <span className="flow-sheet-radio">
                  {each.label}
                  {each.detail !== undefined && <span className="flow-sheet-quiet">{each.detail}</span>}
                </span>
              }
            />
          ))}
        </div>
      </SheetSection>
      {problem !== undefined && <ErrorText>{problem}</ErrorText>}
      <SheetSection label={`Running · ${state?.slots.length ?? 0}${config.atATime === undefined ? '' : ` of ${config.atATime}`}`} testId="flow-sheet-running">
        <RunningSlots slots={state?.slots ?? []} now={now} />
      </SheetSection>
      <SheetSection label="Waiting · oldest first" end="nothing is dropped" testId="flow-sheet-waiting">
        {state === undefined || state.waiting.length === 0 ? (
          <Hint>Nothing waits.</Hint>
        ) : (
          <ul className="flow-sheet-rows">
            {state.waiting.map((item) => (
              <li key={item.itemId} className="flow-sheet-row">
                <span className="flow-sheet-row-title">{item.title}</span>
                <span className="flow-sheet-quiet">waited {durationWords(item.since, now)}</span>
                <Button size="xs" variant="secondary" disabled={flow.paused} title={flow.paused ? `${flow.name} is paused: resume it to send an item on` : undefined} onClick={() => setSending({ itemId: item.itemId, title: item.title })}>
                  Send now
                </Button>
              </li>
            ))}
          </ul>
        )}
        {failed !== null && <ErrorText>{failed}</ErrorText>}
      </SheetSection>
      {sending !== null && (
        <Dialog
          role="alertdialog"
          title={`Send “${sending.title}” on now?`}
          onClose={() => setSending(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setSending(null)}>
                Cancel
              </Button>
              <Button variant="primary" onClick={send}>
                Send now
              </Button>
            </>
          }
        >
          It goes past {step.name} this once, ahead of the limit, and takes a slot as any item through does. The rest keep their places.
        </Dialog>
      )}
    </>
  );
}
