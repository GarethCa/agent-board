// Which project config an agent that another agent starts from a branch runs under: never one the branch chose.
import { runGit } from './git.ts';
import { invalidParams, outOfScope } from './params.ts';
import { projectConfigPaths } from './project-config.ts';
import { RpcMethodError } from './rpc.ts';
import { checkedBranchName, configLinkTargets, configSpellingRefusal, filesWrittenOtherwise, linkTargetChanges, localBaseBranch } from './worktrees.ts';
import { errorMessage } from './text-words.ts';

/** The commit a start's project config is compared with: `rev` as git reads it in `dir`, and what a refusal calls it. */
export interface ConfigHead {
  dir: string;
  rev: string;
  name: string;
}

/**
 * The repo's branch `base` names (a remote's made local first, as `localBaseBranch` does), when its
 * project config is the repo's HEAD's; else throws: an agent cut from it would otherwise run under settings the
 * agent that starts it chose. The config is that of an agent working in `folder` of the repo (`projectConfigPaths`).
 * The base is checked as `addWorktree` cuts it, by `refs/heads/<branch>` alone (never a tag or another ref of that
 * name), or, for a remote's, by `refs/remotes/<remote>/<branch>` before the local branch is made or moved there; and
 * reaches git only as a checked branch name after `--end-of-options`, so no name is ever read as an option. Anything
 * git can't answer refuses the start.
 *
 * A `reviewer`'s base is never refused for what is in the config itself: it answers, too, the repo HEAD's commit, whose project config
 * the reviewer's checkout gets in place of the branch's (`addDetachedWorktree`), so it reads the branch's code under
 * the repo's own settings. A repo with no commits has no such config to put back: its reviewers are checked as others.
 * Either way a base whose config a case-insensitive disk would read by a name git doesn't check is refused
 * (`configSpellingRefusal`). A worker's is refused, too, when its `.gitattributes` have git write any of the config
 * otherwise (`filesWrittenOtherwise`), the same as it is there. Where the repo's own config has a link out of it, git compares the link and not what it leads
 * to: the files behind it are compared too, and a base is refused while one leads where that can't be told for certain
 * (`configLinkTargets`). That goes for a reviewer too, as those files aren't put back: it is refused a base that changes
 * them, or how git writes them.
 *
 * With `against`, it is that commit the config is compared with (`rev` as git reads it in `dir`, called `name` in a
 * refusal), not `repoRoot`'s HEAD: in a linked worktree, that is what the agent working there committed. `base` may be `HEAD`, for what is checked out in
 * `repoRoot`, on a branch or not; its `name` is then null.
 *
 * `commit` is the one checked, for the worktree to be cut from it: a branch can move after its check. Without one, there
 * was nothing to check: `HEAD` has no commits.
 */
export async function checkBaseConfig(
  { repoRoot, folder, against }: { repoRoot: string; folder: string; against?: ConfigHead },
  base: { branch: string } | 'HEAD',
  reviewer: boolean,
): Promise<{ name: string | null; commit?: string; configFrom?: string }> {
  const { dir, rev, name: theHead } = against ?? { dir: repoRoot, rev: 'HEAD', name: "the repo's HEAD" };
  const repoHead = await runGit(dir, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`]);
  // A repo with no commits yet has no HEAD to compare with: against the empty tree, any project config differs.
  const head = repoHead.ok ? repoHead.stdout : (await runGit(repoRoot, ['hash-object', '-t', 'tree', '/dev/null'])).stdout;
  const treeOf = async (commit: string, env?: Record<string, string>) => {
    const tree = await runGit(repoRoot, ['rev-parse', '--verify', '--quiet', `${commit}^{tree}`], undefined, env);
    if (!tree.ok) throw invalidParams(`could not read the files of ${commit}: ${tree.stderr}`);
    return tree.stdout;
  };
  let commit: string | undefined;
  // The base's config is checked at the commit the branch will be at, before a branch of a remote is made or moved
  // to it, so a refused base leaves the repo's branches as they were.
  const check = async (ref: string, name: string, env?: Record<string, string>) => {
    const at = await runGit(repoRoot, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], undefined, env);
    if (!at.ok) throw invalidParams(`could not read the commit of ${name}: ${at.stderr}`);
    commit = at.stdout;
    // Config the disk opens by a name git doesn't check (`.CLAUDE/…` on macOS) refuses every role: none is put back.
    const why = await configSpellingRefusal(repoRoot, [head, commit], folder, env);
    const unchecked = (spelled: string) => outOfScope(`${name} can't be checked for project config: ${spelled}. Only the user can start it, with New agent.`, spelled);
    if (why !== undefined) throw unchecked(why);
    const badLink = (linked: string) =>
      outOfScope(
        `no ${reviewer ? 'reviewer' : 'agent'} can be started from ${name} by another agent: at ${theHead}, ${linked}. Commit the files ` +
          'themselves there in place of the link, on the branch the repo has checked out, or ask the user to start it, with New agent.',
        `at ${theHead}, ${linked}`,
      );
    const putBack = reviewer && repoHead.ok;
    // At HEAD's own files, what a link leads to is the repo's too, wherever that is. A reviewer's record must have those
    // files, though, so a link that can't be followed refuses it there as well.
    if (!putBack && (await treeOf(commit, env)) === (await treeOf(head))) return;
    const behind = await configLinkTargets(repoRoot, head, folder, env);
    if ('refused' in behind) throw badLink(behind.refused);
    const changed = await linkTargetChanges(repoRoot, head, commit, behind.targets, putBack ? [] : projectConfigPaths(folder), env);
    if ('refused' in changed) throw unchecked(changed.refused);
    const config = `${name}'s project config${behind.targets.length === 0 ? '' : ', with the files its links lead to,'}`;
    if (changed.files.length > 0) {
      const files = changed.files.join(', ');
      if (putBack) {
        throw outOfScope(
          `no reviewer can be started from ${name} by another agent: it changes files a link in the project config at ${theHead} leads to ` +
            `(${files}), and would run under that branch's version of them. Only the user can start it, with New agent.`,
          `not as at ${theHead}: ${files}`,
        );
      }
      throw outOfScope(
        `${config} differs from ${theHead} (${files}): an agent ` +
          "started from it would run under that branch's settings. Only the user can start it, with New agent.",
        `not as at ${theHead}: ${files}`,
      );
    }
    const written = await filesWrittenOtherwise(repoRoot, head, commit, putBack ? behind.targets : [...projectConfigPaths(folder), ...behind.targets], env);
    if ('refused' in written) throw unchecked(written.refused);
    if (written.files.length > 0) {
      const by = written.by.join(', ');
      const few = written.files.slice(0, 3).join(', ');
      const files = written.files.length > 3 ? `${few} and ${written.files.length - 3} more` : few;
      const reason = `its ${by} ${written.unsure ? 'may change' : 'changes'} how git writes ${files}`;
      if (putBack) {
        throw outOfScope(
          `no reviewer can be started from ${name} by another agent: its ${by} ${written.unsure ? "may change, as git before 2.40 can't tell," : 'changes'} how git writes ` +
            `files a link in the project config at ${theHead} leads to (${files}), and it would run under them. Only the user can start it, with New agent.`,
          reason,
        );
      }
      const [is, would, cause] = written.unsure ? ['may be', 'might', `${by}, which git before 2.40 can't read there`] : ['is', 'would', by];
      throw outOfScope(
        `${config} ${is} written to disk otherwise than at ${theHead} (${files}), by its ${cause}: an agent ` +
          `started from it ${would} not run under the settings the repo has. Only the user can start it, with New agent.`,
        reason,
      );
    }
  };
  const configFrom = reviewer && repoHead.ok ? { configFrom: head } : {};
  if (base === 'HEAD') {
    if (!(await runGit(repoRoot, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])).ok) return { name: null };
    await check('HEAD', `what is checked out in ${repoRoot}`);
    return { name: null, commit, ...configFrom };
  }
  const asked = await checkedBranchName(base.branch).catch(() => {
    throw invalidParams(`${JSON.stringify(base.branch)} is not a branch name`);
  });
  const name = await localBaseBranch(repoRoot, asked, check).catch((error: unknown) => {
    if (error instanceof RpcMethodError) throw error;
    throw invalidParams(errorMessage(error));
  });
  return { name, commit, ...configFrom };
}
