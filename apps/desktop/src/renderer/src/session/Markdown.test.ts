import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { Markdown } from './Markdown';

/** The message's HTML, without the component's own wrapper. */
const render = (text: string) =>
  renderToStaticMarkup(createElement(Markdown, { text, onOpenLink: () => {} })).replace(/^<div class="chat-md">|<\/div>$/g, '');

describe("an agent's reply as Markdown", () => {
  test('an https link is a link in any case; any other scheme is text', () => {
    expect(render('[docs](HTTPS://example.com/a)')).toContain('<a href="HTTPS://example.com/a"');
    expect(render('[docs](http://example.com/a)')).not.toContain('<a ');
  });

  test('the link to a drafted crew is a link, written bare or as a link, and nothing like it is', () => {
    const link = 'agent-board://draft/0f8fad5b-d9cb-469f-a165-70867728950e';
    for (const text of [`Open it here: ${link}.`, `[Open the draft](${link})`]) {
      const html = render(text);
      expect(html).toContain(`<a href="${link}"`);
      expect(html).toContain('title="Opens the draft on its board"');
    }
    expect(render('`' + link + '`')).not.toContain('<a ');
    expect(render('agent-board://draft/not-a-uuid')).not.toContain('<a ');
    expect(render('[x](agent-board://settings/a)')).not.toContain('<a ');
  });

  test('a GFM table is a table', () => {
    const html = render('| Tool | Runs |\n| --- | ---: |\n| Read | 3 |\n| Bash | 2 |');
    expect(html).toContain('<table>');
    expect(html).toContain('<th>Tool</th>');
    expect(html).toMatch(/<td[^>]*>Bash<\/td>/);
  });

  test('headings, lists, task lists, quotes and inline code', () => {
    const html = render('## Plan\n\n- one\n- [x] done\n- [ ] to do\n\n> quoted\n\nRun `pnpm test`.');
    expect(html).toContain('<h2>Plan</h2>');
    expect(html).toContain('<li>one</li>');
    expect(html).toMatch(/<input type="checkbox" disabled="" checked=""\/> ?done/);
    expect(html).toContain('<blockquote>');
    expect(html).toContain('<code>pnpm test</code>');
  });

  test('a code fence in a language it knows is highlighted; one it does not is plain', () => {
    const known = render('```ts\nconst answer: number = 42;\n```');
    expect(known).toContain('<pre class="chat-md-code">');
    expect(known).toContain('class="hljs-keyword">const</span>');
    expect(known).toContain('class="hljs-number">42</span>');
    const unknown = render('```cobol\nDISPLAY "HI".\n```');
    expect(unknown).toContain('DISPLAY &quot;HI&quot;.');
    expect(unknown).not.toContain('hljs-');
  });

  test('raw HTML is never rendered, not even as a tag in a paragraph', () => {
    const html = render('<script>alert(1)</script>\n\nHello <img src="http://example.com/x.png" onerror="alert(2)"> there\n\n<div onclick="x()">block</div>');
    expect(html).not.toMatch(/<script|<img|<div|onerror|onclick/);
    expect(html).toContain('Hello');
  });

  test('a Markdown image is not loaded: its alt text shows instead', () => {
    const html = render('![a diagram](http://example.com/diagram.png)');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('example.com');
    expect(html).toContain('a diagram');
  });

  test('an https link is a link; any other is only its text', () => {
    expect(render('[docs](https://example.com/docs)')).toContain('<a href="https://example.com/docs"');
    for (const href of ['javascript:alert(1)', 'file:///etc/passwd', 'http://example.com']) {
      const html = render(`[click](${href})`);
      expect(html).not.toContain('<a');
      expect(html).toContain('click');
    }
  });

  test('a review in the chat stays as it was: no ids, no folding', () => {
    const html = render('## Findings\n\n1. **[blocker] Broken.** Details.');
    expect(html).toContain('<h2>Findings</h2>');
    expect(html).toContain('<strong>[blocker] Broken.</strong>');
    expect(html).not.toMatch(/details|sev|id=/);
  });
});

describe('a document as Markdown, to read', () => {
  const read = (text: string, variant: 'read' | 'card' = 'read') => renderToStaticMarkup(createElement(Markdown, { text, onOpenLink: () => {}, variant }));

  test('is styled to read, with heading ids and folded findings under their tools line', () => {
    const html = read('## Findings\n\n1. **[blocker] Broken.** Details.\n2. **[minor] Nit.**');
    expect(html).toMatch(/^<div class="doc-read">/);
    expect(html).toContain('<h2 id="read-findings">Findings</h2>');
    expect(html).toMatch(/<div class="findings-tools"><span>2 findings, folded to their headlines.<\/span><button type="button">Open all<\/button><\/div>\s*<div class="findings">/);
    expect(html).toContain('<details class="finding" id="read-finding-broken" data-severity="blocker">');
  });

  test('drops raw HTML as the chat does', () => {
    expect(read('<div class="findings-tools">x</div>\n\n<script>alert(1)</script>')).not.toMatch(/findings-tools|script/);
  });

  test('a card has the reading styles, without ids', () => {
    const html = read('## Heading\n\n- [minor] Nit.', 'card');
    expect(html).toMatch(/^<div class="doc-read doc-read-card">/);
    expect(html).not.toMatch(/id=|details/);
  });
});

describe("an agent's message in a conversation", () => {
  const message = (text: string) => renderToStaticMarkup(createElement(Markdown, { text, variant: 'message', onOpenLink: () => {} }));

  test('a table sorts from its headings, names its rows and scrolls in a box the keyboard reaches', () => {
    const html = message('| Tool | Runs |\n| --- | --- |\n| Read `a` | 3 |\n| Bash | 12 |');
    expect(html).toContain('<span>2 rows</span>');
    expect(html).toMatch(/<div class="chat-table-box" role="region" aria-label="Table: Tool, Runs" tabindex="0">/i);
    expect(html).toMatch(/<th scope="col" aria-sort="none"><button type="button" aria-label="Sort by Tool">/);
    expect(html).toContain('<th scope="row">Read <code>a</code></th>');
    // Figures line up on the right, though the agent didn't ask.
    expect(html).toContain('<td data-align="right">12</td>');
  });

  test('a table of one row has nothing to sort, and one of many columns counts them', () => {
    const one = message('| A | B |\n| --- | --- |\n| x | y |');
    expect(one).not.toContain('Sort by');
    // With no button to space it, a heading still has the wrapper that does.
    expect(one).toContain('<th scope="col"><span class="chat-table-heading"><span>A</span></span></th>');
    const cells = (text: string): string => `|${` ${text} |`.repeat(7)}`;
    expect(message(`${cells('x')}\n${cells('---')}\n${cells('y')}`)).toContain('1 row, 7 columns');
  });

  test('a heading with a link in it keeps the link out of the button that sorts', () => {
    const html = message('| [Tool](https://example.com) | Runs |\n| --- | --- |\n| Read | 3 |\n| Bash | 12 |');
    const [first] = html.match(/<th scope="col".*?<\/th>/)!;
    expect(first).toMatch(/<a [^>]*href="https:\/\/example.com"[^>]*>Tool<\/a>/);
    expect(first).toMatch(/<button type="button" aria-label="Sort by Tool">(?!.*<a )/);
  });

  test('a table half streamed in, its body still to come, is drawn', () => {
    expect(message('| A | B |\n| --- | --- |')).toContain('0 rows');
  });

  test('a code block names its language, known or not, and copies', () => {
    const known = message('```ts\nconst answer = 42;\n```');
    expect(known).toContain('<figcaption><span>ts</span>');
    expect(known).toContain('class="hljs-keyword">const</span>');
    expect(message('```cobol\nDISPLAY "HI".\n```')).toContain('<span>cobol</span>');
    expect(message('```\nplain\n```')).toContain('<span>text</span>');
  });
});
