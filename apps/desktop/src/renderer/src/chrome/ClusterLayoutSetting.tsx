import { CLUSTER_STYLES, type ClusterStyle } from '@agent-board/daemon/protocol';
import { useClusterStyle } from '../board/cluster-style';
import { Fieldset, Hint, Segmented } from '../ui';

/** Each cluster style by the name Settings gives it. */
const CLUSTER_STYLE_LABELS: Record<ClusterStyle, string> = { islands: 'Islands', grid: 'Grid rows and pins' };

/**
 * Settings › Board › Cluster layout: how every zone in clusters draws its clusters. Islands hug their tiles and stay where
 * they are put; a grid packs blocks in rows by status round the ones pinned. Each keeps what the user placed in it, so
 * switching back finds it as it was. The daemon keeps it.
 */
export function ClusterLayoutSetting({ onError }: { onError: (action: string) => (error: unknown) => void }) {
  // Followed as the board follows it: the daemon's answer to a change comes back as the setting changing.
  const style = useClusterStyle();
  const change = (clusterLayout: ClusterStyle) => void window.agentBoard.flowEdges.setSettings({ clusterLayout }).catch(onError('change the cluster layout'));

  return (
    <Fieldset legend="Cluster layout">
      <Segmented aria-label="Cluster layout" options={CLUSTER_STYLES.map((id) => ({ id, label: CLUSTER_STYLE_LABELS[id] }))} value={style} onChange={change} />
      <Hint>Islands hug their tiles and stay where you drag them. Grid rows and pins packs blocks by status; a block you drag stays pinned. Tidy or Re-sort puts them back.</Hint>
    </Fieldset>
  );
}
