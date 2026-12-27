import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AttachmentRow } from './AttachmentRow';
import type { ShownAttachment } from './attachments';
import { keptPictures } from './kept-pictures';
import { keptName } from './sent-attachments';

/** How far past the chat's edges a message's pictures are loaded, so they are there as it scrolls in. */
const LOAD_AHEAD = '600px 0px';

/**
 * The attachments of a message read back from the transcript, its images drawn from the app's kept copies. A picture is
 * loaded as its message comes near what shows of the chat, so a long one doesn't load them all; one whose copy is gone
 * shows its name.
 */
export function SentAttachments({ attachments }: { attachments: readonly ShownAttachment[] }) {
  const row = useRef<HTMLUListElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const place = row.current;
    if (place === null) return undefined;
    const seen = new IntersectionObserver((entries) => setNear(entries.at(-1)?.isIntersecting === true), { root: place.closest('.chat-view'), rootMargin: LOAD_AHEAD });
    seen.observe(place);
    return () => seen.disconnect();
  }, []);
  // One string for what all of them are at, so a message draws again only when a picture of its own comes or goes.
  const names = attachments.map((each) => (each.image ? keptName(each.path) : undefined));
  useSyncExternalStore(keptPictures.subscribe, () => names.map((name) => (name === undefined || keptPictures.get(name) !== undefined ? 1 : 0)).join(''), () => '');
  useEffect(() => {
    if (!near) return undefined;
    return keptPictures.use(attachments.flatMap(({ image, path }) => (image ? (keptName(path) ?? []) : [])));
  }, [near, attachments]);
  const shown = attachments.map((each, index): ShownAttachment => {
    const name = names[index];
    if (!each.image) return each;
    const picture = name === undefined ? 'gone' : keptPictures.get(name);
    return picture === 'gone' ? { ...each, gone: true } : { ...each, picture };
  });
  return <AttachmentRow ref={row} attachments={shown} />;
}
