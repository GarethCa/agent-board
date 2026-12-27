// Mermaid's answer made a picture that is safe to hand on, whatever its source talked Mermaid into.
import { isPictureAttribute, isPictureElement, NOT_XML } from '../../../shared/picture-parts';
import { quietCss } from '../../../shared/quiet-css';

/** `drawn` as a picture that stands on its own, with nothing in it that runs, loads or links; or why it isn't shown, which is no mistake in its source. */
export function pictureOf(drawn: string): { svg: string; width: number; height: number } | { error: string } {
  // A label may hold some, such as a terminal's colour codes, and none of the picture could be read.
  const holder = new DOMParser().parseFromString(drawn.replace(new RegExp(NOT_XML, 'gu'), ''), 'text/html');
  const svg = holder.querySelector('svg');
  if (svg === null) return { error: 'Mermaid drew nothing for this source.' };
  if (svg.querySelector('foreignObject') !== null) return { error: "This diagram has labels written as HTML, such as maths, which aren't drawn here." };
  // Before the cleaning, as it writes the whole style again.
  svg.style.removeProperty('max-width');
  // What a source links stays drawn, and links nowhere.
  for (const link of svg.querySelectorAll('a')) link.replaceWith(...link.childNodes);
  for (const element of svg.querySelectorAll('*')) if (!isPictureElement(element)) element.remove();
  for (const element of [svg, ...svg.querySelectorAll('*')]) {
    for (const { name, localName, namespaceURI, value } of [...element.attributes]) {
      const quiet = quietCss(value);
      if (!isPictureAttribute({ localName, namespaceURI, value: quiet })) element.removeAttribute(name);
      else if (quiet !== value) element.setAttribute(name, quiet);
    }
    if (element.localName === 'style') element.textContent = quietCss(element.textContent);
  }
  const { width, height } = svg.viewBox.baseVal;
  // It has its own size, and none of the page's.
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  return { svg: new XMLSerializer().serializeToString(svg), width, height };
}
