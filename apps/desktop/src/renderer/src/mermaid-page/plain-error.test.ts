import { expect, it } from 'vitest';
import { plainError } from './plain-error';

it.each([
  ['Edge limit exceeded. 501 edges found, but the limit is 501.\n\nInitialize mermaid with maxEdges set', 'This diagram has too many lines to draw: the most is 500.'],
  ['No diagram type detected matching given configuration for text: hello', 'This isn’t a diagram Mermaid knows. It starts with its kind, such as flowchart or sequenceDiagram.'],
  ['The source image cannot be decoded.', "Pictures in a diagram aren't loaded here."],
])('says what is wrong plainly: %s', (message, error) => expect(plainError(message)).toEqual({ error }));

it('leaves what Mermaid says of a mistake in the source in its own words, and says it is one', () => {
  const error = 'Parse error on line 2:\n...A->>\n-----^';
  expect(plainError(error)).toEqual({ error, mistake: true });
});

it.each([
  ["Parse error on line 2:\n...A->>\n-----^\nExpecting 'AMP', 'COLON', 'PIPE', got 'NEWLINE'", 'Parse error on line 2:\n...A->>\n-----^'],
  ['Parse error on line 3:\n...Expecting rain\n---^\nExpecting \'SPACE\', got \'EOF\'', 'Parse error on line 3:\n...Expecting rain\n---^'],
])('leaves out the list of what Mermaid expected', (message, error) => expect(plainError(message)).toEqual({ error, mistake: true }));

it.each([
    [
      'a list',
      "Parsing failed:  Parse error on line 2, column 8: Expecting: one of these possible Token sequences:\n  1. [NEWLINE]\n  2. [EOF]\nbut found: 'foo'",
      'Parsing failed:  Parse error on line 2, column 8',
    ],
    ['one token', "Parsing failed:  Parse error on line 2, column 5: Expecting token of type ':' but found `1`.", 'Parsing failed:  Parse error on line 2, column 5'],
    [
      'several mistakes',
      "Parsing failed: Lexer error on line 3, column 1: unexpected character: ->}<- at offset: 20, skipped 2 characters. Parse error on line 2, column 4: Expecting token of type 'EOF' but found `:`.\nParse error on line 2, column 6: Expecting: one of these possible Token sequences:\n  1. [STRING2]\n  2. [CLASS_DEF]\nbut found: 'x'",
      'Parsing failed: Lexer error on line 3, column 1: unexpected character: ->}<- at offset: 20, skipped 2 characters. Parse error on line 2, column 4\nParse error on line 2, column 6',
    ],
  ])('leaves out what the newer parser expected: %s', (_, message, error) => {
    expect(plainError(message)).toEqual({ error, mistake: true });
  });
