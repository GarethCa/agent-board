import { expect, it, vi } from 'vitest';
import { checkedPicture as checked } from './mermaid-picture';

const checkedPicture = (svg: string) => checked(svg, () => {});
const inSvg = (inside: string) => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 120 80">${inside}</svg>`;

it.each([
  ['shapes, text and their look', '<style>#a .b{fill:url(#c);color:red}</style><g class="b" transform="translate(1,2)" data-id="x" aria-label="url(#half"><path d="M0,0L1,1" marker-end="url(#d)"/><text style="font-size:12px" xml:space="preserve"> A  B </text></g>'],
  ['links to a part of itself', '<use xlink:href="#a"/><use href="#a"/>'],
  ['text that looks like markup or an address', '<text data-id="&lt;a&gt; &quot;b&quot;&#10;c">&lt;script&gt; &amp;amp; url(https://a.example) é 😀 \u00a0</text>'],
  ['icons drawn many times from one symbol', '<defs><symbol id="clock"><path d="M0,0"/><path d="M1,1"/></symbol></defs><g id="actor"><use x="1" xlink:href="#clock"/></g><g><use href="#clock"/></g>'],
  ['line ends of other kinds', '<text data-id="a\u2028b\u0085c">a\u2028b\u2029c\u0085d</text>'],
  ['a gradient, a filter and a clip', '<defs><linearGradient id="a" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="red"/></linearGradient><filter id="b"><feDropShadow dx="1" flood-opacity="0.2"/></filter><clipPath id="c"><rect width="1" height="1"/></clipPath></defs>'],
  ['markers on lines, in a group with a shadow', '<filter id="s"><feDropShadow dx="1"/></filter><g filter="url(#s)"><defs><marker id="m"><path d="M0,0"/></marker></defs><path d="M0,0L9,9" marker-start="url(#m)" marker-end="url(#m)"/></g>'],
  ['plain looks handed on', '<style>.a path,.inherit:hover{stroke:inherit !important;stroke-width:inherit;color:inherit;background-color:inherit;--a:inherit}</style><g class="a"><path d="M0,0" style="font-size:inherit"/></g>'],
  ['a marker with the colour of its line', '<marker id="m"><path d="M0,0" fill="context-stroke"/></marker><path d="M0,0" stroke="red" marker-end="url(#m)"/>'],
  ['a sheet with a gradient and a shadow, round markers and clips', '<style>.a rect{stroke:url(#g);filter:url("#s");color:inherit}</style><linearGradient id="g"><stop offset="0%"/></linearGradient><filter id="s"><feDropShadow dx="1"/></filter><marker id="m"><path d="M0,0"/></marker><g class="a"><clipPath id="c"><rect width="1"/></clipPath><text clip-path="url(#c)">A</text><path d="M0,0" style="stroke:red;marker-end:url(#m)"/></g>'],
  ['words that look like a link', '<rect name="see url(#a b)" class="url(#" id="url(#c"/>'],
  ['a name of its own beside a link', `<style>.a--b rect{fill:url("#g")}:root{--font:"trebuchet ms",arial;--b:';'}.b{font-family:var(--font)}</style><linearGradient id="g"/><g style="--c:red;fill:url(#g)"/>`],
  ['clips one inside another', '<clipPath id="a"><rect width="9"/></clipPath><clipPath id="b"><rect width="8"/></clipPath><g clip-path="url(#a)"><g clip-path="url(#b)"><text>A</text></g></g>'],
  ['looks that name what isn’t there', '<marker id="a"><path d="M0,0"/></marker><g fill="url(#b)"><path d="M0,0"/></g>'],
])('keeps %s as it was', (_what, inside) => expect(checkedPicture(inSvg(inside))).toBe(inSvg(inside)));

it('gives what it read, written its own way, and not the text it was given', () => {
  expect(checkedPicture(inSvg("<g class = 'a>b' ></g ><text>a>b</text>"))).toBe(inSvg('<g class="a&gt;b"></g><text>a&gt;b</text>'));
});

it.each([
  ['a part it may not have', inSvg('<script>secret</script>'), 'an element'],
  ['what isn’t XML, without the text itself', inSvg('<g></secret>'), 'not XML'],
  ['a picture that is too long, before it is read', inSvg('<script/>' + ' '.repeat(4_000_000)), 'too long'],
  ['a picture that is too deep', inSvg('<g>'.repeat(500)), 'too deep'],
])('says why it refused %s', (_what, svg, why) => {
  const refused = vi.fn();
  checked(svg, refused);
  expect(refused.mock.calls).toEqual([[why]]);
});

it.each([
  ['a script', '<script>alert(1)</script>'],
  ['a script by another prefix', '<x:script xmlns:x="http://www.w3.org/2000/svg">alert(1)</x:script>'],
  ['HTML', '<foreignObject><b xmlns="http://www.w3.org/1999/xhtml">B</b></foreignObject>'],
  ['a known name in HTML’s namespace', '<style xmlns="http://www.w3.org/1999/xhtml">a{}</style>'],
  ['a known name in no namespace', '<g xmlns=""/>'],
  ['a namespace of its own', '<g xmlns:x="https://a.example"/>'],
  ['a known attribute in a namespace', '<g xlink:title="a"/>'],
  ['what changes it later', '<set attributeName="href" to="https://a.example"/>'],
  ['a link', '<a href="#a"><text>B</text></a>'],
  ['a handler', '<g onclick="alert(1)"/>'],
  ['a remote address', '<image href="https://a.example/a.png"/>'],
  ['a remote address by XLink, under any prefix', '<image xmlns:y="http://www.w3.org/1999/xlink" y:href="//a.example/a.png"/>'],
  ['a link with a space before its #', '<use href="\u00a0#a"/>'],
  ['a link with a line end in it', '<use href="#a&#10;b"/>'],
  ['a link with an escape in it', '<use href="#%61"/>'],
  ['a <use> of a <use>', '<use id="a" href="#b"/><use href="#a"/>'],
  ['a <use> of a group with a <use> in it', '<g id="a"><g><use href="#b"/></g></g><use href="#a"/>'],
  ['a <use> of a later group with a <use> in it', '<use xlink:href="#a"/><g id="a"><g><use href="#b"/></g></g>'],
  ['a <use> of what it is in', '<g id="a"><use href="#a"/></g>'],
  ['a <use> of the second of two with one id', '<path id="a"/><g id="a"><use href="#b"/></g><use href="#a"/>'],
  ['a <use> with two links, one to a <use>', '<path id="b"/><use id="a" href="#b"/><use href="#b" xlink:href="#a"/>'],
  ['a pattern filled with a pattern', '<pattern id="a"><rect/></pattern><pattern id="b"><rect fill="url(#a)"/></pattern><rect fill="url(#b)"/>'],
  ['a pattern filled with a later one, in a style', '<rect fill="url(#b)"/><pattern id="b"><g><rect style="stroke:red;fill:url(\'#a\')"/></g></pattern><pattern id="a"><rect/></pattern>'],
  ['a pattern filled by a sheet', '<style>rect{fill:url(#a)}</style><pattern id="a"><rect/></pattern><rect/>'],
  ['a pattern filled by what it is in', '<pattern id="a"><rect/></pattern><g fill="url(#a)"><pattern id="b"><rect/></pattern></g><rect fill="url(#b)"/>'],
  ['a mask with a mask on a part of it', '<mask id="a"><rect/></mask><mask id="b"><rect mask="url(#a)"/></mask><rect mask="url(#b)"/>'],
  ['a marker with markers on its line', '<marker id="a"><path d="M0,0"/></marker><marker id="b"><path d="M0,0" marker-end="url(#a)"/></marker><path d="M0,0" marker-end="url(#b)"/>'],
  ['a clip with a clip', '<clipPath id="a"><rect/></clipPath><clipPath id="b" clip-path="url(#a)"><rect/></clipPath><g clip-path="url(#b)"/>'],
  ['a filter in a pattern', '<filter id="a"><feDropShadow dx="1"/></filter><pattern id="b"><rect filter="url(#a)"/></pattern><rect fill="url(#b)"/>'],
  ['a pattern of a pattern', '<pattern id="a"><rect/></pattern><pattern id="b" href="#a"/><rect fill="url(#b)"/>'],
  ['a <use> of a line with markers', '<marker id="a"><path d="M0,0"/></marker><path id="b" d="M0,0" marker-end="url(#a)"/><use href="#b"/>'],
  ['a <use> in a pattern', '<path id="a" d="M0,0"/><pattern id="b"><use href="#a"/></pattern><rect fill="url(#b)"/>'],
  ['a <use> that paints what it draws', '<pattern id="a"><rect/></pattern><path id="b" d="M0,0"/><use href="#b" fill="url(#a)"/>'],
  ['a pattern named with an escape', '<pattern id="a"><rect/></pattern><pattern id="b"><rect fill="url(#%61)"/></pattern><rect fill="url(#b)"/>'],
  ['a pattern named with a bracket in it', '<pattern id="a)b"><rect/></pattern><pattern id="b"><rect style="fill:url(\'#a)b\')"/></pattern><rect fill="url(#b)"/>'],
  ['a clip a sheet hands on', '<style>.a *{clip-path : inherit}</style><clipPath id="a"><rect/></clipPath><g clip-path="url(#a)"><path d="M0,0"/></g>'],
  ['a clip handed on', '<clipPath id="a"><rect/></clipPath><g clip-path="url(#a)"><path d="M0,0" clip-path="inherit"/></g>'],
  ...['-webkit-clip-path', 'mask-image', '-webkit-mask', '-webkit-mask-image', '-webkit-mask-box-image', '-webkit-filter', 'mask-border', 'all', 'd'].map((look): [string, string] => [
    `${look} handed on by a sheet`,
    `<style>.a *{${look}:inherit}</style><mask id="a"><rect/></mask><g class="a" mask="url(#a)"><path d="M0,0"/></g>`,
  ]),
  ['a mask handed on by a style', '<mask id="a"><rect/></mask><g mask="url(#a)"><path d="M0,0" style="fill:red;mask-image:inherit"/></g>'],
  ['a mask handed on when a name has no value', '<style>.a *{mask:var(--a,inherit)}</style>'],
  ['a look read from an attribute', '<style>.a *{fill:attr(data-a type(*))}</style>'],
  ['a marker painted as its line is, by a pattern', '<pattern id="p"><rect/></pattern><marker id="m"><path d="M0,0" fill="context-stroke"/></marker><path d="M0,0" stroke="url(#p)" marker-end="url(#m)"/>'],
  ['a marker a sheet paints as its line is, by a pattern', '<style>marker path{fill:context-stroke}</style><pattern id="p"><rect/></pattern><marker id="m"><path d="M0,0"/></marker><path d="M0,0" style="stroke:url(#p);marker-end:url(#m)"/>'],
  ...["url('#a\u00a0')", "url('# a')", "url(' #a')", 'url(#a%62)', 'url(#a;b)', "url('#a;b')", 'url(#a', '/*url(#*/url(#a)', "url('#a/b')"].map((link): [string, string] => [
    `a link not written plainly, ${JSON.stringify(link)}`,
    `<pattern id="a"><rect/></pattern><rect style="fill:${link}"/>`,
  ]),
  ['a link in a sheet not written plainly', '<style>.a{content:"url(#"}rect{fill:url(#a)}</style><linearGradient id="a"/><rect/>'],
  ['a clip a sheet hands on, with a comment in it', '<style>.a *{clip-path/**/:inherit}</style>'],
  ['a look chosen by a test', '<style>.a *{stroke:if(else:red)}</style>'],
  ['a look handed on by a test', '<style>.a *{mask-image:if(media(print):none;supports(color:red):inherit)}</style>'],
  ['a look chosen by a test in a style', '<g style="fill:if(else:red)"/>'],
  ['a look from a rule of its own', '<style>@function --a(){result:red}</style>'],
  ...['--a:url(#a)', '--a :url(#a)', '/**/--a:url(#a)', '--a/*;*/:url(#a)', "--a:';' url(#a)", "--a:'\n;fill:url(#a)", '--a:x(;fill:url(#a))', '--a:[;fill:url(#a)]'].flatMap((rule): [string, string][] => [
    [`a link by a name of its own in a style, ${JSON.stringify(rule)}`, `<filter id="a"/><g style="${rule.replace('\n', '&#10;')}"/>`],
    [`a link by a name of its own in a sheet, ${JSON.stringify(rule)}`, `<style>g{${rule}}</style><filter id="a"/><g/>`],
  ]),
  ['a link a name starts with', '<style>@property --a{syntax:"*";inherits:false;initial-value:url(#a)}</style><filter id="a"/><g/>'],
  ['an address with its data in it', '<image href="data:image/png;base64,AAAA"/>'],
  ['an address written with entities', '<image href="&#104;ttps://a.example/a.png"/>'],
  ['a remote address in a style', '<g style="fill:url(https://a.example/a.svg)"/>'],
  ['a remote address in a look', '<g fill="url(\'//a.example/a.svg\')"/>'],
  ['an escape in a style', '<g style="fill:u\\72l(https://a.example)"/>'],
  ['a sheet that imports', '<style>@import "https://a.example/a.css";</style>'],
  ['a sheet that imports by an escape', '<style>@\\69mport "https://a.example/a.css";</style>'],
  ['a sheet that loads', '<style>.a{fill:url(https://a.example)}</style>'],
  ['a sheet in CDATA', '<style><![CDATA[.a{fill:red}]]></style>'],
  ['a comment', '<!-- a -->'],
  ['a processing instruction', '<?xml-stylesheet href="https://a.example/a.css"?>'],
  ['an attribute without quotes', '<g class=a/>'],
  ['an attribute given twice', '<g class="a" class="b"/>'],
  ['an end that isn’t its start', '<g></G>'],
  ['an entity XML doesn’t have', '<text>&nbsp;</text>'],
  ['a character XML doesn’t have', '<text>\u0001</text>'],
  ['half a character', '<text>\ud83d</text>'],
  ['a character XML doesn’t have, as a number', '<text>&#1;</text>'],
  ['an entity in capitals', '<text>&AMP;</text>'],
  ['an entity named as an object’s own part', '<text>&constructor;</text>'],
  ['an & on its own', '<text>a & b</text>'],
  ['a < in a value', '<g class="a<b"/>'],
  ['an attribute given twice by two prefixes', '<use xmlns:y="http://www.w3.org/1999/xlink" xlink:href="#a" y:href="#b"/>'],
  ['a prefix with no namespace', '<y:g/>'],
  ['a name with an empty prefix', '<:g/>'],
  ['an attribute with an empty prefix', '<g :class="a"/>'],
  ['a name with two prefixes', '<use xlink:href:a="#a"/>'],
  ['an attribute named as an object’s own part', '<g __proto__="a"/>'],
  ['a space before a name', '< g/>'],
  ['a doctype after a space', '< !DOCTYPE svg>'],
  ['an element in a sheet', '<style>.a{fill:u<g/>rl(https://a.example)}</style>'],
])('refuses %s', (_what, inside) => expect(checkedPicture(inSvg(inside))).toBeUndefined());

it.each([
  ['a doctype', `<!DOCTYPE svg>${inSvg('')}`],
  ['an entity of its own', `<!DOCTYPE svg [<!ENTITY a "b">]>${inSvg('&a;')}`],
  ['a sheet before it', `<?xml-stylesheet href="https://a.example/a.css"?>${inSvg('')}`],
  ['a sheet after it', `${inSvg('')}<?xml-stylesheet href="https://a.example/a.css"?>`],
  ['a doctype after it', `${inSvg('')}<!DOCTYPE svg>`],
  ['a second picture', inSvg('') + inSvg('')],
  ['text after it', `${inSvg('')}a`],
  ['no namespace', '<svg></svg>'],
  ['another element', '<svga xmlns="http://www.w3.org/2000/svg"/>'],
  ['one cut short', inSvg('').slice(0, -3)],
])('refuses %s', (_what, svg) => expect(checkedPicture(svg)).toBeUndefined());

const many = (count: number, part: (at: number) => string) => Array.from({ length: count }, (_, at) => part(at)).join('');
const nested = (depth: number, start: string, inside = '') => start.repeat(depth) + inside + '</g>'.repeat(depth);
const NAMESPACED = '<g xmlns="http://www.w3.org/2000/svg">';
it.each([
  ['one inside another', nested(570_000, '<g>'), false],
  ['one inside another, as deep as is read', nested(499, '<g>'), true],
  ['one inside another, one deeper', nested(500, '<g>'), false],
  ['namespaces one inside another, round many elements', nested(18, NAMESPACED, '<g/>'.repeat(199_000)), true],
  ['more namespaces one inside another than are read', nested(19, NAMESPACED, '<g/>'.repeat(199_000)), false],
  ['namespaces on one element, round many elements', `<g ${many(190, (at) => `xmlns:x${at}="http://www.w3.org/2000/svg" `)}>${'<g/>'.repeat(199_000)}</g>`, false],
  ['namespaces side by side', '<g xmlns="http://www.w3.org/2000/svg"/>'.repeat(95_000), true],
  ['many tiny elements', '<g/>'.repeat(199_999), true],
  ['more tiny elements than are read', '<g/>'.repeat(990_000), false],
  ['<use>s of one big group', `<g id="a">${'<g/>'.repeat(90_000)}</g>${'<use href="#a"/>'.repeat(90_000)}`, false],
  ['<use>s of a big group, with a small one of the same id after it', `<g id="a">${'<g/>'.repeat(90_000)}</g><g id="a"/>${'<use href="#a"/>'.repeat(5)}`, false],
  ['<use>s of one small group', `<g id="a"><path d="M0,0"/></g>${'<use href="#a"/>'.repeat(60_000)}`, true],
  ['<use>s of one long line', `<path id="a" d="${'M0,0 '.repeat(460_000)}"/>${'<use href="#a"/>'.repeat(95_000)}`, false],
  ['<use>s of one long text', `<text id="a">${'a '.repeat(1_150_000)}</text>${'<use href="#a"/>'.repeat(95_000)}`, false],
  ['two <use>s of one long line', `<path id="a" d="${'M0,0 '.repeat(350_000)}"/><use href="#a"/><use href="#a"/>`, true],
  ['three <use>s of one long line', `<path id="a" d="${'M0,0 '.repeat(350_000)}"/>${'<use href="#a"/>'.repeat(3)}`, false],
  ['a text filled with one big pattern', `<pattern id="a">${'<g/>'.repeat(1_000)}</pattern><text fill="url(#a)">${'a'.repeat(2_000)}</text>`, false],
  ...['tspan', 'textPath'].map((part): [string, string, boolean] => [
    `a <${part}> filled with one big pattern`,
    `<pattern id="a">${'<g/>'.repeat(1_000)}</pattern><text><${part} fill="url(#a)">${'a'.repeat(2_000)}</${part}></text>`,
    false,
  ]),
  ['a sheet of names with a link beside them', `<style>g{fill:url(#a)}${'--a:('.repeat(700_000)}</style>`, false],
  ['a sheet of comments that don’t end, with a link beside them', `<style>g{--a:b;fill:url(#a)}${'/*'.repeat(1_900_000)}</style>`, true],
  ['a sheet with one filter many times over', `<style>g{filter:${'url(#a) '.repeat(1_000)}}</style><filter id="a"><feOffset dx="1"/></filter>${'<g/>'.repeat(2_000)}`, false],
  ['clips round a big group', `<clipPath id="a"><path d="${'M0,0 '.repeat(200)}"/></clipPath><g clip-path="url(#a)"><g clip-path="url(#a)">${'<g/>'.repeat(190_000)}</g></g>`, true],
  ['lines with one small marker', `<marker id="a"><path d="M0,0"/></marker>${'<path d="M0,0" marker-end="url(#a)"/>'.repeat(90_000)}`, true],
  ['lines with one big marker', `<marker id="a"><path d="${'M0,0 '.repeat(400_000)}"/></marker>${'<path d="M0,0" marker-end="url(#a)"/>'.repeat(40_000)}`, false],
  ['a marker at each point of a long line', `<marker id="a"><path d="${'M0,0 '.repeat(200_000)}"/></marker><path d="${'L0,0 '.repeat(200_000)}" marker-mid="url(#a)"/>`, false],
  ['a marker at each point of a long line, in a style with a comment', `<marker id="a"><path d="${'M0,0 '.repeat(200_000)}"/></marker><path d="${'L0,0 '.repeat(200_000)}" style="marker-mid:/*;fill:*/url(#a)"/>`, false],
  ['shapes in a group filled with one big pattern', `<pattern id="a">${'<g/>'.repeat(90_000)}</pattern><g fill="url(#a)">${'<g/>'.repeat(100_000)}</g>`, false],
  ['shapes a sheet paints with one small gradient', `<style>g{fill:url(#a)}</style><linearGradient id="a"><stop offset="0%"/></linearGradient>${'<g/>'.repeat(190_000)}`, true],
  ['shapes a sheet paints with one big gradient', `<style>g{fill:url(#a)}</style><linearGradient id="a">${'<stop/>'.repeat(90_000)}</linearGradient>${'<g/>'.repeat(90_000)}`, false],
  ['a style of links to itself', `<g id="a" style="${'fill:url(#b);'.repeat(290_000)}"/>`, true],
  ['a sheet of looks handed on', `<style>${'filter:'.repeat(500_000)}inherit</style>`, false],
  ['<use>s at the bottom of many groups', nested(490, '<g id="a">', '<use href="#b"/>'.repeat(190_000)), true],
  ['starts of tags', '<'.repeat(3_900_000), false],
  ['one value', `<path d="${'M0,0 '.repeat(780_000)}"/>`, true],
  ['a value with no end', `<g class="${'a'.repeat(3_900_000)}`, false],
  ['a value of escapes', `<g data-a="${'&amp;'.repeat(780_000)}"/>`, true],
  ['one run of text', `<text>${'a '.repeat(1_950_000)}</text>`, true],
  ['a sheet of half-written imports', `<style>${'@import '.repeat(480_000)}</style>`, false],
  ['a sheet of links to itself', `<style>${'url(#a) '.repeat(480_000)}</style>`, true],
  ['a style of half-written addresses', `<g style="${'url( '.repeat(780_000)}"/>`, false],
  ['attributes on one element', `<g ${many(200_000, (at) => `data-${at}="1" `)}/>`, false],
  ['more attributes on many elements than are read', '<g x="" y="" d="" r="" z="" k1="" k2="" k3="" k4="" in=""/>'.repeat(51_000), false],
  ['text that is too long once written again', `<text>${'>'.repeat(3_900_000)}</text>`, false],
  ['attributes on many elements', `<g ${many(100, (at) => `data-${at}="1" `)}/>`.repeat(3_000), true],
])('answers soon for a huge picture of %s', (_what, inside, kept) => {
  const svg = inSvg(inside);
  expect(svg.length).toBeLessThanOrEqual(4_000_000);
  const started = performance.now();
  expect(checkedPicture(svg) !== undefined).toBe(kept);
  expect(performance.now() - started).toBeLessThan(5_000);
});
