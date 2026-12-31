import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import { accountsOf, connectTestClient, startTestDaemon, tempDataDir, tempRepo } from './helpers.ts';

function skill(root: string, name: string, description = `Does ${name}.`): void {
  const path = join(root, 'skills', name, 'SKILL.md');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `---\nname: ${name}\ndescription: ${description}\n---\n`);
}

async function board(options: { idleTimeoutMs?: number; log?(message: string): void } = {}) {
  const home = tempDataDir();
  skill(join(home, '.claude'), 'tidy');
  skill(join(home, '.codex'), 'sort');
  const dataDir = tempDataDir();
  const daemon = await startTestDaemon({ dataDir, worktreesDir: tempDataDir(), agentEnv: fakeHarnessEnv({ scenario: 'waiting', home }), ...options });
  return { dataDir, client: await connectTestClient(daemon) };
}

const named = (skills: { name: string; from: string }[]) => skills.map(({ name, from }) => `${name} ${from}`);

describe('agent.skills', () => {
  it("lists each harness's own, and refuses an agent it doesn't know", async () => {
    const { client } = await board();
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    const spawn = (harness: 'claude' | 'codex') => client.call('agent.spawn', { zoneId: zone.id, harness, prompt: 'go', cols: 100, rows: 30 });

    const claude = await spawn('claude');
    skill(join(claude.worktree, '.claude'), 'ship');
    expect(named(await client.call('agent.skills', { sessionId: claude.sessionId }))).toEqual(['ship project', 'tidy yours']);
    const codex = await spawn('codex');
    skill(join(codex.worktree, '.agents'), 'pack');
    expect(named(await client.call('agent.skills', { sessionId: codex.sessionId }))).toEqual(['pack project', 'sort yours']);
    await expect(client.call('agent.skills', { sessionId: 'nobody' })).rejects.toMatchObject({ message: expect.stringContaining('Unknown agent') });
  });
});

describe('agent.skillsAt', () => {
  it("lists what a new agent would have: in its zone, in a repo picked for it, and in a new one", async () => {
    const { client } = await board();
    const [own, picked] = [tempRepo(), tempRepo()];
    skill(join(own, '.claude'), 'ship');
    skill(join(own, '.agents'), 'pack');
    skill(join(picked, '.claude'), 'bake');
    const zone = await client.call('zone.add', { path: own, x: 0, y: 0 });
    const group = await client.call('zone.addUnbound', { name: 'Group', x: 0, y: 900 });
    const at = async (place: object) => named(await client.call('agent.skillsAt', { harness: 'claude', zoneId: zone.id, ...place }));

    expect(await at({})).toEqual(['ship project', 'tidy yours']);
    expect(await at({ harness: 'codex' })).toEqual(['pack project', 'sort yours']);
    expect(await at({ zoneId: group.id })).toEqual(['tidy yours']);
    expect(await at({ zoneId: group.id, repo: { path: picked } })).toEqual(['bake project', 'tidy yours']);
    expect(await at({ zoneId: null, repo: { path: picked } })).toEqual(['bake project', 'tidy yours']);
    expect(await at({ zoneId: null, repo: { scratch: true } })).toEqual(['tidy yours']);
    await client.call('zone.setDefaultRepo', { id: group.id, path: picked });
    expect(await at({ zoneId: group.id })).toEqual(['bake project', 'tidy yours']);
  });

  it('keeps a daemon nobody uses up while the Codex it asked may still be renewing its sign-in', async () => {
    const said: string[] = [];
    const { client } = await board({ idleTimeoutMs: 200, log: (message) => said.push(message) });
    await client.call('agent.skillsAt', { harness: 'codex', zoneId: null, repo: { scratch: true } });
    client.close();
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(said.join('\n')).not.toContain('shutting down');
  });

  it("reads the zone's own account", async () => {
    const { client, dataDir } = await board();
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    const other = { claude: tempDataDir(), codex: tempDataDir() };
    skill(other.claude, 'plan');
    skill(other.codex, 'file');
    const accounts = accountsOf(dataDir);
    const [claude, codex] = (['claude', 'codex'] as const).map((harness) => accounts.add({ harness, name: 'Work', folder: other[harness] }).id);
    await client.call('zone.configure', { id: zone.id, claudeAccount: claude!, codexAccount: codex! });
    const at = async (harness: 'claude' | 'codex') => named(await client.call('agent.skillsAt', { harness, zoneId: zone.id }));
    expect(await at('claude')).toEqual(['plan yours']);
    expect(await at('codex')).toEqual(['file yours']);
  });

  it('refuses a zone that is not there, and a path that is not whole', async () => {
    const { client } = await board();
    await expect(client.call('agent.skillsAt', { harness: 'claude', zoneId: 'none' })).rejects.toMatchObject({ message: expect.stringContaining('Unknown zone') });
    await expect(client.call('agent.skillsAt', { harness: 'claude', zoneId: null, repo: { path: 'work' } })).rejects.toThrow();
  });
});

describe('agent.skillUsed', () => {
  it('counts each by its name alone, the most used first', async () => {
    const { client } = await board();
    expect(await client.call('agent.skillUses')).toEqual([]);
    for (const name of ['tidy', 'docs:ship', 'tidy']) await client.call('agent.skillUsed', { name });
    expect(await client.call('agent.skillUses')).toEqual([
      { name: 'tidy', count: 2 },
      { name: 'docs:ship', count: 1 },
    ]);
  });

  it('refuses what is no name', async () => {
    const { client } = await board();
    for (const name of ['', 'tidy the shop', '/tidy', 'x'.repeat(200)]) await expect(client.call('agent.skillUsed', { name })).rejects.toThrow();
    expect(await client.call('agent.skillUses')).toEqual([]);
  });
});
