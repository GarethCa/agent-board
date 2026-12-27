// The one way the window gets a picture from the disk: the app's own copy of an image sent with a message.

import { readSync } from 'node:fs';
import { join } from 'node:path';
import { sniffImage } from '@agent-board/daemon/image-store';
import { MAX_IMAGE_BYTES, PASTED_IMAGES_DIR } from '@agent-board/daemon/protocol';
import { realPath, withPlainFile } from '@agent-board/daemon/user-files';

/** What a kept copy is named: its hash, and the kind of image it is. No name with a folder in it is one. */
const KEPT_NAME = /^[0-9a-f]{64}\.(png|jpg|gif|webp)$/;

/**
 * The bytes of the kept copy called `name`, or null: for any other name, one that is gone, a link (it or its folder),
 * anything but a plain file, one over `MAX_IMAGE_BYTES`, and one whose bytes aren't the image its name says. `name`
 * comes from the window, which takes it from a transcript, so nothing about it is trusted.
 */
export function keptPicture(dataDir: string, name: unknown): Uint8Array | null {
  if (typeof name !== 'string') return null;
  const ext = KEPT_NAME.exec(name)?.[1];
  if (ext === undefined) return null;
  try {
    return withPlainFile(join(realPath(dataDir), PASTED_IMAGES_DIR, name), (file, { size }) => {
      if (size > MAX_IMAGE_BYTES) return null;
      const bytes = new Uint8Array(size);
      let read = 0;
      // No more than the size checked, however the file grows meanwhile.
      while (read < size) {
        const more = readSync(file, bytes, read, size - read, read);
        if (more === 0) return null;
        read += more;
      }
      return sniffImage(bytes) === ext ? bytes : null;
    });
  } catch {
    return null;
  }
}
