import { expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ WebContentsView: class {}, net: {}, session: {} }));
const { mermaidPageFile, MERMAID_CSP } = await import('./mermaid-page');

it('serves the page and the scripts of the build', () => {
  expect(mermaidPageFile('agent-board-mermaid://page/mermaid.html')).toBe('mermaid.html');
  expect(mermaidPageFile('agent-board-mermaid://page/assets/mermaid-a1_B2.js')).toBe('assets/mermaid-a1_B2.js');
  expect(mermaidPageFile('agent-board-mermaid://page/assets/katex.min-a1.js')).toBe('assets/katex.min-a1.js');
});

it.each([
  'https://example.com/a.js',
  'http://127.0.0.1:5173/assets/a.js',
  'file:///etc/passwd',
  'data:text/javascript,alert(1)',
  'agent-board-image://mermaid-a.svg',
  'agent-board-mermaid://other/mermaid.html',
  'agent-board-mermaid://page/index.html',
  'agent-board-mermaid://page/assets/../index.js',
  'agent-board-mermaid://page/assets/..%2f..%2fmain/index.js',
  'agent-board-mermaid://page/mermaid.html?a',
  'agent-board-mermaid://page/assets/a.css',
])('lets the page load nothing else: %s', (url) => expect(mermaidPageFile(url)).toBeUndefined());

it('gives the page no inline script, no eval and no host', () => {
  expect(MERMAID_CSP).toContain("default-src 'none'; script-src 'self';");
  expect(MERMAID_CSP).not.toMatch(/unsafe-eval|https?:|data:|\*/);
});
