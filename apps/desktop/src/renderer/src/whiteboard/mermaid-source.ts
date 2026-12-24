/** How a Mermaid diagram starts, once its front matter, its settings and its comments are passed: every kind the app's Mermaid has but `WORDS`. */
const KINDS = new RegExp(
  `^(?:${[
    'flowchart(?:-\\w+)?|graph|sequenceDiagram|(?:class|state)Diagram(?:-v2)?|erDiagram|gantt|pie|gitGraph|mindmap',
    'quadrantChart|requirementDiagram|C4(?:Context|Container|Component|Dynamic|Deployment)|eventmodeling',
    '(?:sankey|xychart|treemap|ishikawa|agentflow)(?:-beta)?',
    '(?:block|packet|architecture|radar|swimlane|venn|treeView|usecase|wardley|cynefin|railroad(?:-abnf|-ebnf|-peg)?)-beta',
  ].join('|')})(?=[\\s:;]|$)`,
);
/** The first line of the kinds that are everyday words too: a list or a note can start with one, so only what the kind has there may follow. */
const WORDS = /^(?:(?:timeline(?:\s+(?:LR|TD))?|journey|packet)(?:\s+title\s.*)?|block|kanban)\s*(?:%%.*)?$/;
/** A flowchart may be all on one line. */
const ONE_LINE = /^(?:flowchart|graph)\s+(?:TB|TD|BT|RL|LR)\s*;\s*\S/;

/** The Mermaid source in pasted `text`, out of its ``` fence if it has one, or undefined if it is anything else. */
export function mermaidIn(text: string): string | undefined {
  const fenced = /^\s*```mermaid[^\S\n]*\n([\s\S]*?)\n?```\s*$/.exec(text.replaceAll('\r\n', '\n'))?.[1];
  const source = (fenced ?? text.replaceAll('\r\n', '\n')).trim();
  if (fenced !== undefined) return source === '' ? undefined : source;
  const start = source
    .replace(/^---\n[\s\S]*?\n---\n/, '')
    .replace(/^(?:\s*%%[^\n]*(?:\n|$))+/, '')
    .trimStart();
  if (ONE_LINE.test(start)) return source;
  // It ends wherever `.` stops: spaces round a line break left inside it would take these patterns seconds.
  const [first = ''] = start.split(/[\n\r\u2028\u2029]/, 1);
  // A sentence can start with "graph" or "pie": a diagram has more lines, and few words on its first but for its title.
  const words = first.replace(/\stitle\s.*/, '').trim().split(/\s+/);
  return (KINDS.test(start) || WORDS.test(first)) && start.includes('\n') && words.length <= 6 ? source : undefined;
}
