// The Markdown and code cards as they are drawn. Their source may be any agent's, so none of it runs or loads.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CodeCard, MarkdownCard } from './BlockCards';

const markdown = (source: string) => renderToStaticMarkup(createElement(MarkdownCard, { source, onOpenLink: () => {} }));
const code = (data: Parameters<typeof CodeCard>[0]['data']) => renderToStaticMarkup(createElement(CodeCard, { data }));

describe('a Markdown card', () => {
  it('draws headings, lists, tables and code in its colours', () => {
    const html = markdown('# Why\n\n- one\n\n| Kind | Kept as |\n| --- | --- |\n| Mermaid | source |\n\n```ts\nconst a = 1;\n```');
    expect(html).toContain('<h1>Why</h1>');
    expect(html).toContain('<li>one</li>');
    expect(html).toContain('<th>Kind</th>');
    expect(html).toContain('class="hljs-keyword">const</span>');
  });

  it('drops raw HTML, loads no image, and links only to the web', () => {
    const html = markdown('<img src=x onerror=alert(1)>\n\n<script>alert(1)</script>\n\n![a plan](https://example.com/a.png)\n\n[run](javascript:alert(1)) [file](file:///etc/passwd)');
    expect(html).not.toMatch(/<img|<script|onerror|href=|example\.com/);
    expect(html).toContain('a plan');
  });

  it('is shown as it is written when drawing it could hold up the window', () => {
    for (const source of ['*a_ '.repeat(16_000), 'word '.repeat(1_601), ']'.repeat(1_501), '_a*'.repeat(800), '> - '.repeat(8), '1. '.repeat(15), `Plan\n\n${'+ '.repeat(15)}`]) {
      const html = markdown(source);
      expect(html).toContain('<pre class="whiteboard-card-plain">');
      expect(html).toContain('Too much to draw');
      expect(html).not.toMatch(/<em>|<li>|<blockquote>/);
    }
  });

  it('is drawn up to there, rules and nested lists too', () => {
    const list = Array.from({ length: 12 }, (_, depth) => `${'  '.repeat(depth)}- item ${depth}`).join('\n');
    const html = markdown(`# Why\n\n${'-'.repeat(120)}\n\n${list}\n\n${'**Total** in [cart](https://example.com), `tax` last. '.repeat(125)}`);
    expect(html).toContain('<h1>Why</h1>');
    expect(html).toContain('<hr/>');
    expect(html.match(/<li>/g)).toHaveLength(12);
  });

  it('leaves a code block plain that is too much to colour', () => {
    const html = markdown(`# Why\n\n\`\`\`ts\nconst ${'a'.repeat(2_000)} = 1;\n\`\`\``);
    expect(html).toContain('<h1>Why</h1>');
    expect(html).not.toContain('hljs-keyword');
  });

  it('says so while it has nothing in it', () => {
    expect(markdown(' \n')).toContain('Nothing in it yet');
  });
});

describe('a code card', () => {
  it('names its file and its lines, and numbers each from its first', () => {
    const html = code({ source: 'const a = 1;\nconst b = 2;', language: 'ts', path: 'src/pay.ts', startLine: 41 });
    expect(html).toContain('src/pay.ts');
    expect(html).toContain('41–42');
    expect(html.match(/data-line="\d+"/g)).toEqual(['data-line="41"', 'data-line="42"']);
    expect(html).toContain('class="hljs-keyword">const</span>');
  });

  it('goes by its language, then as code, without a path; its path is a name, not a link', () => {
    expect(code({ source: 'x', language: 'ts' })).toContain('>ts</');
    expect(code({ source: 'x', language: '' })).toContain('>Code</');
    expect(code({ source: 'x', path: 'https://example.com' })).not.toContain('<a');
  });

  it('shows markup in it as text', () => {
    expect(code({ source: '<img src=x onerror=alert(1)>', language: 'html' })).not.toContain('<img');
  });
});
