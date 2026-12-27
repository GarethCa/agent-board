import mermaid from 'mermaid';
import { expect, it } from 'vitest';
import { MERMAID_KINDS } from './mermaid-kinds-fixture';
import { mermaidIn } from './mermaid-source';

it.each([
  ['a flowchart', 'flowchart TD\n  A --> B', 'flowchart TD\n  A --> B'],
  ['a sequence', '\nsequenceDiagram\r\n  A->>B: hi\r\n', 'sequenceDiagram\n  A->>B: hi'],
  ['one in a fence', '```mermaid\npie\n  "Cats" : 3\n```\n', 'pie\n  "Cats" : 3'],
  ['one with front matter and a comment', '---\ntitle: Plan\n---\n%% drawn by hand\ngantt\n  title Plan', '---\ntitle: Plan\n---\n%% drawn by hand\ngantt\n  title Plan'],
  ['a pie with a long title', 'pie title Pets adopted by our volunteers in 2026\n  "Cats" : 3', 'pie title Pets adopted by our volunteers in 2026\n  "Cats" : 3'],
  ['a flowchart on one line', 'graph LR; A-->B; B-->C', 'graph LR; A-->B; B-->C'],
])('finds %s in what is pasted', (_what, text, source) => expect(mermaidIn(text)).toBe(source));

it.each([['', 'graph'], ['words', 'graph theory is about nodes and edges\nand more'], ['one word', 'timeline'], ['a sentence with a semicolon', 'graph theory; it is about nodes'], ['code', '```ts\nconst a = 1;\n```'], ['a word that only starts as one', 'pieces\nof eight']])(
  'leaves the rest: %s',
  (_what, text) => expect(mermaidIn(text)).toBeUndefined(),
);

it.each([
  'timeline for launch\n- book the venue', 'timeline: launch\n- book the venue', 'block of flats\n- the lift is out', 'packet loss on the wifi\nsince Monday',
  'requirement: users can log in\nwith a password', 'journey to work\n- bus', 'kanban for the team\n- one column each',
  'architecture review\n- the new cache', 'radar for the team\n- one ring each',
])('leaves a list or a note that only starts with the word for a diagram: %j', (text) => expect(mermaidIn(text)).toBeUndefined());

it.each([
  'timeline\n  2026 : Launch', 'timeline LR\n  2026 : Launch', 'timeline TD title Our plan\n  2026 : Launch', 'timeline title The launch of our new app in 2026\n  2026 : Launch',
  'journey title My day\n  section Work', 'packet title A header\n  0-7: "Port"', 'packet %% drawn by hand\n  0-7: "Port"', 'block\n  a b', 'kanban\n  Todo', 'requirementDiagram\n  requirement a {',
])('finds a diagram whose first line has only what its kind takes there: %j', (text) => expect(mermaidIn(text)).toBe(text));

it.each(['\r', '\u2028'])('reads a first line of endless spaces round a lone %j at once', (end) => {
  const spaces = ' '.repeat(40_000);
  const started = performance.now();
  for (const start of ['journey title', 'timeline LR', 'block', 'graph', 'pie']) mermaidIn(`${start}${spaces}${end}${spaces}x\n  a`);
  expect(performance.now() - started).toBeLessThan(1_000);
});

it('reads a huge paste of nothing but whitespace after a first word at once', () => {
  const started = performance.now();
  for (const start of ['', 'journey', 'journey title', 'timeline LR', 'packet', 'block', 'kanban', 'graph', '%%', '```mermaid\n```'])
    for (const space of [' ', '\t', '\n', '\r\n', '\u00a0', '\u2028']) mermaidIn(`${start}${space.repeat(200_000)}x\n  a`);
  expect(performance.now() - started).toBeLessThan(5_000);
});

/** Not a diagram: a mistake, front matter with no end, and Mermaid's own version. */
const NONE = ['error', '---', 'info'];

it('knows every kind this Mermaid draws', async () => {
  // It learns its kinds with the first source it is given.
  await mermaid.parse('none', { suppressErrors: true });
  const kinds = mermaid.getRegisteredDiagramsMetadata().map(({ id }) => id).filter((id) => !NONE.includes(id));
  expect(kinds.length).toBeGreaterThan(30);
  expect(kinds.filter((id) => mermaidIn(MERMAID_KINDS[id] ?? '') !== MERMAID_KINDS[id])).toEqual([]);
});
