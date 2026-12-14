/** A node of the diagram an Ask Claude prompt sends, in the selection's coordinates. */
export interface SelectionNode {
  id: string;
  kind: string;
  text?: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What an Ask Claude prompt carries, as the daemon's `selectionPrompt` writes it. */
export interface Selection {
  /** The path of the selection's picture, from its `The picture:` line. */
  picture: string | undefined;
  /** The diagram in its ```json block, or an empty one without it. */
  diagram: { nodes: SelectionNode[]; edges: { from: string; to: string }[] };
}

/** The picture and the diagram an Ask Claude prompt names, for the scenarios that answer one. */
export function selectionOf(prompt: string): Selection {
  const picture = /The picture: `([^`]+\.png)`/.exec(prompt)?.[1];
  const json = /```json\n([\s\S]*?)\n```/.exec(prompt)?.[1];
  const parsed = JSON.parse(json ?? '{}') as Partial<Selection['diagram']>;
  return { picture, diagram: { nodes: parsed.nodes ?? [], edges: parsed.edges ?? [] } };
}
