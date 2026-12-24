/**
 * In place of `elkjs`, which Mermaid loads for a layout the app doesn't offer: it is under the Eclipse licence, and none
 * of it is shipped (electron.vite.config.ts). A source can't ask for that layout (page.ts), so this is never run.
 */
export default class NoElk {
  constructor() {
    throw new Error("the elk layout isn't available");
  }
}
