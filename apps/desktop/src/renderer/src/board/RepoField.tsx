import { useContext } from 'react';
import { Check, Folder, FolderOpen, Sparkles } from 'lucide-react';
import type { AgentRepo, RecentFolder } from '@agent-board/daemon/protocol';
import { errorMessage } from '../../../shared/errors';
import { Menu, type MenuEntry } from '../ui';
import { RowTight } from './chip-fit';
import { useChipOpen } from './chip-lock';
import { folderLabel } from './folders';
import { PickerChip } from './PickerChip';
import { useRecentFolders } from './RecentFolders';

/** The repo a new agent in a group starts in: a folder in a repo, a new scratch repo, or none (the group's own folder). */
export type RepoValue = { kind: 'folder'; path: string; branch: string | null } | { kind: 'scratch' } | { kind: 'none' };

/** The repo as the spawn takes it: none for the group's own folder. */
export const repoParam = (value: RepoValue): AgentRepo | undefined =>
  value.kind === 'scratch' ? { scratch: true } : value.kind === 'folder' ? { path: value.path } : undefined;

interface RepoChipProps {
  value: RepoValue;
  /** The repo of the agent a reviewer reviews, where it runs whatever `value` is: the chip gives it, and can't be changed. */
  reviewedRepo?: string;
  /** The group's default repo (the board's, for an agent with no zone), tagged on the chip while it is the one picked. */
  defaultRepo: string | null;
  /** What the default is called in its tag: the group's, or the board's for an agent with no zone. */
  defaultFrom?: 'group' | 'board';
  /** The group's own folder, offered as No repo while the group has no default repo; null for none. */
  groupFolder: string | null;
  /** The work must be in a repo, as a crew's is: only folders are offered, and this is what Browse… asks for. */
  needed?: string;
  /** The recent folders arrived: the first is picked unless the user has picked, or the group has a default. */
  onRecents(folders: RecentFolder[]): void;
  onPick(value: RepoValue): void;
  onError(message: string): void;
}

/** Which repo a new agent or crew in a group (a zone with no repo of its own) works in. A repo zone has no such chip. */
export function RepoChip({ value, reviewedRepo, defaultRepo, defaultFrom = 'group', groupFolder, needed, onRecents, onPick, onError }: RepoChipProps) {
  const { folders } = useRecentFolders(onRecents);
  const scratch = value.kind === 'scratch';
  const none = value.kind === 'none';
  const [open, setOpen] = useChipOpen();
  const picked = value.kind === 'folder' ? value.path : undefined;
  const folderEntry = (folder: Pick<RecentFolder, 'path' | 'branch'>): MenuEntry => ({
    label: folderLabel(folder.path, undefined),
    hint: folder.path,
    icon: folder.path === picked ? <Check aria-hidden /> : <span className="agent-setup-blank" aria-hidden />,
    onSelect: () => onPick({ kind: 'folder', path: folder.path, branch: folder.branch }),
  });
  const listed = folders ?? [];
  // The default repo is offered even when no zone or agent has used it yet.
  const offered = [
    ...(defaultRepo !== null && !listed.some((folder) => folder.path === defaultRepo) ? [{ path: defaultRepo, branch: null }] : []),
    ...listed,
  ];
  const browse = () =>
    window.agentBoard.zones.browseFolder(needed ?? 'Choose where the agent works').then(
      (path) => path === undefined || onPick({ kind: 'folder', path, branch: null }),
      (failure: unknown) => onError(errorMessage(failure)),
    );
  const outsideRepos: MenuEntry[] = [
    {
      label: 'No repo, scratch folder',
      hint: "A new git repo of its own, in agent-board's scratch folder",
      icon: scratch ? <Check aria-hidden /> : <Sparkles aria-hidden />,
      onSelect: () => onPick({ kind: 'scratch' }),
    },
    ...(groupFolder === null
      ? []
      : [
          {
            label: 'No repo',
            hint: "The group's own folder, outside git",
            icon: none ? <Check aria-hidden /> : <Folder aria-hidden />,
            onSelect: () => onPick({ kind: 'none' }),
          },
        ]),
  ];
  const entries: MenuEntry[] = [
    ...offered.map(folderEntry),
    ...(picked !== undefined && !offered.some((folder) => folder.path === picked) ? [folderEntry({ path: picked, branch: null })] : []),
    ...(offered.length > 0 ? (['separator'] as const) : []),
    { label: 'Browse…', hint: 'Any folder on disk', icon: <FolderOpen aria-hidden />, onSelect: () => void browse() },
    ...(needed === undefined ? outsideRepos : []),
  ];
  const locked = reviewedRepo !== undefined;
  const path = reviewedRepo ?? picked;
  const defaultTag = !locked && path !== undefined && path === defaultRepo ? `${defaultFrom} default` : undefined;
  // A tight row hides the tag (app.css), so the tooltip says it instead.
  const tagHidden = useContext(RowTight) !== undefined;
  const shown = path !== undefined ? folderLabel(path, undefined) : scratch ? 'Scratch repo' : needed === undefined ? 'No repo' : 'Choose a repo';
  const FaceIcon = path !== undefined || (none && needed !== undefined) ? FolderOpen : scratch ? Sparkles : Folder;

  // Locked, it is the same button, so the focus stays on it. A press then opens nothing, now or once it is unlocked.
  return (
    <Menu entries={entries} open={open && !locked} onOpenChange={(next) => setOpen(next && !locked)}>
      <PickerChip
        className="new-agent-repo"
        locked={locked}
        {...(locked && { 'aria-haspopup': undefined, 'aria-expanded': undefined })}
        icon={<FaceIcon />}
        text={shown}
        title={locked ? `The review runs in ${shown}, the reviewed agent's own repo: ${reviewedRepo}` : defaultTag !== undefined && tagHidden ? `${path} (${defaultTag})` : path}
        aria-label={`Repo: ${path !== undefined ? shown : scratch ? 'scratch repo' : 'none'}`}
        end={defaultTag !== undefined && <span className="repo-field-tag">{defaultTag}</span>}
      />
    </Menu>
  );
}
