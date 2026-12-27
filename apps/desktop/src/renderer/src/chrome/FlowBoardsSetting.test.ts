import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Board } from '@agent-board/daemon/protocol';
import { Readout } from '../ui';
import { FlowBoardList, FlowBoardsSetting } from './FlowBoardsSetting';

// No page to mount on: the state is held here, and the effect is run by the test.
const hooks = vi.hoisted(() => ({ state: undefined as unknown, effect: undefined as (() => unknown) | undefined }));
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useState: () => [hooks.state, (next: unknown) => (hooks.state = next)],
  useEffect: (effect: () => unknown) => void (hooks.effect = effect),
}));

const board = (id: string, name: string, kind?: 'flow') => ({ id, name, ...(kind === undefined ? {} : { kind }) }) as Board;
const boards = [board('a', 'Main'), board('b', 'Inbox', 'flow')];

/** Every Readout in a tree of elements, without rendering it. */
function readouts(node: ReactNode): ReactElement<{ end: ReactElement<{ onClick(): void }> }>[] {
  if (Array.isArray(node)) return node.flatMap((child: ReactNode) => readouts(child));
  if (!isValidElement<{ children?: ReactNode }>(node)) return [];
  if (node.type === Readout) return [node as ReactElement<{ end: ReactElement<{ onClick(): void }> }>];
  return readouts(node.props.children);
}

describe('the flow boards in Settings', () => {
  it('lists flow boards only, each with a button that opens it', () => {
    const onOpen = vi.fn();
    const html = renderToStaticMarkup(createElement(FlowBoardList, { boards, onOpen }));
    expect(html).toContain('Inbox');
    expect(html).not.toContain('Main');
    const [row, ...rest] = readouts(FlowBoardList({ boards, onOpen }));
    expect(rest).toEqual([]);
    row!.props.end.props.onClick();
    expect(onOpen).toHaveBeenCalledWith('b');
  });

  it('says where to make one when there is none', () => {
    const html = renderToStaticMarkup(createElement(FlowBoardList, { boards: [board('a', 'Main')], onOpen: vi.fn() }));
    expect(html).toContain('New flow board');
  });
});

describe('the flow boards section', () => {
  const calls: string[] = [];
  let changed: (change: { boards: Board[] }) => void;
  const unsubscribe = vi.fn();
  const api = {
    boards: {
      list: () => Promise.resolve(boards),
      onChanged: (listener: typeof changed) => ((changed = listener), unsubscribe),
      open: async (id: string) => void calls.push(`open ${id}`),
    },
    windows: { requestBoard: async (request: { kind: string }) => void calls.push(`show ${request.kind}`) },
  };
  const close = () => void calls.push('close');
  const onError = () => () => undefined;

  /** The list the section draws from what it has read, if it has read the boards. */
  const list = (): ReactElement<{ boards: Board[]; onOpen(id: string): void }> | undefined => {
    const tree = FlowBoardsSetting({ onError }) as ReactElement<{ children: ReactNode[] }>;
    return tree.props.children.find((child): child is ReactElement<{ boards: Board[]; onOpen(id: string): void }> => isValidElement(child) && child.type === FlowBoardList);
  };

  beforeEach(() => {
    hooks.state = undefined;
    calls.length = 0;
    vi.stubGlobal('window', { agentBoard: api, close });
  });

  it('lists the boards read, and follows their changes until it goes', async () => {
    expect(list()).toBeUndefined();
    const stop = hooks.effect!();
    await vi.waitFor(() => expect(list()?.props.boards).toEqual(boards));
    changed({ boards: [board('c', 'Triage', 'flow')] });
    expect(list()!.props.boards.map((each) => each.id)).toEqual(['c']);
    expect(stop).toBe(unsubscribe);
  });

  it('opens the board picked, brings the board window forward and then closes Settings', async () => {
    hooks.state = boards;
    list()!.props.onOpen('b');
    await vi.waitFor(() => expect(calls).toEqual(['open b', 'show board', 'close']));
  });
});
