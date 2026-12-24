import { MAX_MERMAID_LINES } from '../../../shared/mermaid';

/** What Mermaid says is wrong: a `mistake` in the source in its own words, less the list of what it expected, and a setting or a picture put as what the reader can do. */
export function plainError(message: string): { error: string; mistake?: true } {
  if (message.startsWith('Edge limit exceeded')) return { error: `This diagram has too many lines to draw: the most is ${MAX_MERMAID_LINES}.` };
  if (message.startsWith('No diagram type detected')) return { error: 'This isn’t a diagram Mermaid knows. It starts with its kind, such as flowchart or sequenceDiagram.' };
  if (message.includes('source image cannot be decoded')) return { error: "Pictures in a diagram aren't loaded here." };
  // The parser's list of every token it would have taken fills half the drawing, and tells most people nothing.
  // Its newer parser, for pie, gitGraph and others, puts the list mid-line, and may report several mistakes at once.
  if (message.startsWith('Parsing failed:')) return { error: message.replace(/:? Expecting[: ][\s\S]*?(?=\s*(?:Lexer|Parse) error on line |$)/g, ''), mistake: true };
  // The older one starts a line with it. Not cut mid-line: the source it quotes may have the word.
  return { error: message.split('\nExpecting ')[0]!, mistake: true };
}
