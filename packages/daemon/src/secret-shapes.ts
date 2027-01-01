// Whether settings that are kept for good (an intake flow's, every version of them) hold what looks like a secret: by a
// setting's name, or by the known shape of a token in any text. No guess is made from how random a text looks: a commit
// hash and the board's own ids do too. What is found says where and what kind, never the text itself. Pure, no Node APIs.
import { isObject } from './json.ts';

/** A word of a setting's name that says its value is a secret; also as the end of one written together (`accesstoken`). */
const SECRET_WORD = /(?:token|secret|password|passwd|passphrase|credential|bearer|authorization)s?$|^pwd$/;
/** What may follow `key` in a secret's name: its version or format (`signingKeyV2`, `privateKeyPem`). */
const KEY_FORMS: ReadonlySet<string> = new Set(['v', 'pem', 'der', 'hex', 'base', 'b', 'jwk']);

/**
 * The shapes looked for, and what each is called. Each starts at text of its own and takes a set or capped number of
 * characters after it, so a long text is read in one pass whatever is in it.
 * One that must start a word may also come right after a script's own `\n`, `\r` or `\t`.
 */
const SHAPES: readonly (readonly [string, RegExp])[] = [
  ['a GitHub token', /gh[opsur]_[A-Za-z0-9]{36}|github_pat_\w{50}/],
  ['a Linear key', /lin_(?:api|oauth|wh)_[A-Za-z0-9]{32}/],
  ['an API key', /(?<=^|[^A-Za-z0-9]|\\[nrt])sk-(?:(?:ant|proj|svcacct|admin)-[\w-]{32}|[A-Za-z0-9]{40})/],
  ['a Slack token', /xox[abeoprs]-[A-Za-z0-9-]{20}|xapp-\d-[A-Za-z0-9-]{20}/],
  ['a Slack webhook address', /hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9/]{20}/],
  ['an AWS key', /(?<=^|[^A-Za-z0-9]|\\[nrt])A(?:KIA|SIA)[A-Z0-9]{16}(?![A-Za-z0-9])/],
  ['a Google key', /AIza[\w-]{35}/],
  ['a GitLab token', /glpat-[\w-]{20}/],
  ['an npm token', /npm_[A-Za-z0-9]{36}/],
  ['a Stripe key', /[rs]k_(?:live|test)_[A-Za-z0-9]{24}|whsec_[A-Za-z0-9]{32}/],
  ['a signed token', /(?<=^|[^\w-]|\\[nrt])eyJ[\w-]{10,4000}\.eyJ[\w-]{10}/],
  ['a private key', /-----BEGIN (?:[A-Z]{2,12} ){0,3}PRIVATE KEY/],
  ['a bearer token', /(?<=^|\W|\\[nrt])bearer [\w.~+/=-]{20}/i],
  // Filled in from elsewhere (`${token}`, `$TOKEN`, `<token>`, `"+token+"`), an address holds none.
  ['an address with a password', /:\/\/[^\s/@:?#]{0,200}:[^\s/@?#"'`$<>{}]{1,200}@/],
  ['an address with a token', /[?&][\w.-]{0,40}(?:token|secret|password|passwd|passphrase|credential|api[_-]?key)=[^\s&#"'`<>${}]{8}/i],
];

/** What `text` looks like it holds (`a GitHub token`), or undefined. */
export const secretShape = (text: string): string | undefined => SHAPES.find(([, shape]) => shape.test(text))?.[0];

/** Whether a setting called `name` is named as a secret is: `apiKey`, `api_key`, `signing-secret`, `accesstoken`. */
export function isSecretName(name: string): boolean {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((word) => word !== '');
  const last = words.findLast((word) => !KEY_FORMS.has(word));
  return last === 'key' || words.at(-1) === 'pass' || /apikeys?$/.test(words.join('')) || words.some((word) => SECRET_WORD.test(word));
}

/** A setting that looks like it holds a secret. */
export interface FoundSecret {
  /** Where it is (`answers[0].when.value`). A name on the way that is no plain name, and may hold the secret itself, is `…`. */
  path: string;
  /** What its text looks like; undefined when it is the setting's name that says so. */
  shape: string | undefined;
}

/** A setting's name that can be told: short, and nothing in it but letters, digits, - and _. */
const PLAIN_NAME = /^[\w-]{1,40}$/;

/**
 * The first setting in `settings`, at any depth, that looks like it holds a secret, or undefined. One named as a secret
 * counts when there is text in it: a number (`maxTokens`) or a yes or no is none.
 */
export function findSecret(settings: unknown): FoundSecret | undefined {
  // A list of what is left to read, not a call inside a call: settings may be nested as deep as their size allows.
  const left: { value: unknown; path: string; named: string | undefined }[] = [{ value: settings, path: '', named: undefined }];
  for (let at = left.pop(); at !== undefined; at = left.pop()) {
    const { value, path, named } = at;
    if (typeof value === 'string') {
      const shape = secretShape(value);
      if (shape !== undefined) return { path, shape };
      if (named !== undefined && value.trim() !== '') return { path: named, shape: undefined };
    } else if (Array.isArray(value)) {
      for (let index = value.length - 1; index >= 0; index--) left.push({ value: value[index], path: `${path}[${index}]`, named });
    } else if (isObject(value)) {
      const entries = Object.entries(value);
      for (const [name] of entries) {
        const shape = secretShape(name);
        if (shape !== undefined) return { path: path === '' ? '…' : `${path}.…`, shape };
      }
      for (const [name, each] of entries.reverse()) {
        const told = PLAIN_NAME.test(name) ? name : '…';
        const here = path === '' ? told : `${path}.${told}`;
        left.push({ value: each, path: here, named: named ?? (isSecretName(name) ? here : undefined) });
      }
    }
  }
  return undefined;
}
