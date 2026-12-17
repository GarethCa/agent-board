import { useState } from 'react';
import { Brain, User } from 'lucide-react';
import type { Harness } from '@agent-board/daemon/protocol';
import { RoleIcon } from '../crews/icons';
import { HARNESSES } from '../harness';
import { useHarnessModels } from '../harness-models';
import { useTechnicalDetails } from '../technical';
import type { MenuEntry } from '../ui';
import { choice, EFFORT_LABELS, effortChoices, modelChoices, ModelIdField, onHarness, onModel, roleChoices, RoleNameField, typedRoleText, typedSoFar, userNamedRole, type AgentSetup } from './AgentSetup';
import { ChipMenu } from './chip-lock';
import { ChipRow } from './ChipRow';
import { HarnessMark } from './HarnessMark';
import { agentText } from './new-agent-text';
import { PickerChip } from './PickerChip';

/**
 * The pickers along the bottom of New agent's task box: agent and model, reasoning, and role. Each reads what is
 * picked, or its own name while nothing is. The model, reasoning and role are technical details: with those left out,
 * only the agent is picked here.
 */
export function SetupPickers({ setup, onChange }: { setup: AgentSetup; onChange(next: AgentSetup): void }) {
  const technicalShown = useTechnicalDetails();
  const offers = useHarnessModels();
  const { harness, effort, role } = setup;
  /** What the field in place of a chip starts from, while one is typed in: a model id, or a role's name. */
  const [typing, setTyping] = useState<{ what: 'model' | 'role'; from: string }>();
  /** The chip that a field just gave its place back to by a key: it takes the focus. */
  const [back, setBack] = useState<'model' | 'role'>();
  const type = (what: 'model' | 'role', from: string) => {
    setBack(undefined);
    setTyping({ what, from });
  };
  const done = (byKey: boolean) => {
    setBack(byKey ? typing?.what : undefined);
    setTyping(undefined);
  };
  const harnesses = Object.keys(HARNESSES) as Harness[];
  const agents: MenuEntry[] = technicalShown
    ? harnesses.flatMap((each): MenuEntry[] => [
        { heading: HARNESSES[each].label },
        ...modelChoices(offers, each, setup, onChange, () => {
          const on = onHarness(offers, setup, each);
          onChange(on);
          type('model', typedSoFar(offers, on));
        }),
      ])
    : harnesses.map((each) => choice(HARNESSES[each].label, each === harness, () => onChange(onHarness(offers, setup, each))));

  return (
    <ChipRow className="new-agent-pickers" role="group" aria-label={technicalShown ? 'Agent, model, reasoning and role' : 'Agent'}>
      {typing?.what === 'model' ? (
        <ModelIdField value={typing.from} onKeep={(model) => onChange(onModel(offers, setup, harness, model))} onDone={done} />
      ) : (
        <ChipMenu entries={agents}>
          <PickerChip variant="ghost" gives autoFocus={back === 'model'} icon={<HarnessMark harness={harness} />} text={agentText(setup)} aria-label={`${technicalShown ? 'Agent and model' : 'Agent'}: ${agentText(setup)}`} />
        </ChipMenu>
      )}
      {technicalShown && (
        <>
          <ChipMenu entries={effortChoices(offers, setup, (next) => onChange({ ...setup, effort: next }))}>
            <PickerChip
              variant="ghost"
              icon={<Brain />}
              text={effort === '' ? 'Reasoning' : EFFORT_LABELS[effort]}
              title="How hard it thinks: higher levels think longer and use more of your plan"
              aria-label={`Reasoning: ${effort === '' ? 'Default' : EFFORT_LABELS[effort]}`}
            />
          </ChipMenu>
          {typing?.what === 'role' ? (
            <RoleNameField value={typing.from} onKeep={(next) => onChange({ ...setup, role: next })} onDone={done} />
          ) : (
            <ChipMenu entries={roleChoices(role, (next) => onChange({ ...setup, role: next }), (from) => type('role', from))}>
              <PickerChip
                variant="ghost"
                className={userNamedRole(role) ? 'new-agent-named-role' : undefined}
                autoFocus={back === 'role'}
                icon={role === null ? <User /> : <RoleIcon member={{ id: '', name: null, role }} />}
                text={role === null ? 'Role' : typedRoleText(role)}
                aria-label={`Role: ${typedRoleText(role)}`}
              />
            </ChipMenu>
          )}
        </>
      )}
    </ChipRow>
  );
}
