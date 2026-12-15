import { useState, type ReactElement } from 'react';
import { Check, ChevronDown, FolderOpen, LayoutGrid, X } from 'lucide-react';
import { MAX_BOARD_NAME, ZONE_COLOR_NAMES, ZONE_COLORS, type Board, type BoardKind, type LibraryPrefab } from '@agent-board/daemon/protocol';
import { tildify } from '@agent-board/daemon/text-words';
import { errorMessage } from '../../../shared/errors';
import { usePrefabs } from '../crews/prefab-store';
import { folderLabel } from '../board/folders';
import { useRecentFolders } from '../board/RecentFolders';
import { useHomeDir } from '../session/SessionDetails';
import { Button, Dialog, ErrorText, Field, Fieldset, Hint, IconButton, Input, Menu, Segmented, Select, SwatchRadio, type MenuEntry } from '../ui';
import { BoardDot } from './BoardDot';
import { iconFits } from './boards-menu';
import { draftProblem, makeBoard, newBoardDraft, withName, withPlace, type MadeBoard, type NewBoardDraft, type NewBoardStart } from './new-board';

export interface NewBoardDialogProps {
  /** Every board: the colour suggested is one they don't have. */
  boards: readonly Board[];
  /** A board, or a flow board, which has no repo and starts empty. */
  kind?: BoardKind;
  /** The board is made and shown: what it started with, for a prefab's prompt box. */
  onMade(made: MadeBoard, start: NewBoardStart): void;
  onClose(): void;
  /** Drawn in place rather than over the window, with this draft: the gallery's. */
  inline?: boolean;
  draft?: NewBoardDraft;
  /** The crew prefabs to offer; the library's without. */
  prefabs?: readonly LibraryPrefab[];
}

/**
 * New board: its name, a default repo or folder (optional: with none, new agents on it ask where to start), and what it
 * starts with, empty or a crew prefab. Its icon and colour are suggested, to keep or change here or in its settings.
 * Make board makes it, with a zone for its repo, and shows it; Cancel or Esc makes nothing. A flow board asks only its
 * name, icon and colour: it holds intake flows, made on it, and nothing else.
 */
export function NewBoardDialog({ boards, kind = 'board', onMade, onClose, inline = false, draft: initial, prefabs: given }: NewBoardDialogProps) {
  const [draft, setDraft] = useState<NewBoardDraft>(() => initial ?? newBoardDraft(boards, kind));
  const flow = draft.kind === 'flow';
  const noun = flow ? 'flow board' : 'board';
  const [problem, setProblem] = useState<string>();
  const [making, setMaking] = useState(false);
  const library = usePrefabs();
  const prefabs = given ?? library;
  const home = useHomeDir();
  const set = (change: Partial<NewBoardDraft>) => setDraft((current) => ({ ...current, ...change }));

  const pick = async (path: string) => {
    setProblem(undefined);
    try {
      const checked = await window.agentBoard.zones.checkFolder(path);
      if (checked.status === 'rejected') setProblem(checked.message);
      else setDraft((current) => withPlace(current, checked.folder));
    } catch (error) {
      setProblem(`Could not choose a folder: ${errorMessage(error)}`);
    }
  };
  const browse = () =>
    window.agentBoard.zones.browseFolder('Default repo or folder for new agents on this board').then(
      (path) => (path === undefined ? undefined : pick(path)),
      (error: unknown) => setProblem(`Could not choose a folder: ${errorMessage(error)}`),
    );

  const make = async () => {
    const blocked = draftProblem(draft);
    if (blocked !== undefined) return setProblem(blocked);
    setMaking(true);
    try {
      onMade(await makeBoard(window.agentBoard, draft), flow ? { kind: 'empty' } : draft.start);
    } catch (error) {
      setProblem(`Could not make the ${noun}: ${errorMessage(error)}`);
      setMaking(false);
    }
  };

  // Once Make board is pressed the board is being made: closing then would only hide that, so it can't be closed.
  const close = () => {
    if (!making) onClose();
  };
  const iconOk = iconFits(draft.icon);
  const name = draft.name.trim();
  const shown = { name: name || `New ${noun}`, icon: draft.icon.trim() || null, color: draft.color };
  const picked = draft.place?.path;
  return (
    <Dialog
      title={
        <span className="board-settings-title">
          <BoardDot board={shown} />
          New {noun}
        </span>
      }
      aria-label={`New ${noun}`}
      inline={inline}
      data-testid="new-board"
      onClose={close}
      onSubmit={(event) => {
        event.preventDefault();
        void make();
      }}
      footer={
        <>
          <Button variant="ghost" disabled={making} onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" loading={making} disabled={draftProblem(draft) !== undefined}>
            Make {noun}
          </Button>
        </>
      }
    >
      <Field label="Name">
        <Input autoFocus value={draft.name} maxLength={MAX_BOARD_NAME} placeholder={flow ? 'Intake' : 'Website'} onChange={(event) => setDraft((current) => withName(current, event.target.value))} data-testid="new-board-name" />
      </Field>
      {flow ? (
        <Hint>It sorts what comes in from outside, item by item, before any agent starts: each flow on it is a lane, from its sources through its steps to where its items end.</Hint>
      ) : (
        <>
        <div className="ui-field new-board-place" role="group" aria-label="Default repo or project">
          <span className="ui-field-name">
            Default repo or project <span className="new-board-optional">(optional)</span>
          </span>
          <div className="new-board-place-row">
            <PlaceMenu picked={picked} onPick={(path) => void pick(path)} onBrowse={() => void browse()}>
              <Button variant="secondary" className="repo-field-button" icon={<FolderOpen />} trailingIcon={<ChevronDown />} data-testid="new-board-repo" aria-label={`Default repo: ${picked === undefined ? 'none' : tildify(picked, home)}`}>
                <span className="repo-field-name" data-none={picked === undefined || undefined}>
                  {picked === undefined ? 'None' : tildify(picked, home)}
                </span>
              </Button>
            </PlaceMenu>
            {picked !== undefined && <IconButton size="xs" icon={<X />} aria-label="No default repo" onClick={() => setDraft((current) => withPlace(current, null))} />}
          </div>
          <Hint>New agents on this board start here. With none, they ask for a repo or folder.</Hint>
        </div>
        <Fieldset legend="Start with">
          <Segmented
            aria-label="Start with"
            className="new-board-start"
            value={draft.start.kind}
            options={[
              { id: 'empty', label: 'Empty' },
              { id: 'prefab', label: 'A crew prefab' },
            ]}
            onChange={(kind) => set({ start: kind === 'empty' ? { kind } : { kind, prefab: draft.start.kind === 'prefab' ? draft.start.prefab : (prefabs[0]?.name ?? '') } })}
          />
          {draft.start.kind === 'empty' ? (
            <Hint>{picked === undefined ? 'Nothing on it yet.' : 'One zone for the repo.'}</Hint>
          ) : prefabs.length === 0 ? (
            <Hint>You have no crew prefabs yet. Make one from the crew library.</Hint>
          ) : (
            <>
              <Select aria-label="Crew prefab" icon={<LayoutGrid />} value={draft.start.prefab} onChange={(event) => set({ start: { kind: 'prefab', prefab: event.target.value } })} data-testid="new-board-prefab">
                {prefabs.map((prefab) => (
                  <option key={prefab.name} value={prefab.name}>
                    {prefab.icon} {prefab.name}
                  </option>
                ))}
              </Select>
              <Hint>{picked === undefined ? 'A zone with no folder, with the crew’s prompt box open in it.' : 'A zone for the repo, with the crew’s prompt box open in it.'}</Hint>
            </>
          )}
        </Fieldset>
        </>
      )}
      <Fieldset legend="Icon and colour">
        <div className="new-board-look">
          <Input className="board-settings-icon" aria-label="Icon" value={draft.icon} aria-invalid={!iconOk || undefined} placeholder={[...(name || 'N')][0]?.toUpperCase()} onChange={(event) => set({ icon: event.target.value })} />
          <div className="board-settings-colors" role="radiogroup" aria-label="Colour">
            {ZONE_COLORS.map((choice) => (
              <SwatchRadio key={choice} name="new-board-color" color={choice} aria-label={ZONE_COLOR_NAMES[choice] ?? choice} title={ZONE_COLOR_NAMES[choice] ?? choice} checked={draft.color === choice} onChange={() => set({ color: choice })} />
            ))}
          </div>
        </div>
        <Hint>Suggested for you. You can change them later in Board settings.</Hint>
      </Fieldset>
      {!iconOk && <ErrorText>An icon is one emoji or up to four letters.</ErrorText>}
      {problem !== undefined && <ErrorText>{problem}</ErrorText>}
    </Dialog>
  );
}

/** The repo picker's menu, as New agent's: the folders used lately, then Browse…. */
function PlaceMenu({ picked, onPick, onBrowse, children }: { picked: string | undefined; onPick(path: string): void; onBrowse(): void; children: ReactElement }) {
  const { folders } = useRecentFolders();
  const listed = folders ?? [];
  const entries: MenuEntry[] = [
    ...listed.map(
      (folder): MenuEntry => ({
        label: folderLabel(folder.path, undefined),
        hint: folder.path,
        icon: folder.path === picked ? <Check aria-hidden /> : <span className="agent-setup-blank" aria-hidden />,
        onSelect: () => onPick(folder.path),
      }),
    ),
    ...(listed.length > 0 ? (['separator'] as const) : []),
    { label: 'Browse…', hint: 'Any folder on disk', icon: <FolderOpen aria-hidden />, onSelect: onBrowse },
  ];
  return (
    <Menu entries={entries} align="start" side="bottom">
      {children}
    </Menu>
  );
}
