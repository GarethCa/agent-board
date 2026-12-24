// The board window's Content-Security-Policy, in index.html.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('loads images only from the app, its own image store and the simulators’ stream host', () => {
  const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const policy = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(page)?.[1] ?? '';
  const images = policy.split(';').map((directive) => directive.trim().split(/\s+/)).find(([name]) => name === 'img-src');
  // The host's port is new each time it starts. Its paths all begin `/helper/`; the last slash makes that a prefix.
  expect(images).toEqual(['img-src', "'self'", 'agent-board-image:', 'http://127.0.0.1:*/helper/']);
});
