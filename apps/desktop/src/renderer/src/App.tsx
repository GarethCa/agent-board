import { Board } from './board/Board';
import { BoardCommandsProvider } from './board/commands';
import { DemoCursor } from './demo/DemoCursor';
import { InterfaceSizeKeys } from './keys/InterfaceSizeKeys';
import { ParkThought } from './keys/ParkThought';
import { SessionWindowsProvider } from './windows/SessionWindows';

/** The board, full-bleed, with the app's chrome floating over it (chrome C). */
export function App() {
  return (
    <SessionWindowsProvider>
      <BoardCommandsProvider>
        <Board />
        <DemoCursor />
        <ParkThought />
        <InterfaceSizeKeys />
      </BoardCommandsProvider>
    </SessionWindowsProvider>
  );
}
