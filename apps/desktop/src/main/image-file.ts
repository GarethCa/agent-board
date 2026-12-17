import { join } from 'node:path';
import { IMAGE_EXTENSIONS, SIMULATOR_STILLS_FOLDER, simulatorStillFile } from '@agent-board/daemon/protocol';

const STORED = new RegExp(`^[0-9a-f]{64}\\.(${IMAGE_EXTENSIONS.join('|')})$`);
const STILL = /^simulator-([0-9a-z-]{1,64})\.jpg$/;

/** The file in `dataDir` an image URL (shared/image-url.ts) names: a stored image or a simulator's screenshot, and nothing else. */
export function imageFile(dataDir: string, url: string): string | undefined {
  let name: string;
  try {
    name = new URL(url).hostname;
  } catch {
    return undefined;
  }
  if (STORED.test(name)) return join(dataDir, 'images', name);
  const udid = STILL.exec(name)?.[1];
  return udid === undefined ? undefined : join(dataDir, SIMULATOR_STILLS_FOLDER, simulatorStillFile(udid));
}
