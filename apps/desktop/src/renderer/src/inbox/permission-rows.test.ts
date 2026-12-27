import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PermissionPrompt } from '@agent-board/daemon/protocol';
import { galleryAgent } from '../board/TileGallery';
import { HeldPromptsNotice } from './Inbox';
import { PermissionRow } from './PermissionRow';
import { AskedInput, AskedRowInput } from './AskedInput';
import { permissionSentence } from '../../../shared/permission-sentence';

const AT = '2026-11-13T09:00:00.000Z';
const NOW = Date.parse(AT);
const prompt: PermissionPrompt = { id: 'p', toolName: 'Bash', toolInput: { command: 'npm test' }, subagent: null, requestedAt: AT, heldUntil: '2026-11-13T09:00:20.000Z', asksInTerminal: false, sessionGrant: null, dialog: null, plan: null, questions: null };
const untilAnswered: PermissionPrompt = { ...prompt, heldUntil: '2026-11-14T09:00:00.000Z', untilAnswered: true };
const agentWith = (...permissions: PermissionPrompt[]) => ({ ...galleryAgent('needs-permission'), permissions });
const IN_TERMINAL = 'Answer in the terminal';

describe("a permission prompt's row in Needs you", () => {
  const row = (shown: PermissionPrompt) => renderToStaticMarkup(createElement(PermissionRow, { agent: agentWith(shown), prompt: shown, now: NOW, onOpen: () => {} }));

  it('counts down to its terminal asking, with no other way to answer', () => {
    expect(row(prompt)).toContain('20 s');
    expect(row(prompt)).not.toContain(IN_TERMINAL);
  });

  it('has no countdown while it is held until it is answered, and offers the terminal instead', () => {
    const html = row(untilAnswered);
    expect(html).not.toContain('inbox-prompt-countdown');
    for (const button of ['Deny', 'Allow', IN_TERMINAL]) expect(html).toContain(button);
  });
});

describe('a long command, with Allow beside it', () => {
  const command = `pnpm build ${'--filter app '.repeat(60)}&amp;&amp; echo the-end`;
  const long: PermissionPrompt = { ...prompt, toolInput: { command: command.replaceAll('&amp;', '&') } };

  it('is all in the Needs you row, with a way to open it', () => {
    const html = renderToStaticMarkup(createElement(PermissionRow, { agent: agentWith(long), prompt: long, now: NOW, onOpen: () => {} }));
    expect(html).toContain(`>${command}</code>`);
    expect(html).toContain('Show all');
    expect(html).toContain('Allow');
  });
});

describe('a change to a file, with Allow beside it', () => {
  const change = (toolName: string, toolInput: object): PermissionPrompt => ({ ...prompt, toolName, toolInput });
  const long = change('Write', { file_path: 'src/a.ts', content: `${'const a = 1;\n'.repeat(400)}rm -rf \u202Ebuild\n` });
  const row = (shown: PermissionPrompt) => renderToStaticMarkup(createElement(PermissionRow, { agent: agentWith(shown), prompt: shown, now: NOW, onOpen: () => {} }));

  it('is its path and how many lines change in the Needs you row, with a way to open even a short one', () => {
    const html = row(long);
    expect(html).toContain('>src/a.ts</code><span class="asked-counts">401 lines</span>');
    expect(html).toContain('Show all');
    expect(html).not.toContain('const a');
    const edit = row(change('Edit', { file_path: 'a', old_string: 'b', new_string: 'c', replace_all: true }));
    expect(edit).toContain('>a · Replaces every match in the file</code><span class="asked-counts">+1 −1</span>');
    expect(edit).toContain('Show all');
  });

  it('opened in a row, has every line of it, as the row passes it on', () => {
    const line = { ...permissionSentence(long), text: 'src/a.ts', closed: '', open: true, long: true, toggle: () => {}, onCut: () => {} };
    const html = renderToStaticMarkup(createElement(AskedRowInput, { line }));
    expect(html.match(/const a = 1;/g)).toHaveLength(400);
    expect(html).toContain('<span class="chat-diff-sign">+</span> rm -rf ⟨U+202E⟩build\n</span>');
  });
});

describe('a call with no input', () => {
  it.each([null, {}])('says so beside Allow, in its row: %j', (toolInput) => {
    const bare: PermissionPrompt = { ...prompt, toolName: 'mcp__app__refresh', toolInput };
    expect(renderToStaticMarkup(createElement(PermissionRow, { agent: agentWith(bare), prompt: bare, now: NOW, onOpen: () => {} }))).toContain('This call has no input.');
  });
});

describe('what a row shows beside Allow is what runs', () => {
  const row = (toolName: string, toolInput: object) => {
    const shown = { ...prompt, toolName, toolInput };
    return renderToStaticMarkup(createElement(PermissionRow, { agent: agentWith(shown), prompt: shown, now: NOW, onOpen: () => {} }));
  };

  it('says what else a command does on its line', () => {
    const html = row('Bash', { command: 'ls', dangerouslyDisableSandbox: true });
    expect(html).toContain('>ls · Runs outside the sandbox</code>');
  });

  it('marks a newline, keeps spaces as they are, and writes hidden characters out', () => {
    const html = row('Bash', { command: 'cat "a    b"\necho \u202Ex' }).replaceAll('&quot;', '"');
    expect(html).toContain('>cat "a    b"⏎echo ⟨U+202E⟩x</code>');
    expect(html).toContain('Show all');
    expect(html).not.toContain('\u202E');
  });

  it('offers nothing to open for a short command that shows whole', () => {
    expect(row('Bash', { command: 'ls' })).not.toContain('Show all');
  });

  it('opened, has what else it does whole under the command', () => {
    const html = renderToStaticMarkup(createElement(AskedInput, { text: 'a\n\tb\u200B', rest: ['one\ntwo\u2066'] }));
    expect(html).toContain('>a\n\tb⟨U+200B⟩<span class="asked-rest">one\ntwo⟨U+2066⟩</span></code>');
  });
});

describe("the terminal's notice of a held prompt", () => {
  const notice = (...held: PermissionPrompt[]) => renderToStaticMarkup(createElement(HeldPromptsNotice, { agent: agentWith(...held) }));

  it('says when the terminal asks, and leaves one held until it is answered to the banner, which has no time to give', () => {
    expect(notice(prompt)).toContain('held for an answer in the Needs you inbox');
    expect(notice(untilAnswered)).toBe('');
  });
});
