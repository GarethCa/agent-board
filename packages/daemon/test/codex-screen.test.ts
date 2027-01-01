import { describe, expect, it } from 'vitest';
import { codexAsksAnything, codexAsksEdit, codexComposerUp, codexHolds, codexNoEndsTurn, codexSessionKey } from '../src/codex-screen.ts';

// Screens the real Codex TUI (codex-cli 0.162.0-alpha.17.2) drew as it started, no prompt given, as `screenLines`
// reads them: box drawing taken out, runs of spaces joined, its logo left out.
const HEADER = ['>_ OpenAI Codex (v0.162.0-alpha.17.2)'];

/** Its composer drawn while it loads, before a startup screen may take its place: with its shared daemon, or without. */
const LOADING = [...HEADER, 'loading', '', '', '› Ask Codex to do anything', '', '', '← for agents · ? for shortcuts'];
const LOADED = [...HEADER, '~/work/proj', '', '', '› Ask Codex to do anything', '', '', '? for shortcuts'];

/**
 * Its folder-trust screen, in a repo the user has not trusted in Codex. Its second row and footer depend on how it was
 * started: `2. Back to Agent Command Center` and `esc back` with its shared daemon, `2. Quit` and `esc quit` without.
 */
const FOLDER_TRUST = [
  '',
  'Folder access',
  '/work/proj',
  '',
  'Trust this folder? Codex can read, edit, and run files here, subject to your permission',
  'settings. Folder settings can run code automatically, even without a model request. Continue',
  'only if you trust these files. Your trust decision will be saved.',
  '',
  '› 1. Trust and continue',
  '2. Back to Agent Command Center',
  '',
  'enter continue · esc back',
];

/** Its review of hooks not yet trusted, with the pointer moved to the second row. */
const HOOKS_REVIEW = [
  '',
  'Hooks need review',
  '1 hook is new or changed.',
  'Hooks can run outside the sandbox after you trust them.',
  '',
  '1. Review hooks',
  '› 2. Trust all and continue',
  "3. Continue without trusting (hooks won't run)",
  '',
  'enter confirm · esc skip',
];

/** Up: its composer with the model and folder under it. */
const UP = [...HEADER, '~/work/proj', '', '', '› Ask Codex to do anything', '', 'gpt-5.5 high · ~/work/proj', '? for shortcuts'];
const UP_WARNED = [...UP.slice(0, -1), '? for shortcuts ⚠ 1 warning · f2 to view'];

describe('codexComposerUp', () => {
  it('reads its composer with the model and folder under it as up', () => {
    expect(codexComposerUp(UP)).toBe(true);
    expect(codexComposerUp(UP_WARNED)).toBe(true);
    expect(codexComposerUp(['› Explain this codebase', 'fake-model default · /private/tmp/work/proj…'])).toBe(true);
    expect(codexComposerUp(['› Ask Codex to do anything', 'o4-mini · ~'])).toBe(true);
  });

  it('reads its composer drawn as it loads as not up: a startup screen may still take its place', () => {
    expect(codexComposerUp(LOADING)).toBe(false);
    expect(codexComposerUp(LOADED)).toBe(false);
    expect(codexComposerUp([...LOADED.slice(0, -1), '? for shortcuts ⚠ 1 warning · f2 to view'])).toBe(false);
  });

  it('reads its composer with no status line, the shortcuts line straight under it (`status_line = []`), as not up', () => {
    expect(codexComposerUp([...HEADER, '~/work/proj', '› Ask Codex to do anything', '', '← for agents · ? for shortcuts 100% context left'])).toBe(false);
    expect(codexComposerUp(['› Ask Codex to do anything', 'Context 100% left · gpt-5.5 high · ~/work/proj'])).toBe(false);
  });

  it('reads a startup screen, whose pointer row looks like its prompt, as not up', () => {
    expect(codexComposerUp(FOLDER_TRUST)).toBe(false);
    expect(codexComposerUp(HOOKS_REVIEW)).toBe(false);
  });

  it('reads a startup screen drawn under an old composer as not up', () => {
    expect(codexComposerUp([...UP, ...FOLDER_TRUST])).toBe(false);
  });

  it('reads a resumed conversation redrawn above its composer as up only once its own composer and status line are drawn', () => {
    // Codex redraws a resumed conversation first: each past prompt after the glyph its composer has, each reply after a bullet.
    const history = ['› fix the tests', '', '• All tests pass · 3 files changed', '', '› and the docs', '', '• Done · see notes'];
    expect(codexComposerUp([...HEADER, ...history])).toBe(false);
    expect(codexComposerUp([...HEADER, ...history, '', '› Ask Codex to do anything', '', '← for agents · ? for shortcuts'])).toBe(false);
    expect(codexComposerUp([...HEADER, ...history, '', '› Ask Codex to do anything', '', 'gpt-5.5 high · ~/work/proj', '? for shortcuts'])).toBe(true);
  });

  it('reads a past prompt that wraps, or spans lines, as not up: its next line may look like the status line, but more of the conversation follows', () => {
    const wrapped = ['› please refactor the parser and then run', 'tests · then commit', '', '• Done'];
    expect(codexComposerUp([...HEADER, ...wrapped])).toBe(false);
    expect(codexComposerUp([...HEADER, '› Carry on', 'tests · then commit', '', '• Handover written.', 'STATUS: done'])).toBe(false);
    expect(codexComposerUp([...HEADER, ...wrapped, '', '› Ask Codex to do anything', '', 'gpt-5.5 high · ~/work/proj', '? for shortcuts'])).toBe(true);
  });

  it('reads its composer up when a long folder wraps its status line onto the next', () => {
    const status = ['gpt-5-codex default · /private/var/folders/xy/abcdefgh/T/agent-board-test-1234/worktrees/proj', 'worker-2e9853'];
    expect(codexComposerUp([...HEADER, '› Ask Codex to do anything', '', ...status, '← for agents · ? for shortcuts'])).toBe(true);
  });

  it('reads nothing, or a screen with no composer, as not up', () => {
    expect(codexComposerUp([])).toBe(false);
    expect(codexComposerUp(['codex is starting', 'gpt-5.5 high · ~/work/proj'])).toBe(false);
  });
});

// Codex's prompt over an edit, as `screenLines` reads it, from its source (rust-v0.162.0-alpha.17.2,
// codex-rs/tui/src/bottom_pane/approval_overlay.rs and apply_patch_header.rs).
it("knows Codex's composer up at Ultra effort, by its other glyph", () => {
  expect(codexComposerUp(['› Tidy up', '• Done', '» Ask Codex to do anything', 'gpt-5.5 ultra · ~/work/proj'])).toBe(true);
  expect(codexComposerUp(['› Tidy up', 'gpt-5.5 ultra · ~/work/proj', '» 1'])).toBe(false);
});

describe('codexHolds', () => {
  const STATUS = ['', 'gpt-5.5 high · ~/work/proj', '? for shortcuts'];
  const LONG = 'Tidy the docs, then check every link in them, and tell me which ones are gone for good';

  it.each([
    ['a short message', ['› ok', ...STATUS], 'ok', true],
    ['one that wraps', ['› Tidy the docs, then check', 'every link in them, and tell me', 'which ones are gone for good', ...STATUS], LONG, true],
    ['the end of a long one, its start scrolled away', ['• Working', '› them, and tell me which ones are', 'gone for good', ...STATUS], `Read the plan. ${LONG}`, true],
    ['a long paste folded', ['› [Pasted Content 1200 chars]', ...STATUS], 'x'.repeat(1_200), true],
    ['another long paste folded', ['› [Pasted Content 1300 chars]', ...STATUS], 'x'.repeat(1_200), undefined],
    ["an image's path, shown as its number", ['› [Image #1]', ...STATUS], '/tmp/shot.png', true],
    ['no composer on the screen', ['• Working'], 'ok', undefined],
    ['a list where the composer would be', ['› 1. gpt-5.5', '2. gpt-5.4'], 'ok', undefined],
    ['a past message drawn last, its reply under it', ['› Tidy up', '', '• Done'], 'ok', undefined],
    ['a tree, its lines taken out of the screen', ['› src', 'a.ts is missing', ...STATUS], '├── src\n└── a.ts is missing', true],
    ['its placeholder, which starts as the message does', ['› Ask Codex to do anything', ...STATUS], 'Ask Codex', false],
    ['its placeholder, in a conversation beside another', ['› Ask a follow-up question', ...STATUS], 'ok', false],
    ['a message that reads as its placeholder', ['› Ask Codex to do anything', ...STATUS], 'Ask Codex to do anything', undefined],
    ['a message, at Ultra effort', ['› Tidy up', '', '• Done', '', '» ok', ...STATUS], 'ok', true],
    ["nothing at Ultra effort, a past message of the same sender's above", ['› ⟨send from Implementer · agent:9c1e⟩ Tidy up', '', '• Done', '', '» Ask Codex to do anything', ...STATUS], '⟨send from Implementer · agent:9c1e⟩ Then lint', false],
    ['another message of the same sender', ['› ⟨send from Implementer · agent:9c1e⟩ Tidy up', ...STATUS], '⟨send from Implementer · agent:9c1e⟩ Then lint', undefined],
    ["the user's words after it", ['› ok but wait', ...STATUS], 'ok', undefined],
    ["the user's words under it, past an empty row", ['› ok', '', 'but wait', ...STATUS], 'ok', undefined],
    ['a message with an empty row in it, a turn under way', ['› One', '', 'Two', '', 'tab to queue message', '100% context left'], 'One\n\nTwo', true],
    ['a command, in shell mode', ['› ok', '', '! ls', ...STATUS], '! ls', undefined],
    ['its placeholder, which holds the letters of a short one', ['› Ask Codex to do anything', ...STATUS], 'do', false],
    ['the same message sent before, its composer empty', ['› ok', '', '• Done', '', '› Ask Codex to do anything', ...STATUS], 'ok', false],
  ])('%s', (_what, lines, text, holds) => expect(codexHolds(lines, text)).toBe(holds));
});

describe('codexSessionKey', () => {
  const FILES = ['/work/proj/src/a.ts', '/work/proj/src/b.ts'];
  const CHOICES = ['› 1. Yes, proceed (y)', "2. Yes, and don't ask again for these files (a)", '3. No, and tell Codex what to do differently (esc)'];
  const FOOTER = ['', 'Press enter to confirm or esc to cancel'];
  const asking = ({ files = FILES, header = ['Description: Apply proposed file edits'], choices = CHOICES, footer = FOOTER } = {}) => [
    '• Working', '', 'Would you like to make the following edits?', '', ...header, ...files.map((file) => `Destination: ${file}`), '', ...choices, ...footer, '',
  ];

  it('is the key the session choice names, where the prompt is for exactly those files', () => {
    expect(codexSessionKey(asking(), FILES)).toBe('a');
  });

  it('reads the prompt wrapped by a narrow terminal, and with its pointer moved', () => {
    const wrapped = asking({
      files: ['/work/proj/', 'src/a.ts'],
      choices: ['1. Yes, proceed (y)', "› 2. Yes, and don't ask again", 'for these files (a)', '3. No, and tell Codex what to do', 'differently (esc)'],
    }).map((line) => (line === 'Destination: src/a.ts' ? 'src/a.ts' : line));
    expect(codexSessionKey(wrapped, ['/work/proj/src/a.ts'])).toBe('a');
  });

  it('follows a key the user bound instead, but types no chord', () => {
    const bound = (key: string) => asking({ choices: [CHOICES[0]!, `2. Yes, and don't ask again for these files (${key})`, CHOICES[2]!] });
    expect(codexSessionKey(bound('s'), FILES)).toBe('s');
    expect(codexSessionKey(bound('ctrl + a'), FILES)).toBeNull();
  });

  it.each([
    ['nothing asked', ['› Ask Codex to do anything']],
    ['a file fewer', asking({ files: FILES.slice(1) })],
    ['a file more', asking({ files: ['/etc/hosts', ...FILES] })],
    ["another thread's edit", asking({ header: ['Thread: Robie [explorer]', '', 'Description: Apply proposed file edits'] })],
    ['an edit to try again with no sandbox', asking({ header: ['Description: command failed; retry without sandbox?'] })],
    ['no session choice', asking({ choices: [CHOICES[0]!, '2. No, and tell Codex what to do differently (esc)'] })],
    ['a prompt already answered, more drawn under it', [...asking(), '› Ask Codex to do anything']],
    ['a prompt not drawn to its end', asking({ footer: [] })],
  ])('is null for %s', (_what, lines) => expect(codexSessionKey(lines, FILES)).toBeNull());

  it('is null where another choice names the same key', () => {
    const session = (key: string) => `2. Yes, and don't ask again for these files (${key})`;
    expect(codexSessionKey(asking({ choices: [CHOICES[0]!, session('y'), CHOICES[2]!] }), FILES)).toBeNull();
    expect(codexSessionKey(asking({ choices: [CHOICES[0]!, session('n'), '3. No, and tell Codex what to do differently (n)'] }), FILES)).toBeNull();
  });

  // The command's text ends in a copy of the whole prompt over the edit, up to where the real rows and footer follow it.
  it.each(['y', 'a', 's'].flatMap((key) => [[], ['Thread: Robie [explorer]', '']].flatMap((thread) => ['Press', 'Press enter to confirm or'].map((cut) => ({ key, thread, cut })))))(
    "is null for a command's prompt with a copy of an edit's in it: $key, $thread, $cut",
    ({ key, thread, cut }) => {
      const copy = asking({ choices: [CHOICES[0]!, `2. Yes, and don't ask again for these files (${key})`, CHOICES[2]!], footer: [cut] });
      const real = ['› 1. Yes, proceed (y)', '2. No, and tell Codex what to do differently (esc)', ...FOOTER];
      expect(codexSessionKey(['Would you like to run the following command?', '', ...thread, "$ echo '", ...copy, "'", '', ...real], FILES)).toBeNull();
      // Nor where the real first row reads otherwise.
      expect(codexSessionKey(['Would you like to run the following command?', '', ...thread, "$ echo '", ...copy, "'", '', '› 1. Yes, just this once (y)', ...real.slice(1)], FILES)).toBeNull();
    },
  );

  it("is null for a command's prompt, whatever its text", () => {
    const command = ['Would you like to run the following command?', '', "$ echo '2. Yes, and don't ask again for these files (a)'", '', '› 1. Yes, proceed (y)', '2. No, and tell Codex what to do differently (esc)', ...FOOTER];
    expect(codexSessionKey(command, FILES)).toBeNull();
    expect(codexAsksEdit(command)).toBe(false);
  });

  it.each([
    ['an ordinary edit', asking()],
    ['one to try again with no sandbox', asking({ header: ['Description: command failed; retry without sandbox?'] })],
    ['a chord for the session choice', asking({ choices: [CHOICES[0]!, "2. Yes, and don't ask again for these files (ctrl + a)", CHOICES[2]!] })],
    ['no key for the session choice', asking({ choices: [CHOICES[0]!, "2. Yes, and don't ask again for these files", CHOICES[2]!] })],
    ['its files cut on a short terminal', ['Would you like to make the following edits?', '[… 14 lines]', '', ...CHOICES, ...FOOTER]],
    ['its title cut too', [...CHOICES, ...FOOTER]],
  ])('codexAsksEdit says Codex waits on the user over %s', (_what, lines) => expect(codexAsksEdit(lines)).toBe(true));

  it.each([
    ['nothing asked', ['› Ask Codex to do anything']],
    ["another thread's edit", asking({ header: ['Thread: Robie [explorer]', '', 'Description: Apply proposed file edits'] })],
    ['a prompt already answered, more drawn under it', [...asking(), '› Ask Codex to do anything']],
  ])('codexAsksEdit says nothing of %s', (_what, lines) => expect(codexAsksEdit(lines)).toBe(false));

  it.each([
    ['an edit', asking(), true],
    ["another thread's edit", asking({ header: ['Thread: Robie [explorer]', '', 'Description: Apply proposed file edits'], footer: ['', 'Press enter to confirm or esc to cancel or o to open thread'] }), true],
    ["another thread's, its other keys unbound", ['Thread: Robie [explorer]', '› 1. Yes, proceed (y)', 'Press ctrl + o to open thread'], true],
    ['a command', ['Would you like to run the following command?', '', '$ rm -rf dist', '', '› 1. Yes, proceed (y)', '2. No, and tell Codex what to do differently (esc)', ...FOOTER], true],
    ['a footer a narrow terminal wraps', ['› 1. Yes, proceed (y)', 'Press enter to con', 'firm or esc to cancel'], true],
    ['an edit, its footer cut off', asking({ footer: [] }), true],
    ['an edit, its keys bound to what the footer pattern does not know', asking({ footer: ['', 'Press ctrl + . to confirm or ( to cancel'] }), true],
    ['an edit, every key of its footer unbound, its pointer on another row', asking({ choices: ['1. Yes, proceed', "2. Yes, and don't ask again for these files", '› 3. No, and tell Codex what to do differently'], footer: [] }), true],
    ['nothing asked', ['› Ask Codex to do anything'], false],
    ['a message that starts like a choice, at its composer', ['› 1. Yes, do it', 'gpt-5.5 high · ~/work/proj'], false],
    ['a prompt already answered, more drawn under it', [...asking(), '› Ask Codex to do anything'], false],
    ['an edit in a narrow terminal, its rows wrapped and its footer cut off', ['› 1. Yes,', 'proceed (y)', '2. Yes, and', "don't ask", '3. No, and', 'tell Codex what'], true],
    ['an edit, only its yes in view', ['› 1. Yes, proceed (y)'], true],
    ['an edit, only its no in view', ['3. No, and tell Codex what to do differently (esc)', 'Press ctrl + . to confirm'], true],
    ['a command cut off after its second row, which ends like the footer', ['$ echo a · b', '', '› 1. Yes, proceed (y)', "2. Yes, and don't ask again for commands that start with `echo a · b` (p)"], true],
    ['the same in a narrow terminal, that row wrapped', ['', '› 1. Yes, proceed (y)', "2. Yes, and don't ask again for", 'commands that start with', '`echo a · b` (p)', ''], true],
    ['a numbered message at its composer, a hint under its status line', ['› 1. Yes, proceed with that', '', 'gpt-5.5 high · ~/work/proj', '? for shortcuts', ''], false],
    ['a numbered message that starts as a yes does, at its composer', ['› 1. Yes, proceed with that', '', 'gpt-5.5 high · ~/work/proj'], false],
    ['one already answered, its rows wrapped, at Ultra effort', ['› 1. Yes,', 'proceed (y)', '2. No, and', 'tell Codex what', '» Ask Codex to do anything'], false],
    ['numbered answers of the user at its composer', ['› 1. Yes, do that', '2. No, leave it', 'gpt-5.5 high · ~/work/proj'], false],
    ['a prompt already answered, its footer cut off', [...asking({ footer: [] }), '› Ask Codex to do anything'], false],
    ["another thread's, answered", [...asking({ footer: ['Press enter to confirm or esc to cancel or o to open thread'] }), '› Ask Codex to do anything'], false],
  ])('codexAsksAnything of %s', (_what, lines, asks) => expect(codexAsksAnything(lines)).toBe(asks));

  const onNo = ['1. Yes, proceed (y)', "2. Yes, and don't ask again for these files (a)", '› 3. No, and tell Codex what to do differently (esc)'];
  const COMMAND = ['Would you like to run the following command?', '', '$ rm -rf dist', ''];
  const PERMISSIONS = ['› 1. Yes, grant these permissions for this turn (y)', '4. No, continue without permissions (d)', ...FOOTER];
  const REQUEST = ['› 1. Accept without optional fields (y)', '2. Decline and continue (n)', '3. Cancel this request (esc)', ...FOOTER];
  const OLD_REQUEST = ['› 1. Yes, provide the requested info (y)', '2. No, but continue without it (n)', '3. Cancel this request (esc)', ...FOOTER];
  /** A subagent's edit, `choices` its rows. */
  const theirs = (choices = CHOICES, footer = ['', 'Press enter to confirm or esc to cancel or o to open thread']) =>
    asking({ header: ['Thread: Robie [explorer]', '', 'Description: Apply proposed file edits'], choices, footer });
  const BOTH = [...COMMAND, '› 1. Yes, proceed (y)', '2. No, continue without running it (d)', '3. No, and tell Codex what to do differently (esc)', ...FOOTER];

  it.each([
    ['n over an edit', asking(), 'n', true],
    ['Ctrl-C over an edit', asking(), '\x03', true],
    ['Escape over an edit', asking(), '\x1b', true],
    ['n over an edit that names a thread in its reason', asking({ header: ['Description: Fix Thread: Robie'] }), 'n', true],
    ["the no row's number", asking(), '3', true],
    ['Enter on the no row', asking({ choices: onNo }), '\r', true],
    ['Enter on it, wrapped and its end cut off', ['1. Yes,', 'proceed (y)', '› 3. No, and', 'tell Codex'], '\r', true],
    ['the key the user bound to it', asking({ choices: [CHOICES[0]!, '2. No, and tell Codex what to do differently (x)'] }), 'x', true],
    ['n, the no row cut off', ['› 1. Yes, proceed (y)'], 'n', true],
    ['n over a command that can also go on without it', BOTH, 'n', true],
    ['n over a command with the words of another prompt in it', [...COMMAND, "$ echo '9. Cancel this request'", ...onNo, ...FOOTER], 'n', true],
    ['Enter on a yes', asking(), '\r', false],
    ['y', asking(), 'y', false],
    ["a yes row's number", asking(), '2', false],
    ['Down', asking(), '\x1b[B', false],
    ['d, which goes on without the command', BOTH, 'd', false],
    ['the number of the row that goes on without it', BOTH, '2', false],
    ['Ctrl-C over permissions, which goes on without them', PERMISSIONS, '\x03', false],
    ["n over an MCP server's question, which goes on", REQUEST, 'n', false],
    ["Ctrl-C over an MCP server's question, which cancels only that", REQUEST, '\x03', false],
    ["Escape over an MCP server's question", REQUEST, '\x1b', false],
    ["n over one as older versions word it, its last row cut off", OLD_REQUEST.slice(0, 2), 'n', false],
    ['Escape over permissions', PERMISSIONS, '\x1b', false],
    ["n over another thread's edit, which ends only that thread's turn", theirs(), 'n', false],
    ["Escape over another thread's edit", theirs(), '\x1b', false],
    ["the no row's number over another thread's edit", theirs(), '3', false],
    ["Enter on the no row of another thread's edit", theirs(onNo), '\r', false],
    ["n over another thread's edit, its key to open the thread unbound", theirs(CHOICES, FOOTER), 'n', false],
    ["n over another thread's edit, its header cut off", theirs().slice(-5), 'n', false],
    ["n over another thread's edit, its title cut off and that key unbound", theirs(CHOICES, FOOTER).slice(1), 'n', false],
  ])('codexNoEndsTurn of %s', (_what, lines, data, ends) => {
    expect(codexAsksAnything(lines)).toBe(true);
    expect(codexNoEndsTurn(lines, data)).toBe(ends);
  });
});
