import { describe, expect, test, vi } from 'vitest';
import { attachmentsWait, createAttachments, filesIn, messageWith, middleCut, pastedFiles, pathProblem, sizeText, typeText, visibleName, type AttachmentTools } from './attachments';

const png = (name = 'a.png', size = 1) => Object.defineProperty(new File(['x'], name, { type: 'image/png' }), 'size', { value: size });
const doc = (name: string) => new File(['x'], name, { type: 'application/pdf' });

const tools = (more: Partial<AttachmentTools> = {}): AttachmentTools => ({
  keepImage: () => Promise.resolve('/kept/ab.png'),
  pathOf: (file) => `/Users/me/${file.name}`,
  picture: () => Promise.resolve(undefined),
  ...more,
});
const settled = () => new Promise((done) => setTimeout(done));

describe('attaching', () => {
  test('an image is copied, and its copy is what the agent gets', async () => {
    const attachments = createAttachments(tools());
    attachments.add([{ file: png() }]);
    expect(attachments.get()[0]).toMatchObject({ name: 'a.png', image: true, status: 'copying' });
    expect(attachmentsWait(attachments.get())).toBe('Waiting for the attachment');
    await settled();
    expect(attachments.get()[0]).toMatchObject({ status: 'ready', path: '/kept/ab.png' });
    expect(attachmentsWait(attachments.get())).toBeUndefined();
  });

  test("any other file is its own path, never copied, whatever kind of image the app can't keep", () => {
    const keepImage = vi.fn(() => Promise.resolve(''));
    const attachments = createAttachments(tools({ keepImage }));
    attachments.add([{ file: doc('the plan.pdf') }, { file: new File(['x'], 'a.heic', { type: 'image/heic' }) }, { file: new File([], 'src'), folder: true }]);
    expect(attachments.get().map((each) => each.path)).toEqual(['/Users/me/the\\ plan.pdf', '/Users/me/a.heic', '/Users/me/src']);
    expect(attachments.get().every((each) => each.status === 'ready' && !each.image)).toBe(true);
    expect(keepImage).not.toHaveBeenCalled();
  });

  test('a folder named like an image is a folder', () => {
    const attachments = createAttachments(tools());
    attachments.add([{ file: png('icons.png'), folder: true }]);
    expect(attachments.get()[0]).toMatchObject({ image: false, path: '/Users/me/icons.png' });
  });

  test('an image over 20 MB fails without being read, and trying again would not help', () => {
    const keepImage = vi.fn(() => Promise.resolve(''));
    const attachments = createAttachments(tools({ keepImage }));
    attachments.add([{ file: png('big.png', 20 * 1024 * 1024 + 1) }]);
    expect(attachments.get()[0]).toMatchObject({ status: 'failed', problem: 'the image is over 20 MB', again: false });
    expect(keepImage).not.toHaveBeenCalled();
    expect(attachmentsWait(attachments.get())).toBe('Remove the failed attachment');
  });

  test('data with no file behind it that is no image says it cannot be attached', () => {
    const attachments = createAttachments(tools({ pathOf: () => '' }));
    attachments.add([{ file: new File(['x'], 'image.tiff', { type: 'image/tiff' }) }]);
    expect(attachments.get()[0]).toMatchObject({ status: 'failed', problem: 'can’t be attached: there is no file behind it', again: false });
  });

  test('a copy that failed can be tried again', async () => {
    const keepImage = vi.fn(() => Promise.resolve('/kept/ab.png')).mockRejectedValueOnce(new Error('the disk is full'));
    const attachments = createAttachments(tools({ keepImage }));
    attachments.add([{ file: png() }]);
    await settled();
    expect(attachments.get()[0]).toMatchObject({ status: 'failed', problem: 'the disk is full', again: true });
    expect(attachmentsWait(attachments.get())).toBe('Remove the failed attachment, or try it again');
    attachments.retry(attachments.get()[0]!.id);
    expect(attachments.get()[0]!.status).toBe('copying');
    await settled();
    expect(attachments.get()[0]).toMatchObject({ status: 'ready', problem: undefined });
  });

  test('one removed while it is copied stays gone, and sending takes only what was sent', async () => {
    const attachments = createAttachments(tools());
    attachments.add([{ file: png('a.png') }, { file: doc('b.pdf') }]);
    attachments.remove([attachments.get()[0]!.id]);
    await settled();
    const sent = attachments.get();
    expect(sent.map((each) => each.name)).toEqual(['b.pdf']);
    attachments.add([{ file: doc('c.pdf') }]);
    attachments.remove(sent.map((each) => each.id));
    expect(attachments.get().map((each) => each.name)).toEqual(['c.pdf']);
  });

  test('a picture that cannot be drawn takes nothing from the attachment', async () => {
    const attachments = createAttachments(tools({ picture: () => Promise.reject(new Error('no')) }));
    attachments.add([{ file: png() }]);
    await settled();
    expect(attachments.get()[0]).toMatchObject({ status: 'ready', path: '/kept/ab.png' });
    expect(attachments.get()[0]!.picture).toBeUndefined();
  });

  test('an image is not ready before it is drawn, so a sent one shows its picture', async () => {
    const picture = {} as ImageBitmap;
    let draw: (made: ImageBitmap) => void = () => {};
    const attachments = createAttachments(tools({ picture: () => new Promise((resolve) => (draw = resolve)) }));
    attachments.add([{ file: png() }]);
    await settled();
    expect(attachments.get()[0]!.status).toBe('copying');
    draw(picture);
    await settled();
    expect(attachments.get()[0]).toMatchObject({ status: 'ready', picture });
  });
});

describe("a file's path in the message", () => {
  test.each(["/Users/me/it's a \"plan\" (1).pdf", '/Users/me/$(rm -rf ~);`ls`&.pdf', '/Users/me/Recording at 3.45\u202fPM.mov', '/Users/me/\u202efdp.exe', '/Users/me/日本 👩‍💻.txt', '/Users/me/a\\b.txt'])(
    '%j goes escaped, and unescapes to itself',
    (path) => {
      expect(pathProblem(path)).toBeUndefined();
      const attachments = createAttachments(tools({ pathOf: () => path }));
      attachments.add([{ file: doc('x') }]);
      const written = attachments.get()[0]!.path!;
      expect(written.replace(/\\(.)/gs, '$1')).toBe(path);
      expect(written).not.toMatch(/(^|[^\\])[\s;&|`$]/);
    },
  );

  // The message loses control characters on its way to the prompt, and a line break there is one, escaped or not.
  test.each(['/me/a\nb.pdf', '/me/a\r/compact', '/me/\x1b[201~.pdf', '/me/a\tb', '/me/a\x9bb', '/me/a\u2028b', '/me/fol\nder/a.pdf', '/me/ends '])('%j is refused, not sent as another path', (path) => {
    expect(pathProblem(path)).toMatch(/rename it/);
  });

  test('a message of only a file never reads as a slash command', () => {
    expect(messageWith('', ['/clear'])).toBe('/./clear');
    expect(messageWith('  ', ['/clear', '/Users/me/a.pdf'])).toBe('/./clear /Users/me/a.pdf');
    expect(messageWith('', ['/Users/me/a.pdf'])).toBe('/Users/me/a.pdf');
  });

  test('paths follow the words', () => {
    expect(messageWith('Look at these\n', ['/a/b.png', '/c/d.pdf'])).toBe('Look at these /a/b.png /c/d.pdf');
    expect(messageWith(' as typed ', [])).toBe(' as typed ');
  });
});

describe('what a paste or a drop brings', () => {
  const item = (file: File | null, isDirectory = false) => ({ kind: 'file', getAsFile: () => file, webkitGetAsEntry: () => ({ isDirectory }) });
  const clipboard = (files: File[], text = '') => ({ items: files.map((file) => item(file)) as unknown as DataTransferItemList, getData: () => text });
  const noPath = () => '';

  test('files, but not the picture a spreadsheet puts beside its text', () => {
    expect(pastedFiles(clipboard([png()]), noPath)).toHaveLength(1);
    expect(pastedFiles(clipboard([png()], 'a\tb'), noPath)).toEqual([]);
    expect(pastedFiles(null, noPath)).toEqual([]);
  });

  test('a file copied in the file manager, though its name comes as text', () => {
    expect(pastedFiles(clipboard([doc('a.pdf')], 'a.pdf'), () => '/me/a.pdf')).toHaveLength(1);
  });

  test('a folder is told from a file, dropped or pasted', () => {
    const items = [item(doc('a.pdf'), false), item(new File([], 'src'), true), item(null, false), { kind: 'string', getAsFile: () => null, webkitGetAsEntry: () => null }];
    const data = { items: items as unknown as DataTransferItemList, getData: () => '' };
    for (const files of [filesIn(data), pastedFiles(data, noPath)]) expect(files.map(({ file, folder }) => [file.name, folder])).toEqual([['a.pdf', false], ['src', true]]);
  });
});

describe('how an attachment is written', () => {
  test('a long name keeps its end', () => {
    expect(middleCut('Quarterly plan 2026.pdf')).toEqual(['Quarterly plan ', '2026.pdf']);
    expect(middleCut('a.md')).toEqual(['a.', 'md']);
    expect(middleCut('family 👩‍👩‍👧.txt').join('')).toBe('family 👩‍👩‍👧.txt');
  });

  test('its type and size', () => {
    expect(typeText({ name: 'plan.pdf', folder: false })).toBe('PDF');
    expect(typeText({ name: 'Makefile', folder: false })).toBe('File');
    expect(typeText({ name: '.env', folder: false })).toBe('File');
    expect(typeText({ name: 'src.old', folder: true })).toBe('Folder');
    expect([0, 999, 1500, 2_100_000, 3_400_000_000].map(sizeText)).toEqual(['0 bytes', '999 bytes', '2 KB', '2.1 MB', '3.4 GB']);
  });

  test('direction marks are written out, so a name reads as it is', () => {
    expect(visibleName('invoice\u202efdp.exe')).toBe('invoice⟨U+202E⟩fdp.exe');
    expect(visibleName('Shot at 3.45\u202fPM 👩‍💻.png')).toBe('Shot at 3.45\u202fPM 👩‍💻.png');
  });
});
