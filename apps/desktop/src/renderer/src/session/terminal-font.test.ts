import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FONT_WAIT_MS, fontGate, namesFamily, terminalFonts } from './terminal-font';

const FAMILY = "'JetBrains Mono Variable', ui-monospace, Menlo, monospace";

describe("a terminal's fonts", () => {
  it('are its regular and its bold, at its size, in its whole family list, as the canvas draws them', () => {
    expect(terminalFonts({ fontFamily: FAMILY, fontSize: 13 })).toEqual([`normal 13px ${FAMILY}`, `bold 13px ${FAMILY}`]);
    expect(terminalFonts({ fontFamily: FAMILY, fontSize: 15, fontWeight: 300, fontWeightBold: 600 })).toEqual([`300 15px ${FAMILY}`, `600 15px ${FAMILY}`]);
  });

  it('are one font where its bold is its regular', () => {
    expect(terminalFonts({ fontFamily: FAMILY, fontSize: 13, fontWeight: 'bold', fontWeightBold: 'bold' })).toEqual([`bold 13px ${FAMILY}`]);
  });

  it("name a font face's family anywhere in their list, quoted or not, and no other", () => {
    expect(namesFamily(FAMILY, 'JetBrains Mono Variable')).toBe(true);
    expect(namesFamily(FAMILY, '"JetBrains Mono Variable"')).toBe(true);
    expect(namesFamily(FAMILY, 'Menlo')).toBe(true);
    expect(namesFamily(FAMILY, 'Caveat')).toBe(false);
    expect(namesFamily(FAMILY, 'JetBrains Mono')).toBe(false);
  });
});

describe('the font gate, which holds a terminal off the GPU until its font is in', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A font set whose loads finish when the test says, and in which `loaded` fonts are in already. */
  function fonts(...loaded: string[]) {
    const loads = new Map<string, { resolve: () => void; reject: () => void }>();
    const load = vi.fn(
      (font: string) =>
        new Promise<FontFace[]>((resolve, reject) => {
          loads.set(font, { resolve: () => resolve([]), reject: () => reject(new Error('no such font')) });
        }),
    );
    const check = vi.fn((font: string) => loaded.includes(font));
    const redraw = vi.fn();
    return { set: { load, check }, load, loads, redraw };
  }

  it('waits for every font to load, then lets it through at once from then on', async () => {
    const { set, load, loads, redraw } = fonts();
    const gate = fontGate(set, redraw);
    const wait = gate.ready(['normal 13px a', 'bold 13px a']);
    expect(wait).toBeInstanceOf(Promise);
    expect(load.mock.calls.map(([font]) => font)).toEqual(['normal 13px a', 'bold 13px a']);
    let through = false;
    void (wait as Promise<void>).then(() => (through = true));

    loads.get('normal 13px a')!.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(through).toBe(false);
    loads.get('bold 13px a')!.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(through).toBe(true);

    expect(gate.ready(['normal 13px a', 'bold 13px a'])).toBe(true);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('asks for a font once, however many terminals wait for it', () => {
    const { set, load, redraw } = fonts();
    const gate = fontGate(set, redraw);
    const first = gate.ready(['normal 13px a']);
    const second = gate.ready(['normal 13px a']);
    expect(second).toBe(first);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('never blocks a terminal: a font that never loads lets it through after the wait, and one that fails at once', async () => {
    const { set, loads, redraw } = fonts();
    const gate = fontGate(set, redraw);
    let through = false;
    void (gate.ready(['normal 13px gone']) as Promise<void>).then(() => (through = true));
    await vi.advanceTimersByTimeAsync(FONT_WAIT_MS - 1);
    expect(through).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(through).toBe(true);
    expect(gate.ready(['normal 13px gone'])).toBe(true);

    let failed = false;
    void (gate.ready(['normal 13px broken']) as Promise<void>).then(() => (failed = true));
    loads.get('normal 13px broken')!.reject();
    await vi.advanceTimersByTimeAsync(0);
    expect(failed).toBe(true);
  });

  it('lets it through at once where there is no font set to ask', () => {
    const redraw = vi.fn();
    const gate = fontGate(undefined, redraw);
    expect(gate.ready(['normal 13px a'])).toBe(true);
    gate.drawing(['normal 13px a']);
    expect(redraw).not.toHaveBeenCalled();
  });

  it('waits again for a font it has not had: a new size or family', () => {
    const { set, loads, redraw } = fonts();
    const gate = fontGate(set, redraw);
    void gate.ready(['normal 13px a']);
    loads.get('normal 13px a')!.resolve();
    expect(gate.ready(['normal 15px a'])).toBeInstanceOf(Promise);
  });

  it('lets a font already in through at once, without loading it', () => {
    const { set, load, redraw } = fonts('normal 13px a', 'bold 13px a');
    const gate = fontGate(set, redraw);
    expect(gate.ready(['normal 13px a', 'bold 13px a'])).toBe(true);
    expect(load).not.toHaveBeenCalled();
  });

  it('never fails a terminal: a font set that throws as it is asked lets it through', async () => {
    const redraw = vi.fn();
    const gate = fontGate(
      {
        load: () => {
          throw new Error('bad font');
        },
        check: () => false,
      },
      redraw,
    );
    let through = false;
    void (gate.ready(['normal 13px a']) as Promise<void>).then(() => (through = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(through).toBe(true);
  });
});

describe('the font gate, which redraws once a font that terminals drew without comes in', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function fonts(...loaded: string[]) {
    const loads = new Map<string, () => void>();
    const failures = new Map<string, () => void>();
    const load = vi.fn(
      (font: string) =>
        new Promise<FontFace[]>((resolve, reject) => {
          loads.set(font, () => resolve([]));
          failures.set(font, () => reject(new Error('no such font')));
        }),
    );
    const redraw = vi.fn();
    return { gate: fontGate({ load, check: (font) => loaded.includes(font) }, redraw), load, loads, failures, redraw };
  }

  it('redraws once for every terminal that drew without it, and once for its regular and bold coming in together', async () => {
    const { gate, load, loads, redraw } = fonts();
    for (let terminal = 0; terminal < 30; terminal++) gate.drawing(['normal 15px a', 'bold 15px a']);
    expect(load).toHaveBeenCalledTimes(2);
    loads.get('normal 15px a')!();
    loads.get('bold 15px a')!();
    await vi.advanceTimersByTimeAsync(0);
    expect(redraw).toHaveBeenCalledTimes(1);

    gate.drawing(['normal 15px a', 'bold 15px a']);
    await vi.advanceTimersByTimeAsync(FONT_WAIT_MS);
    expect(redraw).toHaveBeenCalledTimes(1);
  });

  it('never redraws for a font that was in already, or that terminals waited for', async () => {
    const { gate, load, loads, redraw } = fonts('normal 13px a');
    gate.drawing(['normal 13px a']);
    expect(load).not.toHaveBeenCalled();

    void gate.ready(['normal 15px a']);
    loads.get('normal 15px a')!();
    await vi.advanceTimersByTimeAsync(FONT_WAIT_MS);
    expect(redraw).not.toHaveBeenCalled();
  });

  it('redraws for a font that came in after a terminal stopped waiting for it, and drew in the fallback', async () => {
    const { gate, loads, redraw } = fonts();
    void gate.ready(['normal 15px slow']);
    await vi.advanceTimersByTimeAsync(FONT_WAIT_MS);
    expect(gate.ready(['normal 15px slow'])).toBe(true);
    expect(redraw).not.toHaveBeenCalled();
    loads.get('normal 15px slow')!();
    await vi.advanceTimersByTimeAsync(0);
    expect(redraw).toHaveBeenCalledTimes(1);
  });

  it('never redraws for a font that failed', async () => {
    const { gate, load, failures, redraw } = fonts();
    gate.drawing(['normal 15px gone']);
    failures.get('normal 15px gone')!();
    await vi.advanceTimersByTimeAsync(FONT_WAIT_MS);
    gate.drawing(['normal 15px gone']);
    expect(load).toHaveBeenCalledTimes(1);
    expect(redraw).not.toHaveBeenCalled();
  });
});
