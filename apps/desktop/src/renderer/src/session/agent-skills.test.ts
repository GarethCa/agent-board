import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { AgentSkill, SkillsPlace, SkillUses } from '@agent-board/daemon/protocol';

const skill = (name: string): AgentSkill => ({ name, description: null, expects: null, from: 'project' });
const skills = vi.fn<(sessionId: string) => Promise<AgentSkill[]>>();
const skillUses = vi.fn<() => Promise<SkillUses[]>>();
const skillUsed = vi.fn<(name: string) => Promise<void>>();
const skillsAt = vi.fn<(place: SkillsPlace) => Promise<AgentSkill[]>>();

/** The module with nothing read yet. */
async function fresh() {
  vi.resetModules();
  return import('./agent-skills');
}

describe("an agent's skills", () => {
  beforeEach(() => {
    skills.mockReset();
    skillsAt.mockReset();
    skillUses.mockReset().mockResolvedValue([]);
    skillUsed.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal('window', { agentBoard: { agents: { skills, skillsAt, skillUses, skillUsed } } });
  });

  test('are loading until first read, each agent on its own', async () => {
    const { readSkills, skillsRead } = await fresh();
    skills.mockResolvedValue([skill('deploy')]);
    expect(skillsRead('a')).toEqual({ status: 'loading' });
    await readSkills('a');
    expect(skillsRead('a')).toEqual({ status: 'ready', skills: [skill('deploy')] });
    expect(skillsRead('b')).toEqual({ status: 'loading' });
  });

  test('of an agent about to be started are read by where it would start', async () => {
    const { readSkills, skillsRead } = await fresh();
    const place: SkillsPlace = { harness: 'codex', zoneId: 'z' };
    skillsAt.mockResolvedValue([skill('deploy')]);
    await readSkills(place);
    expect(skillsAt).toHaveBeenCalledWith(place);
    expect(skillsRead({ ...place })).toEqual({ status: 'ready', skills: [skill('deploy')] });
    expect(skillsRead({ ...place, harness: 'claude' })).toEqual({ status: 'loading' });
    expect(skillsRead({ ...place, account: 'work' })).toEqual({ status: 'loading' });
    expect(skillsRead({ ...place, repo: { path: '/repo' } })).toEqual({ status: 'loading' });
    expect(skills).not.toHaveBeenCalled();
  });

  test('are asked for once while a read is under way', async () => {
    const { readSkills } = await fresh();
    skills.mockResolvedValue([]);
    await Promise.all([readSkills('a'), readSkills('a')]);
    expect(skills).toHaveBeenCalledTimes(1);
    await readSkills('a');
    expect(skills).toHaveBeenCalledTimes(2);
  });

  test('say when they could not be read, and are read by trying again', async () => {
    const { readSkills, skillsRead } = await fresh();
    skills.mockRejectedValueOnce(new Error('no')).mockResolvedValueOnce([]);
    await readSkills('a');
    expect(skillsRead('a')).toEqual({ status: 'failed' });
    const again = readSkills('a');
    expect(skillsRead('a')).toEqual({ status: 'loading' });
    await again;
    expect(skillsRead('a')).toEqual({ status: 'ready', skills: [] });
  });

  test('stay as last read when a later read fails, the same object when nothing changed', async () => {
    const { readSkills, skillsRead } = await fresh();
    skills.mockResolvedValue([skill('deploy')]);
    await readSkills('a');
    const first = skillsRead('a');
    await readSkills('a');
    expect(skillsRead('a')).toBe(first);
    skills.mockRejectedValueOnce(new Error('no'));
    await readSkills('a');
    expect(skillsRead('a')).toBe(first);
  });

  test('are listed all the same when the counts cannot be read', async () => {
    const { readSkills, skillsRead } = await fresh();
    skills.mockResolvedValue([skill('deploy')]);
    skillUses.mockRejectedValue(new Error('no'));
    await readSkills('a');
    expect(skillsRead('a')).toEqual({ status: 'ready', skills: [skill('deploy')] });
  });

  test('are counted by name once the message has gone, and not when it did not or named none', async () => {
    const { countingUse, skillUses: counted } = await fresh();
    skillUses.mockResolvedValue([{ name: 'deploy', count: 1 }]);
    expect(await countingUse('deploy', Promise.resolve(false))).toBe(false);
    expect(await countingUse(undefined, Promise.resolve(true))).toBe(true);
    expect(skillUsed).not.toHaveBeenCalled();
    expect(await countingUse('deploy', Promise.resolve(true))).toBe(true);
    expect(skillUsed.mock.calls).toEqual([['deploy']]);
    await vi.waitFor(() => expect(counted().get('deploy')).toBe(1));
  });
});
