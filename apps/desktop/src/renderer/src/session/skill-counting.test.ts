import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, test, vi } from 'vitest';
import type { Agent, Zone } from '@agent-board/daemon/protocol';

// The stores read give no value to markup alone, which has no page to follow: here it is the one they have now, drawn again
// as it changes.
vi.mock('react', async (original) => {
  const react = await original<typeof import('react')>();
  const useSyncExternalStore = <T,>(subscribe: (changed: () => void) => () => void, read: () => T) => {
    const [, draw] = react.useState(0);
    react.useState(() => subscribe(() => draw((times) => times + 1)));
    return react.useSyncExternalStore(subscribe, read, read);
  };
  return { ...react, useSyncExternalStore };
});
// What it runs has worked by the time it is asked for.
vi.mock('../use-action', () => ({ useAction: () => ({ busy: false, error: undefined, setError: () => {}, run: (_start: unknown, done: (started: string) => void) => done('new') }) }));
const went = vi.hoisted(() => ({ is: true }));
vi.mock('./sent-messages', async (original) => ({ ...(await original<typeof import('./sent-messages')>()), sentMessages: { send: () => Promise.resolve(went.is) } }));
vi.mock('./sent-attachments', async (original) => ({ ...(await original<typeof import('./sent-attachments')>()), recordSending: (_of: string, _shown: unknown, send: (kept: undefined) => unknown) => send(undefined) }));

import { NewAgentDialog } from '../board/NewAgentDialog';
import { readSkills } from './agent-skills';
import { Composer } from './Composer';

interface Props {
  children?: ReactNode;
  'aria-label'?: string;
  onChange?(event: object): void;
  onSubmit?(event: object): void;
}
const skillUsed = vi.fn(() => Promise.resolve());
const deploy = { name: 'deploy', description: null, expects: null, from: 'project' };
const agent = { sessionId: 's', name: 'Ada', state: 'waiting', harness: 'claude', endedAt: null, reviewOf: null, unsent: null, untypedPrompt: null, trustFolder: null } as unknown as Agent;
const zone = { id: 'z', name: 'Shop', repoRoot: '/work/shop', tracker: null, codexBypassHookTrust: false } as unknown as Zone;
const noop = () => {};

/** The first element drawn in `node` that is `wanted`. */
function find(node: ReactNode, wanted: (props: Props) => boolean): Props | undefined {
  if (Array.isArray(node)) {
    for (const each of node) {
      const hit = find(each, wanted);
      if (hit !== undefined) return hit;
    }
    return undefined;
  }
  if (!isValidElement(node)) return undefined;
  const { props } = node as ReactElement<Props>;
  return wanted(props) ? props : find(props.children, wanted);
}

/** Types `words` in the box `draw` draws, whose label is `label`, then sends them: its own handlers, as markup has no page to press. */
function sends(draw: () => ReactNode, label: RegExp, words: string): void {
  let typed = false;
  let submit: ((event: object) => void) | undefined;
  const Box = () => {
    const drawn = draw();
    if (!typed) {
      typed = true;
      find(drawn, (props) => label.test(props['aria-label'] ?? '') && props.onChange !== undefined)!.onChange!({ target: { value: words }, nativeEvent: { inputType: 'insertText' } });
    }
    submit = find(drawn, (props) => props.onSubmit !== undefined)!.onSubmit;
    return null;
  };
  renderToStaticMarkup(createElement(Box));
  submit!({ preventDefault: noop });
}

beforeEach(() => {
  went.is = true;
  skillUsed.mockClear();
  vi.stubGlobal('window', { agentBoard: { orchestrators: { prefabs: () => Promise.resolve({ prefabs: [] }), onLogged: () => noop }, agents: { skills: () => Promise.resolve([deploy]), skillsAt: () => Promise.resolve([deploy]), skillUses: () => Promise.resolve([]), skillUsed } } });
});

const message = (words: string) => sends(() => Composer({ agent, onShowTerminal: undefined }), /^Message/, words);
const task = (words: string) => sends(() => NewAgentDialog({ zone, agents: [], onStarted: noop, onCancel: noop, onZoneChanged: noop, onCrew: noop, onCrewLibrary: noop }), /^Task$/, words);
const settled = () => new Promise((resolve) => setTimeout(resolve));

test('a message sent that starts with a skill counts it once, by name alone', async () => {
  await readSkills('s');
  message('/deploy the login fix');
  await settled();
  expect(skillUsed.mock.calls).toEqual([['deploy']]);
});

test('a message that names none, or that did not go, counts nothing', async () => {
  await readSkills('s');
  message('deploy the login fix');
  went.is = false;
  message('/deploy the login fix');
  await settled();
  expect(skillUsed).not.toHaveBeenCalled();
});

test("a skill that starts a new agent's task is counted once it has started", async () => {
  await readSkills({ harness: 'claude', zoneId: 'z' });
  task('look at the login');
  expect(skillUsed).not.toHaveBeenCalled();
  task('/deploy the login fix');
  expect(skillUsed.mock.calls).toEqual([['deploy']]);
});
