// Which project config an agent that another agent starts from a branch runs under: never one the branch chose.
import { runGit } from './git.ts';
import { invalidParams } from './params.ts';
import { projectConfigPaths } from './project-config.ts';
import { BOARD_ERROR } from './protocol.ts';
import { RpcMethodError } from './rpc.ts';
import { checkedBranchName, configLinkRefusal, configSpellingRefusal, localBaseBranch } from './worktrees.ts';

const outOfScope = (message: string) => new RpcMethodError(BOARD_ERROR.outOfScope, message);

/**
 * The repo's branch `base` names (a remote's made local first, as `localBaseBranch` does), when its
 * project config is the repo's HEAD's; else throws: an agent cut from it would otherwise run under settings the
 * agent that starts it chose. The config is that of an agent working in `folder` of the repo (`projectConfigPaths`).
 * The base is checked as `addWorktree` cuts it, by `refs/heads/<branch>` alone (never a tag or another ref of that
 * name), or, for a remote's, by `refs/remotes/<remote>/<branch>` before the local branch is made or moved there; and
 * reaches git only as a checked branch name after `--end-of-options`, so no name is ever read as an option. Anything
 * git can't answer refuses the start.
 *
 * A `reviewer`'s base is never refused for its config: it answers, too, the repo HEAD's commit, whose project config
 * the reviewer's checkout gets in place of the branch's (`addDetachedWorktree`), so it reads the branch's code under
 * the repo's own settings. A repo with no commits has no such config to put back: its reviewers are checked as others.
 * Either way a base whose config a case-insensitive disk would read by a name git doesn't check is refused
 * (`configSpellingRefusal`), and any base while the repo's own config has a link out of it (`configLinkRefusal`), which
 * neither the put-back nor the comparison sees past.
 */
export async function checkBaseConfig(
  { repoRoot, folder }: { repoRoot: string; folder: string },
  base: string,
  reviewer: boolean,
): Promise<{ name: string; configFrom?: string }> {
  const asked = await checkedBranchName(base).catch(() => {
    throw invalidParams(`${JSON.stringify(base)} is not a branch name`);
  });
  const repoHead = await runGit(repoRoot, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  // A repo with no commits yet has no HEAD to compare with: against the empty tree, any project config differs.
  const head = repoHead.ok ? repoHead.stdout : (await runGit(repoRoot, ['hash-object', '-t', 'tree', '/dev/null'])).stdout;
  const treeOf = async (ref: string, env?: Record<string, string>) => {
    const tree = await runGit(repoRoot, ['rev-parse', '--verify', '--quiet', `${ref}^{tree}`], undefined, env);
    if (!tree.ok) throw invalidParams(`could not read the files of ${ref}: ${tree.stderr}`);
    return tree.stdout;
  };
  // The base's config is checked at the commit the branch will be at, before a branch of a remote is made or moved
  // to it, so a refused base leaves the repo's branches as they were.
  const check = async (ref: string, name: string, env?: Record<string, string>) => {
    // Config the disk opens by a name git doesn't check (`.CLAUDE/…` on macOS) refuses every role: none is put back.
    const why = await configSpellingRefusal(repoRoot, [head, ref], folder, env);
    if (why !== undefined) throw outOfScope(`${name} can't be checked for project config: ${why}. Only the user can start it, with New agent.`);
    // At HEAD's own files, what a link leads to is the repo's too: only a reviewer, whose checkout could move, is refused.
    const same = !reviewer && (await treeOf(ref, env)) === (await treeOf(head));
    const linked = same ? undefined : await configLinkRefusal(repoRoot, head, folder);
    if (linked !== undefined) {
      throw outOfScope(
        `no ${reviewer ? 'reviewer' : 'agent'} can be started from ${name} by another agent: at the repo's HEAD, ${linked}. Commit the files ` +
          'themselves there in place of the link, on the branch the repo has checked out, or ask the user to start it, with New agent.',
      );
    }
    if (reviewer && repoHead.ok) return;
    const diff = await runGit(repoRoot, ['diff', '--name-only', '--no-renames', '--end-of-options', head, ref, '--', ...projectConfigPaths(folder)], undefined, env);
    if (!diff.ok) throw invalidParams(`could not compare ${name} with the repo's HEAD: ${diff.stderr.trim()}`);
    if (diff.stdout.trim() !== '') {
      throw outOfScope(
        `${name}'s project config differs from the repo's HEAD (${diff.stdout.trim().split('\n').join(', ')}): an agent ` +
          "started from it would run under that branch's settings. Only the user can start it, with New agent.",
      );
    }
  };
  const name = await localBaseBranch(repoRoot, asked, check).catch((error: unknown) => {
    if (error instanceof RpcMethodError) throw error;
    throw invalidParams(error instanceof Error ? error.message : String(error));
  });
  return { name, ...(reviewer && repoHead.ok ? { configFrom: head } : {}) };
}
