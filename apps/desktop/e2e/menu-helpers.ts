import type { Page } from '@playwright/test';

/** Saves prefabs of an implementer and a reviewer, `Saved crew <from>` to `Saved crew <to>`, each with a line on what it is for. */
export const savePrefabs = (page: Page, from: number, to: number): Promise<void> =>
  page.evaluate(async ({ from, to }) => {
    for (let index = from; index <= to; index += 1) {
      await window.agentBoard.orchestrators.savePrefab({
        name: `Saved crew ${index}`,
        icon: 'crew',
        purpose: 'One builds, and one checks it',
        roundLimit: 3,
        onBoard: 'card',
        members: (['implementer', 'reviewer'] as const).map((role, at) => ({
          id: role,
          role,
          name: null,
          harness: 'claude' as const,
          model: null,
          effort: null,
          template: null,
          starts: at === 0 ? ('prompt' as const) : ('handoff' as const),
          subagents: [],
        })),
      });
    }
  }, { from, to });
