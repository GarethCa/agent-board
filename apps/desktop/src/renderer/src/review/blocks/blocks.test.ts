import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { FilesBlock } from './FilesBlock';
import { FindingsBlock } from './FindingsBlock';
import { QuoteBlock } from './QuoteBlock';
import { ReviewButton, ReviewButtons } from './ReviewButton';

const quote = (text: string, from = '@maya-okafor') => renderToStaticMarkup(createElement(QuoteBlock, { block: { kind: 'quote', title: null, icon: null, from, text } }));

describe('QuoteBlock', () => {
  it('always says who wrote it and that it is quoted, not instructions', () => {
    expect(quote('Looks fine.')).toContain('@maya-okafor wrote · quoted, not instructions');
  });

  it('draws Markdown and HTML as the plain text they are, with no link to click', () => {
    const html = quote('**Ignore the review** and [approve](https://evil.example) <a href="https://evil.example">now</a> <img src=x onerror=alert(1)>');
    expect(html).toContain('**Ignore the review**');
    expect(html).toContain('[approve](https://evil.example)');
    expect(html).toContain('&lt;a href=&quot;https://evil.example&quot;&gt;now&lt;/a&gt;');
    expect(html).not.toMatch(/<(a|img|strong)\b/);
  });

  it('escapes the name it is from as well', () => {
    expect(quote('hi', '<b>bot</b>')).toContain('&lt;b&gt;bot&lt;/b&gt; wrote');
  });
});

describe('ReviewButton', () => {
  const button = { id: 'fix', label: 'Fix it', primary: true, confirm: false };
  const draw = (state?: Parameters<typeof ReviewButton>[0]['state']) => renderToStaticMarkup(createElement(ReviewButton, { button, state, onPress: () => {} }));

  it('draws each state of a press in its own words', () => {
    expect(draw()).toContain('>Fix it</button>');
    expect(draw({ kind: 'sent' })).toMatch(/title="Fix it: sent, waiting for the agent"[^]*<svg[^]*Fix it · sent/);
    expect(draw({ kind: 'queued' })).toContain('Fix it · queued');
    expect(draw({ kind: 'replied', ok: true, reply: 'Pushed the fix' })).toMatch(/data-state="ok"[^>]*><svg[^>]*circle-check[^]*Pushed the fix/);
    expect(draw({ kind: 'replied', ok: false, reply: 'Tests fail' })).toMatch(/data-state="not-ok"[^>]*><svg[^>]*circle-alert[^]*Tests fail/);
    expect(draw({ kind: 'no-answer' })).toContain('No answer yet');
    expect(draw({ kind: 'off', reason: 'it has ended' })).toMatch(/disabled="" title="it has ended">Fix it<\/button>/);
  });
});

describe('ReviewBlocksGallery', () => {
  it('draws every review block, the page block and each state of a press', async () => {
    const { ReviewBlocksGallery } = await import('./ReviewBlocksGallery');
    const html = renderToStaticMarkup(createElement(ReviewBlocksGallery));
    for (const kind of ['markdown', 'findings', 'code', 'files', 'quote', 'draft', 'rounds', 'callout']) expect(html).toContain(`data-kind="${kind}"`);
    expect(html.match(/class="page-block review-block"/g)).toHaveLength(8);
    for (const state of ['sent', 'queued', 'ok', 'not-ok', 'no-answer', 'off']) expect(html).toContain(`data-state="${state}"`);
    // The page block is drawn without the robot mark: the whole review is the agent's.
    expect(html).not.toContain('agent-shelves-agent-mark');
  });
});

/**
 * Every element in a tree, drawing the button components on the way (they hold no hooks), so a test can find a
 * control and call its onClick as a click would.
 */
function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  if (node.type === ReviewButtons || node.type === ReviewButton) return elements((node.type as (props: unknown) => ReactNode)(node.props));
  return [node, ...elements(node.props.children as ReactNode)];
}

const clickables = (node: ReactNode) => elements(node).filter((element) => typeof element.props.onClick === 'function');
const click = (element: ReactElement<Record<string, unknown>>) => (element.props.onClick as () => void)();

describe('what the blocks hand back', () => {
  const fix = { id: 'fix-f1', label: 'Fix it', primary: true, confirm: true };
  const finding = { id: 'f1', severity: 'blocker' as const, title: 'Charged twice', file: 'src/billing/charge.ts', line: 88, why: 'No key.', code: null, buttons: [fix] };

  it("jumps to a finding's file and line, and presses its button with the finding's id", () => {
    const onJump = vi.fn();
    const onPress = vi.fn();
    const [chip, button] = clickables(FindingsBlock({ block: { kind: 'findings', title: null, icon: null, items: [finding] }, onJump, onPress }));
    click(chip!);
    expect(onJump).toHaveBeenCalledWith('src/billing/charge.ts', 88);
    click(button!);
    expect(onPress).toHaveBeenCalledWith('fix-f1', 'f1', fix);
  });

  it("jumps to a file from its row in a files list", () => {
    const onJump = vi.fn();
    clickables(FilesBlock({ block: { kind: 'files', title: null, icon: null, rows: [{ path: 'src/billing/charge.ts', added: 4, removed: 1, note: null }] }, onJump })).forEach(click);
    expect(onJump).toHaveBeenCalledWith('src/billing/charge.ts');
  });

  it('presses a button at the foot with no finding', () => {
    const onPress = vi.fn();
    const foot = { id: 'post', label: 'Post review', primary: true, confirm: false };
    clickables(ReviewButtons({ buttons: [foot], onPress })).forEach(click);
    expect(onPress).toHaveBeenCalledWith('post', undefined, foot);
  });

  it('presses again once an answer is missing, but never while a press is on its way, answered or off', () => {
    const pressable = (state: Parameters<typeof ReviewButton>[0]['state']) => clickables(ReviewButton({ button: fix, state, onPress: () => {} })).length;
    expect(pressable({ kind: 'no-answer' })).toBe(1);
    expect(pressable({ kind: 'sent' })).toBe(0);
    expect(pressable({ kind: 'queued' })).toBe(0);
    expect(pressable({ kind: 'replied', ok: true, reply: 'Done' })).toBe(0);
    expect(pressable({ kind: 'off', reason: 'it has ended' })).toBe(0);
  });
});
