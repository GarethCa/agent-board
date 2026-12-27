import { expect, it } from 'vitest';
import { isQuietCss, quietCss } from './quiet-css';

it.each([
  ['.a{fill:url(https://example.com/a.svg)}', '.a{fill:none}'],
  [".a{fill:url( 'https://example.com/a.svg' )}", '.a{fill:none}'],
  ['.a{fill:u\\rl(https://example.com/a.svg)}', '.a{fill:none}'],
  ['.a{fill:URL(//example.com/a', '.a{fill:none'],
  ['@import "https://example.com/a.css";.a{fill:red}', '.a{fill:red}'],
  // What is left once something is taken out may be another of them.
  ['@im@import a;port "https://example.com/a.css";.a{fill:red}', '.a{fill:red}'],
  ['@im@import;port "https://example.com/a.css";', ''],
  ['@i@im@import a;port b;mport "https://example.com/a.css";.a{fill:red}', '.a{fill:red}'],
  ['.a{fill:u@import a;rl(https://example.com/a.svg)}', '.a{fill:none}'],
  ['.a{background:image-set("https://example.com/a.png" 1x)}', '.a{background:none}'],
  ['.a{background:-webkit-image-set(url(#a) 1x)}', '.a{background:none}'],
])('takes out what loads: %s', (css, quiet) => {
  expect(quietCss(css)).toBe(quiet);
  expect([isQuietCss(css), isQuietCss(quiet)]).toEqual([false, true]);
});

it.each(['.a{marker-end:url(#arrow)}', '.a{marker-end:url("#arrow")}', '.a{fill:#fff;font-family:Helvetica}'])('leaves what loads nothing: %s', (css) => expect(quietCss(css)).toBe(css));
