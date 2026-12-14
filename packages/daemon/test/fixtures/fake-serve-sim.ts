// A fake of serve-sim's middleware (`serve-sim/middleware`), for the simulator tests: the stream host imports it in
// place of the real one. It answers a device's `config` and `stream.mjpeg` from `screen.json` in FAKE_SERVE_SIM_DIR,
// takes the input WebSocket, and logs every request and every input frame there. No simulator, no native addon.
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';

const dir = process.env.FAKE_SERVE_SIM_DIR ?? '';
const log = (file: string, entry: unknown) => appendFileSync(join(dir, file), `${JSON.stringify(entry)}\n`);

/** The screen size a device's `config` reports: 0×0 until the test writes one, as for a device still starting. */
function screenOf(udid: string): { width: number; height: number } {
  try {
    const screens = JSON.parse(readFileSync(join(dir, 'screen.json'), 'utf8')) as Record<string, { width: number; height: number }>;
    return screens[udid] ?? { width: 0, height: 0 };
  } catch {
    return { width: 0, height: 0 };
  }
}

const deviceOf = (url: string | undefined) => /^\/helper\/([^/]+)\/([^/?]+)/.exec(url ?? '') ?? undefined;

export function simMiddleware(options: { basePath?: string; proxyHelpers?: boolean }) {
  log('requests.jsonl', { options });
  log('requests.jsonl', { pid: process.pid });
  const middleware = async (req: IncomingMessage, res: ServerResponse, next?: () => void): Promise<void> => {
    const match = deviceOf(req.url);
    log('requests.jsonl', { url: req.url });
    if (match === undefined) return next?.();
    const screen = screenOf(match[1] ?? '');
    if (match[2] === 'config') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ...screen, orientation: 'portrait' }));
    } else if (match[2] === 'stream.mjpeg') {
      if (screen.width === 0) {
        res.writeHead(503);
        res.end();
      } else {
        res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace; boundary=frame' });
        res.end('--frame\r\nContent-Type: image/jpeg\r\n\r\n\r\n');
      }
    } else {
      next?.();
    }
  };
  return Object.assign(middleware, {
    setServerPort(port: number) {
      log('requests.jsonl', { port });
    },
    handleUpgrade(req: IncomingMessage, socket: Duplex) {
      const udid = deviceOf(req.url)?.[1] ?? '';
      log('requests.jsonl', { upgrade: req.url, origin: req.headers.origin ?? null });
      const key = req.headers['sec-websocket-key'] ?? '';
      const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      let pending = Buffer.alloc(0);
      socket.on('error', () => {});
      socket.on('data', (chunk: Buffer) => {
        pending = Buffer.concat([pending, chunk]);
        for (;;) {
          const frame = readFrame(pending);
          if (frame === null) return;
          pending = pending.subarray(frame.length);
          if (frame.opcode === 8) {
            socket.end();
            return;
          }
          if (frame.opcode === 2) {
            log('frames.jsonl', { udid, tag: frame.payload[0], body: JSON.parse(frame.payload.subarray(1).toString('utf8')) as unknown });
          }
        }
      });
    },
  });
}

/** One whole masked client frame at the start of `bytes`, or null until it has all come. */
function readFrame(bytes: Buffer): { opcode: number; payload: Buffer; length: number } | null {
  if (bytes.length < 2) return null;
  const opcode = (bytes[0] ?? 0) & 0x0f;
  let length = (bytes[1] ?? 0) & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (bytes.length < 4) return null;
    length = bytes.readUInt16BE(2);
    offset = 4;
  } else if (length === 127) {
    if (bytes.length < 10) return null;
    length = Number(bytes.readBigUInt64BE(2));
    offset = 10;
  }
  if (bytes.length < offset + 4 + length) return null;
  const mask = bytes.subarray(offset, offset + 4);
  const payload = Buffer.from(bytes.subarray(offset + 4, offset + 4 + length));
  for (let i = 0; i < payload.length; i += 1) payload[i] = (payload[i] ?? 0) ^ (mask[i % 4] ?? 0);
  return { opcode, payload, length: offset + 4 + length };
}
