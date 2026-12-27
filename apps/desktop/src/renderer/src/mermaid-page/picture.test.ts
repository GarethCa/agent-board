// What is taken out of a drawing before main may have it. There is no DOM here, so these few parts of one stand in:
// how a real one reads markup is for the browser test, which reads a picture as it is served.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { pictureOf } from './picture';

type Part = Element | string;
class Element {
  parent?: Element;
  childNodes: Part[] = [];
  style = { removeProperty: () => {} };
  readonly localName: string;
  readonly namespaceURI = 'http://www.w3.org/2000/svg';
  private readonly values: Map<string, string>;
  constructor(localName: string, values: Map<string, string>) {
    this.localName = localName;
    this.values = values;
  }
  get attributes() {
    return [...this.values].map(([name, value]) => {
      const link = name.startsWith('xlink:');
      return { name, value, localName: link ? name.slice(6) : name, namespaceURI: link ? 'http://www.w3.org/1999/xlink' : null };
    });
  }
  get viewBox() {
    const [, , width, height] = (this.values.get('viewBox') ?? '').split(' ').map(Number);
    return { baseVal: { width, height } };
  }
  get textContent(): string {
    return this.childNodes.map((part) => (typeof part === 'string' ? part : part.textContent)).join('');
  }
  set textContent(text: string) {
    this.childNodes = [text];
  }
  setAttribute = (name: string, value: string) => void this.values.set(name, value);
  removeAttribute = (name: string) => void this.values.delete(name);
  add(part: Part) {
    if (typeof part !== 'string') part.parent = this;
    this.childNodes.push(part);
  }
  replaceWith(...parts: Part[]) {
    this.parent!.childNodes.splice(this.parent!.childNodes.indexOf(this), 1, ...parts);
    for (const part of parts) if (typeof part !== 'string') part.parent = this.parent;
  }
  remove = () => this.replaceWith();
  querySelectorAll(names: string): Element[] {
    const inside = this.childNodes.flatMap((part) => (typeof part === 'string' ? [] : [part, ...part.querySelectorAll('*')]));
    return names === '*' ? inside : inside.filter(({ localName }) => names.split(', ').includes(localName));
  }
  querySelector = (names: string) => this.querySelectorAll(names)[0] ?? null;
  toString(): string {
    return `<${this.localName}${this.attributes.map(({ name, value }) => ` ${name}="${value}"`).join('')}>${this.childNodes.join('')}</${this.localName}>`;
  }
}

function parse(markup: string): Element {
  let at = new Element('body', new Map());
  const top = at;
  for (const [, end, name, attributes = '', text] of markup.matchAll(/<(\/?)([\w:]+)((?:\s+[\w:-]+="[^"]*")*)>|([^<]+)/g)) {
    if (text !== undefined) at.add(text);
    else if (end === '/') at = at.parent!;
    else {
      const element = new Element(name!, new Map([...attributes.matchAll(/([\w:-]+)="([^"]*)"/g)].map(([, key, value]) => [key!, value!])));
      at.add(element);
      at = element;
    }
  }
  return top;
}

beforeEach(() => {
  vi.stubGlobal('DOMParser', class { parseFromString = parse; });
  vi.stubGlobal('XMLSerializer', class { serializeToString = String; });
});
afterEach(() => vi.unstubAllGlobals());

const inSvg = (inside: string) => `<svg viewBox="0 0 120 80">${inside}</svg>`;
const cleaned = (inside: string) => (pictureOf(inSvg(inside)) as { svg: string }).svg.replace(/^<svg[^>]*>|<\/svg>$/g, '');

it('gives a drawing its own size', () => {
  expect(pictureOf(inSvg('<g></g>'))).toEqual({ svg: '<svg viewBox="0 0 120 80" width="120" height="80"><g></g></svg>', width: 120, height: 80 });
});

it.each([
  ['script', '<script>alert(1)</script><g></g>', '<g></g>'],
  ['a script deeper in', '<g><g><script>alert(1)</script></g></g>', '<g><g></g></g>'],
  ['what loads', '<iframe src="https://a.example"></iframe><link href="https://a.example"></link><object></object><embed></embed><audio></audio><video></video>', ''],
  ['what changes it later', '<set attributeName="href"></set><animate></animate><animateTransform></animateTransform><animateMotion></animateMotion>', ''],
  ['a link, and not what it is on', '<a xlink:href="javascript:alert(1)"><text>B</text></a>', '<text>B</text>'],
  ['a remote picture’s address', '<image href="https://a.example/a.png" xlink:href="//a.example/a.png"></image>', '<image></image>'],
  ['what an element does when pressed or loaded', '<g onclick="alert(1)" onload="alert(1)" class="x"></g>', '<g class="x"></g>'],
  ['a remote address in a look', '<path style="fill:url(https://a.example/a.svg)" fill="url(#b)"></path>', '<path style="fill:none" fill="url(#b)"></path>'],
  ['an element and an attribute it doesn’t know', '<g formaction="x" fill="red"><portal></portal></g>', '<g fill="red"></g>'],
  ['characters a picture can’t have', '<g data-id="a\u0000b"><text>\u001b[31mred\u001b[0m</text></g>', '<g data-id="ab"><text>[31mred[0m</text></g>'],
  ['a remote sheet', '<style>@import "https://a.example/a.css";.a{fill:red}</style>', '<style>.a{fill:red}</style>'],
])('takes out %s', (_what, drawn, left) => expect(cleaned(drawn)).toBe(left));

it('keeps what points to a part of itself', () => {
  const own = '<use href="#arrow"></use><path marker-end="url(#arrow)"></path>';
  expect(cleaned(own)).toBe(own);
});

it('refuses HTML in a drawing, and an answer with no drawing in it, and calls neither a mistake in the source', () => {
  expect(pictureOf(inSvg('<g><foreignObject><b>B</b></foreignObject></g>'))).toEqual({ error: "This diagram has labels written as HTML, such as maths, which aren't drawn here." });
  expect(pictureOf('<p>no</p>')).toEqual({ error: 'Mermaid drew nothing for this source.' });
});
