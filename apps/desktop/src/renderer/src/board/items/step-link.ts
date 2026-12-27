// A to-do's `-> link`: what it opens, if it is a web link. Anything else ("PR #214") is only said.
import { isWebUrl } from '@agent-board/daemon/web-url';

/**
 * The https address `link` opens in the browser, or null when it is not one (the OS browser takes https only). A space
 * in it is written `%20`, as a browser does.
 */
export function stepLinkUrl(link: string): string | null {
  const url = link.trim().replaceAll(' ', '%20');
  return isWebUrl(url) ? url : null;
}

/** Whether a key event came from a to-do's link button: its Enter and Space open it, and are not the card's to take. */
export const fromStepLink = (target: { closest?(selector: string): unknown } | null): boolean => target?.closest?.('.steps-link-open') != null;
