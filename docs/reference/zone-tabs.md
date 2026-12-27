# Zones and their tabs

How a zone drags, folds its tab's buttons and layers over its tiles on the board. The board library decision is in [ADR-0003](../adr/0003-board-library.md).

- **A zone drags from anywhere on it but its buttons: its tab and its bare body.** Zone nodes have no `dragHandle`.
  React Flow draws a zone's tiles and items as nodes of their own beside it, not inside its element, so a press on one
  still moves only that, and the tab's chips and the resize handles are `nodrag`. A press that moves less than
  `DRAG_THRESHOLD` (4px) is a click, which selects the zone.
- **A marquee inside a zone starts with Shift held,** since a plain drag there moves the zone. It is React Flow's
  selection key: held, a press anywhere, on a node too, starts a marquee, which adds to the selection as on bare board.
- **A zone's tab fits inside it at any size.** The tab sits in a strip as wide as it may be (`.zone-tab-strip`, which
  lets presses through to the zone). `ZoneNode` lists the chips on the tab in one table, `zoneTabEntries`
  (`menu-model.tsx`) what ⋯ offers for each, and `useZoneTabFold` measures the tab when the strip resizes or the chips or their text change (never on a
  mere drag). The least needed chips fold into ⋯ first (Tidy, Add issue, the tracker, Bind…, the default repo, New
  shell, New agent, then a clone's Cancel), each still reachable there. Its name, and a clone's progress, are cut short with an ellipsis only once
  every chip has folded. A folded chip keeps the width it was last drawn at, so one whose text changes while folded may
  unfold a step early and fold again at once. Zoom is a transform, so the fold doesn't depend on it.
- **At rest a zone's tab shows only New agent and ⋯** (and a clone's Cancel). The rest are its tools: they show under
  the pointer, on keyboard focus, while a menu of the tab is open and while the zone is selected, and always with no
  pointer to hover with. ⋯ always has a row for each, folded or not, and is there while the zone clones too, holding only
  those rows. The tools hang off the tab's end (`.zone-tab-tools`, out of its flow), so ⋯ sits before them and nothing
  moves as they show. At rest they are see-through, not gone, so Tab reaches them, and the fold counts their width either way.
- **A zone's tab draws over the tiles at rest on it**, so a tile at the zone's top left leaves its buttons
  free. React Flow's transform and z-index would each make a zone a stacking context, with its tab under every tile, so a
  zone is placed by `left` and `top` instead (`withZoneTabsOver`). A dragged tile and an expanded one still draw over the
  tab, and so do a selection's label and a suggestion's chip (`--layer-board-label`), whose buttons are pressed there.
  At rest the see-through tools take the pointer only down to the zone's edge, so a tile's header keeps its presses.
  The resize handles of a selected tile or item are drawn over the tab too, but let presses through to it from its first button on
  (`zone-tab-presses.ts`); over the zone's dot and name they still resize it.
