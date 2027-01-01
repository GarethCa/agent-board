import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { attachmentsIn, recordDiscarded, recordSending, recordsOf, withCopies, withSent, type SentRecord } from './sent-attachments';
import type { Attachment } from './attachments';
import type { Transcript } from './chat';
import { createSentMessages, settle, type SentMessage } from './sent-messages';

const SHOT = `/data/a/Library/Application\\ Support/board/pasted-images/${'a1'.repeat(32)}.png`;
const PLAN = "/data/a/my\\ files/it\\'s\\ plan.pdf";

const image = (name = 'shot.png', path = SHOT) => ({ id: 1, name, folder: false, image: true, status: 'ready', path, again: false, file: { size: 2100 } }) as Attachment;
const pdf = (name = "it's plan.pdf", path = PLAN) => ({ id: 2, name, folder: false, image: false, status: 'ready', path, again: false, file: { size: 40 } }) as Attachment;
const SENT = Date.parse('2026-12-27T10:00:00.000Z');
const later = (seconds: number) => new Date(SENT + seconds * 1000).toISOString();
const sent = (words: string, ...attachments: Attachment[]): SentRecord[] => withSent([], { key: 'k', session: 's', sent: SENT }, { words, attachments });
/** The transcript of session `s` with these messages of the user's in it, and `records` once a chat read it. */
const transcriptOf = (entries: { text: string; at: string }[], earlier = false): Transcript => ({ status: 'ok', generation: 1, first: 0, earlier, entries: entries.map((entry) => ({ kind: 'user', ...entry })) });
const once = (records: readonly SentRecord[], entries: { text: string; at: string }[], earlier = false) => withCopies(records, 's', [], [], transcriptOf(entries, earlier));
const OTHER = SHOT.replaceAll('a1', 'b2');
const another = (seconds: number, words = ''): SentRecord => withSent([], { key: 'k2', session: 's', sent: SENT + seconds * 1000 }, { words, attachments: [image('second.png', OTHER)] })[0]!;
const read = (text: string, records: readonly SentRecord[] = [], { session = 's', at = later(2) }: { session?: string; at?: string } = {}) => {
  const found = attachmentsIn({ session, text, at }, records);
  return found && { words: found.words, names: found.attachments.map((each) => each.name) };
};

describe('the attachments of a message read from a transcript', () => {
  test('are those the box sent with it, its words as typed and the paths out of them', () => {
    const records = sent('Look at\n\nboth', image(), pdf());
    expect(attachmentsIn({ session: 's', text: `Look at\n\nboth ${SHOT} ${PLAN}` }, records)).toEqual({
      words: 'Look at\n\nboth',
      attachments: [
        { id: 0, name: 'shot.png', folder: false, image: true, status: 'ready', again: false, path: SHOT, file: { size: 2100 } },
        { id: 1, name: "it's plan.pdf", folder: false, image: false, status: 'ready', again: false, path: PLAN, file: { size: 40 } },
      ],
    });
  });

  test.each([
    ['the path unescaped', `both ${SHOT.replaceAll('\\', '')} ${PLAN.replaceAll('\\', '')}`],
    ["Claude's placeholder in its place", `both [Image #3] ${PLAN}`],
    ["Claude's placeholder first", `[Image #1]\n\nboth ${PLAN}`],
    ['the path and a placeholder', `both ${SHOT} [Image #1] ${PLAN}`],
    ["Codex's tags", `<image name=[Image #1]>\n</image>\n[Image #1] both ${PLAN}`],
  ])('are found however the harness wrote the image: %s', (_name, text) => {
    expect(read(text, once(sent('both', image(), pdf()), [{ text, at: later(2) }]))).toEqual({ words: 'both', names: ['shot.png', "it's plan.pdf"] });
  });

  test('stand alone when no words went with them, a file at the top of the disk too', () => {
    expect(read('[Image #1]', once(sent('', image()), [{ text: '[Image #1]', at: later(2) }]))).toEqual({ words: '', names: ['shot.png'] });
    expect(read('/./clear', sent('', pdf('clear', '/clear')))).toEqual({ words: '', names: ['clear'] });
  });

  test('are not found where the text is not the message sent: a path typed in a sentence stays', () => {
    const records = sent('both', image(), pdf());
    expect(read(`Open ${PLAN}`, records)).toBeUndefined();
    expect(read('both', records)).toBeUndefined();
    expect(read('both [Image #1]', records)).toBeUndefined();
    expect(read(`both ${SHOT} ${PLAN}.bak`, records)).toBeUndefined();
    expect(read(`both [Image #1] ${PLAN}`, records, { session: 'another' })).toBeUndefined();
    expect(read('Read /etc/hosts')).toBeUndefined();
    expect(read(PLAN)).toBeUndefined();
  });

  test('are those noted as its copy when the text does not say which images it has, and none that are not noted', () => {
    const [first] = sent('', image('first.png'));
    const seen = [{ ...first!, copy: later(1) }, { ...another(60), copy: later(90) }];
    expect(read('[Image #1]', seen, { at: later(1) })?.names).toEqual(['first.png']);
    expect(read('[Image #2]', seen, { at: later(90) })?.names).toEqual(['second.png']);
    expect(read('[Image #3]', seen, { at: later(95) })).toBeUndefined();
    expect(read('[Image #1]', [first!])).toBeUndefined();
    // The text says which, whenever it came.
    expect(read(SHOT, [first!, another(60)], { at: later(3600) })?.names).toEqual(['first.png']);
  });

  test('are not some of the images in a text that has more of them', () => {
    const noted = [{ ...sent('', image())[0]!, copy: later(2) }];
    expect(read('[Image #1] [Image #1]', noted)?.names).toEqual(['shot.png']);
    expect(read('[Image #1] [Image #2]', noted)).toBeUndefined();
    expect(read(`${SHOT} [Image #1] [Image #2]`, noted)).toBeUndefined();
  });

  test('are the kept images a text ends with, with no record of the message', () => {
    const name = `${'a1'.repeat(32)}.png`;
    expect(read(`What is this?\n${SHOT} ${SHOT}`)).toEqual({ words: 'What is this?', names: [name, name] });
    expect(read(SHOT)).toEqual({ words: '', names: [name] });
    expect(read(`${SHOT} is the old one`)).toBeUndefined();
    expect(read(`one ${SHOT} two ${SHOT}`)).toBeUndefined();
    expect(read(`See ${SHOT.replace('.png', '.svg')}`)).toBeUndefined();
    expect(read(`See ${SHOT.replace('a1a1', '../')}`)).toBeUndefined();
  });

  test('are found by a long path, with escaped spaces and folders of the same name in it', () => {
    const name = `${'a1'.repeat(32)}.png`;
    const long = `/${'My\\ Folder\\ \\(2\\)/pasted-images/'.repeat(30)}pasted-images/${name}`;
    expect(read(`See this ${long}`)).toEqual({ words: 'See this', names: [name] });
  });

  test.each([
    ['slashes and escaped spaces', '/\\ '],
    ['spaces', ' '],
    ['backslashes', '\\'],
    ['starts of a kept path', '/pasted-images/'],
  ])('are looked for in no time in a long text of %s', (_what, part) => {
    const text = part.repeat(200_000 / part.length);
    const began = performance.now();
    expect(read(`/${text}x`)).toBeUndefined();
    expect(read(`${text}\n${SHOT}`)?.names).toHaveLength(1);
    // Milliseconds when it is read once through; many seconds when each place in it starts another search.
    expect(performance.now() - began).toBeLessThan(1000);
  });
});

describe('the copy a chat notes for a message, where only placeholders stand for its images', () => {
  const [first] = sent('', image('first.png'));
  const copies = (records: readonly SentRecord[]) => records.map(({ copy }) => copy);

  test('is its own, each message in turn', () => {
    const entries = [{ text: '[Image #1]', at: later(3) }, { text: '[Image #2]', at: later(65) }];
    const records = once([first!, another(60)], entries);
    expect(copies(records)).toEqual([later(3), later(65)]);
    expect(once(records, entries)).toBe(records);
  });

  test('is none while another message could be it, however long ago that was sent', () => {
    expect(copies(once([first!, another(60)], [{ text: '[Image #1]', at: later(90) }]))).toEqual([undefined, undefined]);
    expect(copies(once([first!, another(7200)], [{ text: '[Image #1]', at: later(7205) }]))).toEqual([undefined, undefined]);
  });

  test('is one copy only, and none from long after it was sent, or before', () => {
    const entries = [{ text: '[Image #1]', at: later(30) }, { text: '[Image #2]', at: later(200) }];
    const records = once([first!], entries);
    expect(entries.map(({ text, at }) => read(text, records, { at })?.names)).toEqual([['first.png'], undefined]);
    expect(copies(once([first!], [{ text: '[Image #1]', at: later(3600) }]))).toEqual([undefined]);
    expect(copies(once([first!], [{ text: '[Image #1]', at: later(-60) }]))).toEqual([undefined]);
  });

  test('is none where the transcript is read only from after it was sent: its own may be further back', () => {
    const entry = { text: '[Image #2]', at: later(200) };
    expect(copies(once([first!], [entry], true))).toEqual([undefined]);
    expect(copies(once([first!], [{ text: 'before', at: later(-9) }, entry], true))).toEqual([later(200)]);
  });

  test('is the one with its paths, whatever else could be it', () => {
    expect(copies(once([first!, another(60)], [{ text: OTHER, at: later(90) }]))).toEqual([undefined, later(90)]);
  });

  test('is one that came late, when the chat saw it come', () => {
    const waiting = { id: 'one', shown: { words: '', attachments: [], record: 'k' } } as unknown as SentMessage;
    const transcript = transcriptOf([{ text: '[Image #1]', at: later(3600) }]);
    expect(copies(withCopies([first!], 's', [waiting], [{ id: 'one', at: { generation: 1, end: 1 } }], transcript))).toEqual([later(3600)]);
  });

  test("is not another message's, when its own never came", () => {
    const chat = createSentMessages(() => Promise.resolve({ queued: false }));
    chat.read('s', { generation: 1, end: 0 });
    void chat.send('s', SHOT, [SHOT], true, { words: '', attachments: [], record: 'k' });
    void chat.send('s', OTHER, [OTHER], false, { words: '', attachments: [], record: 'k2' });
    const transcript = transcriptOf([{ text: '[Image #2]', at: later(65) }]);
    const { confirmed } = settle(chat.get('s'), transcript);
    // Its words are the same, so the second's copy confirms the first.
    expect(confirmed.map(({ id }) => id)).toEqual([chat.get('s')[0]!.id]);
    const records = withCopies([first!, another(60)], 's', chat.get('s'), confirmed, transcript);
    expect(read('[Image #2]', records, { at: later(65) })).toBeUndefined();
  });

  test('is the one Claude took mid-turn, which shows once, with its image, its bubble gone', () => {
    const chat = createSentMessages(() => Promise.resolve({ queued: false }));
    chat.read('s', { generation: 1, end: 1 });
    void chat.send('s', `look ${SHOT}`, [SHOT], true, { words: 'look', attachments: [], record: 'k' });
    // Stamped with when it was queued, before the lines it lands among.
    const transcript = transcriptOf([{ text: 'Go', at: later(-60) }, { text: 'Done so far', at: later(30) }, { text: '[Image #1]\n\nlook', at: later(0) }]);
    const { waiting, confirmed } = settle(chat.get('s'), transcript);
    expect(waiting).toEqual([]);
    const records = withCopies(sent('look', image('first.png')), 's', chat.get('s'), confirmed, transcript);
    expect(transcript.entries.map((entry) => ('text' in entry ? read(entry.text, records, { at: entry.at }) : undefined))).toEqual([undefined, undefined, { words: 'look', names: ['first.png'] }]);
  });

  test('is not taken by a message sent just after it came', () => {
    const entries = [{ text: '[Image #1]', at: later(3) }];
    const records = once([first!], entries);
    expect(copies(once([...records, another(5)], entries))).toEqual([later(3), undefined]);
  });
});

describe('a message whose images the transcript says the source of', () => {
  const plain = (path: string) => path.replaceAll('\\', '');
  const [lost] = sent('', image('first.png'));
  const at = later(65);
  /** What shows for a message with this text, once a chat has read it with where its images came from just after it. */
  const shows = (records: readonly SentRecord[], text: string, ...images: string[]) => {
    const transcript = transcriptOf([{ text, at }]);
    const seen = withCopies(records, 's', [], [], { ...transcript, entries: [...transcript.entries, { kind: 'image-sources', paths: images, at }] });
    return { names: attachmentsIn({ session: 's', text, images, at }, seen)?.attachments.map(({ name }) => name), copies: seen.map(({ copy }) => copy) };
  };

  test('shows its own, after one with the same words that never came', () => {
    expect(shows([lost!, another(60)], '[Image #2]', plain(OTHER))).toEqual({ names: ['second.png'], copies: [undefined, at] });
    // The one that never came, had it come instead.
    expect(shows([lost!, another(60)], '[Image #2]', plain(SHOT))).toEqual({ names: ['first.png'], copies: [at, undefined] });
  });

  test('shows none of a message that never came, for an image pasted in the terminal', () => {
    expect(shows([lost!], '[Image #1]', '/data/elsewhere/7.png')).toEqual({ names: undefined, copies: [undefined] });
  });

  test('shows none of it either where the chat took the message for its copy before it read the source', () => {
    const [taken] = once([lost!], [{ text: '[Image #1]', at }]);
    expect(taken?.copy).toBe(at);
    expect(attachmentsIn({ session: 's', text: '[Image #1]', images: ['/data/elsewhere/7.png'], at }, [taken!])).toBeUndefined();
  });

  test('has all of its images from there and no others, those left in its text aside', () => {
    const two = sent('both', image('first.png'), image('second.png', OTHER));
    expect(shows(two, 'both [Image #1] [Image #2]', plain(SHOT), plain(OTHER)).names).toEqual(['first.png', 'second.png']);
    expect(shows(two, `both ${SHOT} [Image #1]`, plain(OTHER)).names).toEqual(['first.png', 'second.png']);
    expect(shows(two, 'both [Image #1] [Image #2]', plain(SHOT)).names).toBeUndefined();
    expect(shows(two, 'both [Image #1] [Image #2]', plain(SHOT), plain(OTHER), '/data/elsewhere/7.png').names).toBeUndefined();
  });

  test("stays as it is with its path in the text and another image's as the source", () => {
    expect(shows([lost!], `${SHOT} [Image #1]`, '/data/elsewhere/7.png')).toEqual({ names: undefined, copies: [undefined] });
    expect(shows([lost!], `${SHOT} [Image #1]`, plain(SHOT)).names).toEqual(['first.png']);
  });

  test('is not another message with the same image and other words', () => {
    expect(shows([lost!], 'look [Image #1]', plain(SHOT)).names).toBeUndefined();
  });
});

describe('what is kept of a message as it is sent', () => {
  const shown = { words: '', attachments: [image('first.png')] };
  let storage: Map<string, string>;
  const kept = () => recordsOf([...storage.values()][0]);
  const pasted = (seconds: number) => once(kept(), [{ text: '[Image #1]', at: later(seconds) }]).map(({ copy }) => copy);
  /** A chat whose sends fail while `down.is`. */
  const chatOf = (down: { is: boolean }) => createSentMessages(() => (down.is ? Promise.reject(new Error('no daemon')) : Promise.resolve({ queued: false })));

  beforeEach(() => {
    storage = new Map();
    vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) });
    vi.useFakeTimers({ now: SENT, toFake: ['Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test('is forgotten when it fails to go, its bubble still there, and kept again as it is sent again', async () => {
    const down = { is: true };
    const chat = chatOf(down);
    await recordSending('s', shown, (its) => chat.send('s', SHOT, [SHOT], false, its));
    const [failed] = chat.get('s');
    expect(failed?.status).toBe('failed');
    // An image pasted in the terminal is not taken for it.
    expect(pasted(60)).toEqual([]);

    const again = () => recordSending('s', failed!.shown, () => chat.retry('s', failed!.id, false));
    await again();
    expect(kept()).toEqual([]);

    down.is = false;
    vi.setSystemTime(SENT + 3_600_000);
    await again();
    expect(chat.get('s')[0]?.status).toBe('sent');
    expect(kept().map(({ key }) => key)).toEqual([chat.get('s')[0]!.shown!.record]);
    expect(pasted(3602)).toEqual([later(3602)]);
  });

  test('is there while it is on its way, once however often it is sent', async () => {
    const chat = chatOf({ is: false });
    const sending = recordSending('s', shown, (its) => chat.send('s', SHOT, [SHOT], false, its));
    expect(kept()).toHaveLength(1);
    await sending;
    await recordSending('s', chat.get('s')[0]!.shown, () => chat.retry('s', chat.get('s')[0]!.id, false));
    expect(kept()).toHaveLength(1);
  });

  test("shows on no copy once it is discarded, and leaves no other message its own late one", async () => {
    const chat = chatOf({ is: false });
    await recordSending('s', shown, (its) => chat.send('s', SHOT, [SHOT], false, its));
    recordDiscarded(chat.get('s')[0]!);
    expect(pasted(65)).toEqual([undefined]);
    expect(once([...kept(), another(60)], [{ text: '[Image #1]', at: later(65) }]).map(({ copy }) => copy)).toEqual([undefined, undefined]);
  });
});

test('reads back what it stored, and skips what is no record', () => {
  const records = sent('both', image(), pdf());
  expect(recordsOf(JSON.stringify([...records, null, 3, { key: 'k' }, { ...records[0], files: [{ name: 1 }] }]))).toEqual(records);
  expect(recordsOf('not json')).toEqual([]);
  expect(recordsOf(undefined)).toEqual([]);
});

test('keeps the latest messages only, and none of their words', () => {
  const secret = sent('my secret words', pdf());
  expect(JSON.stringify(secret)).not.toContain('secret');
  const many = Array.from({ length: 600 }).reduce<readonly SentRecord[]>((all, _, at) => withSent(all, { key: `${at}`, session: 's', sent: SENT }, { words: `m${at}`, attachments: [pdf()] }), []);
  expect(many).toHaveLength(500);
  expect(read(`m599 ${PLAN}`, many)).toBeDefined();
  expect(read(`m0 ${PLAN}`, many)).toBeUndefined();
});
