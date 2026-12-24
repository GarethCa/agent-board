import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { TodoData, TodoFullView } from '@agent-board/daemon/protocol';
import type { FullScreenKey } from './FullScreen';
import { TodoFull, type TodoFullProps } from './TodoFull';

// The full screen's frame needs a document; only the hints it is given matter here.
vi.mock('./FullScreen', () => ({
  FullScreen: ({ keys }: { keys: FullScreenKey[] }) => keys.map((key) => `${key.keys} ${key.label}`).join('\n'),
}));

/** The key hints under a to-do list full screen, in the view given, a `keys label` line each. */
function hints(fullView: TodoFullView): string {
  const data: TodoData = { owner: { kind: 'user' }, fullView, lines: [] };
  const props: TodoFullProps = { data, lookup: { name: () => '', harness: () => 'claude' }, now: new Date(0), actions: {} as TodoFullProps['actions'], onClose: () => {}, inline: true };
  return renderToStaticMarkup(createElement(TodoFull, props));
}

describe('a to-do list full screen’s key hints', () => {
  it.each(['list', 'board'] as const)('list ⇧⌫ clearing the ticked lines in the %s view', (view) => {
    expect(hints(view).split('\n')).toContain('⇧⌫ clear ticked');
  });
});
