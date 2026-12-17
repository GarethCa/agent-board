import { describe, expect, it } from 'vitest';
import { visibleText } from './visible-text';

describe('visibleText', () => {
  it.each([
    ['‮', '⟨U+202E⟩'],
    ['⁦', '⟨U+2066⟩'],
    ['​', '⟨U+200B⟩'],
    ['\u001B', '⟨U+001B⟩'],
    ['\r', '⟨U+000D⟩'],
    [' ', '⟨U+00A0⟩'],
    ['ㅤ', '⟨U+3164⟩'],
    ['\u{E0041}', '⟨U+E0041⟩'],
    ['\uD800', '⟨U+D800⟩'],
  ])('writes out %j', (hidden, shown) => {
    expect(visibleText(`a${hidden}b${hidden}`)).toBe(`a${shown}b${shown}`);
  });

  it('leaves what can be read, and a newline, a tab and spaces', () => {
    const text = 'echo "a    b"\n\tcafé 日本 🚀 && rm -rf build';
    expect(visibleText(text)).toBe(text);
  });
});
