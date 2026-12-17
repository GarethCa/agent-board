import { useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import {
  AGENT_ROLES,
  effortsFor,
  FIXED_MODELS,
  isOrchestratorRole,
  MAX_ROLE_NAME_LENGTH,
  ORCHESTRATOR_ROLE,
  parseRole,
  REVIEWER_ROLES,
  type Agent,
  type AgentRole,
  type Effort,
  type Harness,
  type HarnessModels,
} from '@agent-board/daemon/protocol';
import { inRepoCheckout, shortCommit } from '@agent-board/daemon/gate-rules';
import { HARNESSES } from '../harness';
import { useHarnessModels } from '../harness-models';
import { Button, Input, Menu, type MenuAction, type MenuEntry } from '../ui';
import { cx } from '../ui/cx';
import type { InputProps } from '../ui/Field';
import { HarnessMark } from './HarnessMark';

/** How each role reads in the app. */
export const ROLE_LABELS: Record<AgentRole, string> = {
  implementer: 'Implementer',
  reviewer: 'Reviewer',
  'follow-up-reviewer': 'Follow-up reviewer',
  custom: 'Custom',
};

/** How each reasoning effort reads in the app. */
export const EFFORT_LABELS: Record<Effort, string> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra' };

/** What an outer one of the reasoning levels `offered` costs, said where one is picked: higher levels think longer and use more of the plan. */
export function effortHint(effort: Effort, offered: readonly Effort[]): string | undefined {
  if (effort === 'low') return 'Fastest, least usage';
  return effort === 'ultra' || (effort === 'max' && !offered.includes('ultra')) ? 'Slowest, most usage' : undefined;
}

/**
 * What a new agent starts with besides its task: its harness, its model ('' for the harness's default), its reasoning
 * effort ('' for the default: Settings', else the harness's own) and its role, as the daemon takes it: a built-in role,
 * or a custom role's name.
 */
export interface AgentSetup {
  harness: Harness;
  model: string;
  effort: Effort | '';
  role: string | null;
}

export const DEFAULT_SETUP: AgentSetup = { harness: 'claude', model: '', effort: '', role: null };

/** `setup` on `harness` and `model` ('' for its default), at the default reasoning if the model doesn't take the level picked. */
export function onModel(models: HarnessModels, setup: AgentSetup, harness: Harness, model: string): AgentSetup {
  const { effort } = setup;
  return { ...setup, harness, model, effort: effort !== '' && effortsFor(models, harness, model || null).includes(effort) ? effort : '' };
}

/** A role as typed, read as the daemon reads it: null for none, or for a name it would refuse. */
const parsed = (role: string | null) => {
  if (role === null) return null;
  const read = parseRole(role);
  return 'error' in read ? null : read;
};

/** Whether an agent in `role` reviews a branch, on a detached checkout of it. */
export const reviews = (role: string | null): boolean => {
  const read = parsed(role);
  return read !== null && REVIEWER_ROLES.includes(read.role);
};

/** A role as the app shows it: a custom role's own name (`designer`), else the role's label. */
export function roleText(role: AgentRole, name: string | null): string {
  return name ?? ROLE_LABELS[role];
}

/** A role as typed, as its chip shows it: the app's own as their menu has them, the user's by the name they gave it. */
export const typedRoleText = (role: string | null): string => {
  if (isOrchestratorRole(role)) return 'Orchestrator';
  const read = parsed(role);
  return read === null ? 'No role' : roleText(read.role, read.name);
};

/** Whether `role` goes by a name the user gave it, which can be any length. */
export const userNamedRole = (role: string | null): boolean => !isOrchestratorRole(role) && (parsed(role)?.name ?? null) !== null;

/** A model as a chip or badge shows it: Claude's offered ones by name (`Opus`), any other id as it is. */
export function modelLabel(model: string): string {
  return FIXED_MODELS.claude.models.some((each) => each.name === model) ? model[0]!.toUpperCase() + model.slice(1) : model;
}

/**
 * An agent's reasoning effort in words (`High reasoning`), and when it takes it if it has yet to: after this turn, or
 * on restart. Null for its harness's own.
 */
export function effortText(agent: Pick<Agent, 'effort' | 'effortPending'>): string | null {
  if (agent.effort === null && agent.effortPending === null) return null;
  const when = agent.effortPending === 'after-turn' ? ' after this turn' : agent.effortPending === 'restart' ? ' on restart' : '';
  return `${agent.effort === null ? 'Default' : EFFORT_LABELS[agent.effort]} reasoning${when}`;
}

/** A row of a chip's menu, ticked when it is the one picked, with a line under it saying what it costs (`hint`). */
export const choice = (label: string, picked: boolean, onSelect: () => void, hint?: string): MenuAction => ({
  label,
  onSelect,
  icon: picked ? <Check aria-hidden /> : <span className="agent-setup-blank" aria-hidden />,
  ...(hint === undefined ? {} : { hint }),
});

/** The setup on another harness: its model means nothing there, so back to the default. */
export const onHarness = (offers: HarnessModels, setup: AgentSetup, harness: Harness): AgentSetup =>
  harness === setup.harness ? setup : onModel(offers, setup, harness, '');

/** Whether `model` is one typed for `harness`, not one of its offered ones. */
const typedModel = (offers: HarnessModels, harness: Harness, model: string) => model !== '' && !offers[harness].models.some((each) => each.name === model);

/** The rows picking a model of `harness`, ticked by what `setup` has: Default, its offered ones, and Other… to type one. */
export function modelChoices(offers: HarnessModels, harness: Harness, setup: AgentSetup, onPick: (next: AgentSetup) => void, onOther: () => void): MenuEntry[] {
  const { model } = onHarness(offers, setup, harness);
  const typed = typedModel(offers, harness, model);
  const mine = harness === setup.harness;
  const pick = (next: string) => () => onPick(onModel(offers, setup, harness, next));
  return [
    choice('Default', mine && model === '', pick('')),
    ...offers[harness].models.map(({ name }) => choice(modelLabel(name), model === name, pick(name))),
    choice(typed ? `Other: ${model}` : 'Other…', typed, onOther),
  ];
}

/** What Other… starts from: the model typed before, else nothing. */
export const typedSoFar = (offers: HarnessModels, { harness, model }: AgentSetup): string => (typedModel(offers, harness, model) ? model : '');

/** The rows picking a reasoning effort: Default, and the levels the model takes. */
export function effortChoices(offers: HarnessModels, setup: AgentSetup, onPick: (effort: AgentSetup['effort']) => void): MenuEntry[] {
  const levels = effortsFor(offers, setup.harness, setup.model || null);
  return [
    choice('Default', setup.effort === '', () => onPick('')),
    ...levels.map((each) => choice(EFFORT_LABELS[each], setup.effort === each, () => onPick(each), effortHint(each, levels))),
  ];
}

/** The rows picking a role: none, the built-in ones, Orchestrator, and Named role… to type one, from the name it has. */
export function roleChoices(role: string | null, onPick: (role: string | null) => void, onNamed: (name: string) => void): MenuEntry[] {
  const read = parsed(role);
  const named = read?.name ?? null;
  return [
    choice('No role', read === null, () => onPick(null)),
    ...AGENT_ROLES.map((each) => choice(ROLE_LABELS[each], read?.role === each && named === null, () => onPick(each))),
    choice('Orchestrator', isOrchestratorRole(role), () => onPick(ORCHESTRATOR_ROLE)),
    'separator',
    choice(named === null || isOrchestratorRole(role) ? 'Named role…' : `Named: ${named}`, named !== null && !isOrchestratorRole(role), () => onNamed(named ?? '')),
  ];
}

interface TypedChipProps {
  /** What it starts from. */
  value: string;
  onKeep(typed: string): void;
  /** The chip is back: `byKey` by ↵ or Esc, so that the chip takes the focus. */
  onDone(byKey: boolean): void;
}

/** A field in place of a chip, for a value its menu doesn't have: ↵ or leaving it keeps what is typed, Esc doesn't. */
function TypedChip({ className, value, onKeep, onDone, ...rest }: Omit<InputProps, 'value' | 'onChange'> & TypedChipProps) {
  const [typed, setTyped] = useState(value);
  // ↵ and Esc take the field away, which may blur it too: that is not a second answer.
  const done = useRef(false);
  const end = (keep: boolean, byKey: boolean) => {
    if (done.current) return;
    done.current = true;
    if (keep) onKeep(typed);
    onDone(byKey);
  };
  return (
    <Input
      size="sm"
      className={cx('agent-setup-model', className)}
      {...rest}
      // Its own Enter and Esc: neither starts the agent nor closes the form.
      data-own-escape=""
      autoFocus
      value={typed}
      onChange={(event) => setTyped(event.target.value)}
      onBlur={() => end(true, false)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          end(true, true);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          end(false, true);
        }
      }}
    />
  );
}

/** The field Other… turns the model chip into. */
export const ModelIdField = (props: TypedChipProps) => (
  <TypedChip className="add-zone-mono" aria-label="Model id" placeholder="Model id" {...props} onKeep={(typed) => props.onKeep(typed.trim())} />
);

/** The field Named role… turns the role chip into. A name the daemon would refuse (blank, control characters) is not kept. */
export const RoleNameField = ({ onKeep, ...props }: TypedChipProps) => (
  <TypedChip
    aria-label="Role name"
    placeholder="designer, researcher…"
    maxLength={MAX_ROLE_NAME_LENGTH}
    {...props}
    onKeep={(typed) => {
      const read = parsed(typed);
      if (read !== null) onKeep(read.name ?? read.role);
    }}
  />
);

/**
 * The chip menus in Ask Claude's footer: harness ▾, model ▾ and role ▾, so what will start is on show. The model menu
 * has Default, the harness's models, and Other… for a typed model id. New agent has its own (`SetupPickers`).
 */
export function AgentSetupChips({ setup, onChange }: { setup: AgentSetup; onChange(next: AgentSetup): void }) {
  const offers = useHarnessModels();
  const { harness, model, role } = setup;
  /** The model id Other… starts from, or undefined while the chip shows. */
  const [typing, setTyping] = useState<string>();
  /** The role name Named role… starts from, or undefined while the chip shows. */
  const [naming, setNaming] = useState<string>();
  const harnesses = (Object.keys(HARNESSES) as Harness[]).map((each) => choice(HARNESSES[each].label, each === harness, () => onChange(onHarness(offers, setup, each))));
  const rows = modelChoices(offers, harness, setup, onChange, () => setTyping(typedSoFar(offers, setup)));
  const models: MenuEntry[] = [...rows.slice(0, -1), 'separator', ...rows.slice(-1)];

  return (
    <span className="agent-setup" role="group" aria-label="Harness, model and role">
      <Menu entries={harnesses} side="top">
        <Button size="sm" variant="ghost" className="agent-setup-chip" aria-label={`Harness: ${HARNESSES[harness].label}`} icon={<HarnessMark harness={harness} />} trailingIcon={<ChevronDown />}>
          <span className="agent-setup-text">{HARNESSES[harness].label}</span>
        </Button>
      </Menu>
      {typing === undefined ? (
        <Menu entries={models} side="top">
          <Button size="sm" variant="ghost" className="agent-setup-chip agent-setup-model-chip" aria-label={`Model: ${model || 'Default'}`} title={model || undefined} trailingIcon={<ChevronDown />}>
            <span className="agent-setup-text">{model === '' ? 'Default' : modelLabel(model)}</span>
          </Button>
        </Menu>
      ) : (
        <ModelIdField value={typing} onKeep={(next) => onChange(onModel(offers, setup, harness, next))} onDone={() => setTyping(undefined)} />
      )}
      {naming === undefined ? (
        <Menu entries={roleChoices(role, (next) => onChange({ ...setup, role: next }), setNaming)} side="top">
          <Button size="sm" variant="ghost" className="agent-setup-chip" aria-label={`Role: ${typedRoleText(role)}`} title={parsed(role)?.name ?? undefined} trailingIcon={<ChevronDown />}>
            <span className="agent-setup-text">{typedRoleText(role)}</span>
          </Button>
        </Menu>
      ) : (
        <RoleNameField value={naming} onKeep={(next) => onChange({ ...setup, role: next })} onDone={() => setNaming(undefined)} />
      )}
    </span>
  );
}

/** The one-line note under the role: the template it starts with, `whose` naming the zone (or "the repo's"). */
export function roleNote(role: string, whose: string): string {
  return `Uses ${whose} ${typedRoleText(role)} template.`;
}

/**
 * An agent's harness, model, reasoning effort (when not its harness's own) and role on one line, and what a reviewer
 * reviews: the tile's badges' tooltip.
 */
export function agentSetupLine(agent: Pick<Agent, 'harness' | 'model' | 'effort' | 'effortPending' | 'role' | 'roleName' | 'reviews'>): string {
  const role = agent.role === null ? 'no role' : roleText(agent.role, agent.roleName);
  const effort = effortText(agent);
  const line = [HARNESSES[agent.harness].label, agent.model === null ? 'default model' : modelLabel(agent.model), ...(effort === null ? [] : [effort]), role].join(' · ');
  return agent.reviews === null ? line : `${line}. Reviews ${agent.reviews.branch} at ${shortCommit(agent.reviews.head)}.`;
}

/**
 * The same as the shelves say it, leaving out what isn't there: a default model, no role. The footer's branch line says
 * what a reviewer reviews.
 */
export function shelvesSetupLine(agent: Pick<Agent, 'harness' | 'model' | 'effort' | 'effortPending' | 'role' | 'roleName'>): string {
  const effort = effortText(agent);
  return [HARNESSES[agent.harness].label, ...(agent.model === null ? [] : [modelLabel(agent.model)]), ...(effort === null ? [] : [effort]), ...(agent.role === null ? [] : [roleText(agent.role, agent.roleName)])].join(' · ');
}

/**
 * Where an agent works, in plain words: the sidebar footer's first line with Show technical details off. It says whose
 * files the agent is in (the user's folder, the user's checkout, or a copy of its own), and never a branch name.
 */
export function plainWhereLine(agent: Pick<Agent, 'plainFolder' | 'reviews' | 'ownsWorktree' | 'worktree' | 'repoRoot'>): string {
  if (agent.plainFolder) return 'Working in your folder';
  if (agent.reviews !== null) return `Reviewing ${agent.reviews.branch}’s changes`;
  return inRepoCheckout(agent) ? 'Working in your checkout' : 'Working in its own copy';
}

/** An agent's branch as its tile and details say it: a reviewer's reads "detached @ <commit> · <branch it reviews>". */
export function branchLine(agent: Pick<Agent, 'branch' | 'reviews'>): string {
  return agent.reviews === null ? agent.branch : `detached @ ${shortCommit(agent.reviews.head)} · ${agent.reviews.branch}`;
}
