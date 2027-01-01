import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import postcss from 'postcss';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { RAIL_TOKEN_ROOM } from '@agent-board/daemon/board-layout';
import { COLOR_SLOTS, FILL_SLOTS, STICKY_COLORS, ZONE_COLORS } from '@agent-board/daemon/protocol';
import { boardPaint } from './board-colors';
import { contrast, mix } from '../../shared/colour';
import { PACK_INK_ROOM, NOTE_TILE_RATIO, themePacksCss } from '../../shared/theme-pack-tokens';
import { THEMES } from '../../shared/themes';

/*
 * Enforces docs/theme-tokens.md: tokens.css (and theme-packs.css, made from the packs' palettes) is the only place a colour, spacing, radius, font, shadow or motion value
 * is written, and every token is defined and read. Stylesheets are parsed with postcss; TypeScript with the compiler,
 * so comments and prose are never mistaken for values. Each offence is reported as file:line.
 */

const here = import.meta.dirname;
const read = (file: string) => readFileSync(join(here, file), 'utf8');

/** Where tokens are written: the app's own themes, and the theme packs' (generated). */
const TOKEN_FILES = ['tokens.css', 'theme-packs.css'];

/** Mermaid source that only tests read: a colour there is Mermaid's own language, not the app's style. */
const MERMAID_SAMPLES = 'mermaid-kinds-fixture.ts';

const sourceFiles = (dir = ''): string[] =>
  readdirSync(join(here, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(css|tsx?)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) && ![...TOKEN_FILES, MERMAID_SAMPLES].includes(entry.name) ? [path] : [];
  });

// Every CSS named colour (CSS Color 4), plus the system colours most likely to be reached for.
const NAMED_COLOURS = new Set(
  `aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood
  cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray
  darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen
  darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue
  firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew
  hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan
  lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray
  lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue
  mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred
  midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid
  palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple
  red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray
  slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow
  yellowgreen canvas canvastext buttonface buttontext field fieldtext highlight highlighttext linktext`.split(/\s+/),
);
const COLOUR_FUNCTION = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i;
const HEX = /#[0-9a-f]{3,8}\b/i;
/** A hex colour inside prose-like text: six or eight digits, or three or four with a letter, so `PR #123` isn't one. */
const HEX_IN_TEXT = /(?:^|[\s,(:])#(?:[0-9a-f]{6}|[0-9a-f]{8}|(?=[0-9a-f]{0,3}[a-f])[0-9a-f]{3,4})\b/i;
/** Paint values a colour position may hold without a token. */
const PAINT_KEYWORDS = /^(?:none|transparent|currentcolor|inherit|initial|unset)$/i;
const TOKEN_ONLY = /^var\(--[a-z0-9-]+\)$/;

/** CSS properties whose values are spacing, radius, type, shadow, filter, motion or a layer, so come from tokens. */
const TOKENISED_PROPERTY =
  /^(?:(?:padding|margin)(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?|(?:row-|column-)?gap|border(?:-[a-z]+)*-radius|font(?:-size|-family|-weight)?|letter-spacing|line-height|(?:box|text)-shadow|(?:backdrop-)?filter|(?:animation|transition)(?:-duration|-delay|-timing-function)?|z-index)$/;
/** The same, as keys of a style object (or of any object: a library option such as fitView's `duration`). */
const TOKENISED_KEY =
  /^(?:(?:padding|margin)(?:Top|Right|Bottom|Left|Block|Inline)?|(?:row|column)?[gG]ap|border\w*Radius|font(?:Size|Family|Weight)?|letterSpacing|lineHeight|(?:box|text)Shadow|(?:backdropF|f)ilter|(?:animation|transition)\w*|duration)$/;
/** Keys whose values are paint, in style objects and in options such as xterm's theme. */
const PAINT_KEY =
  /^(?:\w*[cC]olou?r|fill|stroke|background|foreground|cursor|cursorAccent|selection\w*|outline|border(?:Top|Right|Bottom|Left)?)$/;
/** SVG and HTML attributes that take paint. */
const PAINT_ATTRIBUTE = /^(?:fill|stroke|color|stopColor|floodColor|lightingColor)$/;
const TIMING_KEYWORD = /(?<![\w-])(?:ease|ease-in|ease-out|ease-in-out|linear|step-start|step-end)(?![\w-])/;

/** What is left of a CSS value once its tokens are taken out, if it holds a literal; undefined if it holds none. */
export function literalIn(property: string, value: string): string | undefined {
  const rest = value.replace(/var\(--[a-z0-9-]+(?:,[^)]*)?\)/g, '').replace(/!important/, '');
  if (/cubic-bezier\(|steps\(|linear\(/.test(rest)) return rest.trim();
  if (/^(?:animation|transition)/.test(property) && TIMING_KEYWORD.test(rest)) return rest.trim();
  if (/^font(?:-family)?$/.test(property) && !/^\s*(?:inherit)?\s*$/.test(rest)) return rest.trim();
  const numbers = rest.match(/(?<![\w-])-?(?:\d*\.)?\d+[a-z%]*/gi) ?? [];
  return numbers.find((n) => !['0', '1', '-1'].includes(n));
}

/** A colour literal in a CSS value: hex, a colour function or a named colour. */
export function colourIn(value: string): string | undefined {
  const rest = value.replace(/var\(--[a-z0-9-]+\)/g, '').replace(/url\([^)]*\)|'[^']*'|"[^"]*"/g, '');
  const found = HEX.exec(rest) ?? COLOUR_FUNCTION.exec(rest);
  if (found) return found[0];
  return rest.match(/[a-z][a-z-]*/gi)?.find((word) => NAMED_COLOURS.has(word.toLowerCase()));
}

/** Offences in a stylesheet. `tokensFile` skips the literal checks (it is where literals live). */
export function cssOffences(file: string, css: string): string[] {
  const offences: string[] = [];
  postcss.parse(css, { from: file }).walkDecls((decl) => {
    if (decl.prop.startsWith('--')) {
      const colour = colourIn(decl.value);
      if (colour !== undefined) offences.push(`${file}:${decl.source?.start?.line}: ${decl.prop}: ${decl.value}`);
      return;
    }
    const literal = TOKENISED_PROPERTY.test(decl.prop) ? literalIn(decl.prop, decl.value) : undefined;
    if (literal !== undefined || colourIn(decl.value) !== undefined) {
      offences.push(`${file}:${decl.source?.start?.line}: ${decl.prop}: ${decl.value}`);
    }
  });
  return offences;
}

const isPaintValue = (value: string) => PAINT_KEYWORDS.test(value.trim()) || TOKEN_ONLY.test(value.trim());

/** Offences in a TypeScript or TSX file. */
export function scriptOffences(file: string, source: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const offences: string[] = [];
  const report = (node: ts.Node, what: string) =>
    offences.push(`${file}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}: ${what}`);
  /** The literal text of an expression, if it is one: a string, a template without substitutions, or a number. */
  const literal = (node: ts.Node | undefined): { text: string; numeric: boolean } | undefined => {
    if (node === undefined) return undefined;
    if (ts.isJsxExpression(node)) return literal(node.expression);
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return literal(node.expression);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return { text: node.text, numeric: false };
    if (ts.isNumericLiteral(node)) return { text: node.text, numeric: true };
    if (ts.isPrefixUnaryExpression(node) && ts.isNumericLiteral(node.operand)) return { text: `-${node.operand.text}`, numeric: true };
    if (ts.isTemplateExpression(node)) return { text: node.getText(sf), numeric: false };
    return undefined;
  };
  const visit = (node: ts.Node) => {
    // Any string that holds a colour: a colour function, or a hex colour that can't be a number such as `PR #123`.
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) || ts.isJsxText(node)) {
      const text = ts.isJsxText(node) ? node.text : (node as ts.LiteralLikeNode).text;
      if (COLOUR_FUNCTION.test(text) || HEX_IN_TEXT.test(text)) report(node, `colour in ${JSON.stringify(text.trim())}`);
    }
    if (ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))) {
      const key = node.name.text;
      const value = literal(node.initializer);
      if (value !== undefined && PAINT_KEY.test(key) && !value.numeric && !isPaintValue(value.text)) {
        report(node, `${key}: ${JSON.stringify(value.text)}`);
      } else if (value !== undefined && TOKENISED_KEY.test(key) && !(value.numeric && value.text === '0') && !TOKEN_ONLY.test(value.text)) {
        report(node, `${key}: ${value.numeric ? value.text : JSON.stringify(value.text)}`);
      }
    }
    if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name)) {
      const name = node.name.text;
      const value = literal(node.initializer);
      if (value !== undefined && PAINT_ATTRIBUTE.test(name) && !isPaintValue(value.text)) report(node, `${name}="${value.text}"`);
      // SVG presentation attributes can't take var(), so a font is set through style instead.
      if (value !== undefined && /^font(?:Family|Weight)$/.test(name)) report(node, `${name}="${value.text}"`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return offences;
}

const tokens = TOKEN_FILES.map(read).join('\n');
const defined = new Set<string>();
postcss.parse(tokens).walkDecls((decl) => {
  if (decl.prop.startsWith('--')) defined.add(decl.prop);
});
/**
 * Every token name a file reads: through var() in CSS or a string, or named in a string of its own, as token() /
 * tokenNumber() and board-colors.ts's token tables name them.
 */
const readsIn = (source: string) =>
  [...source.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/var\((--[a-z0-9-]+)|'(--[a-z0-9-]+)'/g)].map((m) => (m[1] ?? m[2])!);
/**
 * Custom properties a rule sets for itself, to pick between tokens: per zone, PR state, tile state, leg and perch; and
 * those a library sets on its own elements, such as how much room Radix leaves a popover.
 */
const LOCAL = [
  '--bar-left', // where a level's picture of the board draws each island (ViewPopover)
  '--bar-top',
  '--bar-width',
  '--scroll-fade', // how deep a scrolling list's edge fades, where it isn't a card's
  '--zone-tab-tools-room', // what a zone tab's tools add to its width, measured (`useZoneTabFold`)
  '--note', // the room a flow's step has for why its change wasn't saved, from the layout
  '--chip-from', // the part of its line an item's chip goes along, worked out as it goes
  '--chip-to',
  '--trail-color', // the colour of a step's mark on an item's trail, by its kind
  // A chat look's own sizes and spacing: each look sets them once, and the stream's rules are written in them.
  '--ask-top', // a Document question's, as it sticks
  '--ask-end',
  '--ask-held',
  '--chat-size',
  '--chat-leading',
  '--chat-code-leading',
  '--chat-gap',
  // How wide a look's words run, when a width is picked for it: the chat sets it from the setting.
  '--chat-width',
  '--chat-turn',
  '--chat-act',
  '--chat-small',
  '--chat-radius',
  '--chat-block',
  '--chat-h2',
  '--chat-h3',
  '--chat-table-size',
  '--chat-cell',
  '--chat-row',
  '--chat-side',
  '--chat-measure',
  '--chat-out',
  '--chat-table-out', // how far a wide table may grow past the words, to the pane's padding
  '--chat-lines',
  '--chat-pad',
  '--chat-rule',
  // The edge of a prompt in the chat, in the tone of what it asks.
  '--prompt-edge',
  // An author's ink, and what undoes the sheet's zoom, set on the outline of what they drew (`AuthorOutlines`).
  '--whiteboard-ink',
  '--whiteboard-unzoom',
  // The same two, set on the ring round a line (`ConnectorEdge`).
  '--connector-ring',
  '--connector-unzoom',
  // A flow board's lane: its flow's colour, which its band, steps, lines and chip are drawn in, set on each from the flow.
  '--lane-color',
  // How heavy the frost behind a pop-up is: the pop-up sets its level from the setting, and its rule derives the halves.
  '--popup-frost',
  '--popup-frost-light',
  '--popup-frost-heavy',
  // A folded card's icon, scaled as a picture to the frame it was resized to: the node sets it from its size.
  '--picture-scale',
  // A board background's pattern: the board sets where it is and how big on a moving one, and the rules derive the rest.
  '--backdrop-x',
  '--backdrop-y',
  '--backdrop-zoom',
  '--backdrop-gap',
  '--backdrop-dot',
  '--backdrop-dot-zoom',
  '--backdrop-ink',
  '--backdrop-radius',
  '--backdrop-cell',
  '--backdrop-row',
  // A steps card's saved height, set inline (`StepsNode`): the least it is drawn while its frame grows round its rows.
  '--steps-least',
  // The dock sets how much room it leaves each side from script (`useDockScroll`).
  '--dock-left',
  '--dock-right',
  '--dock-lift',
  // The docked pane's bottom, set inline from script (`usePanelRoom` measures the zoom bar's and the minimap's top).
  '--controls-lift',
  '--edge-room',
  // The Captain's pane sets on the board how far it pushes the board's edge in, and its width (`MasterPanel`).
  '--captain-room',
  '--captain-edge',
  '--captain-push',
  '--captain-beside',
  // How far the creation toolbar moves off the board's middle to clear the islands (`useChromeFolds`).
  '--toolbar-shift',
  // And how much lower its own row ends than the islands', where it has taken one, for what sits under them.
  '--toolbar-row',
  '--for-you-height',
  '--dock-room',
  '--radix-popover-content-available-width',
  '--radix-popover-content-available-height', '--radix-popover-trigger-width',
  '--radix-dropdown-menu-content-available-height',
  '--radix-dropdown-menu-content-available-width',
  '--pane-top',
  '--pane-height',
  '--pane-strip',
  '--zone-color',
  '--zone-fill-pct',
  // A board's own colour, set on its dot by the board.
  '--board-color',
  // A work category's colours in the Overview, set on a card or group by its category.
  '--overview-cat',
  '--overview-cat-ink',
  '--overview-cat-soft',
  // An agent note's harness colour, set on its face, and its line budget, set on its text.
  '--agent-note-harness',
  '--agent-note-lines',
  '--rename-gap',
  // An agent tile's own fill, set by the state rules that change it, under its head's hover buttons.
  '--tile-fill',
  // How far through an agent says it is, set inline on its tile's progress hairline.
  '--progress',
  '--sticky-color',
  '--sticky-ink',
  '--item-color',
  '--text-font-size',
  '--shape-fill',
  '--shape-stroke',
  '--shape-stroke-width',
  '--shape-stroke-style',
  '--connector-color',
  '--swatch',
  '--swatch-edge',
  '--chip',
  '--sender',
  '--chip-ink',
  '--chip-edge',
  '--tile-state',
  '--pill',
  '--pill-soft',
  '--stride',
  '--leave-ms',
  '--beak',
  // A review doc's severity group's colour, from its --severity-* token.
  '--severity',
  // The selection box's place on the board, and the zoom it keeps its lines and label against.
  '--box-x',
  '--box-y',
  '--box-width',
  '--box-height',
  '--zoom',
  // Where an agent's shelf peek opens, beside the rail icon clicked.
  '--peek-top',
  // Where a context menu opens, or Ask Claude's popover points.
  '--anchor-x',
  '--anchor-y',
  // Where a suggested edit's ghost shape and its chip sit on the board.
  '--ghost-x',
  '--ghost-y',
  '--chip-x',
  '--chip-y',
  // A theme's colours in its swatch in Settings, from the registry, as its tokens aren't the page's until it shows.
  '--preview-desk',
  '--preview-edge',
  '--preview-accent',
  '--preview-running',
  '--preview-waiting',
  '--preview-failed',
];

describe('theme tokens', () => {
  it('is the only place a colour, spacing, radius, font, shadow or motion value is written', () => {
    const offences = sourceFiles().flatMap((file) =>
      file.endsWith('.css') ? cssOffences(file, read(file)) : scriptOffences(file, read(file)),
    );
    expect(offences).toEqual([]);
  });

  it('only uses tokens that exist', () => {
    const used = new Set([...sourceFiles(), ...TOKEN_FILES].flatMap((file) => readsIn(read(file))));
    expect([...used].filter((name) => !defined.has(name) && !LOCAL.includes(name))).toEqual([]);
  });

  it("gives a rail's token the room the daemon's arrange leaves between linked tiles", () => {
    let room: string | undefined;
    postcss.parse(tokens).walkDecls('--rail-token-room', (decl) => void (room = decl.value));
    expect(room).toBe(`${RAIL_TOKEN_ROOM}px`);
  });

  // The app's face is Manrope unless a theme sets its own, the wordmark stays the brand's Bricolage, and the glance
  // tiles draw in the app's face, not one of their own, so a theme's font reaches them too.
  it('sets Manrope as the default font, Bricolage as the wordmark, and glance tiles in the app font', () => {
    const rootValue = (name: string) => {
      let value = '';
      postcss.parse(read('tokens.css')).walkRules(':root', (rule) => {
        rule.walkDecls(name, (decl) => void (value ||= decl.value));
      });
      return value;
    };
    expect(rootValue('--font-sans')).toMatch(/^'Manrope Variable',/);
    expect(rootValue('--font-wordmark')).toMatch(/^'Bricolage Grotesque Variable',/);
    const faceOf = (file: string, selector: string) => {
      let value = '';
      postcss.parse(read(file)).walkRules((rule) => {
        if (rule.selector === selector) rule.walkDecls('font-family', (decl) => void (value ||= decl.value));
      });
      return value;
    };
    expect(faceOf('app.css', '.porthole-tile.hybrid-tile-agent')).toBe('var(--font-sans)');
    expect(faceOf('board/shelf-tile.css', '.hybrid-tile-agent.shelf-tile')).toBe('var(--font-sans)');
  });

  it('only defines tokens something reads', () => {
    const used = new Set([...sourceFiles(), ...TOKEN_FILES].flatMap((file) => readsIn(read(file))));
    expect([...defined].filter((name) => !used.has(name))).toEqual([]);
  });

  // A status's fill (`--state-waiting`) is tuned to be a dot or an outline; its ink (`--state-waiting-ink`) is the one
  // held to AA as text. Glyphs that are only a status's dot may keep the fill.
  it("draws a status's colour as text in its ink, not its fill", () => {
    const GLYPHS_ONLY = new Set(['.web-server::before', ".shelf-member[data-status='needs-you'] .shelf-member-glyph", ".shelf-member[data-status='problem'] .shelf-member-glyph"]);
    const fillWithInk = (name: string) => name.startsWith('--state-') && defined.has(`${name}-ink`);
    const offences = sourceFiles()
      .filter((file) => file.endsWith('.css'))
      .flatMap((file) => {
        const found: string[] = [];
        postcss.parse(read(file)).walkDecls('color', (decl) => {
          const token = /^var\((--[a-z0-9-]+)\)$/.exec(decl.value)?.[1];
          const selector = decl.parent?.type === 'rule' ? (decl.parent as postcss.Rule).selector : '';
          if (token !== undefined && fillWithInk(token) && !GLYPHS_ONLY.has(selector)) found.push(`${file}:${decl.source?.start?.line} ${selector} reads ${token}`);
        });
        return found;
      });
    expect(offences).toEqual([]);
  });
});

/** The sticky notes' colours by name (`--sticky-yellow`...), which every theme sets. */
const STICKY_TONES = STICKY_COLORS.map(({ name }) => name.toLowerCase());
/** A chat code block's highlighting colours, the session window's own. */
const CODE_COLOURS = ['keyword', 'string', 'number', 'comment', 'title', 'type', 'attr'].map((role) => `--window-code-${role}`);
/** The terminal's 16 ANSI colours. */
const ANSI_COLOURS = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'].flatMap((colour) => [`--ansi-${colour}`, `--ansi-bright-${colour}`]);

/**
 * The session window's own palette that a theme may bring with its terminal, or keep as the light theme has it: its
 * text and lines over the well, and a chat code block's and a diff's highlighting. The dark theme keeps them; a theme
 * pack brings its own.
 */
const WINDOW_PALETTE = new Set([
  '--window-ink',
  '--window-ink-soft',
  '--window-line',
  '--window-edge',
  '--window-raised',
  '--window-added',
  '--window-warning',
  ...CODE_COLOURS,
]);

/**
 * Colour tokens every theme keeps as they are in the light one: brand marks, a colour on a saturated fill, the
 * Captain's hat and its emblem or the rest of the session window's own palette, which is dark in every theme.
 */
const SAME_IN_EVERY_THEME = new Set([
  '--desk-vignette',
  '--on-accent',
  '--on-light-fill',
  '--on-primary',
  '--snap-guide',
  '--harness-claude',
  '--figure-eye',
  '--linear-mark',
  '--switch-knob',
  '--demo-cursor-fill',
  '--demo-cursor-edge',
  '--window-live',
  '--window-focus',
  '--window-selection',
  '--window-accent',
  '--window-danger',
  '--window-danger-soft',
  '--window-disabled',
  '--window-disabled-ink',
  '--window-notice',
  '--window-chat-you',
  '--window-chat-you-ink',
  '--agent-note-term-strong',
  '--agent-note-term-link',
  '--window-diff-added',
  '--window-diff-hunk',
  '--window-chat-subagent',
  '--window-limit-soft',
  '--window-accent-hover',
  '--connector-line',
  '--reviewer-edge',
  '--step-done',
  '--shadow-tooltip',
  '--shadow-toast',
]);

/** Each scope's token declarations: `:root`, and each rule that re-points tokens for a part of the app. */
const scopes = new Map<string, Map<string, string>>();
postcss.parse(tokens).walkRules((rule) => {
  for (const selector of rule.selectors) {
    const decls = scopes.get(selector) ?? new Map<string, string>();
    rule.walkDecls((decl) => void (decl.prop.startsWith('--') && decls.set(decl.prop, decl.value)));
    scopes.set(selector, decls);
  }
});

const WINDOW = "[data-surface='window']";
/** What every dark theme inherits. */
const DARK_SCHEME = ":root[data-scheme='dark']";
/** Each theme in the registry, with the scope its block sets tokens in, the light one's `:root` itself, and all it reads over `:root`. */
const THEME_SCOPES = THEMES.map((theme) => {
  const scope = theme.id === 'light' ? ':root' : `:root[data-theme='${theme.id}']`;
  return { ...theme, scope, stack: theme.scheme === 'dark' ? [scope, DARK_SCHEME] : [scope] };
});
/** The themes that override the light one. */
const OVERRIDES = THEME_SCOPES.filter(({ id }) => id !== 'light');

const DARK = ":root[data-theme='dark']";

/** How far apart two colours look: CIE76 ΔE in Lab, D65. Around 2 is just noticeable side by side. */
function deltaE(one: string, other: string): number {
  const lab = (hex: string): [number, number, number] => {
    const linear = (at: number) => {
      const c = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    const [r, g, b] = [linear(1), linear(3), linear(5)];
    const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (t * 24389) / 27 / 116 + 16 / 116);
    const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047);
    const y = f(0.2126 * r + 0.7152 * g + 0.0722 * b);
    const z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
  };
  const [l1, a1, b1] = lab(one);
  const [l2, a2, b2] = lab(other);
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
}

/**
 * A colour token's hex value in the first of `scope` that sets it (falling back to `:root`), following var() aliases.
 * Several scopes stack, nearest first: the session window inside the dark theme is `[WINDOW, DARK]`.
 */
function hexOf(name: string, scope: string | string[] = ':root'): string {
  const stack = typeof scope === 'string' ? [scope] : scope;
  const value = resolve(name, [...stack, ':root'], 0);
  if (!/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`${name} is ${value}, not a six-digit hex colour or an alias of one`);
  return value;
}

/** A token's percentage as a fraction, in the first of `stack` that sets it, falling back to `:root`. */
function shareOf(name: string, stack: string[]): number {
  return Number.parseFloat([...stack, ':root'].map((at) => scopes.get(at)?.get(name)).find((v) => v !== undefined)!) / 100;
}

/** Scopes on the root element are one element: a var() there resolves against all of them together. */
const onRoot = (selector: string) => selector.startsWith(':root');

const channel = (hex: string, i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);

/**
 * `name` as the first scope from `from` outwards sets it, worked out where it can be: each var() in it, then a
 * `color-mix(in srgb, #a n%, #b)` to its hex, or one with `transparent` to `#rrggbbaa`. Anything else (a shadow, a
 * var() with a fallback) comes back as written with its var()s worked out. A var() resolves where it is declared, as
 * CSS has it: its target is looked up again from that element's own scopes, not from the nearest scope of the stack,
 * so a scope on a child element doesn't re-point an alias declared above it.
 */
function resolve(name: string, stack: string[], from: number): string {
  const at = stack.findIndex((each, index) => index >= from && scopes.get(each)?.get(name) !== undefined);
  if (at < 0) throw new Error(`${name} is not defined`);
  let start = at;
  while (start > from && onRoot(stack[start - 1]!) && onRoot(stack[at]!)) start--;
  const value = scopes.get(stack[at]!)!.get(name)!.trim().replace(/var\((--[a-z0-9-]+)\)/g, (_, ref: string) => resolve(ref, stack, start));
  const blend = /^color-mix\(in srgb, (#[0-9a-f]{6}) ([\d.]+)%, (#[0-9a-f]{6}|transparent)\)$/i.exec(value);
  if (!blend) return value;
  const [a, b, share] = [blend[1]!, blend[3]!, Number(blend[2]) / 100];
  const hex = (n: number) => Math.round(n).toString(16).padStart(2, '0');
  if (b === 'transparent') return `${a}${hex(share * 255)}`;
  return `#${[0, 1, 2].map((i) => hex(channel(a, i) * share + channel(b, i) * (1 - share))).join('')}`;
}

/**
 * Text, and the background it is drawn on, for every pairing the components make (ui/ui.css and app.css). All are
 * small text, so each must reach WCAG AA's 4.5:1. Disabled controls are exempt, as WCAG has it.
 */
const TEXT_PAIRS: [text: string, background: string][] = [
  ['--text', '--surface'],
  ['--text', '--raised'],
  ['--text', '--hover'],
  ['--text', '--pressed'],
  ['--text', '--warning-soft'],
  ['--text', '--accent-faint'],
  ['--ask-ink', '--ask'],
  ['--text-soft', '--surface'],
  ['--text-soft', '--raised'],
  ['--text-soft', '--hover'],
  ['--text-soft', '--tag'],
  ['--muted', '--surface'],
  ['--muted', '--raised'],
  ['--muted', '--hover'],
  ['--placeholder', '--raised'],
  ['--kbd-ink', '--raised'],
  ['--on-primary', '--primary'],
  ['--on-primary', '--primary-hover'],
  ['--on-accent', '--accent'],
  ['--on-badge', '--badge'],
  ['--on-inverse', '--inverse'],
  ['--on-inverse-soft', '--inverse-raised'],
  ['--danger', '--raised'],
  ['--danger', '--danger-soft'],
  ['--danger', '--danger-edge'],
  ['--accent-ink', '--raised'],
  ['--accent-ink', '--accent-soft'],
  ['--accent-strong', '--accent-soft'],
  ['--toggle-on-ink', '--toggle-on'],
  // A Shelf tile: its state's word on its band, quiet or filled.
  ['--shelf-wants-ink', '--shelf-wants'],
  ['--shelf-problem-ink', '--shelf-problem'],
  ...['--shelf-band-ink', '--shelf-at-work-ink', '--shelf-done-ink', '--shelf-limit-ink'].map((ink): [string, string] => [ink, '--shelf-band']),
  // A review doc's severity groups: each head in its colour, and its count on it (ReviewViewer).
  ...['blocker', 'major', 'minor'].flatMap((severity): [string, string][] => [
    [`--severity-${severity}`, '--raised'],
    ['--on-severity', `--severity-${severity}`],
  ]),
  ['--success', '--success-soft'],
  ['--neutral', '--neutral-soft'],
  ['--pr-open', '--pr-open-soft'],
  ['--pr-draft', '--pr-draft-soft'],
  ['--pr-merged', '--pr-merged-soft'],
  ['--pr-closed', '--pr-closed-soft'],
  ...['running', 'thinking', 'waiting', 'needs-permission', 'idle', 'rate-limited', 'failed', 'done', 'scheduled', 'stopped-by-restart', 'handing-off', 'on-command', 'hibernated'].flatMap(
    (state): [string, string][] => [
      [`--state-${state}-ink`, `--state-${state}-soft`],
      [`--state-${state}-ink`, '--raised'],
    ],
  ),
];

/** The pairings the session window's controls make, checked again with its own tokens. */
const WINDOW_BACKGROUNDS = ['--surface', '--raised', '--hover', '--pressed', '--warning-soft', '--primary', '--danger-soft'];
const WINDOW_TEXTS = ['--text', '--text-soft', '--muted', '--placeholder', '--on-primary', '--danger'];

const WINDOW_PAIRS = [
  ...TEXT_PAIRS.filter(([text, background]) => WINDOW_BACKGROUNDS.includes(background) && WINDOW_TEXTS.includes(text)),
  // A banner over a terminal: an agent that exited, a pane that ended.
  ['--window-ink-soft', '--window-raised'],
  // A PR tab's Open chip, and the line numbers on a hunk's row.
  ['--window-added', '--window-diff-added'],
  ['--muted', '--window-diff-hunk'],
  // A shell astray in another agent's worktree: its warning tag.
  ['--warning-ink', '--warning-soft'],
];

/** What the plan, document and review tabs draw in the session window. Pop-ups draw these pairs too, in the app theme's colours. */
const WINDOW_PANEL_PAIRS = [
  // A segmented control's track (Read / Edit), a plan's versions, a review's rounds, and the bar a plan is decided in.
  ...['--text', '--muted'].map((ink) => [ink, '--panel']),
  // The Terminal / Chat switch: the side that isn't picked, and the one that is.
  ['--window-ink-soft', '--window-line'],
  ['--window-ink', '--window-edge'],
  // A plan's version and a review's round: how it ended and whose it is, on the list and picked; and the verdict's banner.
  ...['--verdict-approve-ink', '--verdict-changes-ink', '--severity-blocker', '--agent-note-edited'].flatMap((ink) => [
    [ink, '--panel'],
    [ink, '--raised'],
  ]),
  ['--verdict-approve-ink', '--verdict-approve'],
  ['--verdict-changes-ink', '--verdict-changes'],
  // A finding's file and line.
  ['--text-soft', '--review-location'],
  // The title of a finding a later round struck through.
  ['--review-resolved-ink', '--raised'],
  // A review's findings by severity: each head, and its count on it.
  ...['blocker', 'major', 'minor'].flatMap((severity) => [
    [`--severity-${severity}`, '--raised'],
    ['--on-severity', `--severity-${severity}`],
  ]),
];

/** A rule's text colour and its own background, each a token, as a stylesheet draws them together. */
function drawnPairs(): Map<string, string[]> {
  const pairs = new Map<string, string[]>();
  for (const file of sourceFiles().filter((name) => name.endsWith('.css'))) {
    postcss.parse(read(file)).walkRules((rule) => {
      let text: string | undefined;
      let background: string | undefined;
      rule.each((node) => {
        const token = node.type === 'decl' ? /^var\((--[a-z0-9-]+)\)$/.exec(node.value.trim())?.[1] : undefined;
        if (node.type !== 'decl' || token === undefined) return;
        if (node.prop === 'color') text = token;
        if (node.prop === 'background' || node.prop === 'background-color') background = token;
      });
      if (text === undefined || background === undefined) return;
      const key = `${text} on ${background}`;
      pairs.set(key, [...(pairs.get(key) ?? []), `${file}:${rule.source?.start?.line}`]);
    });
  }
  return pairs;
}

/** Pairs a rule draws that aren't text WCAG holds to 4.5:1, and why. */
const NOT_TEXT = new Map([
  ['--disabled-ink on --disabled', 'a disabled control: WCAG exempts its text'],
  ['--on-accent on --state-running', "onboarding's ready badge: a tick icon, not text"],
]);

/** Pairs a rule draws with a side that has no flat colour in a theme's tokens, so their contrast can't be worked out here. */
const NOT_FLAT = new Map([
  ['--chip-ink on --chip', 'each kind of chip sets its own pair'],
  ['--item-handle on --raised', 'tokens.css writes its var() over several lines, which resolve() does not follow'],
  ['--muted on --selection', 'the selection is a see-through wash'],
  ['--on-accent on --board-color', 'the board sets its colour inline'],
  ['--on-accent on --item-handle', 'tokens.css writes its var() over several lines, which resolve() does not follow'],
  ['--on-severity on --severity', 'each severity sets its own colour'],
  ['--overview-cat-ink on --overview-cat-soft', 'each category sets its own pair'],
  ['--pill on --pill-soft', 'each state of the pill sets its own pair'],
  ['--text on --island', 'the island is a little see-through'],
  ['--text on --spotlight-fill', 'the Spotlight fill is a little see-through'],
  ['--whiteboard-ink on --whiteboard-paper', "each author's ink is set inline"],
]);

describe('themes', () => {
  /** The light theme's colour tokens written as a literal: a theme sets each, or the aliases would mix two looks. */
  const literalColours = () => [...scopes.get(':root')!].filter(([, value]) => colourIn(value) !== undefined).map(([name]) => name);

  it.each(THEME_SCOPES)('$id has its block in tokens.css, in its light or dark mode, on its desk', ({ scope, scheme, desk }) => {
    expect(scopes.has(scope)).toBe(true);
    const block = postcss.parse(tokens).nodes.find((node) => node.type === 'rule' && node.selector === scope) as postcss.Rule;
    expect(block.nodes.find((node) => node.type === 'decl' && node.prop === 'color-scheme')).toMatchObject({ value: scheme });
    expect(hexOf('--surface', scope)).toBe(desk);
  });

  it.each(THEME_SCOPES.filter(({ family }) => family === undefined))("$id's preview in the Theme popover is its tokens", ({ scope, preview }) => {
    const token = { desk: '--surface', edge: '--border', accent: '--accent', running: '--state-running', waiting: '--state-waiting', failed: '--state-failed' };
    for (const [role, name] of Object.entries(token)) expect(preview[role as keyof typeof preview], role).toBe(hexOf(name, scope));
  });

  /** The light theme's literals a light pack inherits, as no palette colours them: its shadows, two scrims and a swatch's edge. */
  const inheritedByLight = (name: string) => /^--(shadow-.+|scrim-spotlight|tour-scrim|sticky-swatch-edge)$/.test(name);

  it.each(OVERRIDES)('$id sets every colour the light theme writes, but the few it shares with every theme or every one of its mode', ({ scope, scheme }) => {
    const theme = scopes.get(scope)!;
    const inherits = (name: string) => (scheme === 'dark' ? scopes.get(DARK_SCHEME)!.has(name) : inheritedByLight(name));
    const optional = (name: string) => SAME_IN_EVERY_THEME.has(name) || WINDOW_PALETTE.has(name) || inherits(name);
    expect(literalColours().filter((name) => !theme.has(name) && !optional(name))).toEqual([]);
    expect([...SAME_IN_EVERY_THEME].filter((name) => theme.has(name))).toEqual([]);
  });

  it('what every dark theme inherits comes before the themes, holds no hex colour, and is not written again by one', () => {
    const order = [...scopes.keys()];
    const shared = scopes.get(DARK_SCHEME)!;
    expect([...shared].filter(([, value]) => HEX.test(value))).toEqual([]);
    expect([...shared.keys()].filter((name) => !scopes.get(':root')!.has(name))).toEqual([]);
    for (const { id, scope } of OVERRIDES.filter(({ scheme }) => scheme === 'dark')) {
      expect(order.indexOf(DARK_SCHEME), id).toBeLessThan(order.indexOf(scope));
      expect([...scopes.get(scope)!].filter(([name, value]) => shared.get(name) === value), id).toEqual([]);
    }
  });

  it.each(OVERRIDES)('$id only sets tokens the light theme defines', ({ scope }) => {
    expect([...scopes.get(scope)!.keys()].filter((name) => !scopes.get(':root')!.has(name))).toEqual([]);
  });

  it("makes theme-packs.css from the packs' palettes, each setting every colour but those it inherits", async () => {
    const declarations = (scope: string) => new Map([...scopes.get(scope)!]);
    const required = literalColours().filter((name) => !SAME_IN_EVERY_THEME.has(name));
    const css = themePacksCss({ light: declarations(':root'), darkScheme: declarations(DARK_SCHEME), dark: declarations(DARK) }, required);
    await expect(css).toMatchFileSnapshot('./theme-packs.css');
  });

  /*
   * The palette each theme draws, on the board and on each surface that re-points its tokens: every colour
   * token worked out as far as `resolve` can (aliases, opaque and `transparent` mixes). The visual baselines can't hold
   * it: Playwright's per-pixel threshold passes a colour a few levels off (the grey note paper made beige by mistake is a
   * YIQ difference of 4.4 where its default allows 1,408), and a threshold tight enough to catch that would fail on
   * anti-aliasing (docs/theme-tokens.md, "Visual regression"). So a colour that moves fails here: the file names the
   * theme and each key its surface and token. A change meant to move one updates the files with `vitest run -u`.
   * A pack's entries repeat much of theme-packs.css's snapshot above; keep them, as a token a pack leaves unset falls
   * through to the light theme's and only these files show it.
   */
  const SURFACES = [
    ['window', [WINDOW]],
    ['chat-light', ["[data-page-theme='light']", WINDOW]],
    ['chat-match', ["[data-page-theme='match']", WINDOW]],
    ['master-panel', ['.master-panel-chat']],
    ['settings', ['.settings-window']],
  ] as const;

  it.each(THEME_SCOPES)("draws the $id palette as its snapshot holds it", async ({ id, stack }) => {
    const entries = (surface: string, names: Iterable<string>, at: string[]) =>
      [...names].map((name) => [`${surface} ${name}`, resolve(name, [...at, ...stack, ':root'], 0)] as const).filter(([, value]) => colourIn(value) !== undefined);
    // A surface's own scopes are on a child element: only the tokens they set differ from the board's.
    const palette = Object.fromEntries([
      ...entries('board', scopes.get(':root')!.keys(), []),
      ...SURFACES.flatMap(([surface, at]) => entries(surface, new Set(at.flatMap((scope) => [...scopes.get(scope)!.keys()])), [...at])),
    ]);
    await expect(`${JSON.stringify(palette, null, 2)}\n`).toMatchFileSnapshot(`./__snapshots__/palette/${id}.json`);
  });

  it("the light theme draws each stored colour (a note's, a text item's, a shape's) as it was stored", () => {
    expect(Object.fromEntries([...boardPaint()].map(([name]) => [name, hexOf(name)]))).toEqual(Object.fromEntries(boardPaint()));
  });

  // --figure-work: a small graphic, which WCAG holds to 3:1.
  it.each(THEME_SCOPES)("a robot's lamp at work shows on a tile in the $id look", ({ stack }) => {
    expect(contrast(hexOf('--figure-work', stack), hexOf('--raised', stack))).toBeGreaterThanOrEqual(3);
  });

  it.each(THEME_SCOPES)("a robot's lamp at work is never taken for needs you, a problem or a usage limit in the $id look", ({ stack }) => {
    for (const state of ['--state-waiting', '--state-failed', '--state-rate-limited']) expect(deltaE(hexOf('--figure-work', stack), hexOf(state, stack)), state).toBeGreaterThanOrEqual(18);
  });

  it("draws every character's body in one terracotta, with no colour of its own", () => {
    expect(scopes.get(':root')!.get('--figure-body')).toBe('var(--harness-claude)');
    const painted: string[] = [];
    postcss.parse(read('app.css')).walkRules((rule) => {
      if (rule.selector.includes('character-body')) rule.walkDecls((decl) => void painted.push(`${rule.selector} ${decl.prop}: ${decl.value}`));
    });
    expect(painted).toEqual(['.character-body fill: var(--figure-body)']);
  });
});

/** A shape's fills in its slots, the tile's own aside: `--shape-fill-blue`. */
const SHAPE_FILL_TOKENS = FILL_SLOTS.filter((slot) => slot !== 'tile').map((slot) => `--shape-fill-${slot}`);

describe.each(THEME_SCOPES)('text contrast in the $id look', ({ stack }) => {
  it.each(TEXT_PAIRS)('%s on %s meets WCAG AA', (text, background) => {
    expect(contrast(hexOf(text, stack), hexOf(background, stack))).toBeGreaterThanOrEqual(4.5);
  });

  it.each([...drawnPairs()].filter(([pair]) => !NOT_TEXT.has(pair) && !NOT_FLAT.has(pair)))('%s, as a rule draws it (%j), meets WCAG AA', (pair) => {
    const [text, background] = pair.split(' on ') as [string, string];
    // A pair drawn only in the session window is read there, with its tokens.
    const inWindow = WINDOW_PAIRS.some(([t, b]) => t === text && b === background);
    const colour = (name: string) => hexOf(name, inWindow ? [WINDOW, ...stack] : stack);
    expect(contrast(colour(text), colour(background))).toBeGreaterThanOrEqual(4.5);
  });

  it.each([...WINDOW_PAIRS, ...WINDOW_PANEL_PAIRS])('in the session window, %s on %s meets WCAG AA', (text, background) => {
    expect(contrast(hexOf(text, [WINDOW, ...stack]), hexOf(background, [WINDOW, ...stack]))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(CODE_COLOURS.flatMap((name) => ['--window-bg', '--window-chrome'].map((background) => [name, background])))(
    'in a chat code block, %s on %s meets WCAG AA',
    (text, background) => {
      expect(contrast(hexOf(text, [WINDOW, ...stack]), hexOf(background, [WINDOW, ...stack]))).toBeGreaterThanOrEqual(4.5);
    },
  );

  it.each(STICKY_TONES)("a %s sticky note's ink meets WCAG AA on it", (tone) => {
    expect(contrast(hexOf(`--sticky-${tone}-ink`, stack), hexOf(`--sticky-${tone}`, stack))).toBeGreaterThanOrEqual(4.5);
  });

  // Text in any slot may sit on any fill, the tile's too: each pair meets AA.
  it.each(COLOR_SLOTS.flatMap((slot) => ['--raised', ...SHAPE_FILL_TOKENS].map((fill) => [`--shape-ink-${slot}`, fill])))(
    "a shape's text %s on its fill %s meets WCAG AA",
    (text, fill) => {
      expect(contrast(hexOf(text, stack), hexOf(fill, stack))).toBeGreaterThanOrEqual(4.5);
    },
  );

  // A frozen tile's frost: its kind's colour in its corners over its fill, as the CSS layers them. All its text is drawn
  // in --text there, and its mark, a glyph, in its kind's ink, held to 3:1. An exited tile's error is in red: AA too.
  describe.each([
    { kind: 'paused', fill: '--frost-fill', frost: '--frost', corner: '--state-hibernated', mark: '--frost-mark' },
    { kind: 'scheduled', fill: '--frost-scheduled-fill', frost: '--frost-scheduled', corner: '--state-scheduled', mark: '--frost-scheduled-mark' },
    { kind: 'done', fill: '--frost-done-fill', frost: '--frost-done', corner: '--muted', mark: '--frost-done-mark' },
    { kind: 'exited', fill: '--frost-exited-fill', frost: '--frost-exited', corner: '--warning', mark: '--frost-exited-mark' },
  ])('on a $kind tile at its densest frost', ({ kind, fill, frost, corner, mark }) => {
    const frostPeak = () => {
      const share = new RegExp(`^color-mix\\(in srgb, var\\(${corner}\\) ([\\d.]+)%, transparent\\)$`).exec(([...stack, ':root'].map((scope) => scopes.get(scope)?.get(frost)).find((value) => value !== undefined) ?? '').trim());
      expect(share, `${frost} is ${corner} at a share, over nothing`).not.toBeNull();
      return mix(hexOf(corner, stack), hexOf(fill, stack), Number(share![1]) / 100);
    };
    it('its text meets WCAG AA', () => {
      expect(contrast(hexOf('--text', stack), frostPeak())).toBeGreaterThanOrEqual(4.5);
    });
    it('its mark reads at 3:1', () => {
      expect(contrast(hexOf(mark, stack), frostPeak())).toBeGreaterThanOrEqual(3);
    });
    it.runIf(kind === 'exited')('its red word and error line meet WCAG AA', () => {
      expect(contrast(hexOf('--frost-exited-ink', stack), frostPeak())).toBeGreaterThanOrEqual(4.5);
    });
  });

  // Toned down, the four frosts still differ by more than their glyphs: each pair of fills is apart to the eye side by
  // side (ΔE 1.5; the dimmest dark packs leave the blue no more room and keep AA), as well as by glyph and edge.
  it('tells the four frosts apart by their fills', () => {
    const fills = ['--frost-fill', '--frost-scheduled-fill', '--frost-done-fill', '--frost-exited-fill'].map((fill) => [fill, hexOf(fill, stack)] as const);
    for (const [i, [a, one]] of fills.entries()) {
      for (const [b, other] of fills.slice(i + 1)) expect(deltaE(one, other), `${a} and ${b}`).toBeGreaterThanOrEqual(1.5);
    }
  });

  // In the Settings window, an unchecked switch's track, a box's and a field's edge are the muted text mixed into the box.
  it.each(['--raised', '--panel'])("the Settings window's switch tracks and field edges read at 3:1 on %s", (surface) => {
    const share = shareOf('--settings-control-edge-mix', []);
    const edge = mix(hexOf('--muted', stack), hexOf('--raised', stack), share);
    expect(contrast(edge, hexOf(surface, stack))).toBeGreaterThanOrEqual(3);
  });

  it.each(COLOR_SLOTS.map((slot) => `--paint-${slot}`))('%s reads at 3:1 on the desk, as a line or large text must', (paint) => {
    expect(contrast(hexOf(paint, stack), hexOf('--surface', stack))).toBeGreaterThanOrEqual(3);
  });

  // The fill the CSS declares is the paper colour over the panel; this suite computes it the same way, so the two can't drift.
  const noteMix = () => shareOf('--agent-note-fill-mix', stack);
  const noteFill = () => {
    expect(scopes.get(':root')!.get('--agent-note-fill')).toBe('color-mix(in srgb, var(--agent-note-paper) var(--agent-note-fill-mix), var(--panel))');
    return mix(hexOf('--agent-note-paper', stack), hexOf('--panel', stack), noteMix());
  };
  const declared = (name: string) => shareOf(name, stack);

  // The card's text, muted text and links are the theme's own, or the same colours made readable on a pack's paper fill.
  it.each(['--agent-note-ink', '--agent-note-ink-muted', '--agent-note-ink-link'])("an agent note's card keeps %s at WCAG AA on its fill", (ink) => {
    expect(contrast(hexOf(ink, stack), noteFill())).toBeGreaterThanOrEqual(4.5);
  });

  it("an agent note's `code` chip and rules stay visible on the card, and its code text at AA on the chip", () => {
    const [fill, ink] = [noteFill(), hexOf('--agent-note-ink', stack)];
    const chip = mix(ink, fill, declared('--agent-note-code-mix'));
    expect(contrast(chip, fill)).toBeGreaterThanOrEqual(1.1);
    expect(contrast(mix(ink, fill, declared('--agent-note-rule-mix')), fill)).toBeGreaterThanOrEqual(1.1);
    expect(contrast(ink, chip)).toBeGreaterThanOrEqual(4.5);
  });

  // The bubble sits on the desk or in a zone's well: its hairline edge shows where it ends on either (WCAG's 3:1 for a
  // shape's edge), at the zone's default tint, whatever the zone's colour.
  it.each(ZONE_COLORS)("keeps an agent note's bubble edge at 3:1 on the desk and on a %s well", (zone) => {
    const edge = mix(hexOf('--agent-note-ink-muted', stack), noteFill(), declared('--agent-note-bubble-edge-mix'));
    expect(scopes.get(':root')!.get('--agent-note-bubble-edge')).toBe('color-mix(in srgb, var(--agent-note-ink-muted) var(--agent-note-bubble-edge-mix), var(--agent-note-fill))');
    const surface = hexOf('--surface', stack);
    for (const board of [surface, mix(zone, surface, declared('--zone-fill-mix'))]) expect(contrast(edge, board)).toBeGreaterThanOrEqual(3);
  });

  it('keeps its note fill apart from its tile', () => {
    expect(contrast(noteFill(), hexOf('--raised', stack))).toBeGreaterThanOrEqual(NOTE_TILE_RATIO - 0.001);
  });
});

// A zone's tab: the zone's colour lightly mixed into the tile, with its name in ink and its tools in the
// softer ink, readable whatever the zone's colour. A pack's inks are the pack's, so they get its room.
describe.each(THEME_SCOPES)("a zone's tab in the $id theme", ({ stack, family, scheme }) => {
  const share = (name: string) => shareOf(name, stack);
  const tab = (zone: string) => mix(zone, hexOf('--raised', stack), share('--zone-tab-mix'));
  const bar = family === undefined ? 4.5 : 4.5 - PACK_INK_ROOM;

  it.each(ZONE_COLORS)('keeps its name and its tools readable on a %s tab', (zone) => {
    expect(contrast(hexOf('--text', stack), tab(zone))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(hexOf('--text-soft', stack), tab(zone))).toBeGreaterThanOrEqual(bar);
  });

  it.runIf(scheme === 'dark').each(ZONE_COLORS)("outlines a %s zone's colour square so it stands out on its tab", (zone) => {
    const outline = mix(hexOf('--text', stack), zone, share('--zone-dot-edge-mix'));
    expect(contrast(outline, tab(zone))).toBeGreaterThanOrEqual(3);
  });

  it.runIf(scheme !== 'dark')('draws no outline round the colour square', () => {
    expect(share('--zone-dot-edge-mix')).toBe(0);
  });

  it.each(ZONE_COLORS)("keeps a clone's progress apart from its track on a %s tab", (zone) => {
    const [ink, track] = [hexOf('--text', stack), mix(hexOf('--text', stack), tab(zone), 0.18)];
    expect(scopes.get(':root')!.get('--clone-fill')).toBe('var(--text)');
    expect(scopes.get(':root')!.get('--clone-track')).toBe('color-mix(in srgb, var(--text) 18%, transparent)');
    expect(contrast(ink, track)).toBeGreaterThanOrEqual(3);
  });

  it("tints the zone's fill over the desk, lighter in a dark theme", () => {
    expect(share('--zone-fill-mix')).toBe(scheme === 'dark' ? 0.06 : 0.08);
  });
});

/** The app's own looks, not a theme pack's. */
const OWN_LOOKS = new Set(THEME_SCOPES.filter(({ family }) => family === undefined).map(({ id }) => id));

/** What a control that shows the focus colour sits on: the desk, a card, a panel, a row under the pointer, a picked or toned one. */
const FOCUS_SURFACES = ['--surface', '--raised', '--panel', '--hover', '--pressed', '--accent-soft', '--accent-faint', '--toggle-on', '--tag', '--ask', '--warning-soft', '--danger-soft', '--whiteboard-paper'];

// Focus is a mark, not text, so WCAG holds it to 3:1 on what it sits on.
describe.each(THEME_SCOPES)('the focus colour in the $id look', ({ stack }) => {
  it.each(FOCUS_SURFACES)('reads at 3:1 on %s', (surface) => {
    expect(contrast(hexOf('--focus', stack), hexOf(surface, stack))).toBeGreaterThanOrEqual(3);
  });

  it.each(ZONE_COLORS)("reads at 3:1 on a %s zone's tab", (zone) => {
    expect(contrast(hexOf('--focus', stack), mix(zone, hexOf('--raised', stack), shareOf('--zone-tab-mix', stack)))).toBeGreaterThanOrEqual(3);
  });
});

// A pack's session window keeps the app's own focus colour on the pack's terminal well, so only the app's looks are held here.
describe.each(THEME_SCOPES.filter(({ id }) => OWN_LOOKS.has(id)))('the focus colour in the session window in the $id look', ({ stack }) => {
  it.each(['--surface', '--raised', '--hover', '--pressed'])('reads at 3:1 on %s', (surface) => {
    expect(contrast(hexOf('--focus', [WINDOW, ...stack]), hexOf(surface, [WINDOW, ...stack]))).toBeGreaterThanOrEqual(3);
  });
});

// A toast is a light chip on a dark desk, so the colour lifted for dark cards would fade on it.
describe.each(THEME_SCOPES.filter(({ scheme }) => scheme === 'dark'))("the focus colour on a toast in the $id theme", ({ scope, stack }) => {
  it.each(['--inverse', '--inverse-raised'])('reads at 3:1 on %s', (surface) => {
    expect(contrast(hexOf('--focus', [`${scope} .ui-toast`, ...stack]), hexOf(surface, stack))).toBeGreaterThanOrEqual(3);
  });
});

/** The message box, left to its halo and its caret, as a coloured edge would be a chat look's own choice. Its halo is the 30% one wherever a look dresses it: a session window and the Captain's panel. On a huddle's board, where none does, it has an edge too. */
const HALO_ALONE = new Set(['.composer-field:focus-within']);

/**
 * Each focus rule in the stylesheets that marks focus in the accent, or by a soft halo with no line in the focus colour,
 * as file:line. --focus-edge is fainter than --focus, so it counts only as a text field's edge, never as a ring.
 */
function faintFocusMarks(sheets: [file: string, css: string][]): string[] {
  const found: string[] = [];
  for (const [file, css] of sheets) {
    postcss.parse(css).walkRules(/:focus/, (rule) => {
      const marks: postcss.Declaration[] = [];
      rule.each((node) => {
        if (node.type === 'decl' && /^(outline|border|box-shadow)/.test(node.prop)) marks.push(node);
      });
      const accent = marks.some(({ value }) => /var\(--(app-|window-)?accent/.test(value));
      const soft = marks.some(({ prop, value }) => /--(shadow-focus|focus-halo|shadow-picked)\b/.test(value) || (!prop.startsWith('border') && value.includes('var(--focus-edge)')));
      const clear = marks.some(({ prop, value }) => /var\(--(window-)?focus\)/.test(value) || (prop.startsWith('border') && value.includes('var(--focus-edge)')));
      const selector = rule.selector.replace(/\s+/g, ' ');
      if (accent || (soft && !clear && !HALO_ALONE.has(selector))) found.push(`${file}:${rule.source?.start?.line} ${selector}`);
    });
  }
  return found;
}

describe('a control that has the keyboard', () => {
  it("has an edge in the focus colour when it is the message box on a huddle's board, which no chat look dresses", () => {
    const marks: string[] = [];
    postcss.parse(read('app.css')).walkRules('.huddle-board-composer .composer-field:focus-within', (rule) => rule.walkDecls('border-color', ({ value }) => void marks.push(value)));
    expect(marks).toEqual(['var(--focus)']);
  });

  it('is marked in the shared focus colour, never in the accent or by a soft halo alone', () => {
    expect(faintFocusMarks(sourceFiles().filter((file) => file.endsWith('.css')).map((file) => [file, read(file)]))).toEqual([]);
  });

  it.each([
    '.a:focus-visible { outline: 2px solid var(--accent); }',
    '.a:focus { border-color: var(--accent-strong); }',
    '.a:focus-within { border-color: var(--window-accent); box-shadow: var(--shadow-focus); }',
    '.a:is(:hover, :focus-visible) { border-color: var(--accent); }',
    '.a:focus { outline: none; box-shadow: var(--shadow-focus); }',
    '.a:focus-within { box-shadow: var(--shadow-focus), var(--shadow-tile); }',
    '.a:focus-visible { box-shadow: 0 0 0 3px var(--focus-halo); }',
    '.a:focus-visible { box-shadow: var(--shadow-picked); }',
    '.a:focus-visible { outline: 2px solid var(--focus-edge); }',
  ])('is caught when its mark is faint: %s', (css) => {
    expect(faintFocusMarks([['x.css', css]])).toHaveLength(1);
  });

  it.each([
    '.a:focus-visible { outline: var(--focus-ring-width) solid var(--focus); }',
    '.a:focus { border-color: var(--focus-edge); box-shadow: var(--shadow-focus); }',
    '.a:focus-within { border-color: var(--window-focus); box-shadow: var(--shadow-focus); }',
    '.a:focus { outline: none; }',
    '.a:hover { border-color: var(--accent); }',
  ])('passes when its mark is clear, or it has none: %s', (css) => {
    expect(faintFocusMarks([['x.css', css]])).toEqual([]);
  });
});

/** Whether a control of `parts` (its class, attributes and states, as selectors write them) matches `selector`. */
function matchesControl(selector: string, parts: ReadonlySet<string>): boolean {
  const listed = (list: string) => list.split(',').some((part) => parts.has(part.trim()));
  const [any, none] = [[...selector.matchAll(/:is\(([^)]*)\)/g)], [...selector.matchAll(/:not\(([^)]*)\)/g)]];
  const plain = selector.replace(/:(?:is|not)\([^)]*\)/g, '').match(/\.[\w-]+|\[[^\]]+\]|:[\w-]+/g) ?? [];
  return !/\s/.test(selector.replace(/\([^)]*\)/g, '')) && plain.every((part) => parts.has(part)) && any.every(([, list]) => listed(list!)) && !none.some(([, list]) => listed(list!));
}

/** What ui.css gives `property` on a control of `parts`: the heaviest rule that matches, the last of equals. */
function uiValue(property: string, parts: ReadonlySet<string>): string | undefined {
  let won: { weight: number; value: string } | undefined;
  postcss.parse(read('ui/ui.css')).walkDecls(property, (decl) => {
    if (decl.parent?.type !== 'rule' || decl.parent.parent?.type !== 'root') return;
    for (const selector of (decl.parent as postcss.Rule).selectors) {
      if (!matchesControl(selector, parts)) continue;
      // Every part here is a class, an attribute or a state, and weighs the same; `:is()` and `:not()` as one of theirs.
      const weight = selector.replace(/\([^)]*\)/g, '').match(/\.|\[|:/g)!.length;
      if (won === undefined || weight >= won.weight) won = { weight, value: decl.value };
    }
  });
  return won?.value;
}

describe('a toggle while it is on', () => {
  const variants = ['primary', 'secondary', 'ghost', 'danger'].map((variant) => ['.ui-button', `[data-variant='${variant}']`]);
  const controls = [...variants, ['.ui-tool']];

  it.each(controls.flatMap((control) => [[], [':hover'], [':hover', ':active']].map((states) => [[...control, ...states].join(''), [...control, ...states]] as const)))(
    'keeps the pressed fill and ink: %s',
    (_name, parts) => {
      const on = new Set([...parts, "[aria-pressed='true']"]);
      expect([uiValue('background', on), uiValue('color', on)]).toEqual(['var(--toggle-on)', 'var(--toggle-on-ink)']);
    },
  );

  it('takes the hover fill again once it is off', () => {
    expect(uiValue('background', new Set(['.ui-button', "[data-variant='primary']", ':hover']))).toBe('var(--primary-hover)');
    expect(uiValue('background', new Set(['.ui-tool', ':hover']))).toBe('var(--hover)');
  });
});

// A tile at rest on the minimap: the theme's ink over its zone's wash, so it shows on every zone's colour, a grey one
// too, and the orange of one that waits still stands apart from it.
describe.each(THEME_SCOPES)('a tile on the minimap in the $id look', ({ id, stack }) => {
  const own = OWN_LOOKS.has(id);
  const share = (name: string) => shareOf(name, stack);
  const [surface, raised, ink, waiting] = [hexOf('--surface', stack), hexOf('--raised', stack), hexOf('--text', stack), hexOf('--state-waiting', stack)];
  const glassMix = Number.parseFloat(/var\(--raised\) (\d+)%/.exec(scopes.get(':root')!.get('--minimap-glass')!)![1]!) / 100;
  const zoneAt = (fill: number) => ZONE_COLORS.map((zone) => mix(zone, surface, fill));
  /** The map's ground, over each thing that can show through its glass: the desk, a tile, a zone of any colour. */
  const grounds = [surface, raised, ...zoneAt(share('--zone-fill-mix'))].map((behind) => mix(raised, behind, glassMix));
  const tileOn = (under: string) => mix(ink, under, share('--minimap-tile-mix'));
  const lowest = (under: readonly string[]) => Math.min(...under.map((each) => contrast(tileOn(each), each)));
  // A pack's ink is the pack's, and some are soft, so a pack gets a little room.
  const bar = own ? 2 : 1.7;

  it('is drawn in the ink', () => {
    expect(scopes.get(':root')!.get('--minimap-tile')).toBe('color-mix(in srgb, var(--text) var(--minimap-tile-mix), transparent)');
  });

  it.each(ZONE_COLORS)('shows on a %s zone, and less than one that waits, whatever is behind the glass', (zone) => {
    const washes = grounds.map((ground) => mix(zone, ground, share('--minimap-zone-fill')));
    expect(lowest(washes)).toBeGreaterThanOrEqual(bar);
    for (const wash of washes) {
      expect(deltaE(tileOn(wash), waiting)).toBeGreaterThanOrEqual(20);
      // One that waits is the louder: further from the zone's wash than a tile at rest is.
      expect(deltaE(waiting, wash) / deltaE(tileOn(wash), wash)).toBeGreaterThanOrEqual(own ? 1.5 : 1.15);
    }
  });

  it('shows outside any zone', () => {
    expect(lowest(grounds)).toBeGreaterThanOrEqual(bar);
  });

  it.runIf(own)("shows over a zone filled to the slider's greatest (40%)", () => {
    const washes = zoneAt(0.4).flatMap((behind) => ZONE_COLORS.map((zone) => mix(zone, mix(raised, behind, glassMix), share('--minimap-zone-fill'))));
    expect(lowest(washes)).toBeGreaterThanOrEqual(2);
  });
});

// The light theme keeps xterm's own palette; a theme that brings its own makes every colour but black, a background
// colour more than a text one, readable on its terminal's well.
describe.each(OVERRIDES)("the $id theme's terminal palette", ({ scope }) => {
  it.each(ANSI_COLOURS.filter((name) => name !== '--ansi-black'))('%s meets WCAG AA on the well', (name) => {
    expect(contrast(hexOf(name, [WINDOW, scope]), hexOf('--window-bg', [WINDOW, scope]))).toBeGreaterThanOrEqual(4.5);
  });
});

// What the chat draws beyond the window's controls: thinking, limits, removed lines and notices.
const CHAT_PAIRS = [
  ['--window-think', '--window-bg'],
  ['--window-limit', '--window-bg'],
  ['--window-removed', '--window-bg'],
  ['--window-ink', '--window-limit-soft'],
  ['--window-chat-you-ink', '--window-chat-you'],
  ['--window-ink', '--window-composer'],
  ['--window-ink', '--window-field'],
  ['--window-ink-soft', '--window-field'],
  ['--text', '--pressed'],
  // The strip over a light chat's side: the open tab, and the rest.
  ['--window-ink', '--window-bg'],
  ['--window-ink-soft', '--window-panel'],
];

/** The aliases :root works out from the window's literals, which a scope that re-points the literals must work out again. */
const WINDOW_ALIASES = ['--window-chat-agent', '--window-panel', '--window-divider-hover', '--window-pressed', '--window-think', '--window-limit', '--window-limit-soft', '--window-removed'];

describe("another agent's message in the chat", () => {
  const rules: { selectors: string[]; decls: Map<string, string> }[] = [];
  for (const file of ['app.css', 'session/chat-looks.css']) {
    postcss.parse(read(file)).walkRules((rule) => {
      const decls = new Map<string, string>();
      rule.each((node) => void (node.type === 'decl' && decls.set(node.prop, node.value)));
      if (rule.parent?.type === 'root') rules.push({ selectors: rule.selectors, decls });
    });
  }
  /** What the rules whose selector ends in `target` set `prop` to, in order. */
  const setBy = (target: string, prop: string) =>
    rules.filter(({ selectors, decls }) => decls.has(prop) && selectors.some((each) => each.endsWith(target))).map(({ decls }) => decls.get(prop)!);
  const share = Number(/^color-mix\(in srgb, var\(--sender\) (\d+)%, var\(--window-bg\)\)$/.exec(setBy('.chat-agent-bubble', 'background')[0]!)?.[1]) / 100;
  /** The colours a sender's message can be drawn in: an agent's, and the board's own. */
  const senders = rules.filter(({ selectors }) => selectors.some((each) => /^\.chat-agent(\[|$)/.test(each))).flatMap(({ decls }) => [...decls].filter(([name]) => name === '--sender').map(([, value]) => /^var\((--[\w-]+)\)$/.exec(value)![1]!));
  /** Where a chat is drawn: matching the app, as a dark window, light, and the Captain's panel. */
  const CHATS: [name: string, scopes: string[]][] = [
    ['matching', ["[data-page-theme='match']", WINDOW]],
    ['dark', [WINDOW]],
    ['light', ["[data-page-theme='light']", WINDOW]],
    ["Captain's", ['.master-panel-chat']],
  ];

  it('has Show all and Show less in its ink', () => {
    expect([...setBy('.chat-more', 'color'), ...setBy('.chat-agent-more', 'color')]).toEqual(['inherit']);
  });

  it('is drawn in no colour a theme leaves as it is', () => {
    const read = rules
      .filter(({ selectors }) => selectors.some((each) => /\.chat-agent(?![\w]|-figure)/.test(each)))
      .flatMap(({ decls }) => [...decls].filter(([prop]) => /^(--sender|color|background|border(-color)?)$/.test(prop)))
      .flatMap(([, value]) => [...value.matchAll(/var\((--[\w-]+)\)/g)].map((match) => match[1]!))
      .filter((name) => name !== '--sender' && !/^--(space|radius)/.test(name));
    expect(read.length).toBeGreaterThan(0);
    const fixed = [...new Set(read)].filter((name) => new Set(THEME_SCOPES.map(({ stack }) => hexOf(name, ["[data-page-theme='match']", WINDOW, ...stack]))).size === 1);
    expect(fixed).toEqual([]);
  });

  describe.each(CHATS)('in a %s chat', (_name, chat) => {
    it.each(THEME_SCOPES)('reads on its bubble, and apart from the page, in the $id look', ({ stack: look }) => {
      const stack = [...chat, ...look];
      const [page, ink] = [hexOf('--window-bg', stack), hexOf('--window-ink', stack)];
      for (const sender of senders) {
        const bubble = mix(hexOf(sender, stack), page, share);
        for (const target of ['.chat-agent-bubble', '.chat-agent-aside']) {
          expect(contrast(hexOf(/--[\w-]+/.exec(setBy(target, 'color')[0]!)![0], stack), bubble), `${target} ${sender}`).toBeGreaterThanOrEqual(4.5);
        }
        expect(deltaE(bubble, page), sender).toBeGreaterThan(2);
        expect(deltaE(bubble, hexOf('--window-chat-you', stack)), `${sender}, by the user's`).toBeGreaterThan(2);
        // The kind's icon, on its tag.
        expect(contrast(hexOf(sender, stack), page), sender).toBeGreaterThanOrEqual(3);
      }
      expect(setBy('.chat-agent-kind', 'background')).toEqual(['var(--window-bg)']);
      expect(setBy('.chat-agent-kind', 'color')).toEqual(['var(--window-ink)']);
      expect(contrast(ink, page)).toBeGreaterThanOrEqual(4.5);
    });
  });

  it("has the user's bubble's padding, corners and text size in every look, its tail on the other side", () => {
    for (const prop of ['padding', 'font-size']) expect(setBy('.chat-agent-bubble', prop), prop).toEqual(setBy('.chat-user', prop));
    const corners = (target: string) => setBy(target, 'border-radius').map((value) => resolve(/--[\w-]+/.exec(value)![0], [':root'], 0).split(' '));
    const mirrored = corners('.chat-user').map(([topLeft, topRight, bottomRight, bottomLeft]) => [topRight, topLeft, bottomLeft, bottomRight]);
    expect(mirrored.length).toBeGreaterThan(1);
    expect(corners('.chat-agent-bubble')).toEqual(mirrored);
    // The same looks too: a look only the user's bubble is given would leave the agent's behind.
    const looks = (target: string) => rules.filter(({ decls }) => decls.has('padding')).flatMap(({ selectors }) => selectors.filter((each) => each.endsWith(` ${target}`)));
    expect(looks('.chat-user').length).toBeGreaterThan(0);
    expect(looks('.chat-agent-bubble')).toEqual(looks('.chat-user').map((each) => each.replace(/\.chat-user$/, '.chat-agent > .chat-agent-bubble')));
  });
});

// A chat the user chose light: the window's controls, the chat and its code read as well on the pale page.
describe('the light chat view', () => {
  it('paints its own page from the window background, as the dark window behind it is not light', () => {
    const painted = new Set<string>();
    postcss.parse(read('app.css')).walkRules((rule) => {
      rule.walkDecls('background', (decl) => {
        if (decl.value === 'var(--window-bg)') for (const each of rule.selectors) painted.add(each);
      });
    });
    expect(painted.has(".session-chat-view[data-page-theme='light']")).toBe(true);
    expect(painted.has(".session-chat-view[data-page-theme='match']")).toBe(true);
  });

  const LIGHT_CHAT = "[data-page-theme='light']";
  const stack = [LIGHT_CHAT, WINDOW, ':root'];

  it.each([...WINDOW_PAIRS, ...CHAT_PAIRS])('%s on %s meets WCAG AA', (text, background) => {
    expect(contrast(hexOf(text, stack), hexOf(background, stack))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(CODE_COLOURS.flatMap((name) => ['--window-bg', '--window-chrome'].map((background) => [name, background])))(
    'in a code block, %s on %s meets WCAG AA',
    (text, background) => {
      expect(contrast(hexOf(text, stack), hexOf(background, stack))).toBeGreaterThanOrEqual(4.5);
    },
  );

  it('works out the window aliases again from its own literals', () => {
    for (const name of WINDOW_ALIASES) expect(scopes.get(LIGHT_CHAT)?.has(name), name).toBe(true);
    expect(hexOf('--window-pressed', stack)).toBe(hexOf('--window-edge', stack));
  });
});

// The Captain's chat takes the app theme's roles, in every look the app can show.
describe.each(THEME_SCOPES)("the Captain's chat in the $id look", ({ stack: look }) => {
  const stack = ['.master-panel-chat', ...look];

  it.each([...WINDOW_PAIRS, ...CHAT_PAIRS].filter(([text, background]) => !['--text', '--text-soft', '--muted', '--placeholder', '--on-primary', '--danger'].includes(text!) || background!.startsWith('--window')))(
    '%s on %s meets WCAG AA',
    (text, background) => {
      expect(contrast(hexOf(text!, stack), hexOf(background!, stack))).toBeGreaterThanOrEqual(4.5);
    },
  );

  it.each(CODE_COLOURS.flatMap((name) => ['--window-bg', '--window-panel'].map((background) => [name, background])))(
    'in a code block, %s on %s meets WCAG AA',
    (text, background) => {
      expect(contrast(hexOf(text!, stack), hexOf(background!, stack))).toBeGreaterThanOrEqual(4.5);
    },
  );

  it('works out the window aliases again from its own literals', () => {
    for (const name of WINDOW_ALIASES) expect(scopes.get('.master-panel-chat')?.has(name), name).toBe(true);
  });

  it("marks the message box's focus as a session window's matching chat does", () => {
    const matching = ["[data-page-theme='match']", WINDOW, ...look];
    for (const name of ['--focus-halo', '--shadow-focus']) expect(resolve(name, [...stack, ':root'], 0), name).toBe(resolve(name, [...matching, ':root'], 0));
  });
});

// A chat that matches the app sits inside the dark window but reads the app theme's roles, in every look.
describe.each(THEME_SCOPES)('the matching chat in the $id look', ({ stack: look }) => {
  const stack = ["[data-page-theme='match']", WINDOW, ...look];

  // The app's own roles (a muted label on its hover fill) are the app's to hold; the chat's own are held here.
  const OWN = [...WINDOW_PAIRS, ...CHAT_PAIRS].filter(([text, background]) => !['--text', '--text-soft', '--muted', '--placeholder', '--on-primary', '--danger'].includes(text!) || background!.startsWith('--window'));

  it.each(OWN)('%s on %s meets WCAG AA', (text, background) => {
    expect(contrast(hexOf(text!, stack), hexOf(background!, stack))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(CODE_COLOURS.flatMap((name) => ['--window-bg', '--window-panel'].map((background) => [name, background])))(
    'in a code block, %s on %s meets WCAG AA',
    (text, background) => {
      expect(contrast(hexOf(text!, stack), hexOf(background!, stack))).toBeGreaterThanOrEqual(4.5);
    },
  );

  it("is the app theme's own page, not the window's", () => {
    expect(hexOf('--window-bg', stack)).toBe(hexOf('--raised', look));
    expect(hexOf('--text', stack)).toBe(hexOf('--text', look));
  });
});

// A document, a plan and a doc are read in the app's theme, in every look, though the window round them is dark.
describe.each(THEME_SCOPES)('a document in the $id look', ({ stack: look }) => {
  const stack = ["[data-page-theme='match']", WINDOW, ...look];
  const over = (name: string, scope: string) => resolve(name, [scope, ...stack, ':root'], 0);

  it.each([
    // But for the Terminal / Chat switch, which no document has.
    ...WINDOW_PANEL_PAIRS.filter(([, background]) => !['--window-line', '--window-edge'].includes(background!)),
    // The page, the contents beside it, the item being read, and one pointed at.
    ...['--window-bg', '--window-panel'].flatMap((background) => [['--window-ink', background], ['--window-ink-soft', background]]),
    ['--window-ink', '--window-raised'],
    // A verdict, and a finding's severity.
    ['--window-warning', '--window-notice'],
    ['--window-danger', '--window-danger-soft'],
    ['--window-added', '--window-bg'],
  ])('%s on %s meets WCAG AA', (text, background) => {
    expect(contrast(hexOf(text!, stack), hexOf(background!, stack))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['.read-view', '.doc-read'])('has its links read on the page and on a card, in %s', (scope) => {
    const [card, link] = ['--read-card', '--read-link'].map((name) => over(name, scope));
    for (const background of [card!, hexOf('--window-bg', stack)]) expect(contrast(link!, background)).toBeGreaterThanOrEqual(4.5);
  });

  it("reads through a find's marks, and on the one it shows", () => {
    const match = mix(hexOf('--accent', stack), hexOf('--window-bg', stack), shareOf('--find-match-mix', stack));
    expect(contrast(hexOf('--window-ink', stack), match)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(hexOf('--on-accent', stack), hexOf('--find-match-active', stack))).toBeGreaterThanOrEqual(4.5);
  });

  it("shows a contents mark, its tick cut out of it, and a finding's dot", () => {
    for (const name of ['--window-focus', '--window-danger', '--window-warning']) expect(contrast(hexOf(name, stack), hexOf('--window-panel', stack)), name).toBeGreaterThanOrEqual(3);
  });

});

// The Review and PR tabs are read in the app's theme too, in every look.
describe.each(THEME_SCOPES)('a review or a pull request in the $id look', ({ stack: look }) => {
  const stack = ['.review-page', "[data-page-theme='match']", WINDOW, ...look];

  it.each([
    // The controls, the diff, the rounds and the findings, but for the Terminal / Chat switch, which neither has.
    ...WINDOW_PAIRS,
    ...WINDOW_PANEL_PAIRS.filter(([, background]) => !['--window-line', '--window-edge'].includes(background!)),
    // A diff's lines and their numbers, in a pull request and in a review's code.
    ...['--diff-added-row', '--diff-removed-row', '--diff-jumped-row'].flatMap((row) => [['--text', row], ['--text-soft', row]]),
    // The state chips, and a code block's inline code.
    ['--text-soft', '--hover'],
    ['--window-chat-you-ink', '--window-chat-you'],
    ['--danger', '--danger-soft'],
    // Line counts and a check's link.
    ...['--window-added', '--danger', '--window-code-title'].flatMap((text) => ['--raised', '--surface'].map((background) => [text, background])),
    // Approve and merge.
    ['--on-primary', '--success-fill'],
    ['--window-ink', '--window-raised'],
    // Links and chips, the severity badges, line counts and what a press came to.
    ...['--accent-ink', '--success', '--state-failed-ink', '--state-waiting-ink'].flatMap((text) => ['--raised', '--surface'].map((background) => [text, background])),
    ['--raised', '--state-failed'],
    ['--raised', '--state-waiting-ink'],
    ['--accent-ink', '--accent-soft'],
    ['--success', '--success-soft'],
    ['--state-failed-ink', '--state-failed-soft'],
    ['--text-soft', '--state-failed-soft'],
    ['--text-soft', '--state-waiting-soft'],
    ['--state-waiting-ink', '--state-waiting-soft'],
    // A callout or a note in a tone.
    ...['blue', 'green', 'violet', 'teal'].map((tone) => ['--text-soft', `--shape-fill-${tone}`]),
  ])('%s on %s meets WCAG AA', (text, background) => {
    expect(contrast(hexOf(text!, stack), hexOf(background!, stack))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['blue', 'green', 'violet', 'teal'])("draws a %s callout's icon at the 3:1 a graphic needs", (tone) => {
    expect(contrast(hexOf(`--shape-ink-${tone}`, stack), hexOf(`--shape-fill-${tone}`, stack))).toBeGreaterThanOrEqual(3);
  });

  it.each(['--window-added', '--danger', '--checks-pending', '--muted'])("draws a check's icon, %s, at 3:1", (icon) => {
    expect(contrast(hexOf(icon, stack), hexOf('--raised', stack))).toBeGreaterThanOrEqual(3);
  });

  it.each(['--finding-mark', '--finding-mark-failed', '--finding-mark-waiting'])('draws %s at 3:1 on a plain, an added and a deleted line', (mark) => {
    const colour = /#[0-9a-f]{6}$/i.exec(resolve(mark, ['.pr-diff', ...stack, ':root'], 0))![0];
    for (const line of ['--window-bg', '--diff-added-row', '--diff-removed-row']) expect(contrast(colour, hexOf(line, stack)), line).toBeGreaterThanOrEqual(3);
  });

  it('has tints that show on the page, and an added line apart from a removed one', () => {
    const [page, added, removed, jumped] = ['--raised', '--diff-added-row', '--diff-removed-row', '--diff-jumped-row'].map((name) => hexOf(name, stack)) as [string, string, string, string];
    for (const tint of [added, removed, jumped]) expect(deltaE(tint, page)).toBeGreaterThanOrEqual(4);
    expect(deltaE(added, removed)).toBeGreaterThanOrEqual(4);
  });

  // By its lines over and under it: in some packs its fill is nearly an added line's.
  it('draws the lines along the row jumped to at 3:1, on it and on any row beside it', () => {
    for (const row of ['--raised', '--diff-added-row', '--diff-removed-row', '--diff-jumped-row', '--window-diff-hunk']) expect(contrast(hexOf('--accent-ink', stack), hexOf(row, stack)), row).toBeGreaterThanOrEqual(3);
  });

  it.each(['--finding-mark', '--finding-mark-failed', '--finding-mark-waiting'])('keeps %s at 3:1 on the line jumped to', (mark) => {
    const colour = /#[0-9a-f]{6}$/i.exec(resolve(mark, ['.pr-diff', ...stack, ':root'], 0))![0];
    expect(contrast(colour, hexOf('--diff-jumped-row', stack))).toBeGreaterThanOrEqual(3);
  });

  it.each([".pr-view[data-page-theme='match']", ".review-blocks-gallery-column[data-page-theme='match']"])('gives %s the same tints', (scope) => {
    expect(scopes.get(scope)).toEqual(scopes.get('.review-page'));
  });
});

// The window round a tab is dark, so a light page that sets no colour of its own would inherit pale text.
describe("a window's tab in the app's theme", () => {
  const inks = new Set<string>();
  postcss.parse(read('app.css')).walkRules((rule) => {
    rule.walkDecls('color', ({ value }) => {
      if (value === 'var(--text)') for (const each of rule.selectors) inks.add(each);
    });
  });

  // Read from the components, so a tab added later is held to it too. Galleries aside: they draw inside a page of their own.
  const tabs = new Set(
    readdirSync(here, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.tsx') && !file.endsWith('Gallery.tsx'))
      .flatMap((file) => [...read(file).matchAll(/className="([\w -]+)"[^<>]*? data-page-theme="match"/g)].map(([, classes]) => classes!)),
  );
  // In the sidebar, which is in the app's theme already.
  tabs.delete('shelf-shells');

  it('finds the tabs', () => {
    expect([...tabs]).toEqual(expect.arrayContaining(['todo-tab', 'web-view', 'simulator-tab', 'session-side-view', 'doc-viewer', 'review-page', 'pr-view gate-view']));
  });

  it.each([...tabs])('sets its own text colour on %s', (classes) => {
    expect(classes.split(' ').some((name) => inks.has(`.${name}`))).toBe(true);
  });
});

// The Gate, To-do, Web and Simulator tabs, and a view beside the panes, in the app's theme too.
describe.each(THEME_SCOPES)("the rest of a window's tabs in the $id look", ({ stack: look }) => {
  const match = ["[data-page-theme='match']", WINDOW, ...look];
  // An agent expanded on a huddle's Board beside the panes: its terminal is dark in every theme.
  it("keeps the window's own colours inside a view beside the panes", () => {
    const inside = [WINDOW, '.session-side-view > :not([data-page-theme])', '.session-side-view', ...match];
    const repointed = [...scopes.get("[data-page-theme='match']")!.keys()].filter((name) => name.startsWith('--window-'));
    expect(repointed).toContain('--window-bg');
    for (const name of repointed) expect(resolve(name, [...inside, ':root'], 0), name).toBe(resolve(name, [...look, ':root'], 0));
  });

  it.each(['--text', '--text-soft', '--danger'])("%s reads on a refused line of an agent's activity, in a side and over the window", (text) => {
    for (const stack of [match, look]) {
      const [danger, raised] = [hexOf('--danger', stack), hexOf('--raised', stack)];
      const ground = mix(danger, raised, 0.05);
      expect(contrast(hexOf(text, stack), ground)).toBeGreaterThanOrEqual(4.5);
      expect(deltaE(ground, raised), 'shows on the page').toBeGreaterThanOrEqual(2);
    }
  });

  it("marks a gate's picked step at 3:1", () => {
    expect(contrast(hexOf('--accent-ink', look), hexOf('--raised', match))).toBeGreaterThanOrEqual(3);
  });

  const GATE_TEXTS = ['--window-added', '--danger', '--muted', '--text-soft', '--text'];

  it.each(GATE_TEXTS)("%s reads on a gate's picked step", (text) => {
    expect(contrast(hexOf(text, match), mix(hexOf('--accent', match), hexOf('--raised', match), 0.05))).toBeGreaterThanOrEqual(4.5);
  });

  it.each([
    // A gate's headline, its steps' results and times, plain and pointed at, and its link.
    ...GATE_TEXTS.flatMap((text) => ['--raised', '--panel'].map((background) => [text, background])),
    ['--window-code-title', '--raised'],
    // A simulator's notes, its keyboard button on, and the steps it starts by.
    ['--warning-ink', '--warning-soft'],
    ['--text', '--warning-soft'],
    ['--accent-ink', '--accent-soft'],
    ['--accent-ink', '--raised'],
    ['--muted', '--sunken'],
  ])('%s on %s meets WCAG AA', (text, background) => {
    expect(contrast(hexOf(text!, match), hexOf(background!, match))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['.todo-tab', '.session-side-view'])("lays %s's cards on the app's own ground", (scope) => {
    const stack = [scope, ...match];
    expect(hexOf('--surface', stack)).toBe(hexOf('--surface', look));
    for (const text of ['--text', '--muted']) expect(contrast(hexOf(text, stack), hexOf('--surface', stack)), text).toBeGreaterThanOrEqual(4.5);
  });
});

describe('the token checks', () => {
  it('catch a literal in a stylesheet', () => {
    const offences = (css: string) => cssOffences('probe.css', css);
    expect(offences('.p { padding: 6px var(--space-2) }')).toEqual(['probe.css:1: padding: 6px var(--space-2)']);
    expect(offences('.p {\n  color: var(--text);\n  padding: 5px\n}')).toEqual(['probe.css:3: padding: 5px']);
    expect(offences('.p { color: teal; }')).toHaveLength(1);
    expect(offences('.p { background: color-mix(in srgb, var(--text) 50%, navy); }')).toHaveLength(1);
    expect(offences('.p { color: oklch(70% 0.1 200); border-color: hwb(0 0% 0%); }')).toHaveLength(2);
    expect(offences('.p { filter: drop-shadow(0 2px 4px var(--text)); text-shadow: 0 1px 0 var(--text); }')).toHaveLength(2);
    expect(offences('.p { animation: pop var(--motion-pop) cubic-bezier(0, 0, 1, 1); }')).toHaveLength(1);
    expect(offences('.p { animation: walk var(--motion-step) ease-in-out infinite; }')).toHaveLength(1);
    expect(offences('.p { font-family: Menlo, monospace; font-weight: 600; }')).toHaveLength(2);
    expect(offences('.p { --x: #fff; }')).toHaveLength(1);
    expect(offences('.p { z-index: 30; }')).toEqual(['probe.css:1: z-index: 30']);
  });

  it('pass what a stylesheet may write', () => {
    const offences = (css: string) => cssOffences('probe.css', css);
    expect(offences('/* was #fff, 12px */ .p { margin: calc(-1 * var(--space-1)) 0; font: inherit; line-height: 1; }')).toEqual([]);
    expect(offences('.p { animation: walk var(--motion-step) var(--ease-in-out) infinite alternate; white-space: nowrap; }')).toEqual([]);
    expect(offences('.p { border: 1px solid color-mix(in srgb, var(--zone-color) var(--zone-edge-mix), transparent); }')).toEqual([]);
    expect(offences('.p { z-index: var(--layer-dialog); } .q { z-index: 1; }')).toEqual([]);
  });

  it('catch a literal in TypeScript', () => {
    const offences = (source: string, file = 'probe.tsx') => scriptOffences(file, source);
    expect(offences(`const a = <div style={{ color: 'red' }} />;`)).toEqual([`probe.tsx:1: color: "red"`]);
    expect(offences(`const a = <circle fill="white" stroke="crimson" />;`)).toHaveLength(2);
    expect(offences(`const s = { fontSize: 12 };\nconst a = <div style={s} />;`)).toEqual(['probe.tsx:1: fontSize: 12']);
    expect(offences(`fitView({ duration: 300 });`, 'probe.ts')).toEqual(['probe.ts:1: duration: 300']);
    expect(offences(`new Terminal({ theme: { background: 'black', foreground: 'cyan' } });`, 'probe.ts')).toHaveLength(2);
    expect(offences(`const border = '1px solid #e2ddd1';`, 'probe.ts')).toHaveLength(1);
    expect(offences(`const a = <g fontFamily="system-ui" fontWeight="700" />;`)).toHaveLength(2);
    expect(offences(`const a = <div style={{ boxShadow: '0 1px 2px rgb(0 0 0 / 10%)' }} />;`)).not.toEqual([]);
  });

  it('pass what TypeScript may write', () => {
    const offences = (source: string) => scriptOffences('probe.tsx', source);
    expect(offences(`// was #fff\nconst a = <p title="Fixes PR #123">PR #123, issue #45</p>;`)).toEqual([]);
    expect(offences(`const a = <div style={{ color: "var(--text)", padding: 0, fontSize: 'var(--font-size-md)' }} />;`)).toEqual([]);
    expect(offences(`const a = <svg fill="none" stroke="currentColor"><circle style={{ fill: color }} /></svg>;`)).toEqual([]);
    expect(offences(`const t = { fontSize: tokenNumber('--font-size-md'), background: token('--window-bg') };`)).toEqual([]);
  });
});
