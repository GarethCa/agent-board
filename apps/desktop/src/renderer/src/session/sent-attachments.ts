// What was attached to the messages sent from the message boxes, kept in this browser so a message read back from a
// transcript shows its images and files as it did when it was sent. The transcript has only its text, with their paths
// in it, or a placeholder for an image the harness took.

import { useSyncExternalStore } from 'react';
import { storedValue } from '../stored-value';
import type { ShownAttachment } from './attachments';
import { imageSources, type Transcript } from './chat';
import { keptPictures } from './kept-pictures';
import { IMAGE_PLACEHOLDER, pathForms, words, type Confirmed, type SentMessage } from './sent-messages';

/** A message sent with attachments: enough to know its copy in a transcript by, and none of its words. */
export interface SentRecord {
  key: string;
  session: string;
  /** When it was sent, in milliseconds. */
  sent: number;
  /** A fingerprint of its words. */
  words: string;
  files: SentFile[];
  /** The `at` of its copy in the transcript, once a chat saw it. */
  copy?: string;
  /** Whether the user discarded it with no copy seen: one may still come, and is then not taken for another message's. */
  discarded?: true;
}

interface SentFile {
  name: string;
  folder: boolean;
  image: boolean;
  size: number;
  /** As the agent got it, escaped. */
  path: string;
}

/** A message of the user's in a transcript. */
interface ReadMessage {
  session: string;
  text: string;
  /** Where its images came from, when the transcript says: then only a message with those images can be this one. */
  images?: readonly string[];
  at?: string;
}

interface Found {
  /** The message's words, its attachments' paths left out. */
  words: string;
  attachments: ShownAttachment[];
}

/** How many messages are kept, in every session together: the last ones sent. */
const RECORDS_KEPT = 500;

/** `records` with a message sent now, in place of the oldest once there are too many. */
export function withSent(records: readonly SentRecord[], message: Pick<SentRecord, 'key' | 'session' | 'sent'>, shown: NonNullable<SentMessage['shown']>): SentRecord[] {
  const files = shown.attachments.flatMap(({ name, folder, image, file, path }) => (path === undefined ? [] : [{ name, folder, image, size: file.size, path }]));
  return [...records, { ...message, words: fingerprint(shown.words), files }].slice(-RECORDS_KEPT);
}

/**
 * The attachments of a message read from a transcript, and its words without their paths; undefined when it isn't
 * certain that it has any, and its text shows as it is. It is certain of a message a record matches whole, by the paths
 * in it or those its images came from, or, with neither, as the copy `withCopies` noted; or whose text ends with the
 * path of a copy the app keeps.
 */
export function attachmentsIn({ session, text, images, at }: ReadMessage, records: readonly SentRecord[]): Found | undefined {
  if (!mayHaveAttachments(text)) return undefined;
  const print = fingerprints();
  let noted: Found | undefined;
  for (const record of records) {
    const rest = record.session === session ? copyOf(record, { text, images }, print) : undefined;
    if (rest === undefined) continue;
    const found = { words: rest.words, attachments: record.files.map(shownFile) };
    if (rest.certain) return found;
    if (at !== undefined && record.copy === at) noted = found;
  }
  return noted ?? keptImagesAtEnd(text);
}

const mayHaveAttachments = (text: string): boolean => text.includes('/') || text.includes('[Image #');

/**
 * What is left of `text` without the attachments of `record`, when it has the words that were sent with them; `certain`
 * when their paths, in it or in `images`, say it is that message. One whose `images` are others is not.
 */
function copyOf(record: SentRecord, { text, images }: Pick<ReadMessage, 'text' | 'images'>, print: (text: string) => string): { words: string; certain: boolean } | undefined {
  const rest = withoutFiles(text, record.files);
  if (rest === undefined || print(rest.words) !== record.words) return undefined;
  const certain = images === undefined ? rest.missing.length === 0 : cameFrom(images, record.files, rest.missing);
  if (images !== undefined && !certain) return undefined;
  return { words: words(rest.words) === '' ? '' : rest.words.trim(), certain };
}

/** Whether each of `images` came from one of `files`, and each of the `missing` paths is where one of them came from. */
function cameFrom(images: readonly string[], files: readonly SentFile[], missing: readonly string[]): boolean {
  return missing.every((path) => pathForms(path).some((form) => images.includes(form))) && images.every((image) => files.some(({ path }) => pathForms(path).includes(image)));
}

/** `fingerprint`, worked out once for each text: most records leave the same words of a message. */
function fingerprints(): (text: string) => string {
  const known = new Map<string, string>();
  return (text) => {
    const print = known.get(text) ?? fingerprint(text);
    known.set(text, print);
    return print;
  };
}

/**
 * The words of `text` with `files` taken out of it, and the paths that were not there; undefined when one is
 * missing with no placeholder in its place, or there are placeholders for more images than `files` has.
 */
function withoutFiles(text: string, files: readonly SentFile[]): { words: string; missing: string[] } | undefined {
  let rest = text;
  const missing: string[] = [];
  // From the last, as the paths come after the words, which may name one of them too.
  for (const { image, path } of files.toReversed()) {
    const without = withoutLast(rest, path);
    if (without !== undefined) rest = without;
    else if (image) missing.push(path);
    else return undefined;
  }
  const images = files.filter(({ image }) => image).length;
  if (images > 0) {
    // One image may have its number written twice, and its path there too.
    const placeholders = new Set(rest.match(/\[Image #\d+\]/g)).size;
    if (placeholders < missing.length || placeholders > images) return undefined;
    rest = rest.replace(IMAGE_PLACEHOLDER, '');
  }
  return { words: rest, missing };
}

/** `text` without the last place it has `path` as a word of its own, in any of its forms, and the space before it. */
function withoutLast(text: string, path: string): string | undefined {
  // `/clear` alone is sent as `/./clear`.
  for (const form of pathForms(path).flatMap((each) => [each, `/.${each}`])) {
    for (let at = text.lastIndexOf(form); at >= 0; at = at === 0 ? -1 : text.lastIndexOf(form, at - 1)) {
      const end = at + form.length;
      if ((at === 0 || /\s/.test(text[at - 1]!)) && (end === text.length || /\s/.test(text[end]!))) return text.slice(0, Math.max(0, at - 1)) + text.slice(end);
    }
  }
  return undefined;
}

/** A path, escaped, of an image the app kept a copy of: its name is the hash of what it holds. */
const KEPT = /^\/(?:.*\/)?pasted-images\/([0-9a-f]{64}\.(?:png|jpg|gif|webp))$/s;

/** The name of the app's copy of the image at `path`, or undefined for any other path. */
export const keptName = (path: string | undefined): string | undefined => (path === undefined ? undefined : KEPT.exec(path)?.[1]);

/** The start of such a path's end, wherever it is in a text. */
const KEPT_ANYWHERE = /\/pasted-images\/[0-9a-f]{64}\./;

/**
 * The kept images `text` ends with, for a message no record is left of: sent before there were any, or long ago. None
 * when it has one among its words too: it may be several messages in one, and all of it shows as it is.
 */
function keptImagesAtEnd(text: string): Found | undefined {
  const files: Omit<SentFile, 'size'>[] = [];
  let rest = text.trimEnd();
  for (;;) {
    const start = lastWordStart(rest);
    const path = rest.slice(start);
    const name = keptName(path);
    if (name === undefined) break;
    files.unshift({ name, folder: false, image: true, path });
    rest = rest.slice(0, start).trimEnd();
  }
  return files.length === 0 || KEPT_ANYWHERE.test(rest) ? undefined : { words: rest.trim(), attachments: files.map(shownFile) };
}

/** Where the last word of `text` starts, a space escaped with a backslash being part of a word. Goes back over it once: a pasted text may be long. */
function lastWordStart(text: string): number {
  for (let at = text.length; at > 0; at -= 1) {
    if (!/\s/.test(text[at - 1]!)) continue;
    let slashes = 0;
    while (text[at - 2 - slashes] === '\\') slashes += 1;
    if (slashes % 2 === 0) return at;
  }
  return 0;
}

function shownFile({ name, folder, image, path, size }: Omit<SentFile, 'size'> & { size?: number }, id: number): ShownAttachment {
  return { id, name, folder, image, path, status: 'ready', again: false, ...(size === undefined ? {} : { file: { size } }) };
}

/** A number that stands for a message's words (cyrb53), spacing and a paste's wrapper left out: too short to read them back from. */
function fingerprint(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (const character of words(text)) {
    const code = character.codePointAt(0)!;
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** The records a stored string holds, skipping whatever isn't one. */
export function recordsOf(text: string | undefined): SentRecord[] {
  try {
    const read: unknown = JSON.parse(text ?? '[]');
    return Array.isArray(read) ? read.filter(isRecord) : [];
  } catch {
    return [];
  }
}

const isRecord = (value: unknown): value is SentRecord => {
  const { key, session, sent, words: said, files, copy } = (value ?? {}) as Partial<Record<keyof SentRecord, unknown>>;
  return [key, session, said].every((each) => typeof each === 'string') && typeof sent === 'number' && ['string', 'undefined'].includes(typeof copy) && Array.isArray(files) && files.every(isFile);
};

const isFile = (value: unknown): value is SentFile => {
  const { name, folder, image, size, path } = (value ?? {}) as Partial<Record<keyof SentFile, unknown>>;
  return typeof name === 'string' && typeof path === 'string' && typeof size === 'number' && typeof folder === 'boolean' && typeof image === 'boolean';
};

const stored = storedValue('agent-board.sent-attachments');
// Read again only when the stored string changes, so the snapshot stays the same object between changes.
let readFrom: string | undefined;
let snapshot: readonly SentRecord[] = [];
function current(): readonly SentRecord[] {
  const text = stored.get();
  if (text !== readFrom) {
    readFrom = text;
    snapshot = recordsOf(text);
  }
  return snapshot;
}

/**
 * Sends a message, or sends one again, with `send`, keeping what it has with it, and its pictures for its copy to show
 * at once. One that fails to go is forgotten: no copy of it will come, so none may be taken for it.
 */
export async function recordSending(session: string, shown: SentMessage['shown'], send: (shown: SentMessage['shown']) => Promise<boolean>): Promise<void> {
  if (shown === undefined) return void (await send(undefined));
  const key = shown.record ?? crypto.randomUUID();
  stored.set(JSON.stringify(withSent(without(key), { key, session, sent: Date.now() }, shown)));
  for (const { path, picture } of shown.attachments) {
    const name = keptName(path);
    if (name !== undefined && picture !== undefined) keptPictures.put(name, picture);
  }
  if (!(await send({ ...shown, record: key }))) stored.set(JSON.stringify(without(key)));
}

const without = (key: string): SentRecord[] => current().filter((each) => each.key !== key);

/** How long after it was sent a message's copy may come and still be taken for it, when no chat saw it come. */
const COPY_WITHIN_MS = 10 * 60_000;
/** How much earlier than it was sent a copy may say it is: clocks are read a moment apart. */
const CLOCK_SLACK_MS = 5000;

/**
 * `records` of the messages sent in `session`, each with its copy in the `transcript` noted; the same object when no
 * copy is new. A copy with the paths in it, or with where its images came from beside it, says whose it is, however many
 * messages with the same words never came. One with placeholders alone doesn't say which images it has, so it is noted
 * only when a single message could be it, however long ago the others were sent, and that one either was `confirmed` by
 * it or was sent not long before. Being confirmed is not enough: that goes by the words alone, and a message that never
 * came may be confirmed by the copy of another.
 */
export function withCopies(records: readonly SentRecord[], session: string, sent: readonly SentMessage[], confirmed: readonly Confirmed[], transcript: Transcript | undefined): readonly SentRecord[] {
  if (transcript?.status !== 'ok') return records;
  let known = records;
  const waiting = () => known.filter((record) => record.session === session && record.copy === undefined);
  if (waiting().length === 0) return records;
  const noted = new Set(records.flatMap((record) => (record.session === session && record.copy !== undefined ? [record.copy] : [])));
  // With earlier entries left out, a message sent before the first one here may have come before it.
  const from = transcript.earlier ? Date.parse(transcript.entries.find((entry) => 'at' in entry && entry.at !== undefined)?.at ?? '') : -Infinity;
  transcript.entries.forEach((entry, index) => {
    if (entry.kind !== 'user' || entry.from !== undefined || entry.at === undefined || noted.has(entry.at) || !mayHaveAttachments(entry.text)) return;
    const { text, at } = entry;
    const images = imageSources(transcript.entries, index);
    const came = Date.parse(at);
    const print = fingerprints();
    const could = waiting().flatMap((record) => {
      const copy = came - record.sent >= -CLOCK_SLACK_MS ? copyOf(record, { text, images }, print) : undefined;
      return copy === undefined ? [] : [{ record, certain: copy.certain }];
    });
    const named = could.find(({ certain }) => certain)?.record;
    const only = could.length === 1 ? could[0]!.record : undefined;
    const isIt = (record: SentRecord) =>
      record.discarded !== true &&
      (confirmed.some((each) => each.at.end === transcript.first + index + 1 && sent.find(({ id }) => id === each.id)?.shown?.record === record.key) ||
        (record.sent >= from && came - record.sent <= COPY_WITHIN_MS));
    const its = named ?? (only !== undefined && isIt(only) ? only : undefined);
    if (its === undefined) return;
    noted.add(at);
    known = known.map((each) => (each === its ? { ...each, copy: at } : each));
  });
  return known;
}

/** Notes the copies `withCopies` finds, so each message keeps its own images. */
export function recordCopies(session: string, sent: readonly SentMessage[], confirmed: readonly Confirmed[], transcript: Transcript | undefined): void {
  const next = withCopies(current(), session, sent, confirmed, transcript);
  if (next !== current()) stored.set(JSON.stringify(next));
}

/** Notes that the user discarded a message: its copy may still come, and is then not taken for another's. */
export function recordDiscarded({ shown }: SentMessage): void {
  if (shown?.record === undefined) return;
  stored.set(JSON.stringify(current().map((each) => (each.key === shown.record ? { ...each, discarded: true } : each))));
}

/** What was attached to the messages sent, in every session. */
export function useSentRecords(): readonly SentRecord[] {
  return useSyncExternalStore(stored.subscribe, current, current);
}
