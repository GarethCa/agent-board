// Refuses the connections of a page of an agent's own making: an HTML plan's (plan-lockdown.ts) and the one Mermaid
// source is drawn in (mermaid-page.ts). They are sent to one port of the app's own, which refuses them. The rules on
// what each may load are its own lockdown's.
import type { Session, WebContents } from 'electron';
import { createServer, type AddressInfo } from 'node:net';

let refusing: Promise<number> | undefined;

/** The port that refuses every connection, held by the app from its first use for as long as it runs. */
function refusingPort(): Promise<number> {
  refusing ??= new Promise<number>((resolve, reject) => {
    const server = createServer((socket) => {
      socket.on('error', () => {});
      socket.resetAndDestroy();
    });
    // Kept on after it listens: a later error, a failed accept say, ends neither the port nor the app.
    server.on('error', reject);
    // Should it ever close, the next page asks for a new one.
    server.on('close', () => (refusing = undefined));
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
    // It never keeps the app open.
    server.unref();
  }).catch((error: unknown) => {
    // The next page asks for it again.
    refusing = undefined;
    throw error;
  });
  return refusing;
}

/**
 * Sends `session`'s connections to the port that refuses them, those to this machine among them. Wait for it
 * before its first page loads; a page whose session could not be set isn't to be opened.
 */
export async function keepSessionOffline(session: Session): Promise<void> {
  await session.setProxy({ mode: 'fixed_servers', proxyRules: `http://127.0.0.1:${await refusingPort()}`, proxyBypassRules: '<-loopback>' });
}

/** Holds the page in `contents` to the proxy `keepSessionOffline` gave its session. */
export function keepContentsOffline(contents: WebContents): void {
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
}
