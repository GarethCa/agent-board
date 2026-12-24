// Mermaid's answer made a picture that is safe to hand on, whatever its source talked Mermaid into.
import { quietCss } from './quiet-css';

/** What may not be in a picture, whatever Mermaid let through: code, HTML, and anything that loads or links. */
const REFUSED = 'script, iframe, object, embed, link, audio, video, animate, animateTransform, animateMotion, set';

/** `drawn` as a picture that stands on its own, with nothing in it that runs, loads or links; or why it isn't shown, which is no mistake in its source. */
export function pictureOf(drawn: string): { svg: string; width: number; height: number } | { error: string } {
  const holder = new DOMParser().parseFromString(drawn, 'text/html');
  const svg = holder.querySelector('svg');
  if (svg === null) return { error: 'Mermaid drew nothing for this source.' };
  if (svg.querySelector('foreignObject') !== null) return { error: "This diagram has labels written as HTML, such as maths, which aren't drawn here." };
  for (const element of svg.querySelectorAll(REFUSED)) element.remove();
  // What a source links stays drawn, and links nowhere.
  for (const link of svg.querySelectorAll('a')) link.replaceWith(...link.childNodes);
  for (const element of [svg, ...svg.querySelectorAll('*')]) {
    for (const { name, value } of [...element.attributes]) {
      const isLink = /(^|:)(href|src)$/i.test(name);
      if (/^on/i.test(name) || (isLink && !value.trim().startsWith('#'))) element.removeAttribute(name);
      else if (/url\(|image-set|\\/i.test(value)) element.setAttribute(name, quietCss(value));
    }
    if (element.localName === 'style') element.textContent = quietCss(element.textContent);
  }
  const { width, height } = svg.viewBox.baseVal;
  // It has its own size, and none of the page's.
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.style.removeProperty('max-width');
  return { svg: new XMLSerializer().serializeToString(svg), width, height };
}
