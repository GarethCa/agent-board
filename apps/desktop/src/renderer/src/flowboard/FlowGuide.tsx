// The guide on a flow just made: asks for each blank in it, one at a time, and saves the answer on the step it is for,
// then gives a webhook's address. Clicking a source or an end opens it on that step's one setting.
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { IntakeGraph } from '@agent-board/daemon/protocol';
import { ipcErrorMessage } from '../../../shared/errors';
import { Button, ErrorText, Input, Island, Select, useToast } from '../ui';
import { fillBlank, namesIn, repoFrom, type Blank, type GuideAt, type GuideOn } from './flow-blanks';
import type { FlowWorld } from './flow-board-destinations';
import { TrackerProblem, useAsked, useTrackerProblem, type TrackerReads } from './flow-trackers';
import { SavedInput, useRead } from './sheets/sheet-parts';

const QUESTIONS: Record<Blank['field'], string> = {
  repos: 'Which repo?',
  teams: 'Which team?',
  question: 'What should the quick agent ask about each item?',
  zoneId: 'Which zone should the agents work in?',
  queue: 'Which queue should these wait in?',
  agentId: 'Which agent should get these?',
};

export interface FlowGuideProps {
  flowId: string;
  at: GuideAt | GuideOn;
  world: FlowWorld;
  trackers: TrackerReads;
  /** How many times Getting started has closed: the trackers are asked again after each. */
  setUps: number;
  /** Makes a change to the flow's graph and saves it. */
  change(make: (graph: IntakeGraph) => IntakeGraph | null): void;
  onConnect?(): void;
  onClose(): void;
  /** The guide's own element, which the board measures. */
  bar: RefObject<HTMLDivElement | null>;
}

/** What the guide says at `at`: its question, and a line under it. */
function wordsAt(at: FlowGuideProps['at']): [string, string] {
  if (at === 'done') return ['That’s a whole flow', 'Every blank is filled. Click a step to change it.'];
  if ('webhook' in at) return [`Where ${at.webhook.name} listens`, 'Post JSON here from this Mac, with the secret as a bearer token. The address’s port can change when agent-board restarts.'];
  return [QUESTIONS[at.blank.field], 'n' in at ? `Blank ${at.n} of ${at.of} · ${at.blank.stepName}` : at.blank.stepName];
}

export function FlowGuide({ flowId, at, world, trackers, setUps, change, onConnect, onClose, bar }: FlowGuideProps) {
  const close = useRef<HTMLButtonElement>(null);
  const [title, line] = wordsAt(at);
  // Two flows made from the same start have the same step ids.
  const key = at === 'done' ? at : 'webhook' in at ? `${flowId}:${at.webhook.id}` : `${flowId}:${at.blank.stepId}:${at.blank.field}`;
  // Ready to answer as each comes up, unless the user is at work somewhere else, such as in a step's own sheet. A field
  // still being read takes focus once it can be answered.
  const takeFocus = useCallback(() => {
    const now = document.activeElement;
    if (now !== null && now !== document.body && bar.current?.contains(now) !== true) return;
    const field = bar.current?.querySelector<HTMLElement>('input:not([readonly]), select');
    (field ?? close.current)?.focus();
  }, [bar]);
  useEffect(takeFocus, [key, takeFocus]);
  const skips = at !== 'done' && 'n' in at;
  return (
    <Island ref={bar} className="flow-guide view-control" data-testid="flow-guide" role="region" aria-label="Finish this flow">
      <div className="flow-guide-words" aria-live="polite">
        <strong>{title}</strong>
        <span>{line}</span>
      </div>
      {at !== 'done' && (
        <div key={key} className="flow-guide-field">
          {'webhook' in at ? (
            <WebhookAddress flowId={flowId} sourceId={at.webhook.id} />
          ) : (
            <BlankField
              blank={at.blank}
              value={'value' in at ? at.value : ''}
              world={world}
              trackers={trackers}
              setUps={setUps}
              onFill={(settings) => change((graph) => fillBlank(graph, at.blank.stepId, settings))}
              onConnect={onConnect}
              onReady={takeFocus}
            />
          )}
        </div>
      )}
      <Button ref={close} variant={skips ? 'ghost' : 'primary'} size="sm" onClick={onClose}>
        {skips ? 'Skip' : 'Done'}
      </Button>
    </Island>
  );
}

/** A webhook source's address, and buttons to copy it and its secret, which is read only then and never shown. */
function WebhookAddress({ flowId, sourceId }: { flowId: string; sourceId: string }) {
  const { intake } = window.agentBoard;
  const toasts = useToast();
  const { value, problem } = useRead('address', () => intake.webhook(flowId, sourceId));
  const copy = async (what: string, read: () => Promise<string>) => {
    try {
      await navigator.clipboard.writeText(await read());
      toasts.show({ id: 'flow-webhook-copied', tone: 'success', message: `Copied the ${what}` });
    } catch (error) {
      toasts.show({ id: 'flow-webhook-copied', tone: 'error', message: `Could not copy the ${what}: ${ipcErrorMessage(error)}` });
    }
  };
  if (problem !== undefined) return <ErrorText>Could not read its address: {problem}</ErrorText>;
  return (
    <>
      <Input aria-label="Its address" readOnly value={value?.url ?? ''} placeholder="Reading its address…" />
      <div className="flow-guide-copies">
        <Button size="xs" disabled={value === undefined} onClick={() => void copy('address', async () => value!.url)}>
          Copy address
        </Button>
        <Button size="xs" disabled={value === undefined} onClick={() => void copy('secret', async () => (await intake.webhookSecret(flowId, sourceId)).secret)}>
          Copy secret
        </Button>
      </div>
    </>
  );
}

interface BlankFieldProps extends Pick<FlowGuideProps, 'world' | 'trackers' | 'setUps' | 'onConnect'> {
  blank: Blank;
  /** What it is now: empty while blank. */
  value: string;
  onFill(settings: Record<string, unknown>): void;
  /** A field that was being read can be answered now. */
  onReady(): void;
}

function BlankField({ blank, value, world, onFill, ...reads }: BlankFieldProps) {
  const label = QUESTIONS[blank.field];
  const place = (zoneId: string | null) => {
    const zone = world.zones.find((each) => each.id === zoneId);
    const board = world.boards.find((each) => each.id === zone?.boardId);
    return [board?.name, zone?.name].filter((name) => name !== undefined).join(' · ');
  };
  switch (blank.field) {
    case 'repos':
      return <RepoField label={label} value={value} onFill={onFill} {...reads} />;
    case 'teams':
      return <TeamField label={label} value={value} onFill={onFill} {...reads} />;
    case 'question':
      return <SavedInput aria-label={label} placeholder="Is this worth building now?" value={value} onSave={(text) => text.trim() !== '' && onFill({ question: text.trim() })} />;
    case 'zoneId':
      return <Pick label={label} value={value} none="No zones yet: add one to a board first" options={world.zones.map((zone) => ({ id: zone.id, name: place(zone.id) }))} onPick={(zoneId) => onFill({ zoneId })} />;
    case 'queue': {
      const queues = world.items.filter((item) => item.kind === 'queue' && item.zoneId !== null);
      const title = (item: (typeof queues)[number]) => String((item.data as { title?: unknown }).title ?? 'Queue');
      return <Pick label={label} value={value} none="No queues yet: add one to a zone first" options={queues.map((item) => ({ id: item.id, name: `${title(item)} (${place(item.zoneId)})` }))} onPick={(id) => onFill({ zoneId: queues.find((item) => item.id === id)?.zoneId, queue: id })} />;
    }
    case 'agentId':
      return <Pick label={label} value={value} none="No agents running: start one first" options={world.agents.filter((agent) => agent.endedAt === null).map((agent) => ({ id: agent.sessionId, name: agent.name }))} onPick={(agentId) => onFill({ agentId })} />;
  }
}

/** A list to pick one from; with nothing to list, it says `none`. `several` is what it has when that is no one choice. */
function Pick({ label, value, none, several, options, reading, onPick }: { label: string; value: string; none: string; several?: string; options: { id: string; name: string }[]; reading?: boolean; onPick(id: string): void }) {
  return (
    <Select aria-label={label} disabled={reading} value={options.some(({ id }) => id === value) ? value : ''} onChange={(event) => onPick(event.target.value)}>
      <option value="" disabled>
        {options.length === 0 ? none : several || 'Pick one…'}
      </option>
      {options.map(({ id, name }) => (
        <option key={id} value={id}>
          {name}
        </option>
      ))}
    </Select>
  );
}

type TrackerFieldProps = Omit<BlankFieldProps, 'blank' | 'world'> & { label: string };

/** A repo, or several, typed or picked from those gh can see: only the latest are listed, so any may be typed. */
function RepoField({ label, value, trackers, setUps, onFill, onConnect }: TrackerFieldProps) {
  const [refused, setRefused] = useState(false);
  const asked = useAsked(setUps);
  const problem = useTrackerProblem(trackers, 'github', asked);
  const { value: listed } = useRead(`github:${asked}`, () => trackers.scopes('github'));
  const save = (text: string) => {
    const repos = namesIn(text).map(repoFrom);
    const read = repos.length > 0 && !repos.includes(null);
    setRefused(!read);
    if (read) onFill({ repos });
  };
  return (
    <>
      <SavedInput aria-label={label} placeholder="owner/name" list="flow-guide-repos" value={value} onSave={save} />
      <datalist id="flow-guide-repos">{listed?.status === 'ok' && listed.scopes.map(({ key }) => <option key={key} value={key} />)}</datalist>
      {refused && <ErrorText>A repo is owner/name, such as acme/web</ErrorText>}
      {problem !== undefined && <TrackerProblem problem={problem} onConnect={onConnect} />}
    </>
  );
}

/** A team, picked from those Linear lists, or its key typed while it can't list them. */
function TeamField({ label, value, trackers, setUps, onFill, onConnect, onReady }: TrackerFieldProps) {
  const asked = useAsked(setUps);
  const problem = useTrackerProblem(trackers, 'linear', asked);
  const { value: listed, problem: unlisted } = useRead(`linear:${asked}`, () => trackers.scopes('linear'));
  // Once the user types a key they keep the box, though its teams are listed meanwhile.
  const [typed, setTyped] = useState(false);
  const shows = typed ? 'box' : listed?.status === 'ok' ? 'list' : listed === undefined && unlisted === undefined ? 'reading' : 'box';
  useEffect(() => {
    if (shows !== 'reading') onReady();
  }, [shows, onReady]);
  if (shows !== 'box') {
    const teams = listed?.status === 'ok' ? listed.scopes : [];
    return <Pick label={label} value={value} several={value} reading={shows === 'reading'} none={shows === 'reading' ? 'Reading its teams…' : 'Linear lists no teams'} options={teams.map(({ key, name }) => ({ id: key, name }))} onPick={(team) => onFill({ teams: [team] })} />;
  }
  const said = problem ?? (unlisted === undefined ? undefined : `Could not list its teams: ${unlisted}`);
  const save = (text: string) => {
    const teams = namesIn(text.toUpperCase());
    return teams.length > 0 && onFill({ teams });
  };
  return (
    <>
      <SavedInput aria-label={label} placeholder="Its key, such as ENG" value={value} onInput={() => setTyped(true)} onSave={save} />
      {said !== undefined && <TrackerProblem problem={said} onConnect={onConnect} />}
    </>
  );
}
