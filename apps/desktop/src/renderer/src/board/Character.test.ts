import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { AGENT_FACES, AGENT_PROPS } from '@agent-board/daemon/character';
import type { Agent, NeedsYouShows, Subagent } from '@agent-board/daemon/protocol';
import { agentFixture } from '../../../../../../packages/daemon/test/agent-fixture';
import { Character, Sender } from './Character';
import { CHARACTER_POSES } from './character-figures';
import { CharacterGallery, CharacterLooksGallery, CharacterStylesGallery } from './CharacterGallery';
import { HybridTile } from './HybridTile';
import { PortholeTile } from './PortholeTile';
import { QUIET_TILE } from './tile-shows';
import { restoreViewSettings } from './view-settings';
import { MAX_PERCHED } from './perch';
import type { TileData } from './tile';

const STYLES = ['bean', 'pebble', 'pixel', 'soft', 'lamp'] as const;
/** The styles whose working colour is a robot's own, not the accent. */
const ownWorkColour = (style: (typeof STYLES)[number]) => style === 'soft' || style === 'lamp';

/** What the needs-you inbox lists, as the window's setting says: a tile reads it to know whether it needs the user. */
const setting = vi.hoisted(() => ({ shows: 'explicit' as NeedsYouShows }));
vi.mock('../needs-you-setting', () => ({ useNeedsYouShows: () => setting.shows }));
afterEach(() => {
  setting.shows = 'explicit';
});

interface Drawn {
  attributes: Record<string, string>;
  /** The markup inside it. */
  drawing: string;
}

/** The characters in rendered markup, in order. Characters are `<svg>`s with no `<svg>` inside them. */
function charactersIn(html: string): Drawn[] {
  return [...html.matchAll(/<svg([^>]*data-testid="character"[^>]*)>(.*?)<\/svg>/g)].map(([, attributes, drawing]) => ({
    attributes: Object.fromEntries([...attributes!.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name!, value!])),
    drawing: drawing!,
  }));
}

const pick = (characters: Drawn[], ...names: string[]) => characters.map((c) => names.map((name) => c.attributes[name]));

describe('the character gallery', () => {
  const gallery = charactersIn(renderToStaticMarkup(createElement(CharacterGallery)));

  it('shows the poses a subagent can strike, and its page shows them all', () => {
    expect(CHARACTER_POSES.slice(0, 10)).toEqual(['running', 'thinking', 'waiting', 'needs-permission', 'idle', 'rate-limited', 'failed', 'done', 'handing-off', 'on-command']);
    expect(new Set(pick(gallery, 'data-pose').flat())).toEqual(new Set(CHARACTER_POSES.slice(0, 10)));
    const page = charactersIn(renderToStaticMarkup(createElement(CharacterStylesGallery)));
    expect(new Set(pick(page, 'data-pose').flat())).toEqual(new Set(CHARACTER_POSES));
    expect(page).toHaveLength(CHARACTER_POSES.length * STYLES.length * 2);
  });

  it('draws each pose with a bean body for Claude and a block body for Codex', () => {
    for (const pose of CHARACTER_POSES.slice(0, 10)) {
      const posed = gallery.filter((c) => c.attributes['data-pose'] === pose);
      expect(pick(posed, 'data-harness', 'data-body')).toEqual([
        ['claude', 'bean'],
        ['codex', 'block'],
      ]);
    }
  });

  it('gives each pose its own drawing, but for the two that both need the user, in every style', () => {
    for (const style of STYLES) {
      const drawings = CHARACTER_POSES.filter((pose) => pose !== 'needs-permission').map((pose) => charactersIn(renderToStaticMarkup(createElement(Character, { harness: 'claude', pose, style })))[0]!.drawing);
      expect(new Set(drawings).size, style).toBe(CHARACTER_POSES.length - 1);
    }
  });

  it('draws every face and prop an agent may give its pose, each its own drawing, in every style, on the page with the poses', () => {
    const page = charactersIn(renderToStaticMarkup(createElement(CharacterLooksGallery)));
    expect(page).toHaveLength((AGENT_FACES.length + AGENT_PROPS.length) * STYLES.length * 2);
    for (const style of STYLES) {
      const drawing = (look: { face?: (typeof AGENT_FACES)[number]; prop?: (typeof AGENT_PROPS)[number] }) =>
        charactersIn(renderToStaticMarkup(createElement(Character, { harness: 'claude', pose: 'reading', style, ...look })))[0]!.drawing;
      const plain = drawing({});
      const faces = AGENT_FACES.map((face) => drawing({ face }));
      expect(new Set([plain, ...faces]).size, `${style} faces`).toBe(AGENT_FACES.length + 1);
      // Reading's own prop is the book: the agent giving it draws the pose as it is.
      const props = AGENT_PROPS.filter((prop) => prop !== 'book').map((prop) => drawing({ prop }));
      expect(new Set([plain, ...props]).size, `${style} props`).toBe(AGENT_PROPS.length);
      expect(drawing({ prop: 'book' }), `${style} book`).toBe(plain);
    }
  });

  it("draws a prop the agent gave in the working colour, while its pose's own keeps the board's colour for it", () => {
    for (const style of STYLES) {
      const drawing = (prop?: 'docclock' | 'magnifier') =>
        charactersIn(renderToStaticMarkup(createElement(Character, { harness: 'claude', pose: 'waiting-on-review', style, ...(prop === undefined ? {} : { prop }) })))[0]!.drawing;
      expect(drawing(), style).toContain('var(--state-hibernated)');
      expect(drawing('docclock'), style).toBe(drawing());
      expect(drawing('magnifier'), style).toContain(ownWorkColour(style) ? 'var(--figure-work)' : 'var(--accent)');
      // Little lamp's lamp keeps the colour of its pose.
      if (style !== 'lamp') expect(drawing('magnifier'), style).not.toContain('var(--state-');
    }
  });

  it("paints every style's body with one class, so the design picks its colour and the harness never does", () => {
    for (const style of STYLES) {
      for (const harness of ['claude', 'codex'] as const) {
        const { drawing } = charactersIn(renderToStaticMarkup(createElement(Character, { harness, pose: 'testing', style })))[0]!;
        expect(drawing, `${style} ${harness}`).toContain('class="character-body"');
      }
    }
  });

  it('keeps every drawing small, for a board of 40 tiles: each element is one more on every tile', () => {
    const elements = (drawing: string) => (drawing.match(/<(?!\/)/g) ?? []).length;
    // Softer body has up to four more, to move its parts apart, and Little lamp's lamp is two more again.
    const most = (style: string | undefined) => (style === 'lamp' ? 19 : style === 'soft' ? 17 : 13);
    for (const style of STYLES) {
      for (const pose of CHARACTER_POSES) {
        const { drawing } = charactersIn(renderToStaticMarkup(createElement(Character, { harness: 'claude', pose, style })))[0]!;
        expect(elements(drawing), `${style} ${pose}`).toBeLessThanOrEqual(most(style));
      }
    }
    for (const { attributes, drawing } of charactersIn(renderToStaticMarkup(createElement(CharacterLooksGallery)))) {
      expect(elements(drawing), `${attributes['data-style']} ${attributes['data-face'] ?? attributes['data-prop']}`).toBeLessThanOrEqual(most(attributes['data-style']));
    }
  });

  it('tells the bodies apart by shape in every style, not colour', () => {
    for (const style of STYLES) {
      const [bean, block] = (['claude', 'codex'] as const).map((harness) => charactersIn(renderToStaticMarkup(createElement(Character, { harness, pose: 'testing', style })))[0]!.drawing);
      expect(bean, style).not.toBe(block);
    }
  });
});

/** Every paint in rendered markup: each `fill` and `stroke`, as an attribute or in a `style`. */
const paints = (html: string) => [...html.matchAll(/(?:^|[\s;"])(?:fill|stroke)(?:="|:)([^";]+)/g)].map(([, paint]) => paint!.trim());

describe('Softer body and Little lamp', () => {
  const NEW_STYLES = ['soft', 'lamp'] as const;
  type Look = Omit<Parameters<typeof Character>[0], 'harness'>;
  const drawn = (look: Look, harness: 'claude' | 'codex' = 'claude') => charactersIn(renderToStaticMarkup(createElement(Character, { harness, ...look })))[0]!;

  /** The shapes of a drawing's prop, the working colour aside: Classic's is its last group, the new styles' the one before the arms. */
  const propIn = (drawing: string) => {
    const found = /<g class="figure-prop"[^>]*>(.+)<\/g><\/g>(?:<g [^>]+>)*<path [^>]*stroke-width="2.2"/.exec(drawing) ?? /<g [^>]*scale\([\d.]+\)">(.+)<\/g>$/.exec(drawing);
    return found?.[1]!.replaceAll('--figure-work', '--accent');
  };

  it('draw every pose, on both bodies, holding the prop Classic holds, whether its own or one its agent gave', () => {
    for (const style of NEW_STYLES) {
      for (const harness of ['claude', 'codex'] as const) {
        for (const pose of CHARACTER_POSES) {
          for (const prop of [undefined, ...AGENT_PROPS]) {
            const look = { pose, ...(prop && { prop }) };
            const { drawing } = drawn({ style, ...look }, harness);
            const name = [style, harness, pose, prop].join(' ');
            expect(drawing, name).not.toMatch(/NaN|undefined|Infinity/);
            expect(propIn(drawing), name).toBeDefined();
            expect(propIn(drawing), name).toBe(propIn(drawn({ style: 'bean', ...look }, harness).drawing));
          }
        }
      }
    }
  });

  it('draw each face an agent may give on every pose, on both bodies, sleepy with its lids lower than focused', () => {
    const lidEdge = (drawing: string) => Number([...drawing.matchAll(/<path d="M[\d.]+ ([\d.]+)A[^"]*" class="character-body"/g)].at(-1)?.[1]);
    for (const style of NEW_STYLES) {
      for (const harness of ['claude', 'codex'] as const) {
        for (const pose of CHARACTER_POSES) {
          const name = [style, harness, pose].join(' ');
          const face = (given: (typeof AGENT_FACES)[number]) => drawn({ style, pose, face: given }, harness).drawing;
          expect(new Set(AGENT_FACES.map(face)).size, name).toBe(AGENT_FACES.length);
          for (const given of AGENT_FACES) expect(face(given), name).not.toMatch(/NaN|undefined|Infinity/);
          expect(lidEdge(face('sleepy')), name).toBeGreaterThan(lidEdge(face('focused')));
        }
      }
    }
  });

  it('name the parts that move, each pose the ones its act needs, and no other style any', () => {
    const parts = (look: Look) => new Set([...drawn(look).drawing.matchAll(/class="(figure-[\w-]+)"/g)].map(([, part]) => part));
    for (const style of NEW_STYLES) {
      for (const pose of CHARACTER_POSES) for (const part of ['figure-eyes', 'figure-prop', 'figure-arm']) expect(parts({ style, pose }), `${style} ${pose}`).toContain(part);
      expect(parts({ style, pose: 'reading' })).toEqual(new Set(['figure-eyes', 'figure-pupils', 'figure-prop', 'figure-arm']));
      expect(parts({ style, pose: 'thinking' })).toContain('figure-body');
      expect(parts({ style, pose: 'failed' })).toContain('figure-body');
      expect(drawn({ style, pose: 'on-command' }).drawing).toMatch(/data-holds="stopwatch">.*<path d="M6 7 V4.3[^>]*><\/path><\/g>/);
      expect(drawn({ style, pose: 'thinking' }).drawing).toMatch(/data-holds="dots"><g [^>]*>(<circle[^>]*><\/circle>){3}<\/g>/);
    }
    for (const style of ['bean', 'pebble', 'pixel'] as const) for (const pose of CHARACTER_POSES) expect(parts({ style, pose })).toEqual(new Set());
  });

  it("stand in a box of today's shape, so every place they are drawn keeps its width", () => {
    for (const style of NEW_STYLES) {
      for (const height of [18, 22, 25, 34, 36, 40]) expect(drawn({ style, pose: 'idle', height }).attributes.width, `${style} ${height}`).toBe(drawn({ style: 'bean', pose: 'idle', height }).attributes.width);
    }
  });

  it("light the lamp in the pose's colour, whatever prop the agent gives, and only on Little lamp", () => {
    const lamp = (look: Look) => /<circle cx="20" cy="3.6" r="2.9" style="fill:([^"]+)"/.exec(drawn(look).drawing)?.[1];
    expect(lamp({ style: 'lamp', pose: 'waiting' })).toBe('var(--state-waiting)');
    expect(lamp({ style: 'lamp', pose: 'running' })).toBe('var(--figure-work)');
    expect(lamp({ style: 'lamp', pose: 'waiting-on-review', prop: 'gear' })).toBe('var(--state-hibernated)');
    expect(lamp({ style: 'soft', pose: 'running' })).toBeUndefined();
  });

  it('stand at ease as a message\'s sender, holding nothing, the lamp unlit', () => {
    const sender = (style: 'soft' | 'lamp') => renderToStaticMarkup(createElement(Sender, { harness: 'claude', style }));
    expect(sender('lamp')).toContain('<circle cx="20" cy="3.6" r="2.9" style="fill:var(--state-stopped-by-restart)"');
    for (const style of NEW_STYLES) expect(sender(style)).not.toMatch(/figure-work|scale\(/);
  });

  it('bend the lamp up on a robot that fell over, so it stays inside a round window', () => {
    expect(drawn({ style: 'lamp', pose: 'failed' }).drawing).toContain('<circle cx="14.4" cy="5.6" r="2.9"');
  });

  it("hold any prop but the pencil out to write with, where the writing hand would cross it", () => {
    const arms = (look: Look) => [...drawn({ style: 'soft', ...look }).drawing.matchAll(/<path d="([^"]+)"[^>]*stroke-width="2.2"/g)].at(-1)![1];
    expect(arms({ pose: 'writing' })).not.toBe(arms({ pose: 'testing' }));
    expect(arms({ pose: 'writing', prop: 'pencil' })).toBe(arms({ pose: 'writing' }));
    for (const prop of AGENT_PROPS.filter((each) => each !== 'pencil')) expect(arms({ pose: 'writing', prop }), prop).toBe(arms({ pose: 'testing' }));
  });
});

describe('the palette', () => {
  it("paints each pose in every style only with the figure's tokens and the colour the board gives its state", () => {
    const html = renderToStaticMarkup(createElement(CharacterStylesGallery)) + renderToStaticMarkup(createElement(CharacterLooksGallery));
    expect(new Set(paints(html).filter((paint) => !/^var\(--(figure-(ink|paper|body|eye|work)|accent|state-[\w-]+)\)$/.test(paint)))).toEqual(new Set(['none']));
  });
});

describe("a message's sender", () => {
  const sender = (style: (typeof STYLES)[number], harness: 'claude' | 'codex' = 'claude') => renderToStaticMarkup(createElement(Sender, { harness, style }));

  it('is drawn in every style, in no state: no colour but its body, ink and an unlit light', () => {
    const drawings = STYLES.flatMap((style) => (['claude', 'codex'] as const).map((harness) => sender(style, harness)));
    expect(new Set(drawings).size).toBe(STYLES.length * 2);
    for (const drawing of drawings) expect(drawing).not.toMatch(/var\(--(accent|figure-work|state-(?!stopped-by-restart))/);
  });

  it('is only as wide as the robot as Pixel, with no room kept for a prop', () => {
    expect(sender('pixel')).toContain('viewBox="0 -2 14 16"');
  });
});

describe('a character', () => {
  it('stays upright as Pixel when it fails, its alert upright beside it, as wide as any other pose', () => {
    const drawn = (pose: 'failed' | 'idle') => charactersIn(renderToStaticMarkup(createElement(Character, { harness: 'claude', pose, style: 'pixel' })))[0]!;
    expect(drawn('failed').drawing).not.toContain('rotate');
    expect(drawn('failed').attributes.width).toBe(drawn('idle').attributes.width);
    expect(drawn('failed').drawing).toContain('var(--state-failed)');
  });

  it('stands as tall as asked, but for Pixel, which snaps so it never blurs', () => {
    const drawn = (style: 'bean' | 'pixel', height: number) => charactersIn(renderToStaticMarkup(createElement(Character, { harness: 'claude', pose: 'idle', style, height })))[0]!.attributes;
    expect(drawn('bean', 34)).toMatchObject({ height: '34', width: '30' });
    expect(drawn('pixel', 34)).toMatchObject({ height: '32', width: '40' });
    expect(drawn('pixel', 22)).toMatchObject({ height: '24', width: '30' });
  });

  it('is left out for screen readers on a tile, whose name and status word say what it does', () => {
    const html = renderToStaticMarkup(createElement(Character, { harness: 'claude', pose: 'idle', decorative: true }));
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain('role="img"');
    expect(html).not.toContain('aria-label');
  });

  it('names its subagent and pose for screen readers', () => {
    const [character] = charactersIn(
      renderToStaticMarkup(createElement(Character, { harness: 'claude', pose: 'needs-permission', label: 'Explore' })),
    );
    expect(character!.attributes).toMatchObject({ role: 'img', 'aria-label': 'Explore: needs permission' });
  });
});

describe('subagents on a Hybrid tile', () => {
  const subagent = (id: string, fields: Partial<Subagent> = {}): Subagent => ({
    id,
    type: 'Explore',
    state: 'running',
    startedAt: new Date().toISOString(),
    endedAt: null,
    result: null,
    ...fields,
  });

  function agentOf(subagents: Subagent[], harness: 'claude' | 'codex' = 'claude', fields: Partial<Agent> = {}): Agent {
    return agentFixture({
      harness,
      name: 'agent',
      description: 'Map the code',
      branch: 'map-the-code',
      ownedBranch: 'map-the-code',
      worktree: '/tmp/w',
      cwd: '/tmp/w',
      state: 'running',
      createdAt: new Date().toISOString(),
      stateSince: new Date().toISOString(),
      subagents,
      ...fields,
    });
  }

  function tile(subagents: Subagent[], harness: 'claude' | 'codex' = 'claude', fields: Partial<Agent> = {}): string {
    const data: TileData = { label: 'agent', harness, agent: agentOf(subagents, harness, fields) };
    return renderToStaticMarkup(createElement(HybridTile, { id: 'agent:s1', tile: data }));
  }

  it('stands the agent itself at the leading edge of its body, apart from what perches', () => {
    const html = tile([subagent('a')]);
    // In its bottom row, by its state's word (tile B); its bubble's place beside what it said is behind a switch.
    expect(html).toMatch(/data-testid="tile-mark"[^>]*><span class="tile-character" data-pose="running"><svg[^>]*data-testid="tile-character"[^>]*width="21" height="24"/);
  });

  it("draws an agent ended into a shell by its pill's state, as any agent ended", () => {
    const done = tile([], 'claude', { shellHarness: 'claude', state: 'done', endedAt: new Date().toISOString(), exitCode: 0 });
    expect(done).toMatch(/data-testid="tile-character" data-pose="done"/);
    const failed = tile([], 'claude', { shellHarness: 'claude', state: 'failed', endedAt: new Date().toISOString(), exitCode: 1 });
    expect(failed).toMatch(/data-testid="tile-character" data-pose="failed"/);
  });

  it("draws the pose the agent set over its work and its finished turn, and the board's needing you over that", () => {
    const character = (pose: NonNullable<Agent['character']>['pose']) => ({ pose, face: null, prop: null, setAt: new Date().toISOString(), setBy: null });
    expect(tile([], 'claude', { character: character('testing') })).toMatch(/data-testid="tile-character" data-pose="testing"/);
    expect(tile([], 'claude', { character: character('running-a-tool') })).toMatch(/data-testid="tile-character" data-pose="running"/);
    expect(tile([], 'claude', { state: 'waiting', character: character('waiting-on-review') })).toMatch(/data-testid="tile-character" data-pose="waiting-on-review"/);
    expect(tile([], 'claude', { state: 'needs-permission', character: character('testing') })).toMatch(/data-testid="tile-character" data-pose="needs-permission"/);
    expect(tile([], 'claude', { state: 'failed', character: character('testing') })).toMatch(/data-testid="tile-character" data-pose="failed"/);
  });

  describe("the board's states over the pose an agent set", () => {
    const posed = (pose: NonNullable<Agent['character']>['pose']): Agent['character'] => ({ pose, face: null, prop: null, setAt: new Date().toISOString(), setBy: null });
    const DESIGNS: Record<string, (fields: Partial<Agent>) => string> = {
      Classic: (fields) => tile([], 'claude', fields),
      Porthole: (fields) => renderToStaticMarkup(createElement(PortholeTile, { id: 'agent:s1', selected: false, agent: agentOf([], 'claude', fields) })),
    };
    /** The pose a tile's own character strikes. */
    const poseOn = (html: string): string | undefined => /class="tile-character" data-pose="([^"]+)"/.exec(html)?.[1];

    const AT = new Date().toISOString();
    const permission: Agent['permissions'][number] = {
      id: 'p',
      toolName: 'Bash',
      toolInput: { command: 'rm -rf dist' },
      subagent: null,
      requestedAt: AT,
      heldUntil: null,
      asksInTerminal: false,
      sessionGrant: null,
      dialog: null, plan: null, questions: null,
    };
    const question = { question: 'Postgres or SQLite?', options: ['Postgres', 'SQLite'], freeText: true };
    const ask: Agent['ask'] = { id: 'q', ...question, askedAt: AT, expiresAt: AT, onBoard: false, questions: [question], answers: [null], card: null };
    /** What an agent waits on the user for, by name. */
    const WAITS: Record<string, Partial<Agent>> = {
      'a permission': { state: 'needs-permission', permissions: [permission] },
      'a question': { state: 'waiting', ask },
      'a plan to review': { state: 'waiting', plan: { title: 'Selection strategy', decision: null } as Agent['plan'] },
      'a steps card': { state: 'waiting', stepsWait: { kind: 'steps' } as Agent['stepsWait'] },
      'a flag to the user': { state: 'waiting', flag: { id: 1, reason: 'Which database?', at: AT, to: 'user', via: null } },
    };

    for (const [design, draw] of Object.entries(DESIGNS)) {
      it(`${design}: draws what the agent waits on the user for, seen or not, never the pose it set`, () => {
        for (const [name, wait] of Object.entries(WAITS)) {
          for (const seen of [false, true]) {
            const board = poseOn(draw({ ...wait, seen }));
            expect(board, `${name}, seen ${seen}`).toBeDefined();
            for (const pose of ['testing', 'waiting-on-review'] as const) {
              expect(poseOn(draw({ ...wait, seen, character: posed(pose) })), `${pose} over ${name}, seen ${seen}`).toBe(board);
            }
          }
        }
        expect(poseOn(draw({ ...WAITS['a permission'], character: posed('testing') }))).toBe('needs-permission');
      });

      it(`${design}: draws a finished turn the inbox lists as needing you, and the pose where the tile does not say so`, () => {
        setting.shows = 'turns';
        const turn: Partial<Agent> = { state: 'waiting', character: posed('waiting-on-review') };
        expect(poseOn(draw({ ...turn, seen: false }))).toBe('waiting');
        // A Classic pill drops the needs-you look once the turn is seen. Porthole's status reads no `seen`: it says
        // Needs you until the turn is answered, and its character says so with it.
        expect(poseOn(draw({ ...turn, seen: true }))).toBe(design === 'Classic' ? 'waiting-on-review' : 'waiting');
        setting.shows = 'explicit';
        expect(poseOn(draw({ ...turn, seen: false }))).toBe('waiting-on-review');
      });

      it(`${design}: draws an agent at its prompt with its pull request open as its own status says, the pose under it`, () => {
        const pullRequests: Agent['pullRequests'] = [{ number: 41, title: 'Add the dock', url: '', state: 'open', checks: 'passing' }];
        // Porthole's status reads an open pull request as Needs you ("Changes ready to review"), the board's to
        // draw. Classic's pill rests there, so the agent's waiting on review shows.
        expect(poseOn(draw({ state: 'idle', pullRequests, character: posed('waiting-on-review') }))).toBe(design === 'Classic' ? 'waiting-on-review' : 'waiting');
      });

      it(`${design}: draws a working pose only in a turn, and a resting one at the prompt`, () => {
        expect(poseOn(draw({ state: 'running', character: posed('testing') }))).toBe('testing');
        for (const state of ['idle', 'waiting'] as const) {
          expect(poseOn(draw({ state, character: posed('testing') })), state).toBe(poseOn(draw({ state })));
          expect(poseOn(draw({ state, character: posed('waiting-on-review') })), state).toBe('waiting-on-review');
        }
      });
    }
  });

  it('draws the face and prop the agent gave its pose, and says whose pose it is on hover; the board draws its own over them', () => {
    const character = (setBy: string | null) => ({ pose: 'reading' as const, face: 'puzzled' as const, prop: 'magnifier' as const, setAt: new Date().toISOString(), setBy });
    expect(tile([], 'claude', { character: character(null) })).toMatch(
      /<span class="tile-character" data-pose="reading" title="Reading · set by the agent"><svg[^>]*data-testid="tile-character" data-pose="reading" data-face="puzzled" data-prop="magnifier"/,
    );
    expect(tile([], 'claude', { character: character('lead') })).toContain('title="Reading · set by ◎ lead"');
    // In the agent's word, not the board's: it set running a tool.
    const running = { pose: 'running-a-tool' as const, face: null, prop: null, setAt: new Date().toISOString(), setBy: null };
    expect(tile([], 'claude', { character: running })).toContain('title="Running a tool · set by the agent"');
    const asking = tile([], 'claude', { state: 'needs-permission', character: character(null) });
    expect(asking).toMatch(/<span class="tile-character" data-pose="needs-permission"><svg[^>]*data-testid="tile-character" data-pose="needs-permission" data-harness/);
    // The board's own pose has nothing more to say on hover than its word.
    expect(tile([])).toMatch(/<span class="tile-character" data-pose="running">/);
  });

  it('draws what it hands on and what it times as its own pose, with no second robot over the tile', () => {
    const html = tile([], 'claude', { state: 'on-command' });
    expect(html).toMatch(/data-testid="tile-character" data-pose="on-command"/);
    expect(html).not.toContain('hybrid-tile-handoff');
  });

  it('perches a character for each subagent, in its harness body', () => {
    const html = tile([subagent('a'), subagent('b', { state: 'thinking' })], 'codex');
    expect(pick(charactersIn(html), 'data-pose', 'data-body')).toEqual([
      ['running', 'block'],
      ['thinking', 'block'],
    ]);
    expect(html).not.toContain('data-testid="subagent-overflow"');
  });

  it('stays legible with many subagents: a cap and an overflow count', () => {
    const html = tile(Array.from({ length: MAX_PERCHED + 3 }, (_, i) => subagent(`s${i}`)));
    expect(charactersIn(html)).toHaveLength(MAX_PERCHED);
    expect(html).toMatch(/data-testid="subagent-overflow"[^>]*>\+3</);
  });

  it('shows a finished subagent dropping its result as it leaves', () => {
    const html = tile([subagent('a', { state: 'done', endedAt: new Date().toISOString(), result: 'Found it.' })]);
    expect(pick(charactersIn(html), 'data-pose')).toEqual([['handing-off']]);
    // The perched character wraps the svg: it is the one leaving, and it carries the result.
    expect(html).toMatch(/<[^>]*data-leaving="true"[^>]*title="Explore: Found it\."[^>]*>\s*<svg[^>]*data-testid="character"/);
  });

  it('carries a clock badge with its next run while it has a schedule, and none while it has none (its More menu schedules it)', () => {
    // Its chips and pill are behind their switches on the quiet tile (tile B).
    restoreViewSettings({ tileShows: { chips: true, statePill: true } });
    onTestFinished(() => restoreViewSettings({ tileShows: QUIET_TILE }));
    const nextRunAt = new Date(Date.now() + 60 * 60_000);
    const schedule = { clockId: 'clock-1', cron: '0 * * * *', prompt: 'Sweep', enabled: true, nextRunAt: nextRunAt.toISOString(), lastRun: null, hibernates: false, startsFresh: false };
    const time = `${String(nextRunAt.getHours()).padStart(2, '0')}:${String(nextRunAt.getMinutes()).padStart(2, '0')}`;

    // It says the time to go; its clock time is in its tooltip.
    const scheduled = tile([], 'claude', { state: 'scheduled', schedule });
    expect(scheduled).toMatch(/data-testid="tile-clock"[^>]*>.*<\/svg>in (60 m|1 h)</);
    expect(scheduled).toMatch(new RegExp(`data-testid="tile-clock"[^>]*title="Next run (tomorrow )?${time}`));
    expect(scheduled).toContain('data-state="scheduled"');
    expect(scheduled).toContain('>scheduled<');
    expect(tile([], 'claude', { schedule: { ...schedule, enabled: false, nextRunAt: null } })).toMatch(/data-testid="tile-clock"[^>]*>.*<\/svg>paused</);
    expect(tile([])).not.toContain('data-testid="tile-clock"');
    expect(tile([])).toContain('aria-label="More"');
  });

  it('draws no perch for an agent without subagents', () => {
    expect(tile([])).not.toContain('data-testid="subagent-perch"');
  });
});
