import { symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runsTranslated } from '../src/native-arch.ts';
import { tempDataDir } from './helpers.ts';

const X86_64 = 0x01000007;
const ARM64 = 0x0100000c;

/** A thin 64-bit Mach-O header for one CPU type, little-endian as the file stores it. */
function thin(cpu: number): Buffer {
  const header = Buffer.alloc(32);
  header.writeUInt32LE(0xfeedfacf, 0);
  header.writeInt32LE(cpu, 4);
  return header;
}

/** A universal (fat) header listing `cpus`, big-endian as the file stores it; `fat64` has 32-byte slice entries. */
function fat(cpus: number[], { fat64 = false } = {}): Buffer {
  const entry = fat64 ? 32 : 20;
  const header = Buffer.alloc(8 + cpus.length * entry);
  header.writeUInt32BE(fat64 ? 0xcafebabf : 0xcafebabe, 0);
  header.writeUInt32BE(cpus.length, 4);
  cpus.forEach((cpu, i) => header.writeInt32BE(cpu, 8 + i * entry));
  return header;
}

/** A thin 32-bit Mach-O header. */
function thin32(cpu: number): Buffer {
  const header = Buffer.alloc(28);
  header.writeUInt32LE(0xfeedface, 0);
  header.writeInt32LE(cpu, 4);
  return header;
}

function file(contents: Buffer | string): string {
  const path = join(tempDataDir(), 'shell');
  writeFileSync(path, contents);
  return path;
}

describe('runsTranslated', () => {
  const appleSilicon = { platform: 'darwin' as const, arch: 'arm64' };

  it('is true for an Intel-only shell on Apple silicon', () => {
    expect(runsTranslated(file(thin(X86_64)), appleSilicon)).toBe(true);
    expect(runsTranslated(file(fat([X86_64])), appleSilicon)).toBe(true);
    expect(runsTranslated(file(fat([X86_64], { fat64: true })), appleSilicon)).toBe(true);
  });

  it('is false for a shell with an arm64 build', () => {
    expect(runsTranslated(file(thin(ARM64)), appleSilicon)).toBe(false);
    expect(runsTranslated(file(fat([X86_64, ARM64])), appleSilicon)).toBe(false);
    expect(runsTranslated(file(fat([X86_64, ARM64], { fat64: true })), appleSilicon)).toBe(false);
  });

  it('follows a symlink to the shell', () => {
    const target = file(thin(X86_64));
    const link = join(tempDataDir(), 'fish');
    symlinkSync(target, link);
    expect(runsTranslated(link, appleSilicon)).toBe(true);
  });

  it('is false off Apple silicon, where nothing is translated', () => {
    const intel = file(thin(X86_64));
    expect(runsTranslated(intel, { platform: 'darwin', arch: 'x64' })).toBe(false);
    expect(runsTranslated(intel, { platform: 'linux', arch: 'arm64' })).toBe(false);
  });

  it('is false for a script, a missing file, a truncated header, or a 32-bit i386 binary', () => {
    expect(runsTranslated(file(thin32(0x00000007 /* i386 */)), appleSilicon)).toBe(false);
    expect(runsTranslated(file('#!/bin/sh\nexec zsh "$@"\n'), appleSilicon)).toBe(false);
    expect(runsTranslated(join(tempDataDir(), 'missing'), appleSilicon)).toBe(false);
    expect(runsTranslated(file(fat([X86_64, ARM64]).subarray(0, 20)), appleSilicon)).toBe(false);
  });

  it.runIf(process.platform === 'darwin' && process.arch === 'arm64')('is false for the system zsh, which is universal', () => {
    expect(runsTranslated('/bin/zsh')).toBe(false);
  });
});
