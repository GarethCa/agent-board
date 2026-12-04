import { useEffect, useRef, useState, type FormEvent } from 'react';
import { isOrchestratorRole, ORCHESTRATOR_ROLE, shortIssueId, type Agent, type LibraryPrefab, type Zone } from '@agent-board/daemon/protocol';
import { TriangleAlert } from 'lucide-react';
import { errorMessage } from '../../../shared/errors';
import { CrewFaces } from '../crews/icons';
import { prefabWeight } from '../crews/prefab-flow';
import { usePrefabs, usePrefabsFailed } from '../crews/prefab-store';
import { HARNESSES } from '../harness';
import { Button, Checkbox, Dialog, ErrorText, Field, Fieldset, Hint, Input, Kbd, Segmented, Select, Textarea, Truncate } from '../ui';
import { ZoneName } from './ZoneName';
import type { SegmentedOption } from '../ui';
import { AgentSetupChips, DEFAULT_SETUP, reviews, roleNote, type AgentSetup } from './AgentSetup';
import { bypassNoticeSeen, CodexBypassExplanation, markBypassNoticeSeen } from './codex-notice';
import { NEW_AGENT_SIZE } from '@agent-board/daemon/board-layout';
import { IssuePicker, type PickedIssue } from './IssuePicker';
import { reviewable, reviewSpawn } from './review-target';
import { repoName } from './tiles';
import { RepoField, repoParam, type RepoValue } from './RepoField';
import { useCheckoutWarning } from './checkout-warning';
import { keyText } from '../keys/registry';
import { useTechnicalDetails } from '../technical';
import { parseEnvLines } from './launch-env';
import { huddleParams, kindHint, kindOptions, kindToRemember, rememberedKindFrom, type SheetKind } from './new-agent-kind';

const CHECKOUTS: readonly SegmentedOption<'main' | 'worktree'>[] = [
  { id: 'main', label: 'Main checkout' },
  { id: 'worktree', label: 'New worktree' },
];

interface NewAgentDialogProps {
  /** The zone it starts in; none for an agent loose on the board, which needs a `position`. */
  zone?: Zone;
  /** Where an agent with no zone starts: the board's default repo, or the folder in it; null to ask. */
  boardStart?: string | null;
  /** The agents on the board: a reviewer reviews the branch of one of its zone's repo. */
  agents: readonly Agent[];
  /** The issue to start from, picked already (from an issue card), and the zone whose tracker it is in. */
  issue?: PickedIssue;
  issueZoneId?: string;
  /** Its name, filled in already (from ⌘K). */
  name?: string;
  /** Where its tile goes in the zone, or on the board (from the Agent tool, or a card there); the board slots it in without. */
  position?: { x: number; y: number };
  /** Its tile is on the board, as the agent the session id will be; `fromIssue` when it starts from an issue. */
  onStarted(sessionId: string, fromIssue: boolean): void;
  onCancel(): void;
  /** The zone's settings changed. */
  onZoneChanged(zone: Zone): void;
  /** A crew prefab was picked, under Crew: its prompt box takes this sheet's place. */
  onCrew(prefab: LibraryPrefab): void;
  /** All prefabs… was picked, under Crew. */
  onCrewLibrary(): void;
}

/** What was last started from the sheet (a huddle, or a crew on picking its prefab), kept so it is picked first next time: never Plain agent. */
const SHEET_KIND = 'agent-board.new-agent-sheet';
const rememberedKind = (): SheetKind => {
  try {
    return rememberedKindFrom(localStorage.getItem(SHEET_KIND));
  } catch {
    return 'huddle';
  }
};
const rememberKind = (kind: SheetKind) => {
  try {
    localStorage.setItem(SHEET_KIND, kind);
  } catch {
    // It only remembers: the sheet opens on Huddle next time.
  }
};
/** The most prefabs Crew lists before All prefabs…: yours first. */
const SHEET_PREFABS = 4;

/**
 * What the dialog shows: the form, or the one-time explanation of Codex's hook-trust bypass, before the first Codex
 * agent that would use it. The daemon's warning that the new worktree has Codex config of its own comes on the tile.
 */
type Step = { kind: 'form' } | { kind: 'bypass-notice' };

/**
 * Asks for a new agent's task and name (optional), with its harness, model and role in the footer's chips
 *, then starts it in the zone. Where the zone has no repo of its own (a group, or no zone at all) a Repo field
 * comes first: which repo it works in, with its base and new branch folded under it. A reviewer picks the agent whose branch it reviews. In a zone with a
 * tracker it can start from an issue instead: the issue becomes its prompt (the task, if any, follows it) and names
 * its branch. The zone's Codex setting is saved only when a Codex agent starts, so Cancel leaves it as it was. Start
 * closes it as soon as the agent's tile is on the board: what fails after that stays on the tile.
 */
export function NewAgentDialog({ zone, boardStart = null, agents, issue: initialIssue, issueZoneId, name: initialName = '', position, onStarted, onCancel, onZoneChanged, onCrew, onCrewLibrary }: NewAgentDialogProps) {
  // Started for an agent already (from an issue, or a name typed in ⌘K), it has no Crew to switch to.
  const crewable = initialIssue === undefined && initialName === '';
  const [kind, setKind] = useState<SheetKind>(() => (crewable ? rememberedKind() : 'huddle'));
  const prefabs = usePrefabs();
  const libraryFailed = usePrefabsFailed();
  const [setup, setSetup] = useState<AgentSetup>(DEFAULT_SETUP);
  const { harness, model, effort, role } = setup;
  const kindSwitch = (
    <Segmented<SheetKind>
      className="new-agent-kind"
      aria-label="Start"
      value={kind}
      onChange={setKind}
      options={kindOptions(crewable)}
    />
  );
  const kindLine = (
    <Hint data-testid="new-agent-kind-hint">
      {kindHint(kind)}
    </Hint>
  );
  // Under the Simplified design the model, reasoning and role chips go with Show technical details: switching it off puts
  // them back to their defaults, so nothing they set stays on the dialog with no chip to change it.
  const technicalShown = useTechnicalDetails();
  useEffect(() => {
    if (!technicalShown) setSetup((current) => ({ ...current, model: '', effort: '', role: null }));
  }, [technicalShown]);
  const candidates = reviewable(zone, agents);
  /** The agent whose branch a reviewer reviews, by session id: '' for the zone's repo's checked-out branch. */
  const [reviewed, setReviewed] = useState(candidates[0]?.sessionId ?? '');
  /** A group (a zone with no repo of its own) asks which repo the agent works in; a repo zone's agent works in its own. */
  const group = zone === undefined || zone.repoRoot === null;
  // With no zone, the board's default place stands in for a group's default repo.
  const defaultRepo = zone === undefined ? boardStart : zone.defaultRepo;
  /** Where its agent runs given no repo: the group's own folder, while the group has no default repo. */
  const groupFolder = group && defaultRepo === null ? (zone?.groupFolder ?? null) : null;
  // A group added for a folder of the user's outside git starts its agents in that folder.
  const [pickedRepo, setRepo] = useState<RepoValue>(
    defaultRepo !== null ? { kind: 'folder', path: defaultRepo, branch: null } : zone?.userFolder === true ? { kind: 'none' } : { kind: 'scratch' },
  );
  const [baseBranch, setBaseBranch] = useState('');
  /** The new branch as typed: '' takes the one made from the agent's name (or its issue's). */
  const [newBranch, setNewBranch] = useState('');
  /** Whether the user has picked a repo, which the last used must not then replace as it loads. */
  const userPicked = useRef(false);
  /** The same, for what it shows: an orchestrator starts with no repo until the user picks one. */
  const [repoChosen, setRepoChosen] = useState(false);
  const pickRepo = (next: RepoValue, byUser = true) => {
    userPicked.current ||= byUser;
    if (byUser) setRepoChosen(true);
    setRepo(next);
    setBaseBranch(next.kind === 'folder' ? (next.branch ?? '') : '');
    setError(undefined);
  };
  const [prompt, setPrompt] = useState('');
  /** An orchestrator works in the repo's own checkout by default, or in a worktree like any agent. */
  const orchestrator = isOrchestratorRole(role);
  // An orchestrator in a group with no repo works in the group's own folder, its agents each picking their repo.
  const repo: RepoValue = orchestrator && groupFolder !== null && !repoChosen ? { kind: 'none' } : pickedRepo;
  /** A group with no repo of its own to review has no checked-out branch to offer. */
  const ownBranch = !group || repo.kind === 'folder';
  const [checkout, setCheckout] = useState<'main' | 'worktree'>('main');
  /** The orchestrator template the task was filled with, while it is still what the task says. */
  const [template, setTemplate] = useState<string>();
  const hasRepoCheckout = !group || repo.kind === 'folder';
  const inMain = orchestrator && hasRepoCheckout && checkout === 'main';
  // Starting in a checkout that is dirty or off its default branch still works: the row only says so.
  const checkoutWarning = useCheckoutWarning(inMain ? (group ? (repo.kind === 'folder' ? repo.path : undefined) : (zone?.repoRoot ?? undefined)) : undefined);
  // Choosing the orchestrator role fills the task from its template; choosing another role takes it back out, unedited.
  useEffect(() => {
    if (!orchestrator) {
      setTemplate((filled) => {
        if (filled !== undefined) setPrompt((current) => (current === filled ? '' : current));
        return undefined;
      });
      return;
    }
    if (zone === undefined) return;
    let cancelled = false;
    window.agentBoard.zones.roleTemplates(zone.id).then(
      (templates) => {
        const body = templates.find((each) => each.role.toLowerCase() === ORCHESTRATOR_ROLE)?.body ?? '';
        // A template with variables can only be filled in by the daemon, which starts it as it always does.
        if (cancelled || body === '' || body.includes('{{')) return;
        setTemplate(body);
        setPrompt((current) => (current === '' ? body : current));
      },
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [orchestrator, zone?.id]);
  const [name, setName] = useState(initialName);
  const [issue, setIssue] = useState<PickedIssue | undefined>(initialIssue);
  const [bypass, setBypass] = useState(zone?.codexBypassHookTrust ?? true);
  /** Its launch settings as typed: env vars, one NAME=value a line, under the technical details. */
  const [envText, setEnvText] = useState('');
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string>();
  const [step, setStep] = useState<Step>({ kind: 'form' });

  const start = async (options: { bypassNoticeShown?: boolean } = {}) => {
    const launchEnv = technicalShown ? parseEnvLines(envText) : { env: {} };
    if ('error' in launchEnv) return setError(launchEnv.error);
    setStep({ kind: 'form' });
    setStarting(true);
    setError(undefined);
    try {
      // The daemon reads the setting from the zone when it spawns.
      if (zone !== undefined && harness === 'codex' && bypass !== zone.codexBypassHookTrust) {
        onZoneChanged(await window.agentBoard.zones.configure(zone.id, { codexBypassHookTrust: bypass }));
      }
      const sessionId = await window.agentBoard.agents.start({
        zoneId: zone?.id ?? null,
        harness,
        model: model || undefined,
        effort: effort || undefined,
        role: role ?? undefined,
        ...huddleParams(kind),
        ...(Object.keys(launchEnv.env).length > 0 ? { launchSettings: { env: launchEnv.env } } : {}),
        ...(group
          ? {
              repo: repoParam(repo),
              baseBranch: repo.kind === 'folder' && !inMain ? baseBranch.trim() || undefined : undefined,
              branch: repo.kind === 'folder' && !reviews(role) && !inMain ? newBranch.trim() || undefined : undefined,
            }
          : {}),
        ...(reviews(role) ? reviewSpawn(zone, candidates.find((agent) => agent.sessionId === reviewed)) : {}),
        prompt,
        ...(inMain ? { checkout: 'main' as const } : {}),
        // The task holds the template, if it still does: then the daemon doesn't add it again.
        ...(template !== undefined && prompt.includes(template) ? { noTemplate: true } : {}),
        name: name.trim() || undefined,
        issueId: issue?.id,
        issueZoneId: issue === undefined ? undefined : issueZoneId,
        position,
        ...NEW_AGENT_SIZE,
      });
      if (options.bypassNoticeShown) markBypassNoticeSeen();
      if (crewable) rememberKind(kindToRemember(kind));
      onStarted(sessionId, issue !== undefined);
    } catch (failure) {
      setError(errorMessage(failure));
      setStarting(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (harness === 'codex' && bypass && !bypassNoticeSeen()) setStep({ kind: 'bypass-notice' });
    else void start();
  };

  const back = (
    <Button variant="ghost" onClick={() => setStep({ kind: 'form' })}>
      Back
    </Button>
  );

  if (step.kind === 'bypass-notice') {
    return (
      <Dialog
        aria-label="About Codex hooks"
        title="Codex agents skip hook review"
        onClose={onCancel}
        footer={
          <>
            {back}
            <Button variant="primary" autoFocus onClick={() => void start({ bypassNoticeShown: true })}>
              Start
            </Button>
          </>
        }
      >
        <CodexBypassExplanation />
        <p>
          To review agent-board&apos;s hooks once instead, turn off &ldquo;Skip Codex&apos;s hook review&rdquo; for the
          zone. Codex then asks in the agent&apos;s terminal, and until you trust its hooks the tile can&apos;t show
          what the agent is doing.
        </p>
      </Dialog>
    );
  }

  // Fixed while the switch is shown, so the switch stays where it is as the harness or the kind changes.
  const sheetTitle = <NewSheetTitle zone={zone} />;

  if (kind === 'crew') {
    return (
      <Dialog
        aria-label="New agent"
        title={sheetTitle}
        headEnd={kindSwitch}
        onClose={onCancel}
        footerStart={
          <Button
            variant="ghost"
            onClick={() => {
              rememberKind('crew');
              onCrewLibrary();
            }}
          >
            All prefabs…
          </Button>
        }
        footer={
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        }
      >
        {kindLine}
        <ul className="new-crew-list" aria-label="Crew prefabs">
          {prefabs.slice(0, SHEET_PREFABS).map((prefab, index) => (
            <li key={prefab.name}>
              <CrewSheetRow
                prefab={prefab}
                autoFocus={index === 0}
                onPick={() => {
                  rememberKind('crew');
                  onCrew(prefab);
                }}
              />
            </li>
          ))}
        </ul>
        {prefabs.length === 0 && <Hint>{libraryFailed ? "Couldn't read the library. Trying again…" : 'Loading the library…'}</Hint>}
      </Dialog>
    );
  }

  return (
    <Dialog
      aria-label="New agent"
      title={
        crewable ? (
          sheetTitle
        ) : (
          <NewSheetTitle what={`${HARNESSES[harness].label} agent`} zone={zone} />
        )
      }
      headEnd={kindSwitch}
      onClose={onCancel}
      onSubmit={submit}
      footerStart={<AgentSetupChips setup={setup} onChange={setSetup} technical reasoning />}
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={starting}>
            {starting ? 'Starting…' : 'Start'}
            <Kbd aria-hidden>{keyText('dialog.submit')}</Kbd>
          </Button>
        </>
      }
    >
      {kindLine}
      {group && (
        <RepoField
          value={repo}
          defaultRepo={defaultRepo}
          defaultFrom={zone === undefined ? 'board' : 'group'}
          groupFolder={groupFolder}
          baseBranch={baseBranch}
          branch={newBranch}
          reviewer={reviews(role)}
          inPlace={inMain}
          reviewsPicked={reviews(role) && reviewed !== ''}
          onRecents={(found) => {
            // The last used is the repo to start with, unless the group names one, or a folder of the user's, or the user has picked.
            if (found[0] !== undefined && defaultRepo === null && zone?.userFolder !== true && !userPicked.current) pickRepo({ kind: 'folder', path: found[0].path, branch: found[0].branch }, false);
          }}
          onPick={pickRepo}
          onBaseBranch={setBaseBranch}
          onBranch={setNewBranch}
          onError={setError}
        />
      )}
      {orchestrator && repo.kind === 'none' && (
        <div className="ui-field">
          <span className="ui-field-name">Checkout</span>
          <Hint data-testid="checkout-no-repo">
            No repo: runs in {groupFolder}. Agents it starts pick their repo per task.
          </Hint>
        </div>
      )}
      {orchestrator && hasRepoCheckout && (
        <div className="ui-field">
          <span className="ui-field-name">Checkout</span>
          <Segmented<'main' | 'worktree'>
            aria-label="Checkout"
            value={checkout}
            onChange={setCheckout}
            options={CHECKOUTS}
          />
          <Hint>
            {checkout === 'main'
              ? "Works in the repo's own folder, on the branch checked out there. Agents it starts get worktrees of their own."
              : 'Works in a worktree and branch of its own, as any agent does.'}
          </Hint>
          {checkoutWarning !== undefined && (
            <Hint className="ui-hint-warning" data-testid="checkout-warning">
              <TriangleAlert aria-hidden /> {checkoutWarning}
            </Hint>
          )}
        </div>
      )}
      {zone?.tracker != null && (issueZoneId === undefined || issueZoneId === zone.id) ? (
        <Fieldset legend="Start from an issue (optional)">
          <IssuePicker zone={zone} selected={issue} onSelect={setIssue} />
        </Fieldset>
      ) : (
        issue !== undefined && (
          <Hint>
            Starts from {shortIssueId(issue)}: {issue.title}
          </Hint>
        )
      )}
      <Field label="Task">
        <Textarea
          rows={3}
          value={prompt}
          placeholder={issue === undefined ? 'Task (optional)… or type it in the terminal' : 'Task (optional, after the issue)…'}
          autoFocus={zone?.tracker == null}
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) event.currentTarget.form?.requestSubmit();
          }}
        />
      </Field>
      <Field label="Name (optional)">
        <Input
          value={name}
          placeholder={issue === undefined ? 'From the task' : `${shortIssueId(issue)}: ${issue.title}`}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      {technicalShown && (
        <Field label="Launch settings (optional)" hint="Env vars it starts with, kept through restarts. Only their names are shown.">
          <Textarea rows={2} value={envText} spellCheck={false} placeholder="NAME=value, one a line" onChange={(event) => setEnvText(event.target.value)} />
        </Field>
      )}
      {reviews(role) && (
        <Field label="Reviews">
          <Select value={reviewed} onChange={(event) => setReviewed(event.target.value)}>
            {candidates.map((agent) => (
              <option key={agent.sessionId} value={agent.sessionId}>
                {agent.name} · {agent.branch}
                {agent.repoRoot === zone?.repoRoot ? '' : ` (${repoName(agent.repoRoot)})`}
              </option>
            ))}
            {ownBranch && <option value="">The repo&apos;s checked-out branch</option>}
          </Select>
        </Field>
      )}
      {role !== null && (
        <Hint>
          {roleNote(role, zone === undefined ? "the repo's" : `${zone.name}'s`)}{template !== undefined && ' The task is filled in from it.'}
          {reviews(role) && ' It starts on a detached checkout of that branch, in a worktree of its own.'}
        </Hint>
      )}
      {harness === 'codex' && zone !== undefined && (
        <>
          <Checkbox label="Skip Codex's hook review in this zone" checked={bypass} onChange={(event) => setBypass(event.target.checked)} />
          {!bypass && (
            <Hint>
              Codex asks you to review agent-board&apos;s hooks in the agent&apos;s terminal. Until you trust them, the
              tile stays idle.
            </Hint>
          )}
        </>
      )}
      {error && <ErrorText>{error}</ErrorText>}
    </Dialog>
  );
}

/** A crew prefab on the New sheet: its faces, its name and how heavy it is; its purpose on hover. */
export function CrewSheetRow({ prefab, autoFocus = false, onPick }: { prefab: LibraryPrefab; autoFocus?: boolean; onPick(): void }) {
  return (
    <button type="button" className="ui-row new-crew-row" title={prefab.purpose} autoFocus={autoFocus} onClick={onPick}>
      <CrewFaces members={prefab.members} />
      <span className="new-crew-row-text">
        <Truncate text={prefab.name} className="new-crew-row-name" />
        <span>
          {prefab.builtIn ? 'built in' : 'yours'} · {prefabWeight(prefab)}
        </span>
      </span>
    </button>
  );
}

/** The New sheet's title: what it starts, and the zone it starts it in, cut short when long. */
export function NewSheetTitle({ what, zone }: { what?: string; zone: { name: string } | undefined }) {
  return (
    <>
      New{what !== undefined && ` ${what}`}
      {zone !== undefined && ' in '}
      {zone !== undefined && <ZoneName name={zone.name} />}
    </>
  );
}
