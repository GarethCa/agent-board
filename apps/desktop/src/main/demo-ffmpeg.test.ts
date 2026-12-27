import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pickEncoder } from './demo-ffmpeg';
import { ffmpegEnv } from './packaged-binary';

const dir = mkdtempSync(join(tmpdir(), 'demo-ffmpeg-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Writes `files` (path to contents) under `root`. */
function tree(root: string, files: Record<string, string>): void {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), body);
  }
}

describe('ffmpegEnv', () => {
  it("puts the binary's own folder first on the library path when its libav libraries sit beside it", () => {
    tree(join(dir, 'bundled'), { ffmpeg: '', 'libavcodec.dylib': '' });
    expect(ffmpegEnv(join(dir, 'bundled', 'ffmpeg'), { PATH: '/bin' })).toEqual({ PATH: '/bin', DYLD_LIBRARY_PATH: join(dir, 'bundled') });
    expect(ffmpegEnv(join(dir, 'bundled', 'ffmpeg'), { DYLD_LIBRARY_PATH: '/opt/lib' }).DYLD_LIBRARY_PATH).toBe(`${join(dir, 'bundled')}:/opt/lib`);
  });

  it('leaves the environment alone for ffmpeg on the PATH, or one without libraries beside it', () => {
    const env = { PATH: '/bin' };
    expect(ffmpegEnv('ffmpeg', env)).toBe(env);
    tree(join(dir, 'brew'), { ffmpeg: '' });
    expect(ffmpegEnv(join(dir, 'brew', 'ffmpeg'), env)).toBe(env);
  });
});

/** An `ffmpeg -encoders` listing with `codecs`. */
const listing = (...codecs: string[]) => ['Encoders:', ' ------', ...codecs.map((codec) => ` V....D ${codec}  (codec x)`)].join('\n');

describe('pickEncoder', () => {
  it('takes hardware ProRes when ffmpeg has it', () => {
    expect(pickEncoder(listing('libx264', 'prores_ks', 'prores_videotoolbox'))).toEqual({ encoder: 'prores' });
  });

  it('falls back to software ProRes, then hardware H.264, then x264', () => {
    expect(pickEncoder(listing('libx264', 'prores_ks', 'h264_videotoolbox'))).toEqual({ encoder: 'prores-sw' });
    expect(pickEncoder(listing('libx264', 'h264_videotoolbox'))).toEqual({ encoder: 'h264' });
    expect(pickEncoder(listing('libx264'))).toEqual({ encoder: 'x264' });
  });

  it('says what it looked for when ffmpeg has none of them', () => {
    expect(pickEncoder(listing('png'))).toEqual({ why: 'it has none of prores_videotoolbox, prores_ks, h264_videotoolbox, libx264' });
  });

  it('keeps to the encoder asked for, and says so when ffmpeg lacks it', () => {
    expect(pickEncoder(listing('prores_videotoolbox', 'libx264'), 'x264')).toEqual({ encoder: 'x264' });
    expect(pickEncoder(listing('libx264'), 'prores')).toEqual({ why: 'it has no prores_videotoolbox encoder' });
  });

  it("doesn't take a codec whose name only starts another's", () => {
    expect(pickEncoder(listing('prores_videotoolbox_x'))).toEqual({ why: expect.stringContaining('none of') });
  });
});
