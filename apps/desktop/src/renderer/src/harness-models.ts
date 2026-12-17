// The models each harness offers, with the reasoning levels each takes, as every menu and sheet reads them: menus are
// built in one go, so they read them as last known. The daemon reads Codex's from Codex's own list, which changes as
// Codex updates, so they are read again as the window comes to the front and as a form that offers them opens.
import { useEffect, useSyncExternalStore } from 'react';
import { FIXED_MODELS, type Harness, type HarnessModels } from '@agent-board/daemon/protocol';

let models: HarnessModels = FIXED_MODELS;
const listeners = new Set<() => void>();

/** The models as last known: the fixed ones until the daemon first answers. */
export const currentHarnessModels = (): HarnessModels => models;

/** The names a picker lists for `harness`: the models offered, and `own`, the one already picked, when it isn't among them. */
export function modelNames(offers: HarnessModels, harness: Harness, own: string | null): string[] {
  const names = offers[harness].models.map((model) => model.name);
  return own === null || names.includes(own) ? names : [...names, own];
}

/** Reads the models again. They stay as they were when the daemon can't be asked. */
export async function refreshHarnessModels(): Promise<void> {
  let read: HarnessModels;
  try {
    read = await window.agentBoard.agents.models();
  } catch {
    return;
  }
  if (JSON.stringify(read) === JSON.stringify(models)) return;
  models = read;
  for (const listener of listeners) listener();
}

/** Reads the models now, and again each time the window comes to the front. */
export function followHarnessModels(): void {
  void refreshHarnessModels();
  window.addEventListener('focus', () => void refreshHarnessModels());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The models as last known, read again as the component opens. */
export function useHarnessModels(): HarnessModels {
  useEffect(() => void refreshHarnessModels(), []);
  return useSyncExternalStore(subscribe, currentHarnessModels, currentHarnessModels);
}
