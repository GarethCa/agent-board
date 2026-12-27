import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { onTestFinished } from 'vitest';

export interface ReceivedPost {
  method: string | undefined;
  path: string | undefined;
  authorization: string | undefined;
  body: { topic?: string; title?: string; message?: string };
}

/** An ntfy server on 127.0.0.1 that keeps what it is sent, and answers 200 until told otherwise. Closed as the test ends. */
export async function fakeNtfy() {
  const received: ReceivedPost[] = [];
  let next: { status: number; headers: Record<string, string>; body: string } = { status: 200, headers: {}, body: '{}' };
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      received.push({ method: request.method, path: request.url, authorization: request.headers.authorization, body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as ReceivedPost['body'] });
      response.writeHead(next.status, next.headers).end(next.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    received,
    answer(status: number, headers: Record<string, string> = {}, body = '{}'): void {
      next = { status, headers, body };
    },
  };
}
