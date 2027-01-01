// The files an agent's instructions and config name as more of them, read from their text: Claude Code's `@path` imports
// (code.claude.com/docs/en/memory) and Codex's settings that take a file (developers.openai.com/codex/config-reference).
// It rather names one too many than one too few: what is named is only kept from being written over by an export.
import { homedir } from 'node:os';
import { join } from 'node:path';

/** What a file names: `files`, by paths from its own folder, and `everywhere`, names looked for in each folder an agent works in. */
interface Named {
  files: string[];
  everywhere: string[];
}

/** An `@path`, a space in it written `\ `. Not one in backticks, or with a letter before the `@`, as an address has. */
const IMPORT = /(?<![\w`@/])@((?:[^\s\\]|\\.)+)/g;

/** A TOML string of any kind: what is in it is the one group that matched. */
const TOML_STRING = String.raw`"""([\s\S]*?)"""|'''([\s\S]*?)'''|"((?:[^"\\\n]|\\.)*)"|'([^'\n]*)'`;
const CODEX_FILE = new RegExp(String.raw`(?<![\w-])(?:model_instructions_file|experimental_instructions_file|experimental_compact_prompt_file|config_file)["']?\s*=\s*(?:${TOML_STRING})`, 'g');
/** The list of names, up to the `]` that ends it: not one in a name or a comment. */
const CODEX_FALLBACKS = new RegExp(String.raw`(?<![\w-])project_doc_fallback_filenames["']?\s*=\s*\[((?:${TOML_STRING}|#[^\n]*|[^\]"'#])*)`, 'g');
/** A string, or a comment, which has none of the groups: a quote in it starts no string. */
const STRING_OR_COMMENT = new RegExp(`#[^\\n]*|${TOML_STRING}`, 'g');

/** Longer than any path: looked at no further. */
const MAX_PATH = 4_096;

const fromHome = (path: string) => (path.startsWith('~/') ? join(homedir(), path.slice(2)) : path);

function tomlText([, longBasic, longLiteral, basic, literal]: RegExpMatchArray): string {
  const escaped = longBasic ?? basic;
  if (escaped === undefined) return longLiteral ?? literal ?? '';
  try {
    return JSON.parse(`"${escaped}"`) as string;
  } catch {
    return escaped;
  }
}

/** What `text`, that of the file `path`, names: as Codex's config when it is TOML, else as Claude's instructions. */
export function namedIn(path: string, text: string): Named {
  if (/\.toml$/i.test(path)) {
    return {
      files: [...text.matchAll(CODEX_FILE)].map(tomlText).filter((name) => name !== '').map(fromHome),
      everywhere: [...text.matchAll(CODEX_FALLBACKS)].flatMap(([, names = '']) => [...names.matchAll(STRING_OR_COMMENT)].map(tomlText)).filter((name) => name !== ''),
    };
  }
  const files = [...text.matchAll(IMPORT)].flatMap(([, written = '']) => {
    if (written.length > MAX_PATH) return [];
    const name = written.replace(/\\(.)/g, '$1');
    // With what may only be the sentence's or Markdown's own after it, and without; and without a heading's `#`.
    return [name, name.replace(/[^\p{L}\p{N}]+$/u, ''), name.replace(/#.*$/, '')];
  });
  return { files: [...new Set(files)].filter((name) => name !== '').map(fromHome), everywhere: [] };
}
