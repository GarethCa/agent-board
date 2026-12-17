import { ZONE_COLORS } from '@agent-board/daemon/protocol';
import { contrast, fillUnder, mix, readable } from './colour';
import { THEME_PACKS, type PackTheme } from './theme-packs';

/*
 * Makes a theme pack's tokens from its palette (theme-packs.ts): every colour the light theme writes, so no alias mixes
 * two looks, each text colour nudged until it reads at WCAG AA on what it is drawn on. tokens.test.ts writes the result
 * to the renderer's theme-packs.css and holds every pack to the same rules as the app's own dark theme.
 */

/**
 * The app's own two themes' declarations, as tokens.css writes them: `:root` and the dark theme's block, and the
 * Simplified design's light and dark blocks.
 */
export interface BaseThemes {
  light: ReadonlyMap<string, string>;
  dark: ReadonlyMap<string, string>;
  simplified: { light: ReadonlyMap<string, string>; dark: ReadonlyMap<string, string> };
}

/** How much less than AA a pack's own ink may read where its palette leaves no more headroom (tokens.test.ts holds the same bar). */
export const PACK_INK_ROOM = 0.5;
/** The least contrast a light note's paper fill keeps against its theme's desk, so a loose note doesn't sink into the board. */
const NOTE_DESK_RATIO = 1.05;
/** ... and the least it keeps against a tile, so a note is told apart from an agent at a glance (Classic and Simplified reach 1.18). */
export const NOTE_TILE_RATIO = 1.15;

const WHITE = '#ffffff';
const BLACK = '#000000';
const HEX = /^#[0-9a-f]{6}$/i;

/** The least contrast a focus ring keeps against what it is drawn on: it is a mark, not text. */
const FOCUS_RATIO = 3;

/** The sticky notes' paper, by preset name, from the palette's nearest hue. */
const STICKY_HUES = ['yellow', 'orange', 'pink', 'violet', 'blue', 'green', 'grey', 'white'] as const;

/**
 * The tokens of `theme`, in tokens.css's order: each colour in `required` (the light theme's literal colours that
 * every theme sets) and the dark theme's other overrides for a dark pack. Throws on a required token it has no value
 * for, so a token added to tokens.css is never left to the light theme's look.
 */
function packTokens(theme: PackTheme, base: BaseThemes, required: readonly string[]): Map<string, string> {
  const p = theme.palette;
  const dark = theme.scheme === 'dark';
  const tokens = new Map<string, string>();
  const set = (name: string, value: string) => tokens.set(name, value);

  // A dark pack takes the dark theme's shadows, scrims and zone tints, which aren't the palette's colours, its
  // window shadow's edge drawn in the pack's border.
  if (dark) {
    for (const [name, value] of base.dark) {
      if (!HEX.test(value)) set(name, value.replace(/#[0-9a-f]{6}/gi, p.border));
    }
  }

  /** A soft fill of `colour`: a state's pill, the accent's tint. */
  const tint = (colour: string) => mix(colour, p.tile, dark ? 0.2 : 0.14);

  // Surfaces
  const hover = mix(p.text, p.tile, 0.07);
  const pressed = mix(p.text, p.tile, 0.12);
  set('--surface', p.desk);
  set('--surface-dot', mix(p.text, p.desk, dark ? 0.12 : 0.16));
  set('--raised', p.tile);
  set('--raised-edge', mix(p.text, p.tile, 0.22));
  set('--border', p.border);
  set('--control-edge', mix(p.text, p.border, dark ? 0.06 : 0.04));
  set('--separator', mix(p.border, p.tile, 0.6));
  set('--hover', hover);
  set('--panel', p.panel);
  // A whiteboard's sheet: the tile's colour, on which every ink is readable, dotted as the desk is.
  set('--whiteboard-paper', p.tile);
  set('--whiteboard-dot', mix(p.text, p.tile, dark ? 0.12 : 0.16));
  set('--pressed', pressed);
  set('--key-hint', mix(p.muted, p.tile, 0.75));

  // Accent: a fill white reads on, and the palette's own colour as text
  const accentFill = fillUnder(p.accentFill ?? p.accent, WHITE);
  const accentSoft = tint(p.accent);
  const accentFaint = mix(p.accent, p.tile, dark ? 0.07 : 0.04);
  const accentInk = readable(p.accent, [p.tile, accentSoft]);
  set('--accent', accentFill);
  set('--accent-strong', readable(mix(p.accent, p.text, dark ? 0.7 : 0.8), [accentSoft, p.tile]));
  set('--accent-soft', accentSoft);
  set('--accent-faint', accentFaint);
  set('--accent-ink', accentInk);
  set('--toggle-on-ink', accentInk);
  set('--primary-edge', mix(accentFill, dark ? WHITE : BLACK, 0.85));
  set('--primary-hover', fillUnder(mix(accentFill, BLACK, 0.88), WHITE));
  set('--flow-edge', p.accent);

  // Feedback
  const dangerSoft = mix(p.fail, p.tile, dark ? 0.16 : 0.07);
  const dangerEdge = mix(p.fail, p.tile, dark ? 0.3 : 0.2);
  const warningSoft = mix(p.warn, p.tile, dark ? 0.14 : 0.1);
  const successSoft = p.softs?.running ?? tint(p.ok);
  const neutralSoft = mix(p.text, p.tile, 0.06);
  set('--danger', readable(p.fail, [dangerSoft, p.tile, dangerEdge]));
  set('--danger-soft', dangerSoft);
  set('--danger-edge', dangerEdge);
  set('--warning', p.warn);
  set('--warning-soft', warningSoft);
  set('--warning-edge', mix(p.warn, p.tile, 0.4));
  const success = readable(p.inks?.running ?? p.ok, [successSoft, p.tile]);
  set('--success', success);
  set('--success-soft', successSoft);
  set('--success-fill', fillUnder(success, WHITE));
  set('--neutral', readable(p.muted, [neutralSoft, p.tile]));
  set('--neutral-soft', neutralSoft);
  set('--neutral-edge', mix(p.text, p.tile, 0.2));
  const badge = fillUnder(p.warn, WHITE);
  set('--badge', badge);
  set('--rail-token-send', 'var(--badge)');
  const badgeNeutral = mix(p.text, p.tile, 0.14);
  set('--badge-neutral', badgeNeutral);

  // Text
  const idleSoft = mix(p.text, p.tile, 0.07);
  const text = readable(p.text, [pressed, p.desk, p.tile, hover, warningSoft, accentFaint, badgeNeutral]);
  set('--text', text);
  const muted = readable(p.muted, [hover, p.desk, p.tile]);
  const share = (name: string) => Number.parseFloat(base.light.get(name) ?? '') / 100;
  // The bubble's paper fill over the panel, and the inks drawn on it. A light pack's paper is its border, a dark pack's its
  // pressed colour, a step off its tile, as the app's own themes have it. A pack takes the share nearest its theme's that
  // keeps the bubble apart from a tile, then (light) clear of its desk or (dark) its own inks readable, giving those up in
  // turn when they can't be had. Its text, muted text and links, where the fill leaves them under AA, are the same colours
  // made readable on it (`--agent-note-ink`, `-muted` and `-link`).
  const paper = dark ? pressed : p.border;
  const fillAt = (at: number) => mix(paper, p.panel, at);
  const chipShare = share('--agent-note-code-mix');
  // The inks on a fill: the text on the card and its chip (the chip is a share of that text, so settle it in two passes).
  const inksOn = (fill: string) => {
    let ink = text;
    for (let pass = 0; pass < 2; pass += 1) ink = readable(text, [fill, mix(ink, fill, chipShare)]);
    return { ink, muted: readable(muted, [fill]), link: readable(accentInk, [fill]) };
  };
  const scheme = dark ? base.dark : base.light;
  const appShare = Number.parseFloat(scheme.get('--agent-note-fill-mix') ?? base.light.get('--agent-note-fill-mix') ?? '') / 100;
  const grid = Array.from({ length: 21 }, (_, at) => at / 20).sort((x, y) => Math.abs(x - appShare) - Math.abs(y - appShare));
  const pick = (ok: (fill: string) => boolean) => grid.find((at) => ok(fillAt(at)));
  const apart = (fill: string) => contrast(fill, p.tile) >= NOTE_TILE_RATIO;
  const clear = (fill: string) => contrast(fill, p.desk) >= NOTE_DESK_RATIO;
  const ownInks = (fill: string) => {
    const on = inksOn(fill);
    return on.ink === text && on.muted === muted && on.link === accentInk;
  };
  // A share no ink can read on (a near-black border's paper, mid-grey) is never picked.
  const inkable = (fill: string) => {
    try {
      inksOn(fill);
      return true;
    } catch {
      return false;
    }
  };
  const fillShare =
    pick((fill) => apart(fill) && inkable(fill) && (dark ? ownInks(fill) : clear(fill))) ??
    pick((fill) => apart(fill) && inkable(fill)) ??
    appShare;
  set('--agent-note-paper', dark ? 'var(--pressed)' : 'var(--border)');
  const fill = fillAt(fillShare);
  if (fillShare !== appShare) set('--agent-note-fill-mix', `${Math.round(fillShare * 100)}%`);
  const inks = inksOn(fill);
  if (inks.ink !== text) set('--agent-note-ink', inks.ink);
  if (inks.muted !== muted) set('--agent-note-ink-muted', inks.muted);
  if (inks.link !== accentInk) set('--agent-note-ink-link', inks.link);
  const soft = readable(p.soft ?? mix(p.text, p.muted, 0.55), [hover, p.desk, p.tile]);
  set('--text-soft', soft);
  // A zone's tab: the theme's own share of the zone's colour in the tile, or the most that keeps the tab's name and its
  // tools readable on every zone colour.
  const appTab = Number.parseInt(scheme.get('--zone-tab-mix') ?? '', 10);
  const tabReads = (percent: number) =>
    ZONE_COLORS.every((zone) => {
      const tab = mix(zone, p.tile, percent / 100);
      return contrast(text, tab) >= 4.5 && contrast(soft, tab) >= 4.5 - PACK_INK_ROOM;
    });
  let tabMix = appTab;
  while (tabMix > 0 && !tabReads(tabMix)) tabMix -= 1;
  if (dark || tabMix !== appTab) set('--zone-tab-mix', `${tabMix}%`);
  // The colour square's outline on a dark tab: the theme's own share of ink, or the least over it that stands out.
  if (dark) {
    const stands = (percent: number) =>
      ZONE_COLORS.every((zone) => contrast(mix(text, zone, percent / 100), mix(zone, p.tile, tabMix / 100)) >= 3);
    let edge = Number.parseInt(scheme.get('--zone-dot-edge-mix') ?? '', 10);
    while (edge < 100 && !stands(edge)) edge += 1;
    set('--zone-dot-edge-mix', `${edge}%`);
  }
  set('--muted', muted);
  set('--placeholder', readable(mix(p.muted, p.tile, 0.9), [p.tile]));
  set('--neutral-ink', readable(p.muted, [idleSoft, p.tile]));

  // Disabled controls, checks and focus
  set('--disabled', mix(p.text, p.tile, 0.05));
  set('--disabled-edge', mix(p.text, p.tile, 0.1));
  set('--disabled-ink', mix(p.muted, p.tile, 0.55));
  set('--check-edge', mix(p.text, p.tile, 0.3));
  set('--focus-edge', mix(p.focus ?? p.accent, p.tile, 0.55));

  // Inverse: a chip in the text's colour
  const inverseRaised = mix(p.tile, p.text, 0.14);
  set('--inverse-raised', inverseRaised);
  set('--inverse-edge', mix(p.tile, p.text, 0.26));
  set('--on-inverse-soft', readable(mix(p.text, p.tile, 0.1), [inverseRaised]));
  set('--inverse-success', readable(p.ok, [p.text], 3));
  set('--inverse-danger', readable(p.fail, [p.text], 3));

  // Agent states
  const waitingSoft = p.softs?.waiting ?? tint(p.warn);
  const limited = p.limited ?? p.hues.amber;
  const rateLimitedSoft = tint(limited);
  const failedSoft = p.softs?.failed ?? tint(p.fail);
  const scheduledSoft = tint(p.hues.cyan);
  const stoppedSoft = mix(p.text, p.tile, 0.07);
  const onCommandSoft = tint(p.hues.teal);
  set('--state-running', p.ok);
  set('--state-thinking-ink', accentInk);
  set('--state-waiting', p.warn);
  // Also the warning as text, on the warning's soft fill.
  set('--state-waiting-ink', readable(p.inks?.waiting ?? p.warn, [waitingSoft, p.tile, warningSoft]));
  set('--state-waiting-soft', waitingSoft);
  set('--state-idle-soft', idleSoft);
  set('--state-rate-limited', limited);
  set('--state-rate-limited-ink', readable(limited, [rateLimitedSoft, p.tile]));
  set('--state-rate-limited-soft', rateLimitedSoft);
  // A Shelf tile: its band at rest a step under the tile, each quiet word on it nudged to read there; filled in the
  // palette's amber where it wants the user and in its failed red where it is a problem, under an ink that reads on each.
  const shelfBand = mix(p.border, p.tile, 0.45);
  set('--shelf-band', shelfBand);
  set('--shelf-band-ink', readable(p.muted, [shelfBand]));
  set('--shelf-at-work-ink', readable(accentInk, [shelfBand, p.tile]));
  set('--shelf-done-ink', readable(success, [shelfBand, p.tile]));
  set('--shelf-limit-ink', readable(limited, [shelfBand, p.tile]));
  const wants = dark ? p.hues.amber : mix(p.hues.amber, WHITE, 0.6);
  set('--shelf-wants', wants);
  set('--shelf-wants-ink', readable(dark ? p.desk : mix(p.hues.amber, BLACK, 0.3), [wants]));
  const problem = dark ? p.fail : fillUnder(p.fail, WHITE);
  set('--shelf-problem', problem);
  set('--shelf-problem-ink', dark ? readable(p.desk, [problem]) : WHITE);
  const stateFailed = readable(p.inks?.failed ?? p.fail, [failedSoft, p.tile, dangerSoft]);
  set('--state-failed', stateFailed);
  set('--state-failed-soft', failedSoft);
  set('--state-scheduled', readable(p.hues.cyan, [scheduledSoft, p.tile]));
  set('--state-scheduled-soft', scheduledSoft);
  set('--state-stopped-by-restart', mix(p.muted, p.tile, 0.8));
  set('--state-stopped-by-restart-ink', readable(p.muted, [stoppedSoft, p.tile]));
  set('--state-stopped-by-restart-soft', stoppedSoft);
  // A paused tile's slate: the palette's own, else its blue, greyed.
  const hibernated = p.paused ?? mix(p.hues.blue, p.muted, 0.5);
  const hibernatedSoft = tint(hibernated);
  set('--state-hibernated', hibernated);
  set('--state-hibernated-ink', readable(hibernated, [hibernatedSoft, p.tile]));
  set('--state-hibernated-soft', hibernatedSoft);
  // Done is running's tick unless the palette gives it a colour of its own.
  if (p.done) {
    const doneSoft = tint(p.done);
    set('--state-done', p.done);
    set('--state-done-ink', readable(p.done, [doneSoft, p.tile]));
    set('--state-done-soft', doneSoft);
  }
  set('--state-on-command', readable(p.hues.teal, [onCommandSoft, p.tile]));
  set('--state-on-command-soft', onCommandSoft);
  const ask = mix(p.warn, p.tile, dark ? 0.13 : 0.08);
  set('--ask', ask);
  set('--ask-edge', mix(p.warn, p.tile, dark ? 0.3 : 0.25));
  set('--ask-ink', readable(mix(p.warn, p.text, 0.3), [ask]));

  // Focus: the palette's own, else in a dark pack its accent as published, lifted where it must be to show on every
  // surface a control sits on (--accent is a fill deep enough for white text, too deep for a line on a dark card).
  if (dark || p.focus !== undefined) {
    const tabs = ZONE_COLORS.map((zone) => mix(zone, p.tile, tabMix / 100));
    set('--focus', readable(p.focus ?? p.accent, [p.tile, p.desk, p.panel, hover, pressed, accentSoft, accentFaint, ask, warningSoft, dangerSoft, ...tabs], FOCUS_RATIO));
  }

  // Pull requests and reviews
  const mergedSoft = tint(p.hues.violet);
  set('--pr-merged', readable(p.hues.violet, [mergedSoft]));
  set('--pr-merged-soft', mergedSoft);
  // A review's severity groups: each head in its colour on a tile, its count on that colour. A dark pack's marks are
  // light, with the desk's colour on them, as in the dark theme; a light pack's are deep enough for white.
  const severity = (colour: string) => (dark ? readable(colour, [p.tile, p.desk]) : readable(fillUnder(colour, WHITE), [p.tile]));
  set('--severity-blocker', severity(stateFailed));
  set('--severity-major', severity(p.warn));
  set('--severity-minor', severity(p.muted));
  if (dark) set('--on-severity', p.desk);

  // Sticky notes: paper in every theme, from the palette's hues, each with a dark ink that reads on it
  const paperHue = { yellow: p.hues.amber, orange: p.warn, pink: p.hues.pink, violet: p.hues.violet, blue: p.hues.blue, green: p.ok, grey: p.muted };
  const ink = dark ? p.desk : p.text;
  const papers = STICKY_HUES.map((name) => {
    const own = name === 'yellow' || name === 'pink' || name === 'blue' || name === 'green' ? p.stickies?.[name] : undefined;
    const paper = own ?? (name === 'white' ? (dark ? mix(p.text, p.tile, 0.82) : WHITE) : dark ? mix(paperHue[name], p.text, 0.62) : mix(paperHue[name], WHITE, 0.34));
    set(`--sticky-${name}`, paper);
    set(`--sticky-${name}-ink`, readable(ink, [paper]));
    return paper;
  });
  if (dark) set('--sticky-other-ink', readable(ink, papers));
  set('--sticky-link', readable(accentFill, papers, 3));

  // The colour slots: text, connectors and outlines on the desk, and shapes' fills, each its slot tinted into the
  // tile, with the theme's text reading on every one
  const paints = {
    accent: p.accent,
    red: p.hues.red,
    orange: p.warn,
    yellow: p.hues.amber,
    green: p.ok,
    teal: p.hues.teal,
    cyan: p.hues.cyan,
    blue: p.hues.blue,
    violet: p.hues.violet,
    pink: p.hues.pink,
  };
  const painted = Object.fromEntries(Object.entries(paints).map(([name, colour]) => [name, readable(colour, [p.desk], 3)]));
  const fills = Object.entries(painted).map(([name, paint]) => {
    const fill = mix(paint, p.tile, 0.16);
    set(`--shape-fill-${name}`, fill);
    return fill;
  });
  set('--paint-ink', readable(p.text, [p.desk, ...fills]));
  const greyPaint = readable(p.muted, [p.desk], 3);
  set('--paint-grey', greyPaint);
  for (const [name, paint] of Object.entries(painted)) set(`--paint-${name}`, paint);
  // A shape's text on its fill: its slot's paint, nudged to read on every fill, as text may sit on any of them
  const onFills = [p.tile, ...fills];
  for (const [name, paint] of Object.entries({ ...painted, ink: p.text, grey: greyPaint })) set(`--shape-ink-${name}`, readable(paint, onFills));

  // The session window: the terminal's well, its chrome a step off it, its text and syntax colours reading on both
  const { well, ansi } = p.term;
  const chrome = mix(p.term.ink, well, 0.05);
  const line = mix(p.term.ink, well, 0.1);
  const edge = mix(p.term.ink, well, 0.2);
  set('--window-bg', well);
  set('--window-chrome', chrome);
  set('--window-composer', mix(p.term.ink, well, 0.025));
  set('--window-field', mix(p.term.ink, well, 0.08));
  set('--window-ink', readable(p.term.ink, [edge, well, chrome, line, base.light.get('--window-notice')!]));
  const raisedInWindow = mix(p.term.ink, well, 0.15);
  // The window's own fills, the same in every theme: a diff's added, hunk and deleted rows, a notice.
  const fixed = ['--window-diff-added', '--window-diff-hunk', '--window-danger-soft', '--window-notice'].map((name) => base.light.get(name)!);
  set('--window-ink-soft', readable(mix(p.term.ink, well, 0.65), [raisedInWindow, line, well, chrome, ...fixed]));
  set('--window-line', line);
  set('--window-edge', edge);
  set('--window-raised', raisedInWindow);
  set('--window-warning', readable(mix(ansi[1]!, ansi[3]!, 0.5), [base.light.get('--window-notice')!, well, chrome]));
  const code = (colour: string) => readable(colour, [chrome, well]);
  set('--window-added', readable(ansi[10]!, [chrome, well, base.light.get('--window-diff-added')!]));
  set('--window-code-keyword', code(ansi[5]!));
  set('--window-code-string', code(ansi[2]!));
  set('--window-code-number', code(mix(ansi[1]!, ansi[3]!, 0.5)));
  set('--window-code-comment', code(ansi[8]!));
  set('--window-code-title', code(ansi[4]!));
  set('--window-code-type', code(ansi[3]!));
  set('--window-code-attr', code(ansi[6]!));
  const ANSI_NAMES = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];
  ansi.forEach((colour, slot) => {
    const name = `--ansi-${slot >= 8 ? 'bright-' : ''}${ANSI_NAMES[slot % 8]}`;
    set(name, slot === 0 ? colour : readable(colour, [well]));
  });

  // A light pack keeps the light theme's shadows, scrims and tints, which aren't the palette's colours.
  for (const name of required) {
    if (tokens.has(name)) continue;
    const value = dark ? undefined : base.light.get(name);
    if (value === undefined || HEX.test(value)) throw new Error(`${theme.id}: no value for ${name}`);
    set(name, value);
  }

  const order = [...base.light.keys()];
  return new Map([...tokens].sort(([a], [b]) => order.indexOf(a) - order.indexOf(b)));
}

/**
 * A dark pack's focus colour on a toast: a light chip in the text's colour, where the colour lifted for dark cards would
 * fade, so it is the accent, deepened until it shows there.
 */
function toastTokens(tokens: ReadonlyMap<string, string>): Map<string, string> {
  return new Map([['--focus', readable(tokens.get('--accent')!, [tokens.get('--text')!, tokens.get('--inverse-raised')!], FOCUS_RATIO)]]);
}

/**
 * The Simplified design over a pack theme: every token the design's own blocks set in the theme's mode, so it outranks
 * both those blocks and the pack's (whichever comes later). Those are its shapes, type and shadows; it sets no colour of
 * the palette, so the pack's own colours show as under Classic.
 */
function simplifiedPackTokens(theme: PackTheme, base: BaseThemes): Map<string, string> {
  return new Map([...base.simplified.light, ...(theme.scheme === 'dark' ? base.simplified.dark : [])]);
}

const block = (selector: string, declarations: ReadonlyMap<string, string>, head: string[] = []) =>
  [`${selector} {`, ...head, ...[...declarations].map(([name, value]) => `  ${name}: ${value};`), '}'].join('\n');

/**
 * theme-packs.css: one `:root[data-theme]` block per pack theme, headed by its credit, then the Simplified design's
 * block for each.
 */
export function themePacksCss(base: BaseThemes, required: readonly string[]): string {
  const themes = THEME_PACKS.flatMap(({ credit, themes }) => themes.map((theme) => ({ credit, theme, tokens: packTokens(theme, base, required) })));
  const classic = themes.map(({ credit, theme, tokens }) =>
    [
      `/* ${theme.name}: ${credit} */`,
      block(`:root[data-theme='${theme.id}']`, tokens, [`  color-scheme: ${theme.scheme};`]),
      ...(theme.scheme === 'dark' ? [block(`:root[data-theme='${theme.id}'] .ui-toast`, toastTokens(tokens))] : []),
    ].join('\n'),
  );
  const simplified = themes.map(({ theme }) =>
    [`/* ${theme.name} */`, block(`:root[data-design='simplified'][data-theme='${theme.id}']`, simplifiedPackTokens(theme, base))].join('\n'),
  );
  return [
    '/*',
    ' * The theme packs, made from their palettes (shared/theme-packs.ts) by shared/theme-pack-tokens.ts. Generated: edit',
    ' * the palette, then run `pnpm vitest run apps/desktop/src/renderer/src/tokens.test.ts -u` to write this file again.',
    ' */',
    ...classic,
    '/*',
    ' * The Simplified design over each pack (docs/adr/0022-simplified-design.md): its shapes, type and shadows, over the',
    " * pack's own colours.",
    ' */',
    ...simplified,
    '',
  ].join('\n');
}
