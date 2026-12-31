import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { isOrchestratorRole, ORCHESTRATOR_ROLE, type Agent, type LibraryPrefab, type Zone } from '@agent-board/daemon/protocol';
import { PencilLine, TriangleAlert } from 'lucide-react';
import { CrewFaces } from '../crews/icons';
import { prefabWeight } from '../crews/prefab-flow';
import { shortCrewList, usePrefabs, usePrefabsFailed } from '../crews/prefab-store';
import { HARNESSES } from '../harness';
import { Button, Checkbox, Dialog, Hint, Input, Kbd, Segmented, Textarea, Truncate } from '../ui';
import { ZoneName } from './ZoneName';
import { DEFAULT_SETUP, reviews, roleNote, type AgentSetup } from './AgentSetup';
import { bypassNoticeSeen, CodexBypassExplanation, markBypassNoticeSeen } from './codex-notice';
import { NEW_AGENT_SIZE } from '@agent-board/daemon/board-layout';
import { SelectedIssue, type PickedIssue } from './IssuePicker';
import { BranchChip, CheckoutChip, IssueChip, LaunchChip, ReviewsChip, type Branches } from './NewAgentChips';
import { namePlaceholder, reviewNote, type Checkout } from './new-agent-text';
import { lastUsedRepo, pickPlace, reviewable, reviewSpawn, startPlace, type PlacePick, type PlacePicks } from './review-target';
import { SetupPickers } from './SetupPickers';
import { StartError } from './StartError';
import { ChipLock } from './chip-lock';
import { ChipRow } from './ChipRow';
import { RepoChip, repoParam, type RepoValue } from './RepoField';
import { useCheckoutWarning } from './checkout-warning';
import { keyText } from '../keys/registry';
import { useAction } from '../use-action';
import { countUse } from '../session/agent-skills';
import { listBoxProps, SkillInk, SkillList, SkillListSays } from '../session/SkillList';
import { useTaskSkills } from './task-skills';
import { parseEnvLines } from './launch-env';
import { huddleParams, kindOptions, kindToRemember, rememberedKindFrom, type SheetKind } from './new-agent-kind';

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
  /** Crew library… was picked, under Crew. */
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

/**
 * What the dialog shows: the form, or the one-time explanation of Codex's hook-trust bypass, before the first Codex
 * agent that would use it. The daemon's warning that the new worktree has Codex config of its own comes on the tile.
 */
type Step = { kind: 'form' } | { kind: 'bypass-notice' };

/**
 * Asks for a new agent's name (optional) and task, with its agent and model, reasoning and role along the task box's
 * foot, then starts it in the zone. Under the box are chips: where the zone has no repo of its own (a group, or no zone
 * at all), which repo it works in and its branch; what a reviewer reviews, or where an orchestrator works; + Issue, in
 * a zone with a tracker, and + Launch settings. An issue picked becomes its prompt (the task, if any, follows it) and names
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
  const candidates = reviewable(zone, agents);
  /** A group (a zone with no repo of its own) asks which repo the agent works in; a repo zone's agent works in its own. */
  const group = zone === undefined || zone.repoRoot === null;
  // With no zone, the board's default place stands in for a group's default repo.
  const defaultRepo = zone === undefined ? boardStart : zone.defaultRepo;
  /** Where its agent runs given no repo: the group's own folder, while the group has no default repo. */
  const groupFolder = group && defaultRepo === null ? (zone?.groupFolder ?? null) : null;
  // A group added for a folder of the user's outside git starts its agents in that folder.
  const [picks, setPicks] = useState<PlacePicks>(() => ({
    repo: defaultRepo !== null ? { kind: 'folder', path: defaultRepo, branch: null } : zone?.userFolder === true ? { kind: 'none' } : { kind: 'scratch' },
    base: '',
    review: candidates[0]?.sessionId ?? '',
  }));
  const pick = (next: PlacePick) => setPicks((current) => pickPlace(current, next, { group, candidates }));
  /** The new branch as typed: '' takes the one made from the agent's name (or its issue's). */
  const [newBranch, setNewBranch] = useState('');
  /** Whether the user has picked a repo, which the last used must not then replace as it loads. */
  const userPicked = useRef(false);
  /** The same, for what it shows: an orchestrator starts with no repo until the user picks one. */
  const [repoChosen, setRepoChosen] = useState(false);
  const pickRepo = (next: RepoValue, byUser = true) => {
    userPicked.current ||= byUser;
    if (byUser) setRepoChosen(true);
    pick({ repo: next });
    setError(undefined);
  };
  const [prompt, setPrompt] = useState('');
  /** An orchestrator works in the repo's own checkout by default, or in a worktree like any agent. */
  const orchestrator = isOrchestratorRole(role);
  // An orchestrator in a group with no repo works in the group's own folder, its agents each picking their repo.
  const place = startPlace(picks, { reviewing: reviews(role), group, candidates });
  const { ownBranch, reviewed } = place;
  const repo: RepoValue = orchestrator && groupFolder !== null && !repoChosen ? { kind: 'none' } : place.repo;
  const [checkout, setCheckout] = useState<Checkout>('main');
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
  /** Its launch settings as typed: env vars, one NAME=value a line. */
  const [envText, setEnvText] = useState('');
  const [launchOpen, setLaunchOpen] = useState(false);
  /** What can't be read in them, once Start has tried: it keeps the agent from starting. */
  const [launchError, setLaunchError] = useState<string>();
  const launchEnv = parseEnvLines(envText);
  const task = useRef<HTMLTextAreaElement>(null);
  const skills = useTaskSkills({
    place: { harness, zoneId: zone?.id ?? null, account: harness === 'claude' ? zone?.claudeAccount : zone?.codexAccount, repo: reviewed !== undefined ? { path: reviewed.repoRoot } : group ? repoParam(repo) : undefined },
    first: role !== null ? 'role' : issue !== undefined ? 'issue' : undefined,
    text: prompt,
    setText: setPrompt,
    field: task,
  });
  const { busy, error, setError, run } = useAction();
  const [step, setStep] = useState<Step>({ kind: 'form' });

  const start = (options: { bypassNoticeShown?: boolean } = {}) => {
    if ('error' in launchEnv) return;
    setStep({ kind: 'form' });
    run(
      async () => {
        // The daemon reads the setting from the zone when it spawns.
        if (zone !== undefined && harness === 'codex' && bypass !== zone.codexBypassHookTrust) {
          onZoneChanged(await window.agentBoard.zones.configure(zone.id, { codexBypassHookTrust: bypass }));
        }
        return window.agentBoard.agents.start({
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
                baseBranch: repo.kind === 'folder' && !inMain ? picks.base.trim() || undefined : undefined,
                branch: repo.kind === 'folder' && !reviews(role) && !inMain ? newBranch.trim() || undefined : undefined,
              }
            : {}),
          ...(reviews(role) ? reviewSpawn(zone, reviewed) : {}),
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
      },
      (sessionId) => {
        if (options.bypassNoticeShown) markBypassNoticeSeen();
        countUse(skills.named);
        if (crewable) rememberKind(kindToRemember(kind));
        onStarted(sessionId, issue !== undefined);
      },
    );
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if ('error' in launchEnv) {
      setLaunchError(launchEnv.error);
      setLaunchOpen(true);
    } else if (harness === 'codex' && bypass && !bypassNoticeSeen()) setStep({ kind: 'bypass-notice' });
    else start();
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
            <Button variant="primary" autoFocus onClick={() => start({ bypassNoticeShown: true })}>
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
            Crew library…
          </Button>
        }
        footer={
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        }
      >
        <ul className="new-crew-list" aria-label="Crew prefabs">
          {shortCrewList(prefabs).map((prefab, index) => (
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
        {prefabs.length === 0 && <Hint>{libraryFailed ? "Couldn't read the Crew library. Trying again…" : 'Loading the Crew library…'}</Hint>}
      </Dialog>
    );
  }

  const branches: Branches = { base: picks.base, onBase: (base) => pick({ base }), branch: newBranch, onBranch: setNewBranch };
  /** The branches can be named in a group's repo alone: a repo zone's agent takes its own from its name. */
  const groupBranches = group && repo.kind === 'folder' ? branches : undefined;
  let placeChip: ReactNode = null;
  if (reviews(role) && (candidates.length > 0 || ownBranch)) {
    placeChip = <ReviewsChip zone={zone} candidates={candidates} reviewed={reviewed} onReviewed={(review) => pick({ review })} branches={groupBranches} />;
  } else if (orchestrator && hasRepoCheckout) {
    placeChip = <CheckoutChip checkout={checkout} onCheckout={setCheckout} branches={groupBranches} />;
  } else if (groupBranches !== undefined) {
    placeChip = <BranchChip {...groupBranches} />;
  } else if (orchestrator && repo.kind === 'none') {
    placeChip = (
      <Hint className="new-agent-place" data-testid="checkout-no-repo">
        No repo: runs in {groupFolder}. Agents it starts pick their repo per task.
      </Hint>
    );
  } else if (group) {
    placeChip = (
      <Hint className="new-agent-place">
        {repo.kind === 'scratch' ? 'A new git repo, made for this agent' : "The zone's own folder, outside git: no worktree or branch"}
      </Hint>
    );
  }
  const tracked = zone?.tracker != null && (issueZoneId === undefined || issueZoneId === zone.id) ? zone : undefined;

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
      submitKey
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy}>
            {busy ? 'Starting…' : 'Start'}
            <Kbd aria-hidden>{keyText('dialog.submit')}</Kbd>
          </Button>
        </>
      }
    >
      <Input
        icon={<PencilLine />}
        aria-label="Name (optional)"
        value={name}
        placeholder={namePlaceholder({ kind, role, issue })}
        onChange={(event) => setName(event.target.value)}
      />
      <ChipLock locked={busy}>
        <div className="new-agent-task">
          {issue !== undefined && (
            <SelectedIssue
              issue={issue}
              onClear={
                initialIssue === undefined
                  ? () => {
                      setIssue(undefined);
                      task.current?.focus();
                    }
                  : undefined
              }
            />
          )}
          {skills.led !== undefined && <SkillInk ref={skills.ink} className="ui-textarea new-agent-ink" text={prompt} led={skills.led} />}
          <Textarea
            ref={task}
            rows={5}
            aria-label="Task"
            value={prompt}
            className="new-agent-words"
            placeholder={issue !== undefined ? 'Anything to add to the issue?' : skills.offered ? 'What should it do? Or type / for a skill' : 'What should it do? Or leave it empty and type in the terminal'}
            autoFocus
            onChange={(event) => {
              skills.changed(event);
              setPrompt(event.target.value);
            }}
            onKeyDown={(event) => {
              if (skills.takes(event)) event.preventDefault();
            }}
            onBlur={skills.onBlur}
            onScroll={(event) => skills.ink.current?.scrollTo({ top: event.currentTarget.scrollTop })}
            {...(skills.offered && listBoxProps(skills.view))}
            // Esc is the list's from the first /, before the list is drawn: it closes that, not the card.
            data-own-escape={skills.view === undefined ? undefined : ''}
          />
          {skills.offered && <SkillListSays view={skills.view} />}
          {skills.view !== undefined && <SkillList view={skills.view} field={task} box={task} inTask />}
          <SetupPickers setup={setup} onChange={setSetup} />
        </div>
        {skills.note !== undefined && (
          <Hint className="ui-hint-warning" data-testid="skill-note" role="status">
            <TriangleAlert aria-hidden /> <span>{skills.note}</span>
          </Hint>
        )}
        {placeChip !== null && (
          <ChipRow>
            {group && (
              <RepoChip
                value={repo}
                reviewedRepo={reviewed?.repoRoot}
                defaultRepo={defaultRepo}
                defaultFrom={zone === undefined ? 'board' : 'zone'}
                groupFolder={groupFolder}
                onRecents={(found) => {
                  const last = lastUsedRepo(found[0], {
                    starting: busy,
                    byUser: userPicked.current,
                    byGroup: defaultRepo !== null || zone?.userFolder === true,
                    byReview: picks.branchRepo !== undefined,
                  });
                  if (last !== undefined) pickRepo(last, false);
                }}
                onPick={pickRepo}
                onError={setError}
              />
            )}
            {placeChip}
          </ChipRow>
        )}
        <ChipRow>
          {tracked !== undefined && issue === undefined && <IssueChip zone={tracked} task={task} onPick={setIssue} />}
          <LaunchChip
            open={launchOpen}
            onOpenChange={setLaunchOpen}
            value={envText}
            error={launchError}
            onChange={(text) => {
              setEnvText(text);
              setLaunchError(undefined);
            }}
          />
        </ChipRow>
      </ChipLock>
      {checkoutWarning !== undefined && (
        <Hint className="ui-hint-warning" data-testid="checkout-warning">
          <TriangleAlert aria-hidden /> {checkoutWarning}
        </Hint>
      )}
      {role !== null && (
        <Hint>
          {roleNote(role, zone === undefined ? "the repo's" : `${zone.name}'s`)}{template !== undefined && ' The task is filled in from it.'}
          {reviews(role) && ` ${reviewNote(reviewed, group ? reviewed?.repoRoot : zone.repoRoot)}`}
        </Hint>
      )}
      {harness === 'codex' && zone !== undefined && (
        <>
          <Checkbox label="Skip Codex's hook review in this zone" checked={bypass} disabled={busy} onChange={(event) => setBypass(event.target.checked)} />
          {!bypass && (
            <Hint>
              Codex asks you to review agent-board&apos;s hooks in the agent&apos;s terminal. Until you trust them, the
              tile stays idle.
            </Hint>
          )}
        </>
      )}
      <StartError error={error} />
    </Dialog>
  );
}

/** A crew prefab on the New sheet: its faces, its name, what it is for and how heavy it is. */
export function CrewSheetRow({ prefab, autoFocus = false, onPick }: { prefab: LibraryPrefab; autoFocus?: boolean; onPick(): void }) {
  return (
    <button type="button" className="ui-row new-crew-row" autoFocus={autoFocus} onClick={onPick}>
      <CrewFaces members={prefab.members} />
      <span className="new-crew-row-text">
        <Truncate text={prefab.name} className="new-crew-row-name" />
        <span>{[prefab.builtIn ? '' : 'yours', prefab.purpose].filter((part) => part !== '').join(' · ')}</span>
      </span>
      <span className="new-crew-row-weight">{prefabWeight(prefab)}</span>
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
