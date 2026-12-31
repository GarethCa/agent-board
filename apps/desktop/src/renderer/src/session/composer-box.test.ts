import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';
import type { Agent, CommandTyped } from '@agent-board/daemon/protocol';
import { readSkills } from './agent-skills';
import { AttachmentRow } from './AttachmentRow';
import type { Attachment } from './attachments';
import { Composer } from './Composer';
import { messageBoxOf } from './message-box';
import type { BoxSkills } from './use-skill-list';

vi.mock('../ui/Tooltip', () => ({ Tooltip: ({ content, children }: { content: ReactNode; children: ReactNode }) => createElement('div', {}, children, createElement('div', { role: 'tooltip' }, content)) }));
// The box's field as last drawn, whose keys a test presses.
const field = vi.hoisted(() => ({ press: (key: string): void => void key }));
vi.mock('../ui', async (original) => {
  const real = await original<typeof import('../ui')>();
  const Textarea = (props: Parameters<typeof real.Textarea>[0]) => {
    field.press = (key) => props.onKeyDown?.({ nativeEvent: { key }, key, preventDefault: () => {}, currentTarget: { value: props.value, selectionStart: String(props.value).length, selectionEnd: String(props.value).length } } as never);
    return createElement(real.Textarea, props);
  };
  return { ...real, Textarea };
});
// The box's own list, with what a user does to it, a step each time it is drawn, and whether it had the skills read.
const watched = vi.hoisted(() => ({ steps: [] as ((skills: unknown) => void)[], wanted: false }));
vi.mock('./use-skill-list', async (original) => {
  const { useSkillList } = await original<typeof import('./use-skill-list')>();
  return {
    useSkillList: (box: Parameters<typeof useSkillList>[0]) => {
      const skills = useSkillList(box);
      watched.steps.shift()?.(skills);
      return skills;
    },
  };
});
vi.mock('./agent-skills', async (original) => {
  const real = await original<typeof import('./agent-skills')>();
  return { ...real, useSkills: (...asked: Parameters<typeof real.useSkills>) => ((watched.wanted = asked[1]), real.useSkills(...asked)) };
});

const agent = (more: object = {}) => ({ sessionId: 's', name: 'Ada', state: 'waiting', harness: 'claude', endedAt: null, reviewOf: null, subagents: [], ...more }) as unknown as Agent;
const attachment = (more: Partial<Attachment>): Attachment => ({ id: 1, file: new File(['abc'], 'x'), name: 'plan 2026.pdf', folder: false, image: false, status: 'ready', path: '/x', again: false, ...more });

describe('the message box', () => {
  test('has a + and a Send that says why it is greyed, and no hint line', () => {
    const html = renderToStaticMarkup(createElement(Composer, { agent: agent(), onShowTerminal: undefined }));
    expect(html).toMatch(/<button[^>]*aria-label="Add files, or use a skill"/);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*aria-label="Send"[^>]*aria-disabled="true"/);
    expect(html).toContain('Write a message first');
    expect(html).not.toContain('paste an image');
    expect(html).toMatch(/<input[^>]*type="file"[^>]*multiple/);
  });

  test('has neither when the agent can take no message', () => {
    const html = renderToStaticMarkup(createElement(Composer, { agent: agent({ state: 'needs-permission' }), onShowTerminal: undefined }));
    expect(html).not.toContain('<button');
    expect(html).not.toContain('type="file"');
  });
});

describe('its list of skills', () => {
  const draw = (more: object = {}) => renderToStaticMarkup(createElement(Composer, { agent: agent(more), onShowTerminal: undefined }));

  test("a Claude agent's box is a combobox with its list shut", () => {
    expect(draw()).toMatch(/<textarea[^>]*role="combobox"[^>]*aria-expanded="false"/);
  });

  test("a Codex agent's box has it too, and one that takes no message has none", () => {
    expect(draw({ harness: 'codex' })).toContain('role="combobox"');
    expect(draw({ harness: 'codex' })).toContain('aria-label="Add files, or use a skill"');
    expect(draw({ state: 'needs-permission' })).not.toContain('combobox');
  });

  describe.each([
    ['claude', '/'],
    ['codex', '$'],
  ] as const)('of a %s agent, whose names start with %s', (harness, sign) => {
    /** The chat's box, its skills read before, holding `words`. */
    const holding = async (words: string) => {
      vi.stubGlobal('window', { agentBoard: { agents: { skills: () => Promise.resolve([{ name: 'deploy', description: null, expects: null, from: 'project' }]), skillUses: () => Promise.resolve([]) } } });
      await readSkills(harness);
      messageBoxOf(harness).set({ text: words });
      return renderToStaticMarkup(createElement(Composer, { agent: agent({ sessionId: harness, harness }), onShowTerminal: undefined, keeps: true }));
    };

    test('a skill picked goes in with that sign', async () => {
      const pick = (skills: unknown) => {
        const { view } = skills as BoxSkills;
        view!.onPick(view!.rows.findIndex((row) => row.entry.name === 'deploy'));
      };
      watched.steps = [(skills) => (skills as BoxSkills).open(), pick];
      await holding('');
      expect(messageBoxOf(harness).get().text).toBe(`${sign}deploy `);
    });

    test('words that start with its name have the skills read, and the name coloured', async () => {
      expect(await holding(`${sign}deploy the shop`)).toContain(`<span class="composer-skill">${sign}deploy</span> the shop`);
      expect(watched.wanted).toBe(true);
    });

    test('other words do neither', async () => {
      expect(await holding('deploy the shop')).not.toContain('composer-skill');
      expect(watched.wanted).toBe(false);
    });
  });

  describe('with a command only the terminal shows', () => {
    const typeCommand = vi.fn((): Promise<CommandTyped> => Promise.resolve({ typed: true }));
    const onShowTerminal = vi.fn();

    /** The rows for `/config` typed in the agent's chat's box, the first then picked. */
    const picked = async (sessionId: string, files: File[], show: (() => void) | undefined, times = 1): Promise<string[]> => {
      typeCommand.mockClear();
      onShowTerminal.mockClear();
      vi.stubGlobal('window', { agentBoard: { agents: { skills: () => Promise.resolve([]), skillUses: () => Promise.resolve([]), typeCommand, pathOfFile: () => '/x' } } });
      await readSkills(sessionId);
      const box = messageBoxOf(sessionId);
      box.attachments.add(files.map((file) => ({ file })));
      let names: string[] = [];
      watched.steps = [
        (skills) => {
          (skills as BoxSkills).changed('/config', false);
          box.set({ text: '/config' });
        },
        (skills) => {
          const { view } = skills as BoxSkills;
          names = view!.rows.map((row) => row.entry.name);
          for (let time = 0; time < times; time += 1) view!.onPick(0);
        },
      ];
      renderToStaticMarkup(createElement(Composer, { agent: agent({ sessionId, unsent: null, untypedPrompt: null, trustFolder: null }), onShowTerminal: show, keeps: true }));
      return names;
    };

    test('a pick types it there, shows the terminal and empties the box', async () => {
      expect(await picked('free', [], onShowTerminal)).toEqual(['config']);
      expect(typeCommand.mock.calls).toEqual([['free', '/config']]);
      await vi.waitFor(() => expect(messageBoxOf('free').get().text).toBe(''));
      expect(onShowTerminal).toHaveBeenCalledTimes(1);
    });

    test('one that is refused stays in the box, with why under it until the words change', async () => {
      typeCommand.mockResolvedValueOnce({ typed: false, reason: 'a message is being typed at its prompt. Try again in a moment' });
      await picked('refused', [], onShowTerminal);
      const box = messageBoxOf('refused');
      await vi.waitFor(() => expect(box.get().notTyped).toBe("/config wasn't typed: a message is being typed at its prompt. Try again in a moment."));
      expect(box.get().text).toBe('/config');
      expect(onShowTerminal).not.toHaveBeenCalled();
      const draw = () => renderToStaticMarkup(createElement(Composer, { agent: agent({ sessionId: 'refused' }), onShowTerminal, keeps: true }));
      expect(draw()).toMatch(/role="alert"[^>]*>\/config wasn&#x27;t typed: a message is being typed/);
    });

    describe('refused, and the box drawn again with its list shut', () => {
      const answer = vi.fn(() => Promise.resolve({}));
      /** The box of an agent whose terminal refused `/config`, drawn again holding `words`. */
      const again = async (sessionId: string, words = '/config', show: (() => void) | null = onShowTerminal) => {
        typeCommand.mockResolvedValueOnce({ typed: false, reason: 'it is not at its prompt' });
        await picked(sessionId, [], onShowTerminal);
        const box = messageBoxOf(sessionId);
        await vi.waitFor(() => expect(box.get().notTyped).toBeDefined());
        box.set({ text: words });
        typeCommand.mockClear();
        answer.mockClear();
        Object.assign(window.agentBoard.agents, { answer });
        return { box, html: renderToStaticMarkup(createElement(Composer, { agent: agent({ sessionId, unsent: null, untypedPrompt: null, trustFolder: null }), onShowTerminal: show ?? undefined, keeps: true })) };
      };

      test('Enter types it in the terminal again, and never sends it as a message', async () => {
        const { box, html } = await again('again');
        expect(html).toContain('aria-expanded="false"');
        field.press('Enter');
        expect(typeCommand.mock.calls).toEqual([['again', '/config']]);
        await vi.waitFor(() => expect(box.get()).toMatchObject({ text: '', refused: undefined, notTyped: undefined }));
        expect(answer).not.toHaveBeenCalled();
      });

      test('with no terminal to type it in, Enter does nothing and Send says why', async () => {
        const { box, html } = await again('nowhere', '/config', null);
        expect(html).toContain("/config can&#x27;t be typed in its terminal now");
        field.press('Enter');
        expect(typeCommand).not.toHaveBeenCalled();
        expect(answer).not.toHaveBeenCalled();
        expect(box.get().text).toBe('/config');
      });

      test('other words in its place are a message', async () => {
        await again('other', 'What does /config do?');
        field.press('Enter');
        await vi.waitFor(() => expect(answer).toHaveBeenCalled());
        expect(typeCommand).not.toHaveBeenCalled();
      });
    });

    test('picked twice in a row, it is typed once', async () => {
      const answer = Promise.withResolvers<CommandTyped>();
      typeCommand.mockReturnValueOnce(answer.promise);
      await picked('twice', [], onShowTerminal, 2);
      expect(typeCommand).toHaveBeenCalledTimes(1);
      answer.resolve({ typed: true });
      await vi.waitFor(() => expect(messageBoxOf('twice').get().text).toBe(''));
    });

    test('with a file attached, or no terminal to show, it is not listed', async () => {
      expect(await picked('file', [new File(['abc'], 'plan.pdf')], onShowTerminal)).toEqual([]);
      expect(messageBoxOf('file').attachments.get()).toHaveLength(1);
      expect(await picked('none', [], undefined)).toEqual([]);
      expect(typeCommand).not.toHaveBeenCalled();
      expect(onShowTerminal).not.toHaveBeenCalled();
    });
  });
});

describe('the attachments', () => {
  const draw = (one: Partial<Attachment>, box = true) => renderToStaticMarkup(createElement(AttachmentRow, { attachments: [attachment(one)], ...(box && { onRemove: () => {}, onRetry: () => {} }) }));

  test('a file is a chip with its name, type and size, to remove', () => {
    const html = draw({});
    expect(html).toContain('title="plan 2026.pdf"');
    expect(html).toContain('PDF, 3 bytes');
    expect(html).toContain('aria-label="Remove plan 2026.pdf"');
  });

  test('an image being copied spins', () => {
    const html = draw({ image: true, status: 'copying' });
    expect(html).toContain('data-kind="image"');
    expect(html).toContain('ui-spinner');
    expect(html).toContain('Copying…');
  });

  test('one that failed says why, with Try again only where it may help', () => {
    const failed = { image: true, status: 'failed', problem: 'the disk is full' } as const;
    expect(draw({ ...failed, again: true })).toMatch(/role="alert"[^>]*>the disk is full.*aria-label="Try again: plan 2026.pdf"/);
    expect(draw(failed)).not.toContain('Try again');
  });

  test('a sent one is only shown', () => {
    expect(draw({}, false)).not.toContain('<button');
  });

  test('a direction mark in a name is written out', () => {
    expect(draw({ name: 'a\u202efdp.exe' })).toContain('title="a⟨U+202E⟩fdp.exe"');
  });
});
