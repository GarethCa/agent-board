// A daemon for crew server tests: its agents on the fake harness, GitHub a fake `gh`, and a zone of a repo whose
// origin is acme/web to `gh`, pushing to a bare repo of the test's.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { vi } from 'vitest';
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import { createFakeGitHub, FAKE_GITHUB_STATE } from '@agent-board/tracker/testing';
import type { Crew, DaemonEvent, HookEvent } from '../../src/protocol.ts';
import type { FakeClock } from '../fake-clock.ts';
import { connectTestClient, git, pushesTo, recordEvents, startTestDaemon, tempDataDir, tempRepo } from '../helpers.ts';

/** A repo whose origin is GitHub's acme/web to `gh`, and pushes to a bare repo of the test's. */
export function repoWithOrigin() {
  const repo = tempRepo();
  const origin = tempDataDir();
  execFileSync('git', ['init', '--quiet', '--bare', origin]);
  git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/web.git');
  pushesTo(origin, 'https://github.com/acme/web.git');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'user.email', 'test@example.com');
  return { repo, origin };
}

/** The daemon, its client and its zone; on `clock` if given. */
export async function crewDaemon(clock?: FakeClock) {
  const github = createFakeGitHub({ ...FAKE_GITHUB_STATE, repos: [{ nameWithOwner: 'acme/web', description: null }] });
  const { repo, origin } = repoWithOrigin();
  const daemon = await startTestDaemon({
    dataDir: tempDataDir(),
    worktreesDir: tempDataDir(),
    gh: github.gh,
    pullRequestPollMs: 100,
    ...(clock === undefined ? {} : { clock }),
    // Repeating, so a maker sent back hands off again as it did at first.
    agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir(), idleNotifyMs: 200, repeat: true }),
  });
  const client = await connectTestClient(daemon);
  const zone = await client.call('zone.add', { path: repo, x: 0, y: 0, name: 'web' });
  return { github, repo, origin, client, zone, daemon };
}

export type CrewSetup = Awaited<ReturnType<typeof crewDaemon>>;

/** The crew once `until` holds of it. */
export async function crewWhen(client: CrewSetup['client'], crewId: string, until: (crew: Crew) => boolean) {
  return vi.waitFor(
    async () => {
      const [crew] = (await client.call('orchestrator.crews', { crewId })) as Crew[];
      if (crew === undefined || !until(crew)) throw new Error(`not yet: ${JSON.stringify(crew)}`);
      return crew;
    },
    { timeout: 30_000, interval: 100 },
  );
}

type Client = CrewSetup['client'];
type Recorder = ReturnType<typeof recordEvents>;

/** Saves a version 2 crew prefab named `name` and starts it on a prompt in the zone, `params` over what it starts with. */
export async function startGraph(setup: { client: Client; zone: { id: string } }, name: string, file: object, params: object = {}) {
  const text = JSON.stringify({ agentBoardCrewPrefab: 2, name, icon: 'crew', purpose: 'Work along the lines', ...file });
  await setup.client.call('orchestrator.savePrefab', { text });
  const started = await setup.client.call('orchestrator.startPrefab', { name, prompt: 'Add a footer', zoneId: setup.zone.id, ...params });
  return { crewId: started.crew!, impl: started.started[0]! };
}

/** The prompt `sessionId` was next typed that holds `text`. */
export async function promptWith(setup: { recorder: Recorder }, sessionId: string, text: string): Promise<string> {
  const event = await setup.recorder.waitFor(
    (e: DaemonEvent): e is HookEvent => e.type === 'hook' && e.sessionId === sessionId && e.event === 'UserPromptSubmit' && String(e.payload.prompt).includes(text),
  );
  return String(event.payload.prompt);
}

/** `sessionId`'s review, written as a reviewer leaves it, and heard as its next update. */
export async function reviews(setup: { client: Client }, sessionId: string, review: string) {
  const [agent] = (await setup.client.call('agent.list')).filter((each) => each.sessionId === sessionId);
  mkdirSync(join(agent!.worktree, '.agent-board'), { recursive: true });
  writeFileSync(join(agent!.worktree, '.agent-board', 'review.md'), review);
  await setup.client.call('orchestrator.setStatus', { sessionId, summary: 'Reviewed' });
}
