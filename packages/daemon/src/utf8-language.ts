import { existsSync } from 'node:fs';

/** What says which language and character set a program works in: a value in any of them is the user's choice. */
const LANGUAGE_VARS = ['LC_ALL', 'LC_CTYPE', 'LANG'] as const;

/** Where each system keeps the UTF-8 locales to use, best first: a locale is there when its character table is. */
const UTF8_LOCALES: Partial<Record<NodeJS.Platform, { name: string; table: string }[]>> = {
  // Every UTF-8 locale of macOS has the same table, so the user's own region would change nothing here. The name matters
  // elsewhere: macOS's `ssh` sends the variable on, and many Linux hosts have only `C.UTF-8`. One without the locale it is
  // sent falls back to ASCII, whatever its own `LANG`.
  darwin: [
    { name: 'C.UTF-8', table: '/usr/share/locale/C.UTF-8/LC_CTYPE' },
    { name: 'en_US.UTF-8', table: '/usr/share/locale/en_US.UTF-8/LC_CTYPE' },
  ],
  linux: [
    { name: 'C.UTF-8', table: '/usr/lib/locale/C.utf8/LC_CTYPE' },
    { name: 'C.UTF-8', table: '/usr/lib/locale/C.UTF-8/LC_CTYPE' },
  ],
};

/** The UTF-8 locale to give programs on `platform`, or undefined where none of the known ones is there. */
export function findUtf8Locale(platform: NodeJS.Platform, exists: (path: string) => boolean): string | undefined {
  return UTF8_LOCALES[platform]?.find(({ table }) => exists(table))?.name;
}

let found: { locale: string | undefined } | undefined;

/** This machine's, looked up once: a file check or two. */
export function utf8Locale(): string | undefined {
  found ??= { locale: findUtf8Locale(process.platform, existsSync) };
  return found.locale;
}

/**
 * `env` with text in UTF-8 when it names no language at all. macOS gives an app opened from the Dock or Finder none, so
 * its daemon has none either, and a shell started without one takes each byte of an accent or an emoji for a character
 * of its own. Any value the user set stays, `C` included; an empty one counts as none, as it does to programs.
 *
 * Only `LC_CTYPE`, the character set: `LANG` would also change the wording, dates and sorting of what programs print,
 * which a gate or a script may read. It wins over a `LANG` that the user's shell files set later, for the character set alone.
 */
export function withUtf8Language(env: Record<string, string>, locale: string | undefined): Record<string, string> {
  if (locale === undefined || LANGUAGE_VARS.some((name) => env[name])) return env;
  return { ...env, LC_CTYPE: locale };
}
