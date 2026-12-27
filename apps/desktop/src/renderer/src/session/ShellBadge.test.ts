import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import type { ChatItem, ToolCall } from './chat';
import { ChatSettingContext, type ChatSetting } from './chat-parts';
import { ChipsStream } from './ChatChips';
import { RuledStream } from './ChatRuled';
import { ChatStream } from './ChatStream';
import { ChatTurns } from './ChatTurns';
import type { CommandShell, Shell } from './shells';

const AT = '2026-10-10T10:00:00.000Z';
const bash = (id: string, command: string): ToolCall => ({ kind: 'call', id, name: 'Bash', input: { command }, at: AT, result: { output: 'ok', isError: false, at: '2026-10-10T10:00:04.000Z' } }) as ToolCall;
const items: ChatItem[] = [{ kind: 'tools', key: 'run', rows: [bash('dev', 'pnpm dev'), bash('lint', 'pnpm lint')] }];

const shell = (over: Partial<CommandShell> = {}): Shell => ({ kind: 'shell', id: 'dev', toolUseId: 'dev', command: 'pnpm dev', state: 'running', inChat: true, recent: true, rerun: false, ...over });

const draw = (Stream: FunctionComponent<{ items: ChatItem[] }>, over: Partial<ChatSetting>, of?: Shell, at?: string) => {
  const shells = of && { byCall: new Map([[of.id, of]]), at, onPress: () => {} };
  const value: ChatSetting = { style: 'column', harness: 'claude', sessionId: 's', onOpenLink: () => {}, atWork: false, shells, ...over };
  return renderToStaticMarkup(createElement(ChatSettingContext.Provider, { value }, createElement(Stream, { items })));
};

/** The buttons of some markup, by their words; one drawn inside another is told apart, as no page may hold one. */
function buttons(html: string): { words: string; attributes: string; nested: boolean }[] {
  const open: { words: string; attributes: string; nested: boolean }[] = [];
  const all: typeof open = [];
  for (const [, tag, attributes = '', text] of html.matchAll(/<(\/?button)([^>]*)>|([^<]+)|<[^>]*>/g)) {
    if (tag === 'button') {
      const button = { words: '', attributes, nested: open.length > 0 };
      open.push(button);
      all.push(button);
    } else if (tag === '/button') open.pop();
    else if (text !== undefined) for (const button of open) button.words += text;
  }
  return all;
}

const badgesIn = (html: string) => buttons(html).filter((button) => button.attributes.includes('shell-badge'));
const chipsIn = (html: string) => buttons(html).filter((button) => button.attributes.includes('shell-chip'));

const opened = { runs: 'expanded' as const };
const LOOKS: [name: string, stream: FunctionComponent<{ items: ChatItem[] }>, over: Partial<ChatSetting>][] = [
  ['column, its steps open', ChatStream, { style: 'column', ...opened }],
  ['thread', RuledStream, { style: 'thread' }],
  ['hover', RuledStream, { style: 'hover' }],
  ['chips', ChipsStream, { style: 'chips' }],
  ['cards', ChatStream, { style: 'cards' }],
  ['folded, its steps open', ChatTurns, { style: 'folded', ...opened }],
];

describe("a background command's badge", () => {
  for (const [name, Stream, over] of LOOKS) {
    test(`as ${name}: is a button of its own beside the command's line`, () => {
      const html = draw(Stream, over, shell());
      expect(badgesIn(html)).toEqual([expect.objectContaining({ words: 'running', nested: false })]);
      expect(buttons(html).some((button) => button.nested)).toBe(false);
      expect(html).toContain('data-call="dev"');
    });

    test(`as ${name}: is not there for a command with no known shell`, () => {
      expect(badgesIn(draw(Stream, over))).toEqual([]);
    });
  }

  test('as chips: shares one frame with its command, so the row never wraps between them', () => {
    const pair = /<span class="shell-chip-pair">(.*?<\/button>.*?<\/button>)<\/span>/.exec(draw(ChipsStream, { style: 'chips' }, shell()))?.[1] ?? '';
    expect(buttons(pair).map((button) => button.words)).toEqual(['pnpm dev', 'running']);
  });

  test('says how it ended, and stays', () => {
    const words = (over: Partial<CommandShell>) => badgesIn(draw(RuledStream, { style: 'thread' }, shell({ recent: false, ...over })))[0]?.words;
    expect(words({ state: 'finished', ms: 112_000 })).toBe('finished in 1m 52s');
    expect(words({ state: 'failed', exitCode: 1 })).toBe('failed, exit 1');
    expect(words({ state: 'stopped' })).toBe('stopped');
  });

  test('has a mark of its own for each way it ended', () => {
    const mark = (state: CommandShell['state']) => /<svg[^>]*class="lucide lucide-([a-z-]+)/.exec(/<button[^>]*data-testid="shell-badge".*?<\/button>/.exec(draw(RuledStream, { style: 'thread' }, shell({ state })))?.[0] ?? '')?.[1];
    expect([mark('running'), mark('finished'), mark('failed'), mark('stopped')]).toEqual([undefined, 'circle-check', 'circle-x', 'square']);
  });

  test('is pressed while the card is open at its shell', () => {
    expect(badgesIn(draw(RuledStream, { style: 'thread' }, shell(), 'dev'))[0]?.attributes).toContain('aria-expanded="true"');
    expect(badgesIn(draw(RuledStream, { style: 'thread' }, shell(), 'other'))[0]?.attributes).toContain('aria-expanded="false"');
  });
});

describe('a background command whose steps are folded away', () => {
  const CLOSED: typeof LOOKS = [
    ['column', ChatStream, { style: 'column', runs: 'collapsed' }],
    ['folded', ChatTurns, { style: 'folded', runs: 'collapsed' }],
  ];
  for (const [name, Stream, over] of CLOSED) {
    test(`as ${name}: has a chip with its command beside the summary`, () => {
      const html = draw(Stream, over, shell());
      expect(chipsIn(html)).toEqual([expect.objectContaining({ words: 'pnpm devrunning', nested: false })]);
      expect(badgesIn(html)).toEqual([]);
      expect(chipsIn(draw(Stream, over))).toEqual([]);
    });
  }

  test('open, its badge takes the place of the chip', () => {
    for (const [, Stream, over] of LOOKS) expect(chipsIn(draw(Stream, over, shell()))).toEqual([]);
  });
});
