import { StrictMode } from 'react';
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
import { CharacterChangeDemo, CharacterLooksGallery, CharacterStylesGallery } from './board/CharacterGallery';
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
import { DEMO } from './demo/demo-mode';
import { ReviewPagesProvider } from './review/ReviewPagesProvider';
import { ReviewsProvider } from './review/ReviewsProvider';
import { GatesProvider } from './gate/GatesProvider';
import { followTheme } from './themes';
import { followViewSettings } from './board/view-settings';
import { followDesign } from './design';
import { followHarnessModels } from './harness-models';
import { followTechnical } from './technical';
import { followDock } from './dock';
import { followExtendedShortcuts } from './keys/extended-shortcuts';
import { followEscapeHatch } from './keys/escape-hatch';
import { startMenuBar } from './keys/menu-bar-bridge';
import { windowKeysFor } from './keys/menu-bar';
import { ToastProvider, TooltipProvider } from './ui';
import { ParkThought } from './keys/ParkThought';
import { flushViewSaves } from '../../shared/view-saver';
import { chromeFor, trafficLightsZone, zoneProperties } from '../../shared/traffic-lights';

const root = document.getElementById('root');
if (!root) throw new Error('missing #root element');

// Set by the main process for a popped-out session window (main/windows.ts).
const popOut = windowTargetFrom(new URLSearchParams(location.search), WINDOW_QUERY.popOut);
// Set by the main process for the Settings window (main/settings-window.ts): the pane it opens on, or empty.
const settings = new URLSearchParams(location.search).get(WINDOW_QUERY.settings) ?? undefined;
// Set by the main process for the Overview window (main/overview-window.ts).
const overview = new URLSearchParams(location.search).has(WINDOW_QUERY.overview);

// The build is in the board's title so screenshots and bug reports name the commit. A popped-out window is titled by
// its session (PopOutWindow), which this would otherwise overwrite whenever it resolved later, and Settings is Settings.
if (settings !== undefined) document.title = 'Settings';
else if (overview) document.title = 'Overview';
else if (popOut === undefined) void window.agentBoard.build().then((build) => (document.title = `agent-board · ${describeBuild(build)}`));

// The theme for the window's light or dark mode, which the Appearance setting drives (themes.ts): set before the first
// paint, and again whenever macOS or the setting changes it.
followTheme();

// The Simplified design, or Classic (design.ts): set before the first paint, and again whenever the setting changes.
followDesign();

// Show technical details under the Simplified design (technical.ts): set before the first paint, and again whenever it
// or the design changes.
followTechnical();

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
followViewSettings();

// The menu bar's items press this window's keys, and it shows the menus of what is selected here (keys/menu-bar-bridge.ts).
// It greys the keys this kind of window has no handler for.
startMenuBar(windowKeysFor(new URLSearchParams(location.search)));

// The view saves this window is waiting to make (its session windows, the board's viewport) are sent at once as the app
// quits, main waiting for them, so the next launch opens the board as it was left; and as the window itself goes.
window.agentBoard.view.onFlush(flushViewSaves);
window.addEventListener('pagehide', () => void flushViewSaves());

// How the window is framed, for the styles that keep clear of macOS's traffic lights (their safe zone,
// shared/traffic-lights.ts) and draw the drag regions round them. In full screen the lights hide, the zone goes, and
// what sat beside them moves into the corner.
const { windows } = window.agentBoard;
document.documentElement.dataset.chrome = windows.chrome;
const chromeKind = chromeFor(Object.fromEntries(new URLSearchParams(location.search)));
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

createRoot(root).render(
  <StrictMode>
    <TooltipProvider>
      <ToastProvider>
        {settings !== undefined ? (
          <DaemonGate>
            <SettingsWindow initial={settings} />
            <ParkThought />
          </DaemonGate>
        ) : overview ? (
          <DaemonGate>
            <OverviewWindow />
          </DaemonGate>
        ) : popOut !== undefined ? (
          <DaemonGate>
            <ReviewsProvider>
              <ReviewPagesProvider>
                <GatesProvider>
                  <PopOutWindow target={popOut} />
                </GatesProvider>
              </ReviewPagesProvider>
            </ReviewsProvider>
          </DaemonGate>
        ) : location.hash === '#gallery-needs-you-steps' ? (
          // A page of its own: the inbox's rows, the stepper and the strip, away from the gallery's sections.
          <div className="gallery">
            <NeedsYouStepsGallery />
          </div>
        ) : location.hash === '#gallery-needs-you-sections' ? (
          // A page of its own: the inbox in its three sections, and a dismissal's toast with Undo.
          <div className="gallery">
            <NeedsYouSectionsGallery />
          </div>
        ) : location.hash === '#gallery-triage' ? (
          // A page of its own: a triage run's card, dismiss toast, carry line, outside card, Resume and All clear.
          <div className="gallery">
            <TriageGallery />
          </div>
        ) : location.hash === '#gallery-todo' ? (
          // A page of its own too: a to-do list in each of its looks, open and folded.
          <div className="gallery">
            <TodoGallery />
          </div>
        ) : location.hash === '#gallery-simulator' ? (
          // A page of its own: a simulator tile in each of its states, from a fake device and a still of its screen.
          <div className="gallery">
            <SimulatorGallery />
          </div>
        ) : location.hash === '#gallery-long-text' ? (
          // A page of its own: every board item with long text in every field, to check that none runs past its box.
          <div className="gallery">
            <LongTextGallery />
          </div>
        ) : location.hash === '#gallery-long-text-panels' ? (
          // A page of its own: an agent's sidebar, the inbox and the zone bar with long text in every field.
          <div className="gallery">
            <LongTextPanelsGallery />
          </div>
        ) : location.hash === '#gallery-long-text-menus' ? (
          // A page of its own: menus, ⌘K's rows, dialogs and Settings' controls with long text in every field.
          <div className="gallery">
            <LongTextMenusGallery />
          </div>
        ) : location.hash === '#gallery-reading' ? (
          // A page of its own: a long document read wide with its rail, scrolled to its findings, and narrow.
          <div className="gallery">
            <ReadingGallery />
          </div>
        ) : location.hash === '#gallery-queue-hand-on' ? (
          // A page of its own: adding to the dev gallery moves its scrollbar, and so every shot that reaches the page's edge.
          <div className="gallery">
            <QueueHandOnGallery />
          </div>
        ) : location.hash === '#gallery-overview' ? (
          // A page of its own: the Overview window, full size, at eight in the morning.
          <OverviewGallery />
        ) : location.hash === '#gallery-crew-card' ? (
          // A page of its own too: a crew card in each of its looks.
          <div className="gallery">
            <CrewCardGallery />
          </div>
        ) : location.hash === '#gallery-characters' ? (
          // A page of its own too: every pose in every style, and the setting that picks one. The looks go last, so
          // the setting's shot keeps its place on the page.
          <div className="gallery">
            <CharacterStylesGallery />
            <CharactersSetting />
            <CharacterChangeDemo />
            <CharacterLooksGallery />
          </div>
        ) : location.hash === '#gallery-review-blocks' ? (
          // A review page's blocks and its buttons' states, on a page of their own.
          <div className="gallery">
            <ReviewBlocksGallery />
          </div>
        ) : location.hash === '#gallery-review-chip' ? (
          // A review's chip on the tiles of the window's design.
          <div className="gallery">
            <ReviewChipGallery />
          </div>
        ) : location.hash === '#gallery-agent-sidebar' ? (
          // A page of its own too, as its frames are many and tall.
          <div className="gallery">
            <ShelvesGallery />
          </div>
        ) : isGalleryHash(location.hash) ? (
          // A dev gallery of every primitive, tile state and character pose, for checking how they look.
          <Gallery />
        ) : (
          <DaemonGate>
            <ReviewsProvider>
              <ReviewPagesProvider>
                <GatesProvider>
                  <App />
                </GatesProvider>
              </ReviewPagesProvider>
            </ReviewsProvider>
          </DaemonGate>
        )}
      </ToastProvider>
    </TooltipProvider>
  </StrictMode>,
);
