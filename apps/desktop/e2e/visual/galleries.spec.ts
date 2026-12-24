import { expect } from '@playwright/test';
import { test, removeDataDir, tempDataDir } from '../launch.ts';
import { settledBox } from '../board-helpers.ts';
import { ignorePointer, pinFonts, settle } from '../render.ts';
import { SHOT, needsBaselines, THEMES, launchGallery, gallerySection, showSection } from './shared.ts';

test.use({ viewport: null });

for (const { theme, suffix } of THEMES) {
  test(`every agent state has its look: the tile and character galleries, ${theme}`, async () => {
    needsBaselines(`tile-states${suffix}`, `character-gallery${suffix}`);
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme);
    try {
      await expect(window.getByTestId('character-gallery')).toBeVisible();
      await pinFonts(window);
      await ignorePointer(window);
      await settle(window);
      await showSection(window, 'tile-gallery');
      await expect.soft(window.getByTestId('tile-gallery')).toHaveScreenshot(`tile-states${suffix}.png`, SHOT);
      await showSection(window, 'character-gallery');
      await expect.soft(window.getByTestId('character-gallery')).toHaveScreenshot(`character-gallery${suffix}.png`, SHOT);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}

// A paused tile is frosted in a theme pack too: its cool wash and its snowflake, in one family's light and dark theme.
for (const { theme, scheme } of [
  { theme: 'gruvbox-light', scheme: 'light' },
  { theme: 'gruvbox-dark', scheme: 'dark' },
] as const) {
  test(`a paused tile, frosted with a snowflake by its name, over a theme pack, ${theme}`, async () => {
    needsBaselines(`tile-paused-${theme}`);
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, scheme, {}, gallerySection('tile-gallery'));
    try {
      const paused = window.getByTestId('tile-gallery').locator('.tile-frosted[data-state="hibernated"]').first();
      await expect(paused).toBeVisible();
      await pinFonts(window);
      await ignorePointer(window);
      await settle(window);
      await expect.soft(paused).toHaveScreenshot(`tile-paused-${theme}.png`, SHOT);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}

// Every look of a steps card, in both designs: at rest, selected, its questions, a long list, empty, half size and far out.
for (const { theme, suffix } of THEMES) {
  for (const design of ['classic', 'simplified'] as const) {
    const shot = `steps-gallery${design === 'simplified' ? '-simplified' : ''}${suffix}`;
    test(`every look of a steps card: the steps gallery, ${design}, ${theme}`, async () => {
      needsBaselines(shot);
      const dataDir = tempDataDir();
      const { app, window } = await launchGallery(dataDir, theme, undefined, design === 'simplified' ? { design } : {}, gallerySection('steps-gallery'));
      try {
        const gallery = window.getByTestId('steps-gallery');
        await expect(gallery).toBeVisible();
        await pinFonts(window);
        await ignorePointer(window);
        await settle(window);
        await expect.soft(gallery).toHaveScreenshot(`${shot}.png`, SHOT);
      } finally {
        await app.close();
        await removeDataDir(dataDir);
      }
    });
  }
}

// Every look of a to-do list: lines left, a line under the pointer, stepped in, editing, adding, all done, empty, the clipboard look, and folded; then its peek, its full screen, and its full screen's board.
for (const { theme, suffix } of THEMES) {
  const shot = `todo-gallery${suffix}`;
  const more = ['peek', 'full', 'board'].map((name) => ({ name, shot: `todo-${name}${suffix}` }));
  test(`every look of a to-do list: the to-do gallery, ${theme}`, async () => {
    needsBaselines(shot, ...more.map((each) => each.shot));
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, {}, '#gallery-todo');
    try {
      const gallery = window.getByTestId('todo-gallery');
      await expect(gallery).toBeVisible();
      await pinFonts(window);
      await ignorePointer(window);
      await settle(window);
      await expect.soft(gallery).toHaveScreenshot(`${shot}.png`, SHOT);
      for (const { name, shot: named } of more) await expect.soft(window.getByTestId(`todo-gallery-${name}`)).toHaveScreenshot(`${named}.png`, SHOT);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}

// Every state of a simulator tile, from a fake device and a still of its screen: booting, connecting, live (and its
// corner shown), a screen that didn't start, nothing booted, its device shut down, no devices, no Xcode, and folded.
for (const { theme, suffix } of THEMES) {
  const shot = `simulator-gallery${suffix}`;
  test(`every state of a simulator tile: the simulator gallery, ${theme}`, async () => {
    needsBaselines(shot);
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, {}, '#gallery-simulator');
    try {
      const gallery = window.getByTestId('simulator-gallery');
      await expect(gallery).toBeVisible();
      // Every live tile's still has loaded, so none is caught blank.
      await expect.poll(() => gallery.locator('img').evaluateAll((images) => images.every((image) => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0))).toBe(true);
      await pinFonts(window);
      await ignorePointer(window);
      await settle(window);
      await expect.soft(gallery).toHaveScreenshot(`${shot}.png`, SHOT);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}

// A long document read: wide with its rail at the top and scrolled to its findings, narrow with the rail hidden, and at full width.
for (const { theme, suffix } of THEMES) {
  const shots = ['wide-top', 'wide-findings', 'narrow', 'full'].map((name) => ({ name, shot: `reading-${name}${suffix}` }));
  test(`a long document read with its contents rail, decision card and folded findings: the reading gallery, ${theme}`, async () => {
    needsBaselines(...shots.map(({ shot }) => shot));
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, {}, '#gallery-reading');
    try {
      await expect(window.getByTestId('reading-gallery')).toBeVisible();
      await expect(window.getByTestId('reading-narrow').getByTestId('reading-rail')).toHaveCount(0);
      // The read is scrolled, and an overlay scrollbar shows a while after a scroll: hide it, as the chat's shots do.
      await window.addStyleTag({ content: '.read-scroll { scrollbar-width: none; }' });
      const findings = window.getByTestId('reading-wide-findings');
      await findings.locator('.read-scroll').evaluate((scroller) => {
        const heading = scroller.querySelector<HTMLElement>('#read-findings')!;
        scroller.scrollTop = heading.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 16;
      });
      // The rail has caught up with the scroll.
      await expect(findings.locator('.read-meter-top b')).toHaveText(/^[1-9]\d*%$/);
      await pinFonts(window);
      await ignorePointer(window);
      await settle(window);
      for (const { name, shot } of shots) await expect.soft(window.getByTestId(`reading-${name}`)).toHaveScreenshot(`${shot}.png`, SHOT);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}

// The quick ask on an agent's tile: its chip on asking tiles, and the ask open at each place, in both designs.
for (const { theme, suffix } of THEMES) {
  for (const design of ['classic', 'simplified'] as const) {
    const shot = `quick-ask-gallery${design === 'simplified' ? '-simplified' : ''}${suffix}`;
    test(`the chip on an asking tile and the ask it opens: the quick ask gallery, ${design}, ${theme}`, async () => {
      needsBaselines(shot);
      const dataDir = tempDataDir();
      const { app, window } = await launchGallery(dataDir, theme, undefined, design === 'simplified' ? { design } : {}, gallerySection('quick-ask-gallery'));
      try {
        const gallery = window.getByTestId('quick-ask-gallery');
        await expect(gallery).toBeVisible();
        await pinFonts(window);
        await ignorePointer(window);
        await settle(window);
        await expect.soft(gallery).toHaveScreenshot(`${shot}.png`, SHOT);
      } finally {
        await app.close();
        await removeDataDir(dataDir);
      }
    });
  }
}

// Claude's own question dialog on the quick ask: open at a question, sent, kept open, and its plan approval, in both designs.
for (const { theme, suffix } of THEMES) {
  for (const design of ['classic', 'simplified'] as const) {
    const shot = `quick-ask-dialog-gallery${design === 'simplified' ? '-simplified' : ''}${suffix}`;
    test(`Claude's question dialog and plan approval on the quick ask: the quick ask dialog gallery, ${design}, ${theme}`, async () => {
      needsBaselines(shot);
      const dataDir = tempDataDir();
      const { app, window } = await launchGallery(dataDir, theme, undefined, design === 'simplified' ? { design } : {}, gallerySection('quick-ask-dialog-gallery'));
      try {
        const gallery = window.getByTestId('quick-ask-dialog-gallery');
        await expect(gallery).toBeVisible();
        // The plan's choices ignore clicks for a moment as they show, drawn dimmed: shot once they take them.
        for (const choice of await gallery.getByRole('button', { name: 'Yes, manually approve edits' }).all()) await expect(choice).toBeEnabled();
        await pinFonts(window);
        await ignorePointer(window);
        await settle(window);
        await expect.soft(gallery).toHaveScreenshot(`${shot}.png`, SHOT);
      } finally {
        await app.close();
        await removeDataDir(dataDir);
      }
    });
  }
}

// A steps card an agent waits on, in Needs you (the inbox's rows, the stepper open) and above its composer.
for (const { theme, suffix } of THEMES) {
  for (const design of ['classic', 'simplified'] as const) {
    const shot = `needs-you-steps-gallery${design === 'simplified' ? '-simplified' : ''}${suffix}`;
    test(`a set to answer and a to-do in Needs you and above the composer: the Needs-you steps gallery, ${design}, ${theme}`, async () => {
      needsBaselines(shot);
      const dataDir = tempDataDir();
      const { app, window } = await launchGallery(dataDir, theme, undefined, design === 'simplified' ? { design } : {}, '#gallery-needs-you-steps');
      try {
        const gallery = window.getByTestId('needs-you-steps-gallery');
        await expect(gallery).toBeVisible();
        await pinFonts(window);
        await ignorePointer(window);
        await settle(window);
        await expect.soft(gallery).toHaveScreenshot(`${shot}.png`, SHOT);
      } finally {
        await app.close();
        await removeDataDir(dataDir);
      }
    });
  }
}

// The Needs-you list in its three sections (one click, read then decide, outside the app), a row in focus with its
// Dismiss, and the list once that row is dismissed, with the toast.
for (const { theme, suffix } of THEMES) {
  const shot = `needs-you-sections-gallery${suffix}`;
  test(`Needs you in its three sections, with the dismiss toast: the Needs-you sections gallery, ${theme}`, async () => {
    needsBaselines(shot);
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, {}, '#gallery-needs-you-sections');
    try {
      const gallery = window.getByTestId('needs-you-sections-gallery');
      await expect(gallery).toBeVisible();
      // The first list's first row in focus, so its Dismiss shows as it does on hover.
      await window.getByTestId('needs-you-sections-focused').getByTestId('inbox-item').first().focus();
      await pinFonts(window);
      await ignorePointer(window);
      await settle(window);
      await expect.soft(gallery).toHaveScreenshot(`${shot}.png`, SHOT);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}

// Open stays where it is when a row's Dismiss shows, and a wide row's Dismiss keeps its word: only a narrow one folds.
test('A Needs-you row keeps Open in place on focus, and a wide row shows Dismiss with its label', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launchGallery(dataDir, 'dark', undefined, {}, '#gallery-needs-you-sections');
  try {
    const list = window.getByTestId('needs-you-sections-focused');
    await expect(list).toBeVisible();
    const row = list.getByTestId('inbox-item').first();
    const openLeft = async () => (await row.locator('.inbox-item-open').boundingBox())?.x;
    const dismiss = row.locator('.inbox-item-dismiss');
    const label = row.locator('.inbox-item-dismiss-label');
    const toRest = async () => {
      await window.mouse.move(0, 0);
      await row.evaluate((el) => { (el.ownerDocument.activeElement as HTMLElement | null)?.blur(); });
      await expect(dismiss).toBeHidden();
    };

    // The row head, Dismiss's size container, sized just under and just over the 440 px where Dismiss folds.
    const head = row.locator('.inbox-item-head');
    const headWidth = async () => (await head.boundingBox())?.width ?? 0;
    const listWidth = (await list.boundingBox())?.width ?? 0;
    const inset = listWidth - (await headWidth());
    for (const { width, labelled } of [{ width: 400, labelled: false }, { width: 460, labelled: true }]) {
      await list.evaluate((el, w) => { el.style.boxSizing = 'border-box'; el.style.width = `${w}px`; }, width + inset);
      await toRest();
      expect(Math.round(await headWidth()), 'the row head').toBe(width);
      const atRest = await openLeft();
      for (const [how, show] of [['hover', () => row.hover()], ['focus', () => row.focus()]] as const) {
        await show();
        await expect(dismiss).toBeVisible();
        expect(await openLeft(), `Open on ${how} at ${width}px`).toBe(atRest);
        if (labelled) await expect(label).toBeVisible();
        else await expect(label).toBeHidden();
        await toRest();
      }
    }
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

// A triage run's states: a card, a card dismissed with its toast, the carry line between sections, an outside card,
// the list's Resume line once left, and All clear.
for (const { theme, suffix } of THEMES) {
  const shot = `triage-gallery${suffix}`;
  test(`A triage run, card by card, to All clear: the triage gallery, ${theme}`, async () => {
    needsBaselines(shot);
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, {}, '#gallery-triage');
    try {
      const gallery = window.getByTestId('triage-gallery');
      await expect(gallery).toBeVisible();
      await pinFonts(window);
      await ignorePointer(window);
      await settle(window);
      await expect.soft(gallery).toHaveScreenshot(`${shot}.png`, SHOT);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}

// A crew prefab's flow editor, in both designs: a builder and two reviewers with the loop back, and a lead's crew.
for (const { theme, suffix } of THEMES) {
  for (const design of ['classic', 'simplified'] as const) {
    const shot = `prefab-editor${design === 'simplified' ? '-simplified' : ''}${suffix}`;
    test(`a crew prefab's flow editor: the prefab gallery, ${design}, ${theme}`, async () => {
      needsBaselines(shot);
      const dataDir = tempDataDir();
      const { app, window } = await launchGallery(dataDir, theme, undefined, design === 'simplified' ? { design } : {}, gallerySection('prefab-gallery'));
      try {
        const gallery = window.getByTestId('prefab-gallery');
        await gallery.scrollIntoViewIfNeeded();
        await expect(gallery).toBeVisible();
        await pinFonts(window);
        await ignorePointer(window);
        await settle(window);
        await expect.soft(gallery).toHaveScreenshot(`${shot}.png`, SHOT);
      } finally {
        await app.close();
        await removeDataDir(dataDir);
      }
    });
  }
}

// A prefab's own board drawn as a graph, in both designs: Design, build, review, as it opens and with a loop gate
// picked, and the built-ins that loop or lead.
for (const { theme, suffix } of THEMES) {
  for (const design of ['classic', 'simplified'] as const) {
    const shot = `prefab-board${design === 'simplified' ? '-simplified' : ''}${suffix}`;
    test(`a prefab's own board as a graph: the prefab board gallery, ${design}, ${theme}`, async () => {
      needsBaselines(shot);
      const dataDir = tempDataDir();
      const { app, window } = await launchGallery(dataDir, theme, undefined, design === 'simplified' ? { design } : {}, gallerySection('prefab-board-gallery'));
      try {
        const gallery = window.getByTestId('prefab-board-gallery');
        await gallery.scrollIntoViewIfNeeded();
        await expect(gallery).toBeVisible();
        await expect(gallery.getByTestId('prefab-gate').first()).toBeVisible();
        await pinFonts(window);
        await ignorePointer(window);
        await settle(window);
        await expect.soft(gallery).toHaveScreenshot(`${shot}.png`, SHOT);
      } finally {
        await app.close();
        await removeDataDir(dataDir);
      }
    });
  }
}

// What says a flow made it, in both designs: the chip on a zone flows land in (one, several, none, a long name, too
// narrow for its words), a queue's jobs added by a flow (its card, folded and full screen), and the tile of an agent a flow
// started, in the design's own look and both glance ones.
const FLOW_LINK_SHOTS = ['zones', 'queue', 'queue-full', 'tiles'] as const;
for (const { theme, suffix } of THEMES) {
  for (const design of ['classic', 'simplified'] as const) {
    const named = (shot: string) => `flow-links-${shot}${design === 'simplified' ? '-simplified' : ''}${suffix}`;
    test(`the links to a flow board on zones, a queue and tiles: the flow links gallery, ${design}, ${theme}`, async () => {
      needsBaselines(...FLOW_LINK_SHOTS.map(named));
      const dataDir = tempDataDir();
      const { app, window } = await launchGallery(dataDir, theme, undefined, { design }, gallerySection('flow-links-gallery'));
      try {
        const gallery = window.getByTestId('flow-links-gallery');
        await expect(gallery).toBeVisible();
        await expect(gallery.getByTestId('zone-flow-chip')).toHaveCount(4);
        await expect(gallery.getByTestId('tile-flow')).toHaveCount(6);
        await pinFonts(window);
        await ignorePointer(window);
        await settle(window);
        for (const shot of FLOW_LINK_SHOTS) await expect.soft(window.getByTestId(`flow-links-${shot}`)).toHaveScreenshot(`${named(shot)}.png`, SHOT);
      } finally {
        await app.close();
        await removeDataDir(dataDir);
      }
    });
  }
}

// A flow board's flows as lanes, in both designs: a source, a rule, a router, a function, a limit and an agent's assessment, ends
// that are found live (a queue's depth, a zone's agents, an agent, a deleted zone, a gone agent), a paused lane, and a
// flow board with no flows yet.
for (const { theme, suffix } of THEMES) {
  for (const design of ['classic', 'simplified'] as const) {
    const shot = `flow-board${design === 'simplified' ? '-simplified' : ''}${suffix}`;
    test(`a flow board's flows as lanes: the flow board gallery, ${design}, ${theme}`, async () => {
      needsBaselines(shot);
      const dataDir = tempDataDir();
      const { app, window } = await launchGallery(dataDir, theme, undefined, design === 'simplified' ? { design } : {}, gallerySection('flow-board-gallery'));
      try {
        const gallery = window.getByTestId('flow-board-gallery');
        await gallery.scrollIntoViewIfNeeded();
        await expect(gallery).toBeVisible();
        await expect(gallery.getByTestId('flow-board-lane')).toHaveCount(4);
        await pinFonts(window);
        await ignorePointer(window);
        await settle(window);
        await expect.soft(gallery).toHaveScreenshot(`${shot}.png`, SHOT);
      } finally {
        await app.close();
        await removeDataDir(dataDir);
      }
    });
  }
}

// A flow board at work: an item partway along a line and one resting where it is worked on, each line's count, the items
// held for your approval, two stuck steps with the way out, and one item's trail with its way lit. The gallery holds the moving chip still.
const LIVE_SHOTS = [
  { kind: 'moving-held', shown: 'Single sign-on' },
  { kind: 'stuck', shown: 'Raise the cap to 3' },
  { kind: 'trail', shown: 'Replay on a draft' },
];
for (const { theme, suffix } of THEMES) {
  test(`a flow board at work, with items moving, held and stuck: the live flow board gallery, ${theme}`, async () => {
    needsBaselines(...LIVE_SHOTS.map(({ kind }) => `flow-board-live-${kind}${suffix}`));
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, {}, gallerySection('flow-board-live-gallery'));
    try {
      const states = window.getByTestId('flow-board-live-gallery').getByTestId('flow-board-live-state');
      await expect(states).toHaveCount(LIVE_SHOTS.length);
      await expect(states.first().locator('.flow-board-item-chip')).toHaveCount(2);
      await pinFonts(window);
      await ignorePointer(window);
      for (const [index, { kind, shown }] of LIVE_SHOTS.entries()) {
        const state = states.nth(index);
        await state.scrollIntoViewIfNeeded();
        await expect(state).toContainText(shown);
        await settle(window);
        await expect.soft(state).toHaveScreenshot(`flow-board-live-${kind}${suffix}.png`, SHOT);
      }
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}

// A flow board being edited, in both designs: its toolbar, a change that wasn't saved shown on the step it is about, and a
// draft an agent made, with what it assumed and Keep and Discard.
for (const { theme, suffix } of THEMES) {
  for (const design of ['classic', 'simplified'] as const) {
    const shot = `flow-board-edit${design === 'simplified' ? '-simplified' : ''}${suffix}`;
    test(`a flow board being edited, with a draft to keep: the flow board edit gallery, ${design}, ${theme}`, async () => {
      needsBaselines(shot);
      const dataDir = tempDataDir();
      const { app, window } = await launchGallery(dataDir, theme, undefined, design === 'simplified' ? { design } : {}, gallerySection('flow-board-edit-gallery'));
      try {
        const gallery = window.getByTestId('flow-board-edit-gallery');
        await gallery.scrollIntoViewIfNeeded();
        await expect(gallery.getByTestId('flow-board-lane')).toHaveCount(2);
        await expect(gallery.getByTestId('flow-board-draft')).toBeVisible();
        await expect(gallery.getByRole('alert')).toHaveCount(1);
        await pinFonts(window);
        await ignorePointer(window);
        await settle(window);
        await expect.soft(gallery).toHaveScreenshot(`${shot}.png`, SHOT);
      } finally {
        await app.close();
        await removeDataDir(dataDir);
      }
    });
  }
}

// A flow step opened in place, one shot for each kind: a limit with who runs and who waits, a router's rows, a rule's
// tests with its replay, and a quick agent's question with its last answers, each with where its lines go; then the rule
// again, its replay cut short.
const SHEET_SHOTS = [
  { kind: 'limit', shown: 'Payments webhook timing out' },
  { kind: 'router', shown: 'first match wins, top to bottom' },
  { kind: 'rule', shown: 'Against the last 50 items' },
  { kind: 'agent-rule', shown: 'Dark mode for the dashboard' },
  { kind: 'rule-cut-short', shown: 'Some items were not replayed whole' },
];
for (const { theme, suffix } of THEMES) {
  test(`a flow step opened in place, for each kind of step: the flow board sheets gallery, ${theme}`, async () => {
    needsBaselines(...SHEET_SHOTS.map(({ kind }) => `flow-board-open-${kind}${suffix}`));
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, {}, gallerySection('flow-board-sheets-gallery'));
    try {
      const states = window.getByTestId('flow-board-sheets-gallery').getByTestId('flow-board-sheet-state');
      await expect(states).toHaveCount(SHEET_SHOTS.length);
      await pinFonts(window);
      await ignorePointer(window);
      for (const [index, { kind, shown }] of SHEET_SHOTS.entries()) {
        const state = states.nth(index);
        await state.scrollIntoViewIfNeeded();
        await expect(state.getByTestId('flow-sheet')).toContainText(shown);
        await settle(window);
        await expect.soft(state).toHaveScreenshot(`flow-board-open-${kind}${suffix}.png`, SHOT);
      }
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}

for (const { theme, suffix } of THEMES) {
  const shot = `flow-board-blank${suffix}`;
  test(`a flow board with nothing on it, and the guide on a flow just made: the blank flow board gallery, ${theme}`, async () => {
    needsBaselines(shot);
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, {}, gallerySection('flow-board-blank-gallery'));
    try {
      const gallery = window.getByTestId('flow-board-blank-gallery');
      await gallery.scrollIntoViewIfNeeded();
      await expect(gallery.getByText('Linear isn’t connected')).toBeVisible();
      await pinFonts(window);
      await ignorePointer(window);
      await settle(window);
      await expect.soft(gallery).toHaveScreenshot(`${shot}.png`, SHOT);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}

// The crew library and a crew's prompt box, in both designs.
for (const { theme, suffix } of THEMES) {
  for (const design of ['classic', 'simplified'] as const) {
    const shot = `crew-library${design === 'simplified' ? '-simplified' : ''}${suffix}`;
    test(`the crew library's cards and a crew's prompt box: the crew gallery, ${design}, ${theme}`, async () => {
      needsBaselines(shot);
      const dataDir = tempDataDir();
      const { app, window } = await launchGallery(dataDir, theme, undefined, design === 'simplified' ? { design } : {}, gallerySection('crew-gallery'));
      try {
        const gallery = window.getByTestId('crew-gallery');
        await gallery.scrollIntoViewIfNeeded();
        await expect(gallery).toBeVisible();
        await pinFonts(window);
        await ignorePointer(window);
        await settle(window);
        await expect.soft(gallery).toHaveScreenshot(`${shot}.png`, SHOT);
      } finally {
        await app.close();
        await removeDataDir(dataDir);
      }
    });
  }
}

// A crew card in each of its looks, on its own page, in both designs.
for (const { theme, suffix } of THEMES) {
  for (const design of ['classic', 'simplified'] as const) {
    const shot = `crew-card${design === 'simplified' ? '-simplified' : ''}${suffix}`;
    test(`a crew card at work, needing you and at each of its stops: its gallery page, ${design}, ${theme}`, async () => {
      needsBaselines(shot);
      const dataDir = tempDataDir();
      const { app, window } = await launchGallery(dataDir, theme, undefined, design === 'simplified' ? { design } : {}, '#gallery-crew-card');
      try {
        const gallery = window.getByTestId('crew-card-gallery');
        await expect(gallery).toBeVisible();
        await expect(gallery.getByTestId('crew-card')).toHaveCount(13);
        await pinFonts(window);
        await ignorePointer(window);
        await settle(window);
        await expect.soft(gallery).toHaveScreenshot(`${shot}.png`, SHOT);
      } finally {
        await app.close();
        await removeDataDir(dataDir);
      }
    });
  }
}

// A crowded orchestrator's chips stay inside its tile, at the board's size and at its narrowest, in both designs: what doesn't
// fit folds into "+N" in Classic, and gives way in Simplified's foot.
for (const { theme, suffix } of THEMES) {
  for (const design of ['classic', 'simplified'] as const) {
    test(`an orchestrator with a plan, docs, messages, flags and pull requests keeps every chip inside its tile, ${design}, ${theme}`, async () => {
      const shot = `${design === 'simplified' ? 'simplified-' : ''}orchestrator-tile-crowded${suffix}`;
      needsBaselines(...(design === 'classic' ? [shot, `${shot}-list`] : [shot]));
      const dataDir = tempDataDir();
      const { app, window } = await launchGallery(dataDir, theme, undefined, design === 'simplified' ? { design } : {}, gallerySection('crowded-orchestrator-gallery'));
      try {
        const gallery = window.getByTestId('crowded-orchestrator-gallery');
        await expect(gallery).toBeVisible();
        // Last on a long page: scrolled to and painted before the shot, so its time goes on the shot, not the scroll.
        await gallery.scrollIntoViewIfNeeded();
        await settledBox(gallery);
        await pinFonts(window);
        const restorePointer = await ignorePointer(window);
        await settle(window);
        await expect.soft(gallery).toHaveScreenshot(`${shot}.png`, SHOT);
        await restorePointer();
        const tiles = await gallery.getByTestId('agent-tile').all();
        expect(tiles).toHaveLength(2);
        for (const tile of tiles) {
          const box = (await tile.boundingBox())!;
          const foot = design === 'simplified' ? '.calm-tile-foot' : '.hybrid-tile-footer';
          const children = await tile.locator(`${foot} > :not([data-folded])`).all();
          expect(children.length).toBeGreaterThan(0);
          for (const child of children) {
            const at = (await child.boundingBox())!;
            expect(at.x + at.width, 'a footer child ends inside the tile').toBeLessThanOrEqual(box.x + box.width + 1);
            expect(at.y + at.height, 'a footer child sits inside the tile').toBeLessThanOrEqual(box.y + box.height + 1);
          }
          await expect(tile.getByTestId('crew-flags'), 'its crew flags never fold').toBeVisible();
          if (design === 'classic') {
            // The "+N" counts what folded: the chips and badges hidden, and the pull requests past the second.
            const overflowPullRequests = 1; // The fixture's third pull request, past the two a tile shows.
            const hidden = await tile.locator(`${foot} > [data-folded]:not([data-folded-chip])`).count();
            const plus = tile.getByTestId('tile-folded');
            await expect(plus).toHaveText(`+${hidden + overflowPullRequests}`);
            // Clicking it lists them, a row each, the overflowed pull request's among them.
            await plus.click();
            const popover = window.locator('.tile-folded-popover');
            const rows = popover.getByTestId('tile-folded-row');
            await expect(rows).toHaveCount(hidden + overflowPullRequests);
            await expect(rows.filter({ hasText: '#216' })).toBeVisible();
            if (tile === tiles[0]) {
              await popover.scrollIntoViewIfNeeded();
              await settledBox(popover);
              await settle(window);
              await expect.soft(popover).toHaveScreenshot(`${shot}-list.png`, SHOT);
            }
            await window.keyboard.press('Escape');
            await expect(popover).toBeHidden();
          }
        }
      } finally {
        await app.close();
        await removeDataDir(dataDir);
      }
    });
  }
}

// A shape's colours are the theme's: each slot's fill and outline, and a fixed colour, in a dark pack and another.
for (const theme of ['catppuccin-mocha', 'gruvbox-dark']) {
  test(`shapes in every theme colour and a fixed one: the shape colours gallery, ${theme}`, async () => {
    needsBaselines(`gallery-shape-colours-${theme}`);
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, 'dark', {}, gallerySection('gallery-shape-colours'));
    try {
      const gallery = window.getByTestId('gallery-shape-colours');
      await expect(gallery).toBeVisible();
      await pinFonts(window);
      await ignorePointer(window);
      await settle(window);
      await expect.soft(gallery).toHaveScreenshot(`gallery-shape-colours-${theme}.png`, SHOT);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}

/** The component gallery's sections (ui/ComponentGallery.tsx), each shot on its own so a change names its primitive. */
const GALLERY_SECTIONS = ['buttons', 'fields', 'overlays', 'labels', 'dialog', 'empty', 'window', 'chrome', 'shapes', 'readouts'];

for (const { theme, suffix } of THEMES) {
  test(`every primitive in every state: the component gallery, ${theme}`, async () => {
    needsBaselines(...GALLERY_SECTIONS.map((section) => `gallery-${section}${suffix}`));
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme);
    try {
      await expect(window.getByTestId('component-gallery')).toBeVisible();
      // Not pinned: the app bundles its fonts, so these shots guard them too, and they render the same on any machine.
      const fontsLoaded = await window.evaluate(async () => {
        await document.fonts.ready;
        return ['13px "Manrope Variable"', '11.5px "JetBrains Mono Variable"'].every((font) => document.fonts.check(font));
      });
      expect(fontsLoaded, 'the bundled fonts loaded').toBe(true);
      await ignorePointer(window);
      await settle(window);
      for (const section of GALLERY_SECTIONS) {
        await showSection(window, `gallery-${section}`);
        await expect.soft(window.getByTestId(`gallery-${section}`)).toHaveScreenshot(`gallery-${section}${suffix}.png`, SHOT);
      }
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}

// A section that grows moves no other section's shot: each is shot with its section shown alone, so nothing sits above
// it. No baseline: the shots are compared with themselves, before and after the Buttons section grows a row.
test('a taller gallery section leaves the other sections\' shots as they were', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launchGallery(dataDir, 'light');
  try {
    await expect(window.getByTestId('component-gallery')).toBeVisible();
    await window.evaluate(() => document.fonts.ready);
    await ignorePointer(window);
    await settle(window);
    const others = ['gallery-fields', 'gallery-readouts', 'tile-gallery', 'character-gallery'];
    const shoot = async () => {
      const shots: Buffer[] = [];
      for (const name of others) {
        await showSection(window, name);
        shots.push(await window.getByTestId(name).screenshot({ animations: 'disabled', caret: 'hide' }));
      }
      return shots;
    };
    const before = await shoot();

    await showSection(window, 'gallery-buttons');
    const buttons = window.getByTestId('gallery-buttons');
    const height = async () => (await buttons.boundingBox())!.height;
    const short = await height();
    await buttons.evaluate((section) => {
      const row = document.createElement('div');
      row.style.height = '37.3px';
      section.append(row);
    });
    await expect.poll(height, 'the Buttons section grew').toBeGreaterThan(short + 37);

    const after = await shoot();
    for (const [index, shot] of after.entries()) expect.soft(shot.equals(before[index]!), `${others[index]} drew the same`).toBe(true);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

// The whole gallery, for people: with no section in its hash, every section shows.
test('the gallery shows every section with none picked, and one alone with one picked', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launchGallery(dataDir, 'light');
  try {
    for (const id of ['component-gallery', 'gallery-buttons', 'gallery-fields', 'tile-gallery']) await expect(window.getByTestId(id)).toBeVisible();
    await showSection(window, 'gallery-fields');
    await expect(window.getByTestId('component-gallery')).toBeVisible();
    for (const id of ['gallery-buttons', 'tile-gallery']) await expect(window.getByTestId(id)).toBeHidden();
    const shown = await window.evaluate(() =>
      [...document.querySelectorAll('.component-gallery > *')].filter((section) => getComputedStyle(section).display !== 'none').map((section) => section.getAttribute('data-testid')),
    );
    expect(shown, 'the Fields section is the only one of the component gallery shown').toEqual(['gallery-fields']);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

// The Simplified design's first baselines, `simplified-` before each name: the same primitives restyled by its tokens.
// Its type is the system's (SF Pro and SF Mono on macOS), so these shots are as machine-bound as the system's fonts.
for (const { theme, suffix } of THEMES) {
  test(`every primitive in every state in the Simplified design: the component gallery, ${theme}`, async () => {
    needsBaselines(...GALLERY_SECTIONS.map((section) => `simplified-gallery-${section}${suffix}`));
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, { design: 'simplified' });
    try {
      await expect(window.locator('html')).toHaveAttribute('data-design', 'simplified');
      await expect(window.getByTestId('component-gallery')).toBeVisible();
      // Its tokens took: the system's type, not the bundled Manrope. A machine without SF Pro still mismatches the shots.
      expect(await window.evaluate(() => getComputedStyle(document.body).fontFamily)).toContain('-apple-system');
      await window.evaluate(() => document.fonts.ready);
      await ignorePointer(window);
      await settle(window);
      for (const section of GALLERY_SECTIONS) {
        await showSection(window, `gallery-${section}`);
        await expect.soft(window.getByTestId(`gallery-${section}`)).toHaveScreenshot(`simplified-gallery-${section}${suffix}.png`, SHOT);
      }
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}

// The characters in the Simplified design, with the Captain at each of the sizes it is drawn at.
for (const { theme, suffix } of THEMES) {
  test(`every character pose and the Captain in the Simplified design: the character gallery, ${theme}`, async () => {
    needsBaselines(`simplified-character-gallery${suffix}`);
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, { design: 'simplified' }, gallerySection('character-gallery'));
    try {
      await expect(window.locator('html')).toHaveAttribute('data-design', 'simplified');
      const gallery = window.getByTestId('character-gallery');
      await expect(gallery.getByTestId('captain')).toHaveCount(4);
      await window.evaluate(() => document.fonts.ready);
      await ignorePointer(window);
      await settle(window);
      await expect.soft(gallery).toHaveScreenshot(`simplified-character-gallery${suffix}.png`, SHOT);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}

// The six statuses in the Simplified design, each as icons and words and as characters.
for (const { theme, suffix } of THEMES) {
  test(`every status, as icons and words and as characters, in the Simplified design: the status marks, ${theme}`, async () => {
    needsBaselines(`simplified-status-marks${suffix}`);
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, { design: 'simplified' }, gallerySection('status-marks'));
    try {
      await expect(window.locator('html')).toHaveAttribute('data-design', 'simplified');
      const marks = window.getByTestId('status-marks');
      await expect(marks.getByTestId('status-mark')).toHaveCount(12);
      await window.evaluate(() => document.fonts.ready);
      await ignorePointer(window);
      await settle(window);
      await expect.soft(marks).toHaveScreenshot(`simplified-status-marks${suffix}.png`, SHOT);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}

/** A queue's looks (board/items/QueueGallery.tsx): open for agents, for the user and empty, folded to its icon, and its peek. */
const QUEUE_SHOTS = ['card', 'inbox', 'empty', 'icons', 'peek', 'full-agents', 'full-taken', 'full-user'];
/**
 * A queue handed on, on its own page: the user's with a Needs-you row, one no one takes from, a ticket on its taker's
 * tile, the focus view, Hand on and the drain sheet.
 */
const HAND_ON_SHOTS = ['look', 'idle', 'ticket', 'going', 'going-needs', 'going-narrow', 'hand', 'drain'];

for (const design of ['classic', 'simplified'] as const) {
  for (const { theme, suffix } of THEMES) {
    const named = (shot: string) => `queue-${shot}${design === 'simplified' ? '-simplified' : ''}${suffix}`;
    test(`a queue open as a card for agents, for you and empty, folded to its ticket icon, and its peek: the queue gallery, ${design}, ${theme}`, async () => {
      needsBaselines(...QUEUE_SHOTS.map(named));
      const dataDir = tempDataDir();
      const { app, window } = await launchGallery(dataDir, theme, undefined, { design }, gallerySection('queue-gallery'));
      try {
        const gallery = window.getByTestId('queue-gallery');
        await expect(gallery).toBeVisible();
        await expect(gallery.getByTestId('queue-icon')).toHaveCount(4);
        await pinFonts(window);
        await ignorePointer(window);
        await settle(window);
        for (const shot of QUEUE_SHOTS) await expect.soft(window.getByTestId(`queue-gallery-${shot}`)).toHaveScreenshot(`${named(shot)}.png`, SHOT);
      } finally {
        await app.close();
        await removeDataDir(dataDir);
      }
    });
  }
}

for (const design of ['classic', 'simplified'] as const) {
  for (const { theme, suffix } of THEMES) {
    const named = (shot: string) => `queue-${shot}${design === 'simplified' ? '-simplified' : ''}${suffix}`;
    test(`a queue handed on: Needs-you rows, no one taking, a ticket, going through in the tile, Hand on and the drain sheet: its gallery page, ${design}, ${theme}`, async () => {
      needsBaselines(...HAND_ON_SHOTS.map(named));
      const dataDir = tempDataDir();
      const { app, window } = await launchGallery(dataDir, theme, undefined, { design }, '#gallery-queue-hand-on');
      try {
        await expect(window.getByTestId('queue-hand-on-gallery')).toBeVisible();
        await pinFonts(window);
        await ignorePointer(window);
        await settle(window);
        for (const shot of HAND_ON_SHOTS) await expect.soft(window.getByTestId(`queue-gallery-${shot}`)).toHaveScreenshot(`${named(shot)}.png`, SHOT);
      } finally {
        await app.close();
        await removeDataDir(dataDir);
      }
    });
  }
}

for (const { theme, suffix } of THEMES) {
  test(`the Overview at eight in the morning: three projects and a loose agent, every work category among them: its gallery page, ${theme}`, async () => {
    needsBaselines(`overview${suffix}`);
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, {}, '#gallery-overview');
    try {
      const gallery = window.getByTestId('overview-gallery');
      await expect(gallery.getByTestId('overview-column')).toHaveCount(4);
      await pinFonts(window);
      await ignorePointer(window);
      await settle(window);
      await expect(gallery).toHaveScreenshot(`overview${suffix}.png`, SHOT);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}

// Asking React Flow to measure a step again restyles the whole page. Every step asking as it was first drawn held the
// full gallery's window still for seconds, long enough for a busy machine to find it blank.
test('no closed step of a flow board asks to be measured again as the board is first drawn', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launchGallery(dataDir, 'light', 'light', {}, gallerySection('flow-board-sheets-gallery'));
  try {
    await window.addInitScript(() => {
      const asked = { closed: [] as string[], opened: [] as string[] };
      Object.assign(globalThis, { askedAgain: asked });
      // How useUpdateNodeInternals finds the node it was given, and nothing else in the app looks a node up so.
      const find = Element.prototype.querySelector;
      Element.prototype.querySelector = function (this: Element, selector: string) {
        const found = find.call(this, selector);
        if (selector.startsWith('.react-flow__node[data-id=') && this.closest('.flow-board') !== null) {
          const opened = found !== null && find.call(found, '.flow-board-step[data-open]') !== null;
          asked[opened ? 'opened' : 'closed'].push(selector);
        }
        return found;
      } as typeof find;
    });
    await window.reload();
    await expect(window.getByTestId('flow-board-sheets-gallery').locator('.flow-board-step').first()).toBeVisible();
    await settle(window);
    const asked = () => window.evaluate(() => (globalThis as unknown as { askedAgain: { closed: string[]; opened: string[] } }).askedAgain);
    // A step shown opened grows to what it holds, so its ends do move after it is drawn: seeing it ask shows asks are seen.
    await expect.poll(async () => (await asked()).opened.length, { message: 'opened steps ask to be measured again' }).toBeGreaterThan(0);
    expect((await asked()).closed).toEqual([]);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});
