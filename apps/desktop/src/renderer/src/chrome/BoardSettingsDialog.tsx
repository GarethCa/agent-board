import { useState } from 'react';
import { FolderOpen, X } from 'lucide-react';
import { MAX_BOARD_NAME, ZONE_COLOR_NAMES, ZONE_COLORS, type Board } from '@agent-board/daemon/protocol';
import { tildify } from '@agent-board/daemon/text-words';
import { errorMessage } from '../../../shared/errors';
import { useHomeDir } from '../session/SessionDetails';
import { Button, Dialog, ErrorText, Field, Fieldset, Hint, IconButton, Input, SwatchRadio } from '../ui';
import { BoardDot } from './BoardDot';
import { iconFits, placeFromFolder, settingsChanges, type BoardDraft } from './boards-menu';

export interface BoardSettingsDialogProps {
  board: Board;
  onClose(): void;
  /** Drawn in place rather than over the window: the gallery's. */
  inline?: boolean;
}

/**
 * A board's settings: its name, icon and colour, and its default repo and folder, which new agents on it start in.
 * Either can be None, and then new agents ask where to start, as in a zone with no folder.
 */
export function BoardSettingsDialog({ board, onClose, inline = false }: BoardSettingsDialogProps) {
  const [draft, setDraft] = useState<BoardDraft>(() => ({ name: board.name, icon: board.icon ?? '', color: board.color, defaultRepo: board.defaultRepo, defaultFolder: board.defaultFolder }));
  const [problem, setProblem] = useState<string>();
  const [saving, setSaving] = useState(false);
  const home = useHomeDir();
  const set = (change: Partial<BoardDraft>) => setDraft((current) => ({ ...current, ...change }));
  // A colour the board has that is none of the swatches (one set by hand) stays a choice.
  const colors = ZONE_COLORS.includes(board.color as (typeof ZONE_COLORS)[number]) ? ZONE_COLORS : [board.color, ...ZONE_COLORS];

  const choose = async () => {
    setProblem(undefined);
    try {
      const path = await window.agentBoard.zones.browseFolder('Default repo or folder for new agents on this board');
      if (path === undefined) return;
      const checked = await window.agentBoard.zones.checkFolder(path);
      if (checked.status === 'rejected') setProblem(checked.message);
      else set(placeFromFolder(checked.folder));
    } catch (error) {
      setProblem(`Could not choose a folder: ${errorMessage(error)}`);
    }
  };

  const save = async () => {
    const changes = settingsChanges(board, draft);
    if (changes === undefined) return onClose();
    setSaving(true);
    try {
      await window.agentBoard.boards.update(changes);
      onClose();
    } catch (error) {
      setProblem(`Could not save the board: ${errorMessage(error)}`);
      setSaving(false);
    }
  };

  const iconOk = iconFits(draft.icon);
  const shown = { name: draft.name.trim() || board.name, icon: draft.icon.trim() || null, color: draft.color };
  return (
    <Dialog
      title={
        <span className="board-settings-title">
          <BoardDot board={shown} />
          Board settings
        </span>
      }
      aria-label="Board settings"
      inline={inline}
      data-testid="board-settings"
      onClose={onClose}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" loading={saving} disabled={draft.name.trim() === '' || !iconOk}>
            Save
          </Button>
        </>
      }
    >
      <Field label="Name">
        <Input autoFocus value={draft.name} maxLength={MAX_BOARD_NAME} onChange={(event) => set({ name: event.target.value })} data-testid="board-settings-name" />
      </Field>
      <Field label="Icon" hint="An emoji or a letter. Left blank, the board shows its name's first letter.">
        <Input className="board-settings-icon" value={draft.icon} aria-invalid={!iconOk || undefined} placeholder={[...board.name.trim()][0]?.toUpperCase()} onChange={(event) => set({ icon: event.target.value })} />
      </Field>
      {!iconOk && <ErrorText>An icon is one emoji or up to four letters.</ErrorText>}
      <Fieldset legend="Colour">
        <div className="board-settings-colors" role="radiogroup" aria-label="Colour">
          {colors.map((choice) => (
            <SwatchRadio key={choice} name="board-color" color={choice} aria-label={ZONE_COLOR_NAMES[choice] ?? choice} title={ZONE_COLOR_NAMES[choice] ?? choice} checked={draft.color === choice} onChange={() => set({ color: choice })} />
          ))}
        </div>
      </Fieldset>
      <Fieldset legend="Default repo or folder" className="board-settings-place">
        <div className="board-settings-place-grid">
          <span className="board-settings-place-label">Repo</span>
          <span className="board-settings-path" data-none={draft.defaultRepo === null || undefined} data-testid="board-settings-repo" title={draft.defaultRepo ?? undefined}>
            {draft.defaultRepo === null ? 'None' : tildify(draft.defaultRepo, home)}
          </span>
          {draft.defaultRepo !== null && <IconButton size="xs" icon={<X />} className="board-settings-clear" aria-label="No default repo" onClick={() => set({ defaultRepo: null, defaultFolder: null })} />}
          <Button size="sm" icon={<FolderOpen />} className="board-settings-choose" onClick={() => void choose()}>
            Choose…
          </Button>
          {draft.defaultRepo !== null && (
            <>
              <span className="board-settings-place-label">Folder</span>
              <span className="board-settings-path" data-none={draft.defaultFolder === null || undefined} data-testid="board-settings-folder">
                {draft.defaultFolder === null ? 'Whole repo' : draft.defaultFolder}
              </span>
              {draft.defaultFolder !== null && <IconButton size="xs" icon={<X />} className="board-settings-clear" aria-label="No default folder" onClick={() => set({ defaultFolder: null })} />}
            </>
          )}
        </div>
        <Hint>New agents on this board start here. Clear it (×) and they ask for a repo or folder.</Hint>
      </Fieldset>
      {/* Who else can open the board: shown once boards are shared. */}
      <Fieldset legend="People · later" className="board-settings-people" hidden />
      {problem !== undefined && <ErrorText>{problem}</ErrorText>}
    </Dialog>
  );
}
