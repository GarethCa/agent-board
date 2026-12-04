import { followedSetting } from '../followed-setting';

/** How every zone in clusters draws them (`DaemonSettings.clusterLayout`), followed as it changes: islands until the daemon says. */
export const useClusterStyle = followedSetting('clusterLayout', 'islands');
