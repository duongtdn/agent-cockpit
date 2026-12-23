import { isBuiltin } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  type ClaudeCodeSetup,
  type ClaudeCodeSetupOptions,
  claudeCodeSetup,
} from '../../src/claude-code/index.ts';
import type { CockpitError } from '../../src/server/index.ts';
import { readModuleReferences } from '../support/module-references.ts';
import { PATIENCE } from '../support/patience.ts';

const valid = () => ({ name: 'quest', url: 'https://learn.example/agent', key: 'rust' });

/** What stands for a secret in a value that is refused: no error may repeat it, however it is written. */
const SECRET = 'made-up-SECRET';

/** The error options are refused with. */
function refusalOf(options: unknown): CockpitError<'invalid-options'> {
  try {
    claudeCodeSetup(options as ClaudeCodeSetupOptions);
  } catch (error) {
    expect(error).toMatchObject({ code: 'invalid-options' });
    return error as CockpitError<'invalid-options'>;
  }
  throw new Error('The options were taken.');
}

/** Every text an error shows anywhere, its hidden properties and its causes among them, in lower case. */
function everyTextOf(error: Error): string {
  return [
    error.message,
    JSON.stringify((error as CockpitError<'invalid-options'>).issues),
    JSON.stringify(error),
    error.stack,
    String(error.cause),
    inspect(error, { showHidden: true, depth: Number.POSITIVE_INFINITY }),
  ]
    .join('\n')
    .toLowerCase();
}

/** The entry `addEntry` gives to `claude mcp add-json`, its word read as a shell reads it. */
function entryIn({ commands }: ClaudeCodeSetup): { url: string; headersHelper: string } {
  const word = /^claude mcp add-json --scope local \S+ '(.*)'$/.exec(commands.addEntry)?.[1];
  if (word === undefined) throw new Error(`Not the command of an entry: ${commands.addEntry}`);
  return JSON.parse(word.replaceAll(`'\\''`, "'"));
}

/** A host of so many characters, each label no longer than a name server takes. */
function hostOf(length: number): string {
  const labels = 'a'.repeat(length).match(/.{1,60}/g) ?? [];
  // A dot in place of the last character of each label but the last keeps the length.
  return labels
    .map((label, at) => (at === labels.length - 1 ? label : `${label.slice(0, -1)}.`))
    .join('');
}

const NOT_AN_ADDRESS = 'Must be the full address the endpoint is mounted at.';
const NOT_HTTPS =
  'Must be https:, since a token is sent there; http: only for localhost, 127.0.0.1 or [::1].';
const MORE_THAN_AN_ADDRESS = 'Must hold no user, password, query or fragment.';
const NOT_A_HOST = 'Must name a host of letters, digits, ., _ and -, or an IPv6 address.';
const TOO_LONG = 'Makes a file name too long: use a shorter host.';
const NOT_A_NAME = 'Must be 1 to 57 letters, digits, _ or -, the first no -.';
const RESERVED = 'Claude Code keeps this name for itself.';
const NOT_A_KEY = 'Must be a key: 1 to 100 of a-z, 0-9 and -.';
const NO_SUCH_OPTION =
  'There is no such option. None takes a token: the user keeps theirs with `keepToken`.';

describe('the commands a user connects their own Claude Code with', () => {
  it('are these, letter by letter, and the file their token is kept in', () => {
    expect(claudeCodeSetup(valid())).toEqual({
      tokenFile: '~/.config/agent-cockpit/quest@learn.example',
      commands: {
        keepToken: String.raw`sh -c 'f=~/.config/agent-cockpit/quest@learn.example; umask 077; mkdir -p "${'$'}{f%/*}" || exit 1; trap "stty echo; exit 130" HUP INT QUIT TERM; stty -echo; printf "Paste your quest token, then press Enter (it is not shown): "; read -r t; stty echo; echo; case $t in ""|*[!A-Za-z0-9._~+/=-]*) echo "That is no token. Nothing was changed."; exit 1;; esac; rm -f "$f.new" && printf "{\"Authorization\":\"Bearer %s\"}\n" "$t" > "$f.new" && mv -f "$f.new" "$f" && echo "Token kept in $f"'`,
        addEntry: `claude mcp add-json --scope local quest '{"type":"http","url":"https://learn.example/agent/rust","headers":{"Authorization":"Bearer no-token-kept-yet"},"headersHelper":"cat ~/.config/agent-cockpit/quest@learn.example","timeout":2592000000}'`,
        start: 'claude --permission-mode default',
        removeEntry: 'claude mcp remove --scope local quest',
        forgetToken: 'rm -f ~/.config/agent-cockpit/quest@learn.example',
      },
    });
  });

  it.each([
    ['no path', 'https://learn.example', 'https://learn.example/rust', 'learn.example'],
    [
      'a final slash',
      'https://learn.example/agent/',
      'https://learn.example/agent/rust',
      'learn.example',
    ],
    [
      'two final slashes, of which one is its own',
      'https://learn.example/agent//',
      'https://learn.example/agent//rust',
      'learn.example',
    ],
    [
      'capitals, the default port and a folder left again',
      'HTTPS://Learn.Example:443/a/../agent',
      'https://learn.example/agent/rust',
      'learn.example',
    ],
    [
      'a quote and what a shell or an agent would expand',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the address itself holds it.
      "https://learn.example/it's/${HOME}",
      "https://learn.example/it's/$%7BHOME%7D/rust",
      'learn.example',
    ],
    [
      'an @ in its path',
      'https://learn.example/a@b',
      'https://learn.example/a@b/rust',
      'learn.example',
    ],
    [
      'a port',
      'https://learn.example:8443/agent',
      'https://learn.example:8443/agent/rust',
      'learn.example+8443',
    ],
    [
      'a host that reads as another with a port',
      'https://learn.example_8443/agent',
      'https://learn.example_8443/agent/rust',
      'learn.example_8443',
    ],
    [
      'this machine by name',
      'http://localhost:4000',
      'http://localhost:4000/rust',
      'localhost+4000',
    ],
    ['this machine over IPv6', 'http://[::1]:4000', 'http://[::1]:4000/rust', '+++1++4000'],
    [
      'this machine, its number cut short',
      'http://127.1:4000',
      'http://127.0.0.1:4000/rust',
      '127.0.0.1+4000',
    ],
  ])(
    'write an address with %s as every client sends it, and name one file by its host and port',
    (_what, url, written, host) => {
      const setup = claudeCodeSetup({ ...valid(), url });

      const file = `~/.config/agent-cockpit/quest@${host}`;
      expect(entryIn(setup)).toMatchObject({ url: written, headersHelper: `cat ${file}` });
      expect(setup.tokenFile).toBe(file);
      expect(setup.commands.keepToken).toContain(`'f=${file}; `);
      expect(setup.commands.forgetToken).toBe(`rm -f ${file}`);
    },
  );
});

describe('what a user is to connect to', () => {
  it.each<[string, unknown, readonly string[], string]>([
    ['no address', { name: 'quest', key: 'rust' }, ['url'], NOT_AN_ADDRESS],
    ['an address that is none', { ...valid(), url: `${SECRET}/a` }, ['url'], NOT_AN_ADDRESS],
    ['an address that is no text', { ...valid(), url: { href: SECRET } }, ['url'], NOT_AN_ADDRESS],
    [
      'http: to a named host',
      { ...valid(), url: `http://h.example/${SECRET}` },
      ['url'],
      NOT_HTTPS,
    ],
    [
      'http: to another loopback address',
      { ...valid(), url: `http://127.0.0.2/${SECRET}` },
      ['url'],
      NOT_HTTPS,
    ],
    [
      'http: to a host that only begins as this machine',
      { ...valid(), url: `http://localhost.evil.example/${SECRET}` },
      ['url'],
      NOT_HTTPS,
    ],
    ['ftp:', { ...valid(), url: `ftp://h.example/${SECRET}` }, ['url'], NOT_HTTPS],
    ...(
      [
        ['a user and a password', `https://user:${SECRET}@h.example/a`],
        ['a user of no name', 'https://@h.example/a'],
        ['a user after no slash', `https:ann:${SECRET}@h.example/a`],
        ['a user after slashes with a tab between', `https:/\t/ann:${SECRET}@h.example/a`],
        ['a user after backslashes', `https:\\\\ann:${SECRET}@h.example/a`],
        ['a user, and a line break in its scheme', `ht\ntps://ann:${SECRET}@h.example/a`],
        ['a query', `https://h.example/a?token=${SECRET}`],
        ['an empty query', 'https://h.example/a?'],
        ['an empty fragment', 'https://h.example/a#'],
        ['an empty query and fragment', 'https://h.example/a?#'],
        ['a fragment', `https://h.example/a#${SECRET}`],
      ] as const
    ).map(([what, url]): [string, unknown, readonly string[], string] => [
      `an address with ${what}`,
      { ...valid(), url },
      ['url'],
      MORE_THAN_AN_ADDRESS,
    ]),
    [
      'a host with a character no file is named by',
      { ...valid(), url: `https://learn!example/${SECRET}` },
      ['url'],
      NOT_A_HOST,
    ],
    [
      'a host that makes a file name of 256 bytes',
      { ...valid(), url: `https://${hostOf(246)}/${SECRET}` },
      ['url'],
      TOO_LONG,
    ],
    [
      'a host that makes one with its port alone',
      { ...valid(), url: `https://${hostOf(241)}:8443/${SECRET}` },
      ['url'],
      TOO_LONG,
    ],
    ['no name', { url: valid().url, key: 'rust' }, ['name'], NOT_A_NAME],
    ['an empty name', { ...valid(), name: '' }, ['name'], NOT_A_NAME],
    ['a name with a space', { ...valid(), name: `my ${SECRET}` }, ['name'], NOT_A_NAME],
    ['a name read as an option', { ...valid(), name: `-${SECRET}` }, ['name'], NOT_A_NAME],
    ['a name read as a long option', { ...valid(), name: '--help' }, ['name'], NOT_A_NAME],
    [
      'a name of 58 characters',
      { ...valid(), name: `${SECRET}${'a'.repeat(58 - SECRET.length)}` },
      ['name'],
      NOT_A_NAME,
    ],
    ['a name with a quote', { ...valid(), name: `it's-${SECRET}` }, ['name'], NOT_A_NAME],
    ['a name that ends its line', { ...valid(), name: `${SECRET}\n` }, ['name'], NOT_A_NAME],
    ...['__proto__', 'workspace', 'claude-in-chrome', 'computer-use'].map(
      (name): [string, unknown, readonly string[], string] => [
        `the agent's own name ${name}`,
        { ...valid(), name },
        ['name'],
        RESERVED,
      ],
    ),
    ['no key', { name: 'quest', url: valid().url }, ['key'], NOT_A_KEY],
    ['a key with a capital', { ...valid(), key: SECRET }, ['key'], NOT_A_KEY],
    ['a key of 101 characters', { ...valid(), key: 'a'.repeat(101) }, ['key'], NOT_A_KEY],
    ['a token', { ...valid(), token: SECRET }, ['token'], NO_SUCH_OPTION],
    ['headers', { ...valid(), headers: { a: SECRET } }, ['headers'], NO_SUCH_OPTION],
    ['nothing at all', undefined, [], 'The options are no object.'],
  ])('is refused with %s, saying where and why and never the value', (_what, given, path, why) => {
    const error = refusalOf(given);

    expect(error.issues).toEqual([{ path, message: why }]);
    expect(everyTextOf(error)).not.toContain(SECRET.toLowerCase());
  });

  it('is told every issue at once', () => {
    const { issues } = refusalOf({
      name: `-${SECRET}`,
      url: `http://h.example/${SECRET}`,
      key: SECRET,
      token: SECRET,
    });

    expect(issues).toHaveLength(4);
    expect(issues).toEqual(
      expect.arrayContaining([
        { path: ['name'], message: NOT_A_NAME },
        { path: ['url'], message: NOT_HTTPS },
        { path: ['key'], message: NOT_A_KEY },
        { path: ['token'], message: NO_SUCH_OPTION },
      ]),
    );
  });

  const LONGEST_FILE_NAME = 255;
  /** An address whose file, beside a name of so many characters, is of the longest name with `.new` at its end. */
  const longestAddress = (name: number, port: string): string => {
    const rest = name + '@'.length + port.length + '.new'.length;
    return `https://${hostOf(LONGEST_FILE_NAME - rest)}${port}/agent`;
  };
  it.each([
    ['a name of 57 characters', { name: 'a'.repeat(57) }],
    ['a name that begins with _', { name: '_x' }],
    ['a name of one digit', { name: '9' }],
    ['a name of every kind of character', { name: 'A-b_1' }],
    ['a key of 100 characters', { key: 'a'.repeat(100) }],
    ...[57, 1].flatMap((length) =>
      ['', ':8443'].map((port): [string, Partial<ClaudeCodeSetupOptions>] => [
        `a file name of 255 bytes, by a name of ${length} and ${port === '' ? 'no port' : 'a port'}`,
        { name: 'a'.repeat(length), url: longestAddress(length, port) },
      ]),
    ),
  ])('is taken with %s', (_what, given) => {
    const options = { ...valid(), ...given };

    const { commands } = claudeCodeSetup(options);

    expect(commands.removeEntry).toBe(`claude mcp remove --scope local ${options.name}`);
    expect(commands.addEntry).toContain(`/${options.key}",`);
  });

  it.each([
    ['the name', { name: 'made-up-token-1' }],
    ['the key', { key: 'made-up-token-1' }],
    ["the address's path", { url: 'https://learn.example/made-up-token-1' }],
  ])('cannot tell a token given as %s: it is taken, and stands in what is made', (_what, given) => {
    expect(JSON.stringify(claudeCodeSetup({ ...valid(), ...given }))).toContain('made-up-token-1');
  });
});

describe('the module that makes the commands', () => {
  const SOURCE_ROOT = fileURLToPath(new URL('../../src/', import.meta.url));

  /** Every module a file reaches by its imports, and every other name they load. */
  function reachedFrom(start: string): { files: string[]; others: string[] } {
    const files = new Set([start]);
    const others = new Set<string>();
    let next = [start];
    while (next.length > 0) {
      const found = [...readModuleReferences(next)].flatMap(([file, references]) =>
        references.flatMap(({ text }) => {
          if (text.startsWith('.')) return [join(dirname(file), text.replace(/\.js$/, '.ts'))];
          others.add(text);
          return [];
        }),
      );
      next = [...new Set(found)].filter((file) => !files.has(file));
      for (const file of next) files.add(file);
    }
    return { files: [...files].map((file) => relative(SOURCE_ROOT, file)), others: [...others] };
  }

  it('reaches none of Node’s own modules: it reads and starts nothing', {
    timeout: PATIENCE.integrationTest,
  }, () => {
    const { files, others } = reachedFrom(join(SOURCE_ROOT, 'claude-code/setup.ts'));

    expect(files).toContain('shared/session.ts');
    expect(others.filter(isBuiltin)).toEqual([]);
  });
});

describe('the types of the commands', () => {
  it('take no token, and give texts nobody changes', () => {
    // The compiler checks what is here.
    const withAToken = (): ClaudeCodeSetup =>
      // @ts-expect-error: no option takes a token.
      claudeCodeSetup({ ...valid(), token: 'made-up-one' });

    expect(withAToken).toThrow(expect.objectContaining({ code: 'invalid-options' }));
    expectTypeOf<ClaudeCodeSetupOptions>().toEqualTypeOf<{
      readonly name: string;
      readonly url: string;
      readonly key: string;
    }>();
    expectTypeOf<ClaudeCodeSetup>().toEqualTypeOf<{
      readonly tokenFile: string;
      readonly commands: {
        readonly keepToken: string;
        readonly addEntry: string;
        readonly start: string;
        readonly removeEntry: string;
        readonly forgetToken: string;
      };
    }>();
  });
});
