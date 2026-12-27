import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { childEnv, sessionEnv } from '../src/sessions.ts';
import { findUtf8Locale, withUtf8Language } from '../src/utf8-language.ts';

/** A machine that has only the files at `paths`. */
const having =
  (...paths: string[]) =>
  (path: string) =>
    paths.includes(path);

const MAC_EN_US = '/usr/share/locale/en_US.UTF-8/LC_CTYPE';
const MAC_C = '/usr/share/locale/C.UTF-8/LC_CTYPE';

describe('findUtf8Locale', () => {
  it('is C.UTF-8 on a Mac, the name a Linux host it reaches over ssh has too, or en_US.UTF-8 on one without it', () => {
    expect(findUtf8Locale('darwin', having(MAC_EN_US, MAC_C))).toBe('C.UTF-8');
    expect(findUtf8Locale('darwin', having(MAC_EN_US))).toBe('en_US.UTF-8');
  });

  it('is C.UTF-8 on Linux, under either name its folder goes by', () => {
    expect(findUtf8Locale('linux', having('/usr/lib/locale/C.utf8/LC_CTYPE'))).toBe('C.UTF-8');
    expect(findUtf8Locale('linux', having('/usr/lib/locale/C.UTF-8/LC_CTYPE'))).toBe('C.UTF-8');
  });

  it('is none on a machine without one, and on Windows', () => {
    expect(findUtf8Locale('darwin', having())).toBeUndefined();
    expect(findUtf8Locale('linux', having(MAC_EN_US))).toBeUndefined();
    expect(findUtf8Locale('win32', () => true)).toBeUndefined();
  });
});

describe('withUtf8Language', () => {
  it('sets LC_CTYPE alone when no language is set, so wording, dates and sorting stay as they were', () => {
    expect(withUtf8Language({ PATH: '/bin' }, 'en_US.UTF-8')).toEqual({ PATH: '/bin', LC_CTYPE: 'en_US.UTF-8' });
  });

  it('takes an empty value for none, as programs do', () => {
    expect(withUtf8Language({ LC_ALL: '', LC_CTYPE: '', LANG: '' }, 'en_US.UTF-8')).toEqual({ LC_ALL: '', LC_CTYPE: 'en_US.UTF-8', LANG: '' });
  });

  it.each(['LC_ALL', 'LC_CTYPE', 'LANG'])('leaves the environment alone when %s is set, C included', (name) => {
    for (const value of ['C', 'POSIX', 'ja_JP.eucJP', 'en_GB.UTF-8']) expect(withUtf8Language({ [name]: value }, 'en_US.UTF-8')).toEqual({ [name]: value });
  });

  it('leaves the environment alone when the machine has no UTF-8 locale', () => {
    expect(withUtf8Language({ PATH: '/bin' }, undefined)).toEqual({ PATH: '/bin' });
  });
});

describe('what the daemon starts', () => {
  const locale = findUtf8Locale(process.platform, existsSync);

  it.skipIf(locale === undefined)("gets this machine's UTF-8 locale, a session and a command both, when the daemon has no language", () => {
    expect(childEnv({ PATH: '/bin' }).LC_CTYPE).toBe(locale);
    expect(sessionEnv('s1', { PATH: '/bin' }).LC_CTYPE).toBe(locale);
  });

  it("keeps the daemon's own language", () => {
    expect(childEnv({ LANG: 'C' })).toEqual({ LANG: 'C' });
    expect(sessionEnv('s1', { LANG: 'C' }).LC_CTYPE).toBeUndefined();
  });
});
