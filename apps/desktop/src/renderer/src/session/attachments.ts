import { ipcErrorMessage } from '../../../shared/errors';
import { visibleText } from '../../../shared/visible-text';
import { imageProblem, isBoardImage } from '../board/items/paste';
import { droppedPath, keepImage } from './composer-input';

/** A file picked, pasted or dropped, and whether it is a folder. */
export interface IncomingFile {
  file: File;
  folder?: boolean;
}

/** A file on its way to an agent with a message, shown above the message's words. */
export interface Attachment {
  id: number;
  file: File;
  name: string;
  folder: boolean;
  /** An image the app keeps a copy of (PNG, JPEG, GIF, WebP); any other file goes as its own path. */
  image: boolean;
  /** `copying` while an image's copy is made; then `ready`, with its `path`, or `failed`, saying why in `problem`. */
  status: 'copying' | 'ready' | 'failed';
  /** What the agent gets: its path, escaped as a terminal pastes a dropped file. */
  path?: string;
  problem?: string;
  /** Whether trying a failed one again may help. */
  again: boolean;
  /** An image, drawn small. */
  picture?: ImageBitmap;
}

/** An attachment as a message shows it: read back from a transcript, it has no file behind it, and maybe no size. */
export interface ShownAttachment extends Omit<Attachment, 'file'> {
  file?: Pick<File, 'size'>;
  /** An image whose kept copy is gone, so only its name shows. */
  gone?: boolean;
}

/** What attaching asks of the app: a stand-in for each in tests. */
export interface AttachmentTools {
  /** Keeps an image where an agent can read it: its escaped path. */
  keepImage(file: File): Promise<string>;
  /** Where the user's own file is, or '' for data with no file behind it. */
  pathOf(file: File): string;
  /** An image drawn small. */
  picture(file: File): Promise<ImageBitmap | undefined>;
}

/**
 * Control characters and line breaks. A message loses the first on its way to the prompt, and a line break in it is one
 * however it is escaped, so a path with either would reach the agent as another path.
 */
const UNSENDABLE = /[\p{Cc}\u2028\u2029]/u;

/** Why the file at `path` can't be sent as its path, or undefined. A message also loses the space it ends with. */
export function pathProblem(path: string): string | undefined {
  if (path === '') return 'can’t be attached: there is no file behind it';
  return UNSENDABLE.test(path) || /\s$/.test(path) ? 'its name, or a folder’s, has a line break or hidden character: rename it' : undefined;
}

/**
 * A message's words with its attachments' escaped `paths` after them. Alone, a file at the top of the disk (`/clear`)
 * would read as a slash command, so it is written `/./clear`, the same file.
 */
export function messageWith(words: string, paths: readonly string[]): string {
  if (paths.length === 0) return words;
  const lead = words.trim();
  if (lead !== '') return [words.trimEnd(), ...paths].join(' ');
  return paths.join(' ').replace(/^\/(?=[^/\s]*(\s|$))/, '/./');
}

/** Why the message can't go yet for its attachments' sake, or undefined. */
export function attachmentsWait(attachments: readonly Attachment[]): string | undefined {
  const failed = attachments.filter((each) => each.status === 'failed');
  if (failed.length > 0) return failed.some((each) => each.again) ? 'Remove the failed attachment, or try it again' : 'Remove the failed attachment';
  return attachments.some((each) => each.status === 'copying') ? 'Waiting for the attachment' : undefined;
}

/**
 * The files a paste brought. None when it also carries text, as a copy from a spreadsheet puts a picture beside its
 * text, unless there are files behind it: a file copied in the file manager comes with its name as text.
 */
export function pastedFiles(data: Pick<DataTransfer, 'items' | 'getData'> | null, pathOf: AttachmentTools['pathOf']): IncomingFile[] {
  if (data === null) return [];
  const files = filesIn(data);
  return data.getData('text/plain') === '' ? files : files.filter(({ file }) => pathOf(file) !== '');
}

/** The files and folders a drop brought, or a paste. */
export function filesIn(data: Pick<DataTransfer, 'items'>): IncomingFile[] {
  return [...data.items].flatMap((item) => {
    const file = item.kind === 'file' ? item.getAsFile() : null;
    return file === null ? [] : [{ file, folder: item.webkitGetAsEntry()?.isDirectory === true }];
  });
}

/** The attachments of one message box. */
export function createAttachments(tools: AttachmentTools) {
  let all: readonly Attachment[] = [];
  const listeners = new Set<() => void>();
  let ids = 0;

  const set = (next: readonly Attachment[]) => {
    all = next;
    for (const listener of listeners) listener();
  };
  const update = (id: number, change: Partial<Attachment>) => set(all.map((each) => (each.id === id ? { ...each, ...change } : each)));

  /** Copies an image and draws it. It is ready only with both, or with its drawing failed, so a sent one has its picture. */
  const copy = async ({ id, file, picture }: Attachment) => {
    const drawn = picture === undefined && tools.picture(file).then((made) => update(id, { picture: made }), () => undefined);
    try {
      const [path] = await Promise.all([tools.keepImage(file), drawn]);
      update(id, { status: 'ready', path });
    } catch (error) {
      update(id, { status: 'failed', problem: ipcErrorMessage(error), again: true });
    }
  };

  const attach = ({ file, folder = false }: IncomingFile): Attachment => {
    const image = !folder && isBoardImage(file);
    const from = { id: ++ids, file, name: file.name, folder, image, again: false };
    const path = image ? undefined : tools.pathOf(file);
    const problem = path === undefined ? imageProblem(file) : pathProblem(path);
    if (problem !== undefined) return { ...from, status: 'failed', problem };
    return path === undefined ? { ...from, status: 'copying' } : { ...from, status: 'ready', path: droppedPath(path) };
  };

  return {
    get: () => all,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    add(files: readonly IncomingFile[]) {
      const added = files.map(attach);
      set([...all, ...added]);
      for (const each of added) {
        if (each.status === 'copying') void copy(each);
      }
    },
    /** Copies an image whose copy failed again. */
    retry(id: number) {
      const failed = all.find((each) => each.id === id && each.status === 'failed' && each.again);
      if (failed === undefined) return;
      update(id, { status: 'copying', problem: undefined });
      void copy(failed);
    },
    remove(gone: readonly number[]) {
      set(all.filter((each) => !gone.includes(each.id)));
    },
  };
}

/** The longest side, in pixels, an image is kept at to draw: sharp at the size a sent one shows. */
const PICTURE_SIDE = 416;

/** `file`, an image, drawn small: what a canvas shows, as the page may load no picture from outside the app. */
export async function smallPicture(file: Blob): Promise<ImageBitmap> {
  const whole = await createImageBitmap(file);
  const scale = Math.min(1, PICTURE_SIDE / Math.max(whole.width, whole.height));
  const side = (length: number) => Math.max(1, Math.round(length * scale));
  try {
    return await createImageBitmap(whole, { resizeWidth: side(whole.width), resizeHeight: side(whole.height), resizeQuality: 'medium' });
  } finally {
    whole.close();
  }
}

/** The app's own ways to attach. */
export const attachmentTools: AttachmentTools = {
  keepImage,
  pathOf: (file) => window.agentBoard.agents.pathOfFile(file),
  picture: smallPicture,
};

/** How many characters of a name's end always show. */
const NAME_END = 8;

/** A name in two parts: its start, which may be cut short, and its end, which always shows. */
export function middleCut(name: string): [start: string, end: string] {
  const letters = [...new Intl.Segmenter().segment(name)].map((each) => each.segment);
  const at = letters.length - Math.min(NAME_END, Math.floor(letters.length / 2));
  return [letters.slice(0, at).join(''), letters.slice(at).join('')];
}

/** Marks that turn the direction of the text round them, so `exe.pdf` could be `fdp.exe`. */
const DIRECTION_MARKS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** A file's name with each direction mark in it written out. */
export const visibleName = (name: string): string => name.replace(DIRECTION_MARKS, visibleText);

/** What kind of file it is, by its name: "PDF". */
export function typeText({ name, folder }: Pick<Attachment, 'name' | 'folder'>): string {
  if (folder) return 'Folder';
  return /[^.]\.([\p{L}\p{N}]{1,8})$/u.exec(name)?.[1]!.toUpperCase() ?? 'File';
}

/** A file's size as the file manager writes it: "2.1 MB". */
export function sizeText(bytes: number): string {
  if (bytes < 1000) return `${bytes} bytes`;
  if (bytes < 999_500) return `${Math.round(bytes / 1e3)} KB`;
  return bytes < 999.95e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${(bytes / 1e9).toFixed(1)} GB`;
}
