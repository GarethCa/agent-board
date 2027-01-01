import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { AskedCall, ChatDoing, ChatPrompt, LiveCard } from './ChatLive';
import { ChatStream, thoughtFor } from './ChatStream';
import { AttachmentRow } from './AttachmentRow';
import { LookStream } from './ChatView';
import { withSent } from './sent-attachments';
import type { ToolCall } from './chat';
import { OWN_LINES } from './long-text';
import { ChatSettingContext, type ChatSetting } from './chat-parts';
import type { LiveState } from './chat-live';
import { CHAT_STYLES } from './chat-style';
import { CHAT_LOOKS } from './chat-looks';
import { galleryAgent } from '../board/TileGallery';

const AT = '2026-10-10T10:00:00.000Z';
const DONE = '2026-10-10T10:00:04.000Z';

const call = (id: string, name: string, input: Record<string, unknown>, result?: Partial<NonNullable<ToolCall['result']>>): ToolCall => ({
  kind: 'call',
  id,
  name,
  input,
  at: AT,
  ...(result === undefined ? {} : { result: { output: 'ok', isError: false, at: DONE, ...result } }),
}) as ToolCall;

const setting = (over: Partial<ChatSetting> = {}): ChatSetting => ({ style: 'column', harness: 'claude', sessionId: 's', onOpenLink: () => {}, atWork: false, ...over });
const render = (node: ReturnType<typeof createElement>, over: Partial<ChatSetting> = {}) =>
  renderToStaticMarkup(createElement(ChatSettingContext.Provider, { value: setting(over) }, node));
const stream = (rows: ToolCall[], over: Partial<ChatSetting> = {}) => render(createElement(ChatStream, { items: [{ kind: 'tools', key: 'run', rows }] }), over);

const passing = call('a', 'Bash', { command: 'pnpm test' }, {});
const failing = call('b', 'Bash', { command: 'pnpm lint' }, { output: 'Exit code 1\nno-unused-vars', isError: true });

/** The looks this stream folds a run of calls to a line for; Cards draws a card for each. */
const FOLDING = CHAT_STYLES.filter((style) => CHAT_LOOKS[style].work === 'stream');

describe('a run of calls', () => {
  for (const style of FOLDING) {
    test(`as ${style}: is one closed line that names its failure`, () => {
      const html = stream([passing, failing], { style });
      expect(html.match(/aria-expanded="false"/g)).toHaveLength(1);
      expect(html).toContain('1 failed');
      expect(html).not.toContain('data-testid="chat-tool"');
    });
  }

  test('names every call in it for a search hit, opened or not', () => {
    expect(stream([passing, failing])).toContain(`data-at="${AT} ${AT}"`);
  });

  test('opens with everything expanded, a row to each call', () => {
    const html = stream([passing, failing], { toggled: new Map([['a', true]]) });
    expect(html.match(/data-testid="chat-tool"/g)).toHaveLength(2);
  });

  test('a call on its own is its own line, and the one the live state draws is left out', () => {
    expect(stream([failing])).toContain('data-testid="chat-tool"');
    expect(stream([passing, failing], { liveCallId: 'a' })).not.toContain('pnpm test');
    expect(stream([passing], { liveCallId: 'a' })).toBe('');
  });

  test('a call says once how long it took, in the column its time has', () => {
    const html = stream([passing]);
    expect(html).toContain('<span class="chat-call-time">4.0s</span>');
    expect(html.match(/4\.0s/g)).toHaveLength(1);
  });

  test('says a call the user turned down stopped, and not that it failed', () => {
    const html = stream([passing, { ...failing, stopped: true }]);
    expect(html).toContain('1 stopped');
    expect(html).not.toContain('1 failed');
  });

  test('a subagent that failed opens to why, above its own conversation', () => {
    const open = { toggled: new Map([['d', true]]), onToggle: () => {} };
    const agent = (result: Parameters<typeof call>[3]) => stream([call('d', 'Task', { description: 'Look round', prompt: 'Find it' }, result)], open);
    expect(agent({ output: "Agent type 'nope' not found", isError: true })).toContain('nope');
    expect(agent({ output: 'Found it' })).not.toContain('Found it');
  });
});

describe('the live state', () => {
  const agent = galleryAgent('needs-permission');
  const tool: LiveState = { kind: 'tool', call: call('c', 'Bash', { command: 'pnpm build' }) } as LiveState;

  test('a running call is a line saying so, its clock kept from a screen reader', () => {
    const html = render(createElement(ChatDoing, { live: tool }));
    expect(html).toContain('Working');
    expect(html).toContain('pnpm build');
    expect(html).toMatch(/data-testid="chat-time" aria-hidden="true"/);
  });

  const asking: LiveState = {
    kind: 'permission',
    prompt: { id: 'p', toolName: 'Bash', toolInput: { command: 'npm publish' }, subagent: null, requestedAt: AT, heldUntil: '2126-10-11T10:00:00.000Z', asksInTerminal: false, sessionGrant: null, dialog: null, plan: null, questions: null },
  } as LiveState;

  test('a permission prompt is a box with the command and its answers', () => {
    const html = render(createElement(ChatPrompt, { agent, live: asking, onShowTerminal: () => {} }));
    for (const text of ['Claude wants to run a command', 'npm publish', 'Deny', 'Allow']) expect(html).toContain(text);
    // It can be given the keyboard, as Show prompt does, and is no stop of its own for Tab.
    expect(html).toMatch(/^<section class="chat-prompt"[^>]* tabindex="-1"[^>]* aria-label="Claude wants to run a command"/);
  });

  test('a long command reads to its last character beside Allow', () => {
    const command = `pnpm build ${'--filter app '.repeat(60)}; rm -rf build`;
    const long = { ...asking, prompt: { ...(asking as { prompt: object }).prompt, toolInput: { command } } } as LiveState;
    const html = render(createElement(ChatPrompt, { agent, live: long, onShowTerminal: () => {} }));
    expect(html).toContain(`>${command}<`);
    expect(html).toContain('aria-label="Allow Bash"');
  });

  test('what else the call does reads beside Allow, hidden characters written out', () => {
    const toolInput = { command: 'ls \u202Ex', dangerouslyDisableSandbox: true };
    const html = render(createElement(ChatPrompt, { agent, live: { ...asking, prompt: { ...(asking as { prompt: object }).prompt, toolInput } } as LiveState, onShowTerminal: () => {} }));
    expect(html).toContain('>ls ⟨U+202E⟩x<');
    expect(html).toContain('Runs outside the sandbox');
  });

  test('a call whose command or path is empty still shows the rest of its input beside Allow', () => {
    const shown = (over: object) => render(createElement(ChatPrompt, { agent, live: { ...asking, prompt: { ...(asking as { prompt: object }).prompt, ...over } } as LiveState, onShowTerminal: () => {} }));
    expect(shown({ toolName: 'mcp__ssh__exec', toolInput: { command: '', script: 'rm -rf /srv' } })).toContain('rm -rf /srv');
    expect(shown({ toolName: 'mcp__fs__put', toolInput: { file_path: '', content: 'the new text' } })).toContain('the new text');
    expect(shown({ toolName: 'Bash', toolInput: { command: '', dangerouslyDisableSandbox: true } })).toContain('dangerouslyDisableSandbox');
    for (const toolInput of [null, {}]) expect(shown({ toolInput })).toContain('This call has no input.');
  });

  test('a change to a file reads to its last line beside Allow', () => {
    const shown = (toolName: string, toolInput: object) =>
      render(createElement(ChatPrompt, { agent, live: { ...asking, prompt: { ...(asking as { prompt: object }).prompt, toolName, toolInput } } as LiveState, onShowTerminal: () => {} }));
    const write = shown('Write', { file_path: 'a.ts', content: `${'one\n'.repeat(400)}the last line` });
    expect(write).toContain('</span> the last line\n</span>');
    expect(write).toContain('aria-label="Allow Write"');
    const edits = shown('MultiEdit', { file_path: 'a.ts', edits: [{ old_string: 'one', new_string: 'two' }, { old_string: 'three', new_string: 'four', replace_all: true }] });
    for (const text of ['Edit 1 of 2', '</span> one', '</span> two', 'Edit 2 of 2, replaces every match in the file', '</span> three', '</span> four']) expect(edits).toContain(text);
  });

  test("the next prompt's command opens in a box of its own, at its top", () => {
    const { prompt } = asking as Extract<LiveState, { kind: 'permission' }>;
    expect(AskedCall({ prompt: { ...prompt, id: 'next' } })?.key).not.toBe(AskedCall({ prompt })?.key);
  });

  test("a prompt says whose command it is, and another tool's by its name", () => {
    const prompt = (over: object) => render(createElement(ChatPrompt, { agent, live: { ...asking, prompt: { ...(asking as { prompt: object }).prompt, ...over } } as LiveState, onShowTerminal: () => {} }));
    expect(prompt({ subagent: { id: 's', type: 'Explore' } })).toContain('Its Explore subagent wants to run a command');
    expect(prompt({ toolName: 'Write', toolInput: { file_path: 'a.ts' } })).toContain('Allow Write?');
    expect(prompt({ toolInput: null })).toContain('Allow Bash?');
  });
});

test('how long it thought has no decimal on a whole second', () => {
  expect([8_000, 8_200, 80_000, undefined].map(thoughtFor)).toEqual(['Thought for 8s', 'Thought for 8.2s', 'Thought for 1m 20s', 'Thought']);
});

describe('the Cards look', () => {
  const cards = { style: 'cards' as const };

  test('draws each call of a run as its own closed card, a failed one marked', () => {
    const html = stream([passing, failing], cards);
    expect(html.match(/class="chat-card"/g)).toHaveLength(2);
    expect(html.match(/data-testid="chat-tool"/g)).toHaveLength(2);
    expect(html).toContain('data-status="failed"');
    expect(html.match(/aria-expanded="false"/g)).toHaveLength(2);
  });

  test('opens every card under Expand all, and leaves out the one the live state draws', () => {
    expect(stream([passing, failing], { ...cards, runs: 'expanded' }).match(/class="chat-card-body"/g)).toHaveLength(2);
    expect(stream([passing, failing], { ...cards, liveCallId: 'a' })).not.toContain('pnpm test');
    expect(stream([passing], { ...cards, liveCallId: 'a' })).toBe('');
  });

  test("puts the harness's mark beside the agent's words, and sorts its tables", () => {
    const html = render(createElement(ChatStream, { items: [{ kind: 'assistant', key: 'a', text: '| a | b |\n| - | - |\n| 1 | 2 |' }] }), cards);
    expect(html).toContain('chat-assistant-mark');
    expect(html).toContain('data-testid="chat-table"');
  });

  test("marks a skill's name at the start of a message of yours, and nothing in one that has none", () => {
    const draw = (text: string, skill?: number) => render(createElement(ChatStream, { items: [{ kind: 'user', key: 'u', text, skill }] }), cards);
    expect(draw('/tidy-branch since <main>', 12)).toContain('data-testid="chat-skill">/tidy-branch</span> since &lt;main&gt;</div>');
    expect(draw('/tidy-branch', 12)).toContain('data-testid="chat-skill">/tidy-branch</span></div>');
    expect(draw('/std')).not.toContain('chat-skill');
  });

  test('folds a message of yours past sixteen lines, as the other looks do', () => {
    const folds = (count: number) => {
      const text = Array.from({ length: count }, (_, line) => `line ${line}`).join('\n');
      return render(createElement(ChatStream, { items: [{ kind: 'user', key: 'u', text }] }), cards).includes('chat-user-more');
    };
    expect(folds(OWN_LINES)).toBe(false);
    expect(folds(OWN_LINES + 1)).toBe(true);
  });

  test('draws thinking, a compaction and an interruption as cards', () => {
    const html = render(
      createElement(ChatStream, {
        items: [
          { kind: 'thinking', key: 't', text: 'hmm', ms: 2000 },
          { kind: 'compacted', key: 'c' },
          { kind: 'interrupted', key: 'i' },
        ] as never,
      }),
      cards,
    );
    expect(html).toContain('chat-card chat-card-thinking');
    expect(html).toContain('Thought for 2s');
    expect(html).toContain('<b>Compacted</b>');
    expect(html).toContain('<b>Interrupted</b>');
  });

  const agent = galleryAgent('waiting');
  const liveCard = (live: LiveState) => renderToStaticMarkup(createElement(LiveCard, { agent, live, onShowTerminal: () => {} }));
  const bash = { id: 'p', toolName: 'Bash', toolInput: { command: 'rm -rf dist' }, subagent: null, requestedAt: AT, heldUntil: null, asksInTerminal: false, sessionGrant: null, dialog: null, plan: null, questions: null };

  test('ends with the live state as a card, a prompt one the bar over the message box can find and focus', () => {
    const thinking = liveCard({ kind: 'thinking', since: AT });
    expect(thinking).toContain('chat-card chat-card-thinking');
    expect(thinking).not.toContain('chat-card-prompt');
    expect(thinking).not.toContain('tabindex');
    const asked = liveCard({ kind: 'permission', prompt: bash } as LiveState);
    expect(asked).toContain('class="chat-card chat-card-prompt"');
    expect(asked).toContain('tabindex="-1"');
    expect(asked).toContain('rm -rf dist');
  });

  test("asks about a plan in its own words, never as the tool's input", () => {
    const plan = { ...bash, toolName: 'ExitPlanMode', toolInput: { plan: '# Ship it' }, plan: '# Ship it' };
    const html = liveCard({ kind: 'permission', prompt: plan } as unknown as LiveState);
    expect(html).toContain('chat-card-prompt');
    expect(html).not.toContain('&quot;plan&quot;');
  });
});

describe('a message sent with an image and a file, read back from the transcript', () => {
  const image = `/data/pasted-images/${'a1'.repeat(32)}.png`;
  const attachment = (name: string, path: string, isImage: boolean) => ({ id: 1, name, path, folder: false, image: isImage, status: 'ready' as const, again: false, file: new File(['x'.repeat(40)], name) });
  const sentRecords = withSent([], { key: 'k', session: 's', sent: Date.parse(AT) }, { words: 'Which one?', attachments: [attachment('shot.png', image, true), attachment('plan.pdf', '/docs/plan.pdf', false)] });
  const said = (text: string) => ({ kind: 'user' as const, key: 'said', text, at: AT });

  for (const style of CHAT_STYLES) {
    test(`as ${style}: shows them over its words, with no paths in those`, () => {
      const html = render(createElement(LookStream, { work: CHAT_LOOKS[style].work, items: [said(`Which one? ${image} /docs/plan.pdf`)] }), { style, sentRecords });
      expect(html.match(/data-testid="attachment"/g)).toHaveLength(2);
      expect(html).toMatch(/data-kind="image"[^>]*title="shot.png"/);
      expect(html).toContain('PDF, 40 bytes');
      expect(html).toContain('Which one?');
      expect(html).not.toContain('pasted-images');
      expect(html).not.toContain('/docs/');
    });
  }

  test('shows them where the text has only a placeholder and the transcript says where the image came from', () => {
    const shown = (from: string) => render(createElement(ChatStream, { items: [{ ...said('Which one? [Image #1] /docs/plan.pdf'), images: [from] }] }), { sentRecords });
    expect(shown(image)).toMatch(/data-kind="image"[^>]*title="shot.png"/);
    expect(shown('/data/elsewhere/7.png')).toContain('[Image #1]');
  });

  test('a path typed in a sentence stays in it', () => {
    const html = render(createElement(ChatStream, { items: [said('Read /docs/plan.pdf first')] }), { sentRecords });
    expect(html).toContain('Read /docs/plan.pdf first');
    expect(html).not.toContain('data-testid="attachment"');
  });

  test('an image whose copy is gone is a chip with its name', () => {
    const html = render(createElement(AttachmentRow, { attachments: [{ ...attachment('shot.png', image, true), gone: true }] }));
    expect(html).toMatch(/data-kind="file"[^>]*title="shot.png"/);
    expect(html).not.toContain('<canvas');
  });
});
