import { Choice, Choices, Fieldset, Hint, Segmented, Switch, Tag } from '../ui';
import { keyText } from '../keys/registry';
import { PARTS_TO_TURN_ON, tileShowsWith } from '../board/tile-shows';
import { setViewSetting, useTileShows, useViewSettings } from '../board/view-settings';
import { READING_WIDTHS } from '../doc/reading-width';

/** Settings › Board › Opening tiles: what a double-click on an agent's or shell's tile opens. */
export function ClickOpensSetting() {
  const { clickOpens } = useViewSettings();
  return (
    <Fieldset legend="Double-clicking a tile opens">
      <Hint>For agent and shell tiles. The tile&apos;s ⋯ menu offers the other way, and a Simplified window&apos;s ⋯ menu has Maximise and Restore. A shell tile opens its session window under Pop-up.</Hint>
      <Choices aria-label="Double-clicking a tile opens">
        <Choice
          name="click-opens"
          label={
            <>
              Pop-up <Tag tone="accent">default</Tag>
            </>
          }
          detail="Its session over the dimmed board, which stays where it was. Esc, – or a click on the board goes back to the tile."
          checked={clickOpens === 'popup'}
          onChange={() => setViewSetting('clickOpens', 'popup')}
        />
        <Choice
          name="click-opens"
          label="Session window"
          detail="Over the board, at the size you left it, with Minimise, Pop out and Close."
          checked={clickOpens === 'window'}
          onChange={() => setViewSetting('clickOpens', 'window')}
        />
        <Choice
          name="click-opens"
          label="Maximised session window"
          detail="The same window, filling the board each time it opens. Restore still shrinks it."
          checked={clickOpens === 'maximised'}
          onChange={() => setViewSetting('clickOpens', 'maximised')}
        />
        <Choice
          name="click-opens"
          label="Expand in place"
          detail="Grows the tile on the board. The tiles around it stay in view."
          checked={clickOpens === 'expand'}
          onChange={() => setViewSetting('clickOpens', 'expand')}
        />
      </Choices>
    </Fieldset>
  );
}

/** Settings › Board › Connections: which connections the board draws, the saved default the board's View button also sets. */
export function ConnectionsSetting() {
  const { connections } = useViewSettings();
  return (
    <Fieldset legend="Show connections">
      <Segmented
        aria-label="Show connections"
        options={[
          { id: 'all', label: 'All' },
          { id: 'handoffs', label: 'Hand-offs only' },
          { id: 'none', label: 'None' },
        ]}
        value={connections}
        onChange={(value) => setViewSetting('connections', value)}
      />
      <Hint>
        Hiding only changes the view: hand-offs still go. Any object shows how many it has hidden. Its own show while it is hovered, and a moment after, to reach
        one, but not while you type in it; a selected one stays. {keyText('move.connections')} cycles them.
      </Hint>
    </Fieldset>
  );
}

/** Settings › Board › Connections: whether the board draws its tethers, the saved default the View menu's Show Tethers also sets. */
export function TethersSetting() {
  const { tethers } = useViewSettings();
  return (
    <Fieldset legend="Show tethers">
      <Switch label="Show tethers" checked={tethers} onChange={(event) => setViewSetting('tethers', event.currentTarget.checked)} />
      <Hint>
        The faint lines from the Captain to the orchestrators it watches, from a schedule to the agents it starts, and from an agent&apos;s notes, documents, plans and to-do lists
        to it. Off, they aren&apos;t drawn, but the links stay: a schedule still starts its agent. An orchestrator&apos;s crew shows in its frame while the orchestrator is hovered or selected.
      </Hint>
    </Fieldset>
  );
}

/** Settings › Board › Agent notes: whether a note an agent writes is a typed card or a cut of its terminal. */
export function AgentNoteLookSetting() {
  const { agentNoteLook } = useViewSettings();
  return (
    <>
      <Segmented
        aria-label="Agent notes"
        options={[
          { id: 'document', label: 'Document' },
          { id: 'terminal', label: 'Terminal' },
        ]}
        value={agentNoteLook}
        onChange={(value) => setViewSetting('agentNoteLook', value)}
      />
      <Hint>How a note an agent writes looks: a typed card, or a cut of its terminal.</Hint>
    </>
  );
}

/** Settings › Board › Agent tiles: which parts an agent's Classic tile shows at rest, where the quiet tile hides them. */
export function TileShowsSetting() {
  const tileShows = useTileShows();
  return (
    <Fieldset legend="Tile shows">
      <Hint>An agent&apos;s tile says what it is doing and since when. Turn a part on to keep it on the tile. Off, a part waits for hover or the tile&apos;s hover card, or takes its quieter form.</Hint>
      {PARTS_TO_TURN_ON.map(({ part, label }) => (
        <Switch key={part} label={label} checked={tileShows[part]} onChange={(event) => setViewSetting('tileShows', tileShowsWith(tileShows, part, event.target.checked))} />
      ))}
    </Fieldset>
  );
}

/** Settings › Board › Agent tiles: how a huddle opens. A tile switched by hand keeps its own view. */
export function HuddlesOpenAsSetting() {
  const { huddlesOpenAs } = useViewSettings();
  return (
    <Fieldset legend="Huddles open as">
      <Segmented
        aria-label="Huddles open as"
        options={[
          { id: 'terminal', label: 'Terminal' },
          { id: 'card', label: 'Card' },
          { id: 'board', label: 'Board' },
        ]}
        value={huddlesOpenAs}
        onChange={(value) => setViewSetting('huddlesOpenAs', value)}
      />
      <Hint>
        Card is the default: a huddle rests as its card, as an agent&apos;s tile does. Board rests as the card, and a double-click takes you into the huddle&apos;s own board. A tile you switch by hand keeps
        its own view: changing the default changes no tile you&apos;ve switched.
      </Hint>
    </Fieldset>
  );
}

/** Settings › Board › Agent tiles: whether the chat's Expand all always shows, or only while the pointer is over the chat or its header. */
export function ChatRunsShowSetting() {
  const { chatRunsShow } = useViewSettings();
  return (
    <Fieldset legend="Expand all shows">
      <Segmented
        aria-label="Expand all shows"
        options={[
          { id: 'always', label: 'Always' },
          { id: 'hover', label: 'On hover' },
        ]}
        value={chatRunsShow}
        onChange={(value) => setViewSetting('chatRunsShow', value)}
      />
      <Hint>In an agent&apos;s window and its expanded tile, while the chat shows. On hover, it waits until the pointer is over the chat or its header.</Hint>
    </Fieldset>
  );
}

/** Settings › Board › Agent tiles: how wide a Markdown document's text reads, the same setting as the control in the document's header. */
export function ReadingWidthSetting() {
  const { readingWidth } = useViewSettings();
  return (
    <Fieldset legend="Document text width">
      <Segmented aria-label="Document text width" options={READING_WIDTHS} value={readingWidth} onChange={(value) => setViewSetting('readingWidth', value)} />
      <Hint>A Markdown document&apos;s text in a reading column, or the pane&apos;s full width. The control in a document&apos;s header changes this too.</Hint>
    </Fieldset>
  );
}
