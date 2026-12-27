import { readFileSync, renameSync, writeFileSync } from 'node:fs';

/** What a file main keeps holds; undefined if it isn't there, or can't be read. */
export function readJsonFile(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/** Writes a file main keeps, whole or not at all, for the user alone to read. */
export function writeJsonFile(file: string, value: unknown): void {
  const staged = `${file}.${process.pid}.tmp`;
  writeFileSync(staged, JSON.stringify(value), { mode: 0o600 });
  renameSync(staged, file);
}
