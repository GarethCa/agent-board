import { StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { describeBuild } from '@agent-board/daemon/protocol';
import '@fontsource-variable/bricolage-grotesque/opsz.css';
import '@fontsource-variable/manrope/index.css';
import '@fontsource-variable/inter/index.css';
import '@fontsource-variable/jetbrains-mono/index.css';
// Every subset (Latin Extended, Cyrillic): each loads only when a note uses its letters.
import '@fontsource/caveat/600.css';
import '@xyflow/react/dist/style.css';
import './tokens.css';
import './theme-packs.css';
import './ui/ui.css';
import './app.css';
import './session/chat-looks.css';
import './session/chat-cards.css';
import './session/shells.css';
import './session/new-tab-menu.css';
import './session/skill-list.css';
import './session/subagent-row.css';
import './chrome/chrome.css';
import './overview/overview.css';
import './onboarding/onboarding.css';
import './demo/demo.css';
import './board/shelf-tile.css';
import './whiteboard/whiteboard.css';
import './crews/prefabs.css';
import './flowboard/flowboard.css';
import { App } from './App';
import { DaemonGate } from './DaemonStatus';
import { Gallery } from './Gallery';
import { CharacterChangeDemo, CharacterGallery, CharacterLooksGallery, CharacterStylesGallery } from './board/CharacterGallery';
import { CharactersSetting } from './chrome/CharactersSetting';
import { NeedsYouStepsGallery } from './inbox/NeedsYouStepsGallery';
import { NeedsYouSectionsGallery } from './inbox/NeedsYouSectionsGallery';
import { TriageGallery } from './inbox/TriageGallery';
import { TodoGallery } from './board/items/TodoGallery';
import { SimulatorGallery } from './board/items/SimulatorGallery';
import { LongTextGallery } from './board/LongTextGallery';
import { LongTextPanelsGallery } from './board/LongTextPanelsGallery';
import { LongTextMenusGallery } from './board/LongTextMenusGallery';
import { ReadingGallery } from './doc/ReadingGallery';
import { CrewCardGallery } from './board/items/CrewCardGallery';
import { QueueHandOnGallery } from './board/items/QueueGallery';
import { ShellsGallery } from './session/ShellsGallery';
import { SubagentsGallery } from './session/SubagentsGallery';
import { ShelvesGallery } from './session/ShelvesGallery';
import { ReviewChipGallery } from './board/ReviewChipGallery';
import { ReviewBlocksGallery } from './review/blocks/ReviewBlocksGallery';
import { WINDOW_QUERY, windowTargetFrom } from '../../preload/api';
import { PopOutWindow } from './windows/PopOutWindow';
import { SettingsWindow } from './chrome/SettingsWindow';
import { OverviewWindow } from './overview/OverviewWindow';
import { OverviewGallery } from './overview/OverviewGallery';
import { isGalleryHash } from './gallery-section';
import { CAPTURE_FRAME } from './board/capture-mode';
import { EXPORTING, ExportSheet } from './whiteboard/export/ExportSheet';
import { DEMO } from './demo/demo-mode';
import { ReviewPagesProvider } from './review/ReviewPagesProvider';
import { ReviewsProvider } from './review/ReviewsProvider';
import { GatesProvider } from './gate/GatesProvider';
import { followDrafts } from './doc/drafts';
import { followTheme } from './themes';
import { followFootersMark } from './board/board-parts';
import { followControlsAway } from './board/controls-away';
import { followWindowOver } from './board/window-over';
import { followBoardLook } from './board/board-look';
import { followViewSettings } from './board/view-settings';
import { followHarnessModels } from './harness-models';
import { followDock } from './dock';
import { followExtendedShortcuts } from './keys/extended-shortcuts';
import { followEscapeHatch } from './keys/escape-hatch';
import { startMenuBar } from './keys/menu-bar-bridge';
import { windowKeysFor } from './keys/menu-bar';
import { ToastProvider, TooltipProvider } from './ui';
import { InterfaceSizeKeys } from './keys/InterfaceSizeKeys';
import { ParkThought } from './keys/ParkThought';
import { flushViewSaves } from '../../shared/view-saver';
import { DEFAULT_APPEARANCE, themeFor } from '../../shared/appearance';
import { chromeFor, trafficLightsZone, zoneProperties } from '../../shared/traffic-lights';

const root = document.getElementById('root');
if (!root) throw new Error('missing #root element');

const query = new URLSearchParams(location.search);
// Set by the main process for a popped-out session window (main/windows.ts).
const popOut = windowTargetFrom(query, WINDOW_QUERY.popOut);
// Set by the main process for the Settings window (main/settings-window.ts): the pane it opens on, or empty.
const settings = query.get(WINDOW_QUERY.settings) ?? undefined;
// Set by the main process for the Overview window (main/overview-window.ts).
const overview = query.has(WINDOW_QUERY.overview);

// The build is in the board's title so screenshots and bug reports name the commit. A popped-out window is titled by
// its session (PopOutWindow), which this would otherwise overwrite whenever it resolved later, and Settings is Settings.
if (settings !== undefined) document.title = 'Settings';
else if (overview) document.title = 'Overview';
else if (popOut === undefined) void window.agentBoard.build().then((build) => (document.title = `agent-board · ${describeBuild(build)}`));

// The theme for the window's light or dark mode, which the Appearance setting drives (themes.ts): set before the first
// paint, and again whenever macOS or the setting changes it.
// An export is always on light paper, whatever theme the app is in.
if (EXPORTING) Object.assign(document.documentElement.dataset, { theme: themeFor({ ...DEFAULT_APPEARANCE, mode: 'light' }, false).id, scheme: 'light' });
else followTheme();

// The models each harness offers (harness-models.ts): read now, and again as the window comes to the front.
followHarnessModels();

// The Dock setting (dock.ts): set before the first paint, and again whenever it is picked.
followDock();

// A capture window shows the board's canvas alone (board/capture-mode.ts, app.css).
if (CAPTURE_FRAME !== undefined) document.documentElement.dataset.capture = '';

// Demo mode hides the chrome that only matters while developing (demo/demo-mode.ts, demo/demo.css).
if (DEMO) document.documentElement.dataset.demo = '';

// Whether the keys added since the key registry work: read as the window opens, and again as it comes to the front.
followExtendedShortcuts();
followEscapeHatch();
// The drafts typed in Document and Plan tabs, the same in every window (doc/drafts.ts).
followDrafts();
followViewSettings();
// Tile footers turned off in What shows, hidden by a rule in app.css.
followFootersMark();
followControlsAway();
followWindowOver();
// The board's own window tells the daemon how it draws the board, for its other clients.
if (popOut === undefined && settings === undefined && !overview && CAPTURE_FRAME === undefined && !DEMO && !isGalleryHash(location.hash)) followBoardLook();

// The menu bar's items press this window's keys, and it shows the menus of what is selected here (keys/menu-bar-bridge.ts).
// It greys the keys this kind of window has no handler for.
startMenuBar(windowKeysFor(query));

// The view saves this window is waiting to make (its session windows, the board's viewport) are sent at once as the app
// quits, main waiting for them, so the next launch opens the board as it was left; and as the window itself goes.
window.agentBoard.view.onFlush(flushViewSaves);
window.addEventListener('pagehide', () => void flushViewSaves());

// How the window is framed, for the styles that keep clear of macOS's traffic lights (their safe zone,
// shared/traffic-lights.ts) and draw the drag regions round them. In full screen the lights hide, the zone goes, and
// what sat beside them moves into the corner.
const { windows } = window.agentBoard;
document.documentElement.dataset.chrome = windows.chrome;
const chromeKind = chromeFor(Object.fromEntries(query));
const setFullScreen = (fullScreen: boolean) => {
  document.documentElement.dataset.fullScreen = String(fullScreen);
  const zone = trafficLightsZone({ inset: windows.chrome === 'inset', fullScreen, kind: chromeKind });
  for (const [name, value] of Object.entries(zoneProperties(zone))) document.documentElement.style.setProperty(name, value);
};
setFullScreen(false);
// Asked once, unless a change arrives first: the answer would be older than the change.
let changed = false;
windows.onFullScreenChanged((fullScreen) => {
  changed = true;
  setFullScreen(fullScreen);
});
void windows.isFullScreen().then((fullScreen) => changed || setFullScreen(fullScreen), () => {});

/** The dev gallery's pages of their own, by the window's hash: adding to the gallery itself moves its shots. */
const GALLERY_PAGES: Record<string, ReactNode> = {
  // The inbox's rows, the stepper and the strip, away from the gallery's sections.
  '#gallery-needs-you-steps': <NeedsYouStepsGallery />,
  // The inbox in its three sections, and a dismissal's toast with Undo.
  '#gallery-needs-you-sections': <NeedsYouSectionsGallery />,
  // A triage run's card, dismiss toast, carry line, outside card, Resume and All clear.
  '#gallery-triage': <TriageGallery />,
  // A to-do list in each of its looks, open and folded.
  '#gallery-todo': <TodoGallery />,
  // A simulator tile in each of its states, from a fake device and a still of its screen.
  '#gallery-simulator': <SimulatorGallery />,
  // Every board item with long text in every field, to check that none runs past its box.
  '#gallery-long-text': <LongTextGallery />,
  // An agent's sidebar, the inbox and the zone bar with long text in every field.
  '#gallery-long-text-panels': <LongTextPanelsGallery />,
  // Menus, ⌘K's rows, dialogs and Settings' controls with long text in every field.
  '#gallery-long-text-menus': <LongTextMenusGallery />,
  // A long document read wide with its rail, scrolled to its findings, and narrow.
  '#gallery-reading': <ReadingGallery />,
  // Adding to the dev gallery moves its scrollbar, and so every shot that reaches the page's edge.
  '#gallery-queue-hand-on': <QueueHandOnGallery />,
  // A crew card in each of its looks.
  '#gallery-crew-card': <CrewCardGallery />,
  // Every pose in every style, and the setting that picks one. The looks go last, so the setting's
  // shot keeps its place on the page.
  '#gallery-characters': (
    <>
      <CharacterStylesGallery />
      <CharactersSetting />
      <CharacterChangeDemo />
      <CharacterLooksGallery />
    </>
  ),
  // Every subagent's pose, for the app test: the whole gallery takes about 5 s to draw, all a step there waits.
  '#gallery-poses': <CharacterGallery />,
  // A review page's blocks and its buttons' states.
  '#gallery-review-blocks': <ReviewBlocksGallery />,
  // A review's chip on an agent's tile.
  '#gallery-review-chip': <ReviewChipGallery />,
  // An agent's sidebar, in frames that are many and tall.
  '#gallery-agent-sidebar': <ShelvesGallery />,
  // Background shells in each chat look, and the bar and card under the chat.
  '#gallery-shells': <ShellsGallery />,
  // An agent's subagents standing on its message box.
  '#gallery-subagents': <SubagentsGallery />,
};
const galleryPage = GALLERY_PAGES[location.hash];

/** What the board and a popped-out window are drawn in: the daemon's connection, and the reviews and gates it keeps. */
function WithReviews({ children }: { children: ReactNode }) {
  return (
    <DaemonGate>
      <ReviewsProvider>
        <ReviewPagesProvider>
          <GatesProvider>{children}</GatesProvider>
        </ReviewPagesProvider>
      </ReviewsProvider>
    </DaemonGate>
  );
}

createRoot(root).render(
  <StrictMode>
    <TooltipProvider>
      <ToastProvider>
        {EXPORTING ? (
          <ExportSheet />
        ) : settings !== undefined ? (
          <DaemonGate>
            <SettingsWindow initial={settings} />
            <ParkThought />
            <InterfaceSizeKeys />
          </DaemonGate>
        ) : overview ? (
          <DaemonGate>
            <OverviewWindow />
          </DaemonGate>
        ) : popOut !== undefined ? (
          <WithReviews>
            <PopOutWindow target={popOut} />
          </WithReviews>
        ) : location.hash === '#gallery-overview' ? (
          // A page of its own: the Overview window, full size, at eight in the morning.
          <OverviewGallery />
        ) : galleryPage !== undefined ? (
          <div className="gallery">{galleryPage}</div>
        ) : isGalleryHash(location.hash) ? (
          // A dev gallery of every primitive, tile state and character pose, for checking how they look.
          <Gallery />
        ) : (
          <WithReviews>
            <App />
          </WithReviews>
        )}
      </ToastProvider>
    </TooltipProvider>
  </StrictMode>,
);
