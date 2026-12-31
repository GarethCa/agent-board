import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const css = readFileSync(join(import.meta.dirname, '..', 'app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

it("keeps a terminal's own layers in it: its scrollbar's is over the drop area, and would take a tab let go there", () => {
  expect(css).toMatch(/\n\.terminal-pane \{[^}]*isolation: isolate;/);
});
