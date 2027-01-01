import type { ChatTheme } from './chat-theme';
import { openShellOf, type ShellCardState } from './shell-card';
import { ShellBar } from './ShellBar';
import { ShellsCard } from './ShellsCard';
import { cardShells, shellBar, type Shell } from './shells';
import type { ShellFocus } from './use-shell-focus';
import type { ShellOutputs, WorkflowRuns } from './use-shell-output';
import type { CardPlace } from './use-shell-tray';

export interface ShellTrayProps {
  outputs: ShellOutputs;
  runs: WorkflowRuns;
  /** Every shell and workflow of the conversation whose state is known. */
  shells: Shell[];
  card: ShellCardState;
  place: CardPlace;
  focus: ShellFocus;
  onBar(): void;
  onRow(id: string): void;
  onClose(): void;
  onShow(id: string): void;
  chatTheme?: ChatTheme;
}

/** The shells the card lists where it is open; none where it is closed. */
const listedIn = (card: ShellCardState, shells: Shell[]) => (card.open ? cardShells(shells, card.added) : []);

/** What sits between a chat and its message box while the agent has shells or workflows: the bar, and over it the Background card unless it is in the sidebar. */
export function ShellTray({ outputs, runs, shells, card, place, focus, onBar, onRow, onClose, onShow, chatTheme }: ShellTrayProps) {
  const bar = shellBar(shells);
  const listed = listedIn(card, shells);
  return (
    <>
      {listed.length > 0 && place === 'above-bar' && (
        <div className="shell-tray" data-page-theme={chatTheme}>
          <ShellsCard outputs={outputs} runs={runs} shells={listed} at={openShellOf(card, shells)} focus={focus} onRow={onRow} onClose={onClose} onShow={onShow} />
        </div>
      )}
      {bar && <ShellBar bar={bar} runs={runs} open={listed.length > 0 && place !== 'other-shelf'} onPress={onBar} button={focus.bar} chatTheme={chatTheme} />}
    </>
  );
}

/** The same card in the sidebar's Now, in the app's own colours as the sidebar is: every shell's lines, and every workflow's agents, at once. */
export function ShelfShells({ outputs, runs, shells, card, place, focus, onClose, onShow }: ShellTrayProps) {
  const listed = listedIn(card, shells);
  if (listed.length === 0 || place === 'above-bar') return null;
  return (
    <div className="shelf-shells" data-page-theme="match">
      <ShellsCard outputs={outputs} runs={runs} shells={listed} at={openShellOf(card, shells)} focus={focus} onClose={onClose} onShow={onShow} />
    </div>
  );
}
