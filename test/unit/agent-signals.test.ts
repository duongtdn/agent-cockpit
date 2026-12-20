import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RecordSignal, ScreenSignal } from '../contract/dialog-keys.ts';
import * as dialogKeys from '../contract/dialog-keys.ts';
import { ALLOWED_FILES, findWordsViolations, signalsOf } from '../support/signal-words.ts';

const realTests = fileURLToPath(new URL('..', import.meta.url));

/** A question with invented words, and a lead word of its options. */
const zeta: ScreenSignal = {
  kind: 'screen',
  name: 'zeta',
  what: 'the zeta question',
  words: ['Zeta omega?'],
  options: { yes: { lead: 'Yes' }, no: { lead: 'No' }, amend: { lead: 'Tell Claude' } },
};

/** A place that names its owner: the owner's words are fixed, the position is its argument. */
const owned: ScreenSignal = {
  kind: 'screen',
  name: 'owned',
  what: 'a place in the queue of the zeta agent',
  params: ['position', 'total'],
  fixed: ['from the zeta agent'],
  words: ({ position, total }) => [`from the zeta agent ${position} of ${total}`],
};

const marker: RecordSignal = {
  kind: 'record',
  name: 'marker',
  what: 'a zeta marker',
  words: ['[Zeta stopped]'],
  match: 'exact',
};

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cockpit-signal-words-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function plant(file: string, content: string): void {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

/** What the guard reports of the planted files for the invented signals. */
function found(allowed = ALLOWED_FILES.slice(0, 0)) {
  return findWordsViolations(root, [zeta, owned, marker], allowed).map(
    ({ file, line, signal, problem }) => ({ file, line, signal, problem }),
  );
}

describe('the guard on the agent’s wording, on the real tests', () => {
  it('finds no signal’s words in a row or its support but in the files allowed, and no allowed file without any', () => {
    expect(findWordsViolations(realTests, signalsOf(dialogKeys), ALLOWED_FILES)).toEqual([]);
  });

  it('gives every allowed file its reason', () => {
    expect(ALLOWED_FILES.filter(({ reason }) => reason.trim() === '')).toEqual([]);
  });
});

describe('the words in code', () => {
  it('are reported with the file, the line and the signal', () => {
    plant('contract/row.test.ts', "const a = 1;\nconst b = 'Zeta omega?';\n");

    expect(found()).toEqual([
      { file: 'contract/row.test.ts', line: 2, signal: 'zeta', problem: 'words' },
    ]);
  });

  it.each([
    ['another case', "const b = 'ZETA OMEGA?';\n"],
    ['white space of a run', "const b = 'zeta   omega?';\n"],
    ['across a line break of a template', 'const b = `zeta\n  omega?`;\n'],
    ['a regular expression that escapes them', 'const b = /zeta omega\\?/u;\n'],
    ['a record signal’s words', "const b = '[Zeta stopped]';\n"],
  ])('are reported in matched form: %s', (_what, code) => {
    plant('contract/row.test.ts', code);

    expect(found()).toHaveLength(1);
  });

  it.each([
    ['a title', "it('says Zeta omega? as history', () => {});\n"],
    ['an each title', "it.each([[1]])('says Zeta omega? as history', () => {});\n"],
    ['a test title', "test('says Zeta omega?', () => {});\n"],
    ['a suite title', "describe('says Zeta omega?', () => {});\n"],
    ['a title on several lines', 'it(`says\n  Zeta omega?\n  as history`, () => {});\n'],
  ])('are not reported in %s', (_what, code) => {
    plant('contract/row.test.ts', code);

    expect(found()).toEqual([]);
  });

  it('are reported in the table of an each, which is data a row acts on', () => {
    plant('contract/row.test.ts', "it.each([['Zeta omega?']])('a title %s', () => {});\n");

    expect(found()).toEqual([
      { file: 'contract/row.test.ts', line: 1, signal: 'zeta', problem: 'words' },
    ]);
  });

  it('are reported in the body of a test', () => {
    plant(
      'contract/row.test.ts',
      "it('a title', () => {\n  expect(screen).toContain('Zeta omega?');\n});\n",
    );

    expect(found()).toEqual([
      { file: 'contract/row.test.ts', line: 2, signal: 'zeta', problem: 'words' },
    ]);
  });

  it('are not reported in a comment, a block comment or a TSDoc', () => {
    plant(
      'contract/row.test.ts',
      "// Zeta omega?\n/* Zeta omega? */\n/** Zeta omega? */\nconst a = 'x';\n",
    );

    expect(found()).toEqual([]);
  });

  it('are reported in the fixed words of a parameterized signal, not in its arguments alone', () => {
    plant('contract/row.test.ts', "const a = 'from the zeta agent';\nconst b = '2 of 3';\n");

    expect(found()).toEqual([
      { file: 'contract/row.test.ts', line: 1, signal: 'owned', problem: 'words' },
    ]);
  });

  it.each(['Yes', 'No', 'Tell Claude'])('are not those of an option: %s', (lead) => {
    plant('contract/row.test.ts', `const a = '${lead}';\n`);

    expect(found()).toEqual([]);
  });

  it('are looked for in `.ts` and `.mjs`, not in `.md` or `.json`', () => {
    plant('support/a.mjs', "export const a = 'Zeta omega?';\n");
    plant('support/b.md', 'Zeta omega?\n');
    plant('support/c.json', '"Zeta omega?"\n');

    expect(found().map(({ file }) => file)).toEqual(['support/a.mjs']);
  });

  it('are the words of the table given: invented words are found, the agent’s are not looked for', () => {
    plant('contract/a.test.ts', "const a = 'Zeta omega?';\n");
    plant('contract/b.test.ts', "const a = 'Do you want to proceed?';\n");

    expect(found().map(({ file }) => file)).toEqual(['contract/a.test.ts']);
  });
});

describe('where the words may be', () => {
  const allowedHere = ALLOWED_FILES.filter(({ file }) =>
    ['support/input-box-model.ts', 'support/fake-agent/transcript.ts'].includes(file),
  );

  it('in the module, and in the two files allowed by path; not in another file of the same folder', () => {
    for (const file of [
      'contract/dialog-keys.ts',
      'support/input-box-model.ts',
      'support/fake-agent/transcript.ts',
      'support/other.ts',
    ]) {
      plant(file, "export const a = 'Zeta omega?';\n");
    }

    expect(found(allowedHere)).toEqual([
      { file: 'support/other.ts', line: 1, signal: 'zeta', problem: 'words' },
    ]);
  });

  it('not in an allowed file that holds none: it is reported as unused', () => {
    plant('support/input-box-model.ts', 'export const a = 1;\n');

    expect(found(allowedHere)).toEqual([
      { file: 'support/input-box-model.ts', line: 0, signal: '', problem: 'unused' },
      { file: 'support/fake-agent/transcript.ts', line: 0, signal: '', problem: 'unused' },
    ]);
  });
});

describe('the module’s independence from the driver’s record of the wording', () => {
  it.each(['dialog-keys', 'form-keys'])('is broken when %s imports from the driver', (name) => {
    plant(
      `contract/${name}.ts`,
      "import { WORDING } from '../../src/claude-code/agent-wording.ts';\nexport const a = WORDING;\n",
    );

    expect(found()).toEqual([
      {
        file: `contract/${name}.ts`,
        line: 1,
        signal: '../../src/claude-code/agent-wording.ts',
        problem: 'driver import',
      },
    ]);
  });

  it('is broken by a type-only import, an export from and a dynamic import too', () => {
    plant(
      'contract/dialog-keys.ts',
      [
        "import type { Wording } from '../../src/claude-code/agent-wording.ts';",
        "export { a } from '../../src/claude-code/screen-reading.ts';",
        "export const b = import('../../src/claude-code/agent-wording.ts');",
      ].join('\n'),
    );

    expect(found().map(({ line, problem }) => ({ line, problem }))).toEqual([
      { line: 1, problem: 'driver import' },
      { line: 2, problem: 'driver import' },
      { line: 3, problem: 'driver import' },
    ]);
  });

  it('is kept by an import of the tests’ own support', () => {
    plant('contract/dialog-keys.ts', "import { PATIENCE } from '../support/patience.ts';\n");

    expect(found()).toEqual([]);
  });
});
