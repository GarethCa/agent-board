// Finding a binary an npm package ships, and the environment to run it in. Node's own modules only, so a script run by
// plain `node` can import it as well as the app.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join } from 'node:path';

/**
 * The `binary` an npm package ships, found from the project at `projectDir` through `chain`: the project's dependency
 * first, then that one's, and so on, as a package manager that hoists nothing lays them out. Undefined when any link
 * isn't installed, or the last package has no such binary.
 */
export function packagedBinary(projectDir: string, chain: readonly string[], binary: string): string | undefined {
  try {
    let from = join(projectDir, 'package.json');
    for (const name of chain) from = createRequire(from).resolve(`${name}/package.json`);
    const path = join(dirname(from), binary);
    return existsSync(path) ? path : undefined;
  } catch {
    return undefined;
  }
}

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
