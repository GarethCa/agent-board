// The environment to run an ffmpeg in. Node's own modules only, so a script run by plain `node` can import it as well as
// the app.
import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';

/**
 * The environment to run `binary` in. An ffmpeg shipped in an npm package may load its libav libraries by bare name from beside it, so a
 * binary with them beside it gets its own folder on the library path; any other runs in `env` as it is.
 */
export function ffmpegEnv(binary: string, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  if (!isAbsolute(binary)) return env;
  const dir = dirname(binary);
  if (!existsSync(join(dir, 'libavcodec.dylib'))) return env;
  return { ...env, DYLD_LIBRARY_PATH: [dir, env.DYLD_LIBRARY_PATH].filter(Boolean).join(':') };
}
