import type { Agent, DocumentSummary } from '@agent-board/daemon/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountTab, type MountedTab } from '../mounted-tab';

vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('../mounted-tab')).hooks }));
vi.mock('../find/use-find', () => ({ useFindKey: () => ({ finding: 0, close: () => {} }) }));

const { DocumentTab } = await import('./DocumentTab');

const agent = { sessionId: 'one', name: 'Ada' } as Agent;
const document = { id: 'plan', sessionId: 'one', path: 'plan.md', title: 'Plan', format: 'markdown', version: 1, writtenBy: 'agent', editable: true } as DocumentSummary;

/** The files as the daemon has them, by document. */
const files = new Map<string, { text: string; version: number }>();
const saveDoc = vi.fn(async (id: string, text: string) => void files.set(id, { text, version: files.get(id)!.version + 1 }));

const open = async (now: Partial<DocumentSummary> = {}, of = agent): Promise<MountedTab> => {
  const tab = mountTab(() => DocumentTab({ agent: of, document: { ...document, ...now }, visible: true, onFocus: () => {}, onPaneKey: () => false }));
  await tab.settled();
  return tab;
};
const editor = (tab: MountedTab) => tab.find((props) => String(props['aria-label']).startsWith('Markdown of')) as { value: string; onChange(event: unknown): void } | undefined;
const mode = (tab: MountedTab) => tab.find((props) => props['aria-label'] === 'Read or edit') as { value: string; onChange(next: string): void };
const button = (tab: MountedTab, label: string) => tab.find((props) => props.children === label) as { onClick(): void } | undefined;
const type = (tab: MountedTab, text: string) => editor(tab)!.onChange({ target: { value: text } });

/** Edits the document to `text`, then has another window take its place. */
async function leftWith(text: string, now?: Partial<DocumentSummary>): Promise<void> {
  const tab = await open(now);
  mode(tab).onChange('edit');
  type(tab, text);
  tab.unmount();
}

beforeEach(() => {
  files.clear();
  for (const id of ['plan', 'other']) files.set(id, { text: 'As written.', version: 1 });
  saveDoc.mockClear();
  vi.stubGlobal('window', { agentBoard: { asks: { readDoc: async (id: string) => files.get(id), saveDoc }, agents: { onChanged: () => () => {} } } });
  vi.stubGlobal('document', { documentElement: { dataset: {} } });
});
afterEach(async () => {
  // Leaves nothing for the next test.
  for (const id of ['plan', 'other']) {
    const tab = await open({ id });
    mode(tab).onChange('read');
    tab.unmount();
  }
  vi.unstubAllGlobals();
});

describe('a document’s unsaved draft', () => {
  it('is back in Edit with its text when its tab opens again', async () => {
    await leftWith('As I want it.');
    const tab = await open();
    expect(mode(tab).value).toBe('edit');
    expect(editor(tab)?.value).toBe('As I want it.');
  });

  it('is its own document’s alone', async () => {
    await leftWith('As I want it.');
    expect(mode(await open({ id: 'other' })).value).toBe('read');
  });

  it('is back beside the choice of theirs or yours when the agent wrote the file meanwhile', async () => {
    await leftWith('As I want it.');
    files.set('plan', { text: 'Theirs.', version: 2 });
    const tab = await open({ version: 2 });
    expect(editor(tab)?.value).toBe('As I want it.');
    button(tab, 'Keep mine')!.onClick();
    expect(saveDoc).toHaveBeenCalledWith('plan', 'As I want it.', 1, true);
  });

  it('is back beside the same choice when the newer version is the user’s own, as from the Plan tab', async () => {
    await leftWith('As I want it.');
    files.set('plan', { text: 'Saved elsewhere.', version: 2 });
    const tab = await open({ version: 2, writtenBy: 'user' });
    expect((button(tab, 'Save') as { disabled?: boolean }).disabled).toBe(true);
    button(tab, 'Take v2')!.onClick();
    await tab.settled();
    expect(editor(tab)?.value).toBe('Saved elsewhere.');
    type(tab, 'As I want it.');
    tab.unmount();
    const again = await open({ version: 3, writtenBy: 'user' });
    button(again, 'Keep this edit')!.onClick();
    expect(saveDoc).toHaveBeenCalledWith('plan', 'As I want it.', 2, true);
  });

  it('is not taken for one saved elsewhere while its own save is on its way', async () => {
    const now: Partial<DocumentSummary> = {};
    const tab = await open(now);
    mode(tab).onChange('edit');
    type(tab, 'As I want it.');
    let answer = () => {};
    saveDoc.mockImplementationOnce(() => new Promise<undefined>((resolve) => (answer = () => resolve(undefined))));
    button(tab, 'Save')!.onClick();
    // The board hears of the new version before the save is answered.
    Object.assign(now, { version: 2, writtenBy: 'user' });
    expect(editor(tab)?.value).toBe('As I want it.');
    expect(button(tab, 'Keep this edit')).toBeUndefined();
    answer();
  });

  it('goes with its document to the agent it is passed to', async () => {
    await leftWith('As I want it.');
    expect(editor(await open({ sessionId: 'two' }, { ...agent, sessionId: 'two' }))?.value).toBe('As I want it.');
  });

  it('goes once it is cancelled', async () => {
    await leftWith('As I want it.');
    const tab = await open();
    button(tab, 'Cancel')!.onClick();
    tab.unmount();
    expect(mode(await open()).value).toBe('read');
  });

  it('goes once it is saved, though its tab went before the save was done', async () => {
    await leftWith('As I want it.');
    const tab = await open();
    button(tab, 'Save')!.onClick();
    tab.unmount();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mode(await open({ version: 2 })).value).toBe('read');
  });

  it('is not kept while nothing is changed', async () => {
    const tab = await open();
    mode(tab).onChange('edit');
    tab.unmount();
    expect(mode(await open()).value).toBe('read');
  });
});
