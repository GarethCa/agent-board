import { closeSync, openSync, readSync, realpathSync } from 'node:fs';

const CPU_TYPE_X86_64 = 0x01000007;
const CPU_TYPE_ARM64 = 0x0100000c;

/** Enough of a Mach-O file to read its header and every slice a universal binary lists. */
const HEADER_BYTES = 4096;

/**
 * `exec` through this runs a command as arm64 when it has an arm64 build, and as x86_64 otherwise. An Intel-only
 * process passes its x86_64 preference to everything it starts, native processes included: a harness exec'd from an
 * Intel shell would run every universal tool it starts (zsh, bash…) under Rosetta. `arch` resets the preference. An
 * Intel-only tool (an Intel Homebrew git) still runs under Rosetta, whoever starts it. `/usr/bin/arch` is a system
 * binary, so macOS strips `DYLD_*` from its environment, as it already does at `/bin/zsh`.
 */
export const NATIVE_ARCH_PREFIX = ['/usr/bin/arch', '-arm64', '-x86_64'];

/** The CPU types a Mach-O file is built for, or undefined when it is not one (a script) or can't be read. */
function machOCpuTypes(path: string): number[] | undefined {
  let header: Buffer;
  try {
    const fd = openSync(realpathSync(path), 'r');
    try {
      header = Buffer.alloc(HEADER_BYTES);
      header = header.subarray(0, readSync(fd, header, 0, HEADER_BYTES, 0));
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
  if (header.length < 8) return undefined;
  const littleMagic = header.readUInt32LE(0);
  if (littleMagic === 0xfeedfacf || littleMagic === 0xfeedface) return [header.readInt32LE(4)];
  const fatMagic = header.readUInt32BE(0);
  if (fatMagic !== 0xcafebabe && fatMagic !== 0xcafebabf) return undefined;
  const entryBytes = fatMagic === 0xcafebabf ? 32 : 20;
  const count = header.readUInt32BE(4);
  if (count === 0 || 8 + count * entryBytes > header.length) return undefined;
  return Array.from({ length: count }, (_, i) => header.readInt32BE(8 + i * entryBytes));
}

/**
 * Whether `path` runs under Rosetta here: an Intel-only Mach-O on an Apple silicon Mac. False for a native or
 * universal binary, a script, a file that can't be read, and on any other machine. The daemon must run natively to tell.
 */
export function runsTranslated(path: string, host: { platform: NodeJS.Platform; arch: string } = process): boolean {
  if (host.platform !== 'darwin' || host.arch !== 'arm64') return false;
  const cpus = machOCpuTypes(path);
  return cpus !== undefined && cpus.includes(CPU_TYPE_X86_64) && !cpus.includes(CPU_TYPE_ARM64);
}
