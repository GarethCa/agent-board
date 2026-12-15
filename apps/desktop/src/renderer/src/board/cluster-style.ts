import { followedSetting } from '../followed-setting';

/** How every zone in clusters draws them (`DaemonSettings.clusterLayout`), followed as it changes: islands until the daemon says. */
export const useClusterStyle = followedSetting('clusterLayout', 'islands');

/** Whether the daemon has said how zones in clusters draw them yet: a zone is fitted only once it has. */
export const useClusterStyleLoaded = useClusterStyle.useLoaded;
