import { followedSetting } from './followed-setting';

/**
 * What the needs-you inbox lists (`DaemonSettings.needsYouShows`), shared by every component of the window: the
 * inbox, the pill and each tile's needs-you look follow it as it changes, in any window. Explicit until the daemon says.
 */
export const useNeedsYouShows = followedSetting('needsYouShows', 'explicit');
