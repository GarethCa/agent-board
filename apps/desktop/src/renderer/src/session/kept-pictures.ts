// The small pictures of the images in sent messages, drawn from the app's kept copies and held in memory: each is read
// once, not again each time its chat reads its transcript.

import { smallPicture } from './attachments';

/** How many are held, but for those in use: far more than show at once, each at most 416 by 416 pixels (700 KB). */
const PICTURES_HELD = 100;

/** The pictures by their kept copy's name. `read` gives its bytes, or null when it is gone. */
export function createKeptPictures(read: (name: string) => Promise<Uint8Array<ArrayBuffer> | null>, draw: (image: Blob) => Promise<ImageBitmap>, held = PICTURES_HELD) {
  const pictures = new Map<string, ImageBitmap | 'gone'>();
  const loading = new Map<string, Promise<void>>();
  /** The names in use, once for each that uses it. */
  const uses: string[] = [];
  const listeners = new Set<() => void>();

  const put = (name: string, picture: ImageBitmap | 'gone') => {
    pictures.delete(name);
    pictures.set(name, picture);
    for (const each of [...pictures.keys()]) {
      if (pictures.size <= held) break;
      if (each !== name && !uses.includes(each)) pictures.delete(each);
    }
    for (const listener of listeners) listener();
  };
  const readAndDraw = async (name: string) => {
    try {
      const bytes = await read(name);
      put(name, bytes === null ? 'gone' : await draw(new Blob([bytes])));
    } catch {
      put(name, 'gone');
    }
    loading.delete(name);
  };
  const load = (name: string): Promise<void> => {
    if (pictures.has(name)) return Promise.resolve();
    const going = loading.get(name) ?? readAndDraw(name);
    loading.set(name, going);
    return going;
  };

  return {
    /** The picture; `gone` when there is no copy that draws; undefined until it is loaded. */
    get: (name: string) => pictures.get(name),
    put,
    load,
    /** Loads the pictures and keeps them, however many others come, until what it returns is called. */
    use(names: readonly string[]): () => void {
      uses.push(...names);
      for (const name of names) void load(name);
      return () => {
        for (const name of names) uses.splice(uses.indexOf(name), 1);
      };
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/** The app's own. */
export const keptPictures = createKeptPictures((name) => window.agentBoard.agents.keptPicture(name), smallPicture);
