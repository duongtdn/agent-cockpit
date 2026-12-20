import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ALLOWED_LITERALS,
  type AllowedLiteral,
  findBoundViolations,
} from '../support/literal-bounds.ts';

const realTests = fileURLToPath(new URL('..', import.meta.url));

/** A placeholder of a template literal, as it is written into the code the tests plant. */
const PLACEHOLDER = '$' + '{url}';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cockpit-literal-bounds-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function plant(file: string, content: string): void {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

/** What the guard reports of one planted file in the contract folder, with nothing allowed. */
function reported(content: string): { line: number; literal: string }[] {
  plant('contract/x.ts', content);
  return findBoundViolations(root, []).map(({ line, literal }) => ({ line, literal }));
}

describe('the guard on literal bounds, on the real tests', () => {
  it('finds no literal bound beyond the allowed ones, and no allowed entry that matches nothing', () => {
    expect(findBoundViolations(realTests)).toEqual([]);
  });
});

describe('what counts as a literal bound', () => {
  it.each([
    ['a constant named for settling', 'const SETTLE_MS = 800;', 'SETTLE_MS = 800'],
    ['a constant with settle in its name', 'const settleFor = 800;', 'settleFor = 800'],
    ['a constant named for a timeout', 'const probeTimeout = 12;', 'probeTimeout = 12'],
    ['a property named for waiting', 'export const x = { waitMs: 5000 };', 'waitMs: 5000'],
    ['a default parameter named for waiting', 'function f(waitMs = 4000) {}', 'waitMs = 4000'],
    ['a constant named for a deadline', 'const deadline = 9000;', 'deadline = 9000'],
    ['a variable ending in seconds', 'let PATIENCE_S = 3;', 'PATIENCE_S = 3'],
  ])('a name that says time: %s', (_what, code, literal) => {
    expect(reported(code)).toEqual([{ line: 1, literal }]);
  });

  it.each([
    ['setTimeout', 'setTimeout(done, 3000);', 'setTimeout(done, 3000)'],
    ['setInterval', 'setInterval(tick, 20);', 'setInterval(tick, 20)'],
    ['pause', 'await pause(100);', 'pause(100)'],
    ['sleep', 'await sleep(100);', 'sleep(100)'],
    ['eventually', 'await agent.eventually(f, 7000);', 'agent.eventually(f, 7000)'],
    ['cameTrue', 'await cameTrue(f, 7000);', 'cameTrue(f, 7000)'],
    ['waitFor', 'await page.waitFor(f, 7000);', 'page.waitFor(f, 7000)'],
    ['expect.poll', 'await expect.poll(f, 7000);', 'expect.poll(f, 7000)'],
    ['setDefaultTimeout', 'page.setDefaultTimeout(5000);', 'page.setDefaultTimeout(5000)'],
    ['a timeout option of any call', 'run(command, { timeout: 7000 });', 'timeout: 7000'],
  ])('the last argument of a call that waits: %s', (_what, code, literal) => {
    expect(reported(code)).toEqual([{ line: 1, literal }]);
  });

  it('is not a call that does not wait', () => {
    expect(reported('add(1, 2);')).toEqual([]);
  });

  it.each([
    ['a hook', 'beforeAll(setup, 60_000);', 'beforeAll(setup, 60_000)'],
    ['a test', "it('x', body, 5000);", "it('x', body, 5000)"],
    ['a test with options', "it('x', { timeout: 20_000 }, body);", 'timeout: 20_000'],
    ['a suite', "describe('x', body, 5000);", "describe('x', body, 5000)"],
    ['an each table', "it.each(rows)('x', body, 5000);", "it.each(rows)('x', body, 5000)"],
  ])('the timeout of a test or a hook: %s', (_what, code, literal) => {
    expect(reported(code)).toEqual([{ line: 1, literal }]);
  });

  it.each([
    ['plain', "const c = 'curl -m 45 http://host/';", '-m 45'],
    ['long form', "const c = 'curl --max-time 45 http://host/';", '--max-time 45'],
    ['quoted inside a command', 'const c = \'sh -c "curl -s -m 45 http://host/"\';', '-m 45'],
    ['a template', `const c = \`curl -m 45 ${PLACEHOLDER}\`;`, '-m 45'],
  ])('the time of a curl in a command text: %s', (_what, code, literal) => {
    expect(reported(code)).toEqual([{ line: 1, literal }]);
  });

  it.each([
    ['no time', "const c = 'curl -s http://host/';"],
    ['a time given by a placeholder', `const c = \`curl -s -m ${PLACEHOLDER} ok\`;`],
  ])('not a curl with %s', (_what, code) => {
    expect(reported(code)).toEqual([]);
  });

  it('does not count what is no bound', () => {
    expect(
      reported(
        [
          'const waitMs = PATIENCE.agentStep * 2;',
          'const gap = Math.round(PATIENCE.condition / 2);',
          'const noWait = { waitMs: 0 };',
          '// const waitMs = 5000;',
          '/* { timeout: 7000 } */',
          '/** The wait of 30 s: setTimeout(f, 30_000). */',
          "const env = { TIMEOUT: '3000' };",
          'await page.clock.runFor(60_000);',
          "const slow = bash('sleep 30');",
          'const MAX_BYTES = 100_000;',
        ].join('\n'),
      ),
    ).toEqual([]);
  });

  it('reads a position after text that is not ASCII at its own line', () => {
    expect(reported("const arrow = '❯ — ❯';\nconst waitMs = 5;")).toEqual([
      { line: 2, literal: 'waitMs = 5' },
    ]);
  });
});

describe('where the guard looks', () => {
  it.each(['contract', 'integration', 'e2e', 'browser', 'smoke', 'live', 'support'])(
    'in %s, with its folder in the path',
    (folder) => {
      plant(`${folder}/x.ts`, 'const waitMs = 5;\n');

      expect(findBoundViolations(root, [])).toEqual([
        { file: `${folder}/x.ts`, line: 1, literal: 'waitMs = 5', problem: 'unlisted' },
      ]);
    },
  );

  it.each(['unit/x.ts', 'fixtures/x.ts', 'support/patience.ts'])('not in %s', (file) => {
    plant(file, 'const waitMs = 5;\n');

    expect(findBoundViolations(root, [])).toEqual([]);
  });

  it('in a script of the module syntax, `.mjs`, as in a `.ts`', () => {
    plant('support/server.mjs', 'const POLL_MS = 50;\n');

    expect(findBoundViolations(root, []).map(({ file }) => file)).toEqual(['support/server.mjs']);
  });
});

describe('what is allowed', () => {
  const reason = 'a reason';

  it('is a kind of name, as a scripted gap is', () => {
    plant('contract/x.ts', 'export const turn = { gapMs: 40, durationMs: 12 };\n');

    expect(
      findBoundViolations(root, [
        { kind: 'gapMs', reason },
        { kind: 'durationMs', reason },
      ]),
    ).toEqual([]);
  });

  it('is not a name outside the kinds', () => {
    plant('contract/x.ts', 'export const turn = { gapMs: 40, waitMs: 40 };\n');

    expect(findBoundViolations(root, [{ kind: 'gapMs', reason }])).toEqual([
      { file: 'contract/x.ts', line: 1, literal: 'waitMs: 40', problem: 'unlisted' },
    ]);
  });

  it('is one literal in one file: the same text elsewhere, and another literal in it, are reported', () => {
    plant('contract/a.ts', 'const one = { waitMs: 300 };\nconst two = { waitMs: 301 };\n');
    plant('contract/b.ts', 'const one = { waitMs: 300 };\n');
    const allowed: AllowedLiteral[] = [{ file: 'contract/a.ts', literal: 'waitMs: 300', reason }];

    expect(findBoundViolations(root, allowed)).toEqual([
      { file: 'contract/a.ts', line: 2, literal: 'waitMs: 301', problem: 'unlisted' },
      { file: 'contract/b.ts', line: 1, literal: 'waitMs: 300', problem: 'unlisted' },
    ]);
  });

  it('stays allowed when lines are added above it', () => {
    plant('contract/a.ts', `${'// a line\n'.repeat(30)}const one = { waitMs: 300 };\n`);

    expect(
      findBoundViolations(root, [{ file: 'contract/a.ts', literal: 'waitMs: 300', reason }]),
    ).toEqual([]);
  });

  it('is reported as stale when it matches nothing', () => {
    plant('contract/a.ts', 'const one = 1;\n');

    expect(
      findBoundViolations(root, [{ file: 'contract/a.ts', literal: 'waitMs: 300', reason }]),
    ).toEqual([{ file: 'contract/a.ts', line: 0, literal: 'waitMs: 300', problem: 'stale' }]);
  });

  it.each(['', '   '])('is reported when its reason is %j', (blank) => {
    plant('contract/a.ts', 'const one = { waitMs: 300 };\n');

    expect(
      findBoundViolations(root, [{ file: 'contract/a.ts', literal: 'waitMs: 300', reason: blank }]),
    ).toEqual([{ file: 'contract/a.ts', line: 0, literal: 'waitMs: 300', problem: 'no reason' }]);
  });

  it('gives every listed entry its reason', () => {
    expect(ALLOWED_LITERALS.filter(({ reason }) => reason.trim() === '')).toEqual([]);
  });
});
