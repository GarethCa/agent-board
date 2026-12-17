import { describe, expect, it } from 'vitest';
import { imageUrl, stillUrl } from '../shared/image-url';
import { imageFile } from './image-file';

describe('the file an image URL names', () => {
  const sha256 = 'a1'.repeat(32);

  it('is in the image store for a stored image', () => {
    expect(imageFile('/data', imageUrl({ sha256, ext: 'png' }))).toBe(`/data/images/${sha256}.png`);
  });

  it("is a simulator's newest screenshot for its still, whichever one was asked for", () => {
    expect(imageFile('/data', stillUrl('5F0C3D4A-1111-4E2B-9C1D-000000000001', 1_700))).toBe('/data/simulator-stills/5f0c3d4a-1111-4e2b-9c1d-000000000001.jpg');
  });

  it.each(['agent-board-image://nothing.png/', 'agent-board-image://simulator-.jpg/', 'agent-board-image://simulator-a.b.jpg/', 'agent-board-image://simulator-..%2fx.jpg/', 'agent-board-image://simulator-a.png/'])(
    'is none for %s',
    (url) => {
      expect(imageFile('/data', url)).toBeUndefined();
    },
  );
});
