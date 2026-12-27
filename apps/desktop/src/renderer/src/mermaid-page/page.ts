// The page that draws Mermaid source, hidden and in a process of its own (main/mermaid-page.ts). Any agent may have
// written the source: main gives this page no way to the app and no way to load anything, and ends it if it is stuck.
import mermaid from 'mermaid';
import type { MermaidLook } from '../../../shared/mermaid';
import { mermaidConfig } from './config';
import { pictureOf } from './picture';
import { plainError } from './plain-error';
import { errorMessage } from '../../../shared/errors';

async function drawMermaid(source: string, look: MermaidLook) {
  try {
    // The font is the page's own, which the system has: a picture can't load the app's, and its text is measured here.
    mermaid.initialize(mermaidConfig(look, getComputedStyle(document.body).fontFamily));
    return pictureOf((await mermaid.render('drawing', source)).svg);
  } catch (error) {
    return plainError(errorMessage(error));
  } finally {
    document.body.replaceChildren();
  }
}

Object.assign(window, { drawMermaid });
