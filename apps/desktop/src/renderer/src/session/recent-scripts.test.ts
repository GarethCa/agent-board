import { describe, expect, it } from 'vitest';
import { FOLDERS_KEPT, scriptsFolderOf, scriptsRunOf, withRun } from './recent-scripts';

describe('the scripts run lately', () => {
  const inWorktree = { repoRoot: '/code/shop', worktree: '/trees/shop/fix-cart', branch: 'fix-cart' };
  const inCheckout = { repoRoot: '/code/shop', worktree: '/code/shop', branch: 'main' };

  it('are one list for a repo’s agents, in a worktree or its own checkout', () => {
    expect(scriptsFolderOf({ agent: inWorktree })).toBe('/code/shop');
    expect(scriptsFolderOf({ agent: inCheckout })).toBe('/code/shop');
  });

  it('are the same list for a shell tile in the repo or a worktree of it', () => {
    for (const cwd of ['/code/shop', '/code/shop/web', '/trees/shop/fix-cart/web']) expect(scriptsFolderOf({ shell: { cwd }, agents: [inWorktree] })).toBe('/code/shop');
    const nested = { repoRoot: '/code/shop/vendor/pay', worktree: '/trees/pay/fix', branch: 'fix' };
    expect(scriptsFolderOf({ shell: { cwd: '/code/shop/vendor/pay' }, agents: [inCheckout, nested] })).toBe('/code/shop/vendor/pay');
  });

  it('are its folder’s for a shell tile in no repo an agent works in', () => {
    expect(scriptsFolderOf({ shell: { cwd: '/code/shop-old' }, agents: [inCheckout] })).toBe('/code/shop-old');
    expect(scriptsFolderOf({ shell: { cwd: '/code/shop' }, agents: [] })).toBe('/code/shop');
    const outsideGit = { repoRoot: '/home/me', worktree: '/home/me', branch: '' };
    expect(scriptsFolderOf({ shell: { cwd: '/home/me/shop' }, agents: [outsideGit] })).toBe('/home/me/shop');
  });

  it('are its folder’s for a shell tile below a checkout whose only agent has no branch, and the repo’s at its root', () => {
    const noBranch = { ...inCheckout, branch: '' };
    expect(scriptsFolderOf({ shell: { cwd: '/code/shop/web' }, agents: [noBranch] })).toBe('/code/shop/web');
    expect(scriptsFolderOf({ shell: { cwd: '/code/shop' }, agents: [noBranch] })).toBe('/code/shop');
    expect(scriptsFolderOf({ shell: { cwd: '/code/shop/web' }, agents: [noBranch, inWorktree] })).toBe('/code/shop');
  });

  it('keeps each folder’s last three, the latest first and each once', () => {
    const runs = ['dev', 'build', 'dev', 'test', 'lint'].reduce<ReturnType<typeof withRun>>((all, script) => withRun(all, '/code/shop', script), new Map());
    expect(runs.get('/code/shop')).toEqual(['lint', 'test', 'dev']);
    expect(withRun(runs, '/code/other', 'start').get('/code/shop')).toEqual(['lint', 'test', 'dev']);
  });

  it('forgets the folder left longest, so it never grows without end', () => {
    let runs: ReadonlyMap<string, readonly string[]> = new Map();
    for (let at = 0; at <= FOLDERS_KEPT; at += 1) runs = withRun(runs, `/code/${at}`, 'dev');
    expect(runs.size).toBe(FOLDERS_KEPT);
    expect(runs.has('/code/0')).toBe(false);
  });

  it('reads them back, and nothing from what isn’t a list of runs', () => {
    const runs = withRun(new Map(), '/code/shop', 'dev');
    expect(scriptsRunOf(JSON.stringify([...runs]))).toEqual(runs);
    expect(scriptsRunOf(undefined).size).toBe(0);
    expect(scriptsRunOf('not json').size).toBe(0);
    expect([...scriptsRunOf(JSON.stringify([['/a', 'dev'], ['/b', ['dev', 3]], 'odd', [1, []]]))]).toEqual([['/b', ['dev']]]);
  });
});
