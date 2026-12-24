import type { ElementContent } from 'hast';
import { createLowlight } from 'lowlight';
import bash from 'highlight.js/lib/languages/bash';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import go from 'highlight.js/lib/languages/go';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import python from 'highlight.js/lib/languages/python';
import rust from 'highlight.js/lib/languages/rust';
import shell from 'highlight.js/lib/languages/shell';
import sql from 'highlight.js/lib/languages/sql';
import swift from 'highlight.js/lib/languages/swift';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

/**
 * The languages code is highlighted in, in a message and on a whiteboard: what agents mostly write here, bundled with
 * the app (each grammar is a few KB). Code in any other, or none, is plain. Each grammar brings its aliases (`ts`,
 * `sh`, `html`, `yml`…).
 */
const lowlight = createLowlight({ bash, css, diff, go, javascript, json, markdown, python, rust, shell, sql, swift, typescript, xml, yaml });

/**
 * The most code that is highlighted, and the longest line in it. A grammar's time can grow with the square of either,
 * and the window waits for it: written to be slow, 64 KB takes 10 s, and this much under 0.1 s.
 */
const MAX_CODE = 16_000;
const MAX_LINE = 500;
/** A shell session, and HTML and its like, are far slower than the rest. */
const MAX_SHELL_SESSION = 4_000;
const MAX_HTML = 8_000;
/** Each script or style in HTML is coloured by a grammar of its own, one inside another when they aren't closed. */
const MAX_SCRIPTS = 10;
const isShellSession = (language: string) => ['shell', 'console', 'shellsession'].includes(language.toLowerCase());
const isHtml = (language: string) => ['xml', 'html', 'xhtml', 'rss', 'atom', 'xjb', 'xsd', 'xsl', 'plist', 'wsf', 'svg'].includes(language.toLowerCase());

/** `code` as `hljs-*` spans, or undefined when it stays plain: in a language the app doesn't know, or too much of it. */
export function highlighted(language: string, code: string): ElementContent[] | undefined {
  if (!lowlight.registered(language)) return undefined;
  if (code.length > (isShellSession(language) ? MAX_SHELL_SESSION : isHtml(language) ? MAX_HTML : MAX_CODE)) return undefined;
  if (isHtml(language) && (code.match(/<(?:script|style)/gi)?.length ?? 0) > MAX_SCRIPTS) return undefined;
  if (code.split('\n').some((line) => line.length > MAX_LINE)) return undefined;
  return lowlight.highlight(language, code).children as ElementContent[];
}
