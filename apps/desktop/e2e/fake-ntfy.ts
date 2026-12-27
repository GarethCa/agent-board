import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/** What the app's daemon needs to send to `fakeNtfy`: a test's daemon posts nothing to this machine without it. */
export const TO_THIS_MAC = { AGENT_BOARD_NOTICES_TO_THIS_MAC: '1' };

/** An ntfy server on 127.0.0.1, or a webhook's, that keeps the path, title and token of what it is sent, and answers 200 until told otherwise. */
export async function fakeNtfy() {
  const received: { path: string | undefined; title: string | undefined; authorization: string | undefined }[] = [];
  let status = 200;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const { title } = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as { title?: string };
      received.push({ path: request.url, title, authorization: request.headers.authorization });
      response.writeHead(status).end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    received,
    answer: (next: number) => void (status = next),
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
