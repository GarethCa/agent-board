import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PermissionPrompt } from '@agent-board/daemon/protocol';
import { galleryAgent } from '../board/TileGallery';
import { HeldPromptsNotice } from './Inbox';
import { GrantRule, PermissionButtons, type PermissionDecisionState } from './permission-decision';
import { PermissionRow } from './PermissionRow';
import { PaneDecisions } from '../session/PaneDecision';
import { AskedInput, AskedRowInput } from './AskedInput';
import * as design from '../design';
import { permissionSentence } from '../../../shared/permission-sentence';

vi.mock('../design', { spy: true });
afterEach(() => vi.mocked(design.useSimplified).mockReset());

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

  it.each(['classic', 'simplified'] as const)('is all in the Needs you row, with a way to open it, in %s', (shown) => {
    vi.mocked(design.useSimplified).mockReturnValue(shown === 'simplified');
    const html = renderToStaticMarkup(createElement(PermissionRow, { agent: agentWith(long), prompt: long, now: NOW, onOpen: () => {} }));
    expect(html).toContain(`>${command}</code>`);
    expect(html).toContain(shown === 'classic' ? 'Show all' : 'Show command');
    expect(html).toContain('Allow');
  });

  it("is all in the pane's card", () => {
    const html = renderToStaticMarkup(createElement(PaneDecisions, { agent: agentWith(long) }));
    expect(html).toContain(`>${command}</code>`);
    expect(html).toContain('Allow once');
  });

  it("has what else the call does in the pane's card", () => {
    const outside: PermissionPrompt = { ...prompt, toolInput: { command: 'npm test', dangerouslyDisableSandbox: true } };
    const html = renderToStaticMarkup(createElement(PaneDecisions, { agent: agentWith(outside) }));
    expect(html).toContain('npm test<span class="asked-rest">Runs outside the sandbox</span>');
    expect(html).toContain('Allow once');
  });
});

describe('a change to a file, with Allow beside it', () => {
  const change = (toolName: string, toolInput: object): PermissionPrompt => ({ ...prompt, toolName, toolInput });
  const long = change('Write', { file_path: 'src/a.ts', content: `${'const a = 1;\n'.repeat(400)}rm -rf \u202Ebuild\n` });
  const row = (shown: PermissionPrompt) => renderToStaticMarkup(createElement(PermissionRow, { agent: agentWith(shown), prompt: shown, now: NOW, onOpen: () => {} }));

  it.each([['classic', 'Show all'], ['simplified', 'Show change']] as const)('is its path and how many lines change in the Needs you row, with a way to open even a short one, in %s', (shown, opens) => {
    vi.mocked(design.useSimplified).mockReturnValue(shown === 'simplified');
    const html = row(long);
    expect(html).toContain('>src/a.ts</code><span class="asked-counts">401 lines</span>');
    expect(html).toContain(opens);
    expect(html).not.toContain('const a');
    const edit = row(change('Edit', { file_path: 'a', old_string: 'b', new_string: 'c', replace_all: true }));
    expect(edit).toContain('>a · Replaces every match in the file</code><span class="asked-counts">+1 −1</span>');
    expect(edit).toContain(opens);
  });

  it('opened in a row, has every line of it, as the row passes it on', () => {
    const line = { ...permissionSentence(long), text: 'src/a.ts', closed: '', open: true, long: true, toggle: () => {}, onCut: () => {} };
    const html = renderToStaticMarkup(createElement(AskedRowInput, { line }));
    expect(html.match(/const a = 1;/g)).toHaveLength(400);
    expect(html).toContain('<span class="chat-diff-sign">+</span> rm -rf ⟨U+202E⟩build\n</span>');
  });

  it("is all in the pane's card, what else the edit does above it", () => {
    const html = renderToStaticMarkup(createElement(PaneDecisions, { agent: agentWith(long) }));
    expect(html).toContain('rm -rf ⟨U+202E⟩build');
    expect(html).toContain('Allow once');
    const edit = renderToStaticMarkup(createElement(PaneDecisions, { agent: agentWith(change('Edit', { file_path: 'a.ts', old_string: 'one', new_string: 'two', replace_all: true })) }));
    expect(edit).toContain('a.ts<span class="asked-rest">Replaces every match in the file</span><span class="asked-change"><span class="chat-diff-removed"><span class="chat-diff-sign">-</span> one\n</span><span class="chat-diff-added"><span class="chat-diff-sign">+</span> two\n</span></span></code>');
  });

  it("tells the file's text from the card's own words", () => {
    const html = renderToStaticMarkup(createElement(PaneDecisions, { agent: agentWith(change('MultiEdit', { file_path: 'a.ts', edits: [{ old_string: 'one', new_string: 'Edit 2 of 2' }] })) }));
    expect(html).toContain('<span class="chat-diff-note">Edit 1 of 1\n</span>');
    expect(html).toContain('<span class="chat-diff-added"><span class="chat-diff-sign">+</span> Edit 2 of 2\n</span>');
  });
});

describe('a call with no input', () => {
  it.each([null, {}])('says so beside Allow, in both rows and the pane card: %j', (toolInput) => {
    const bare: PermissionPrompt = { ...prompt, toolName: 'mcp__app__refresh', toolInput };
    const row = createElement(PermissionRow, { agent: agentWith(bare), prompt: bare, now: NOW, onOpen: () => {} });
    for (const simplified of [false, true]) {
      vi.mocked(design.useSimplified).mockReturnValue(simplified);
      expect(renderToStaticMarkup(row)).toContain('This call has no input.');
    }
    expect(renderToStaticMarkup(createElement(PaneDecisions, { agent: agentWith(bare) }))).toContain('This call has no input.');
  });
});

describe("the prompt's buttons", () => {
  const buttons = (shown: PermissionPrompt, onReview?: () => void) => {
    const state: PermissionDecisionState = { call: permissionSentence(shown), busy: false, error: undefined, armed: true, grantCut: false, onGrantCut: () => {}, decide: () => {}, review: () => {} };
    return renderToStaticMarkup(createElement(PermissionButtons, { agent: agentWith(shown), prompt: shown, state, onReview }));
  };

  it('offer the terminal for one held until it is answered, where there is a terminal to show', () => {
    expect(buttons(untilAnswered, () => {})).toContain(IN_TERMINAL);
    expect(buttons(untilAnswered)).not.toContain(IN_TERMINAL);
    expect(buttons(prompt, () => {})).not.toContain(IN_TERMINAL);
  });

  it('have only Review… for a destructive one, which does the same', () => {
    const html = buttons({ ...untilAnswered, toolInput: { command: 'rm -rf dist' } }, () => {});
    expect(html).toContain('Review…');
    expect(html).not.toContain(IN_TERMINAL);
    expect(html).not.toContain('Allow');
  });
});

describe('what a row shows beside Allow is what runs', () => {
  const row = (toolName: string, toolInput: object) => {
    const shown = { ...prompt, toolName, toolInput };
    return renderToStaticMarkup(createElement(PermissionRow, { agent: agentWith(shown), prompt: shown, now: NOW, onOpen: () => {} }));
  };

  describe.each(['classic', 'simplified'] as const)('in %s', (shown) => {
    const opens = shown === 'classic' ? 'Show all' : 'Show command';
    beforeEach(() => void vi.mocked(design.useSimplified).mockReturnValue(shown === 'simplified'));

    it('says what else a command does on its line', () => {
      const html = row('Bash', { command: 'ls', dangerouslyDisableSandbox: true });
      expect(html).toContain('>ls · Runs outside the sandbox</code>');
    });

    it('marks a newline, keeps spaces as they are, and writes hidden characters out', () => {
      const html = row('Bash', { command: 'cat "a    b"\necho \u202Ex' }).replaceAll('&quot;', '"');
      expect(html).toContain('>cat "a    b"⏎echo ⟨U+202E⟩x</code>');
      expect(html).toContain(opens);
      expect(html).not.toContain('\u202E');
    });

    it('offers nothing to open for a short command that shows whole', () => {
      expect(row('Bash', { command: 'ls' })).not.toContain(opens);
    });
  });

  it('opened, has what else it does whole under the command', () => {
    const html = renderToStaticMarkup(createElement(AskedInput, { text: 'a\n\tb\u200B', rest: ['one\ntwo\u2066'] }));
    expect(html).toContain('>a\n\tb⟨U+200B⟩<span class="asked-rest">one\ntwo⟨U+2066⟩</span></code>');
  });
});

describe('Allow for this session with a long rule', () => {
  const rule = `pnpm build ${'--filter package '.repeat(30)}&& rm -rf build`;
  const granting: PermissionPrompt = { ...prompt, sessionGrant: rule };
  const stateOf = (shown: PermissionPrompt, grantCut: boolean): PermissionDecisionState => ({
    call: permissionSentence(shown), busy: false, error: undefined, armed: true, grantCut, onGrantCut: () => {}, decide: () => {}, review: () => {},
  });
  const ruleLine = (shown: PermissionPrompt, grantCut: boolean) => renderToStaticMarkup(createElement(GrantRule, { prompt: shown, state: stateOf(shown, grantCut) }));
  const escaped = rule.replaceAll('&', '&amp;');

  it.each([false, true])('shortens only the rule, between words that stay whole (compact: %s)', (compact) => {
    const html = renderToStaticMarkup(createElement(PermissionButtons, { agent: agentWith(granting), prompt: granting, state: stateOf(granting, true), compact }));
    expect(html).toContain(`>Allow <span class="pane-decision-grant-rule">${escaped}</span> for this session</button>`);
    expect(html).toContain(`title="Allow ${escaped} for this session"`);
  });

  it('writes the whole rule out in the card once its button has cut it, and not before', () => {
    expect(ruleLine(granting, true)).toContain(`${escaped}</code>`);
    expect(ruleLine(granting, false)).toBe('');
  });

  it('writes none out where no such button is offered', () => {
    expect(ruleLine(prompt, true)).toBe('');
    expect(ruleLine({ ...granting, toolInput: { command: 'rm -rf dist' } }, true)).toBe('');
  });
});

describe("the terminal's notice of a held prompt", () => {
  const notice = (...held: PermissionPrompt[]) => renderToStaticMarkup(createElement(HeldPromptsNotice, { agent: agentWith(...held) }));

  it('says when the terminal asks, and leaves one held until it is answered to the banner, which has no time to give', () => {
    expect(notice(prompt)).toContain('held for an answer in the Needs you inbox');
    expect(notice(untilAnswered)).toBe('');
  });
});
