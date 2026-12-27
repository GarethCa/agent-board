---
status: superseded
---
# The Simplified design is a flag over the same components

**Superseded.** The Simplified design was removed in December 2026, with its setting, its Show technical details switch and its styles. The app has one design, the one this record called Classic. A `design.json` or `technical.json` an older version left in the app's data folder is ignored.

The Simplified design was a calmer, native-looking design built beside today's as a preview, off by default. It was a flag over the same components rather than a second set of them: token values of its own, and for the components that had to show something else, a second rendering. It changed layout and chrome, never colours. While it lasted, every component that rendered differently carried a branch, and every screen a second set of screenshots.

## What was kept, and where it lives

Paths are in `apps/desktop/src/renderer/src/` unless they start with `shared/`, which is `apps/desktop/src/shared/`.

- **The simple tile.** `board/calm-tile.ts` works out a tile's status, line and one action, and `board/SimpleTileFrame.tsx` draws the frame they sit in. The Porthole tile (the default), the Shelf tile and a zone's status shelves (`board/ShelvesView.tsx`) use them.
- **The status glyph** beside an agent's status word: `StatusGlyph` in `board/StatusMark.tsx`.
- **An agent's shelves** (`session/AgentShelves.tsx`): its sidebar, open or on the rail, under every agent window, pop-up and expanded tile.
- **The Draw menu**, which the creation toolbar's drawing tools fold into where the top row is too narrow for them.
- **A folded zone's counts** of who needs you and who is working or paused: `board/project-summary.ts`.
- **A permission prompt said as a sentence** in Needs you, the Captain's panel and the chat: `shared/permission-sentence.ts`.
- **Accept changes** and its 10 seconds to undo: `inbox/accept-later.ts`.
