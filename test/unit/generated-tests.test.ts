import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import fc from 'fast-check';
import {
  isCallExpression,
  isIdentifier,
  isImportDeclaration,
  isPropertyAccessExpression,
  isStringLiteral,
  type Node,
  type SourceFile,
} from 'typescript/unstable/ast';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  checkGenerated,
  FIXED_SEED,
  GATE_SEQUENCES,
  GENERATED_TESTS,
  type GeneratedTest,
  runOf,
} from '../support/generated-tests.ts';
import { readParsed } from '../support/parsed-sources.ts';

const { interleavings, historySeam } = GENERATED_TESTS;
const EACH_TEST = Object.entries(GENERATED_TESTS);
const VARIABLES = ['SEED', 'RUNS', 'PATH', 'REPLAY_PATH'];

/** Every variable of a test, set empty. */
function emptied(test: GeneratedTest): Record<string, string> {
  return Object.fromEntries(VARIABLES.map((name) => [`${test.variables}_${name}`, '']));
}

/** Sets the generated tests' variables to those given and no other, whatever the shell has. */
function setVariables(given: Record<string, string> = {}): void {
  const variables = { ...emptied(interleavings), ...emptied(historySeam), ...given };
  for (const [name, value] of Object.entries(variables)) vi.stubEnv(name, value);
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('what a generated test tries', () => {
  it.each(EACH_TEST)(
    'is the fixed seed, the gates’ number of sequences and no path, with no variable set or each set empty: %s',
    (_name, test) => {
      const gate = { seed: FIXED_SEED, sequences: GATE_SEQUENCES };

      expect(runOf(test, {})).toEqual(gate);
      expect(runOf(test, emptied(test))).toEqual(gate);
    },
  );

  it.each([
    ['interleavings', { seed: -7, sequences: 40, path: '3:0', replayPath: '//1:H' }],
    ['historySeam', { seed: 9, sequences: 50, path: '4:1', replayPath: '//2:K' }],
  ] as const)('is what its own variables say, not the other test’s: %s', (name, run) => {
    const variables = {
      INTERLEAVINGS_SEED: '-7',
      INTERLEAVINGS_RUNS: '40',
      INTERLEAVINGS_PATH: '3:0',
      INTERLEAVINGS_REPLAY_PATH: '//1:H',
      HISTORY_SEAM_SEED: '9',
      HISTORY_SEAM_RUNS: '50',
      HISTORY_SEAM_PATH: '4:1',
      HISTORY_SEAM_REPLAY_PATH: '//2:K',
    };

    expect(runOf(GENERATED_TESTS[name], variables)).toEqual(run);
  });

  it.each([
    ['SEED', 'abc'],
    ['SEED', '1.5'],
    ['SEED', ' '],
    ['SEED', '2147483648'],
    ['SEED', '-2147483649'],
    ['RUNS', 'abc'],
    ['RUNS', '0'],
    ['RUNS', '-1'],
    ['RUNS', '2.5'],
  ])('is refused, the variable named, for a %s of "%s"', (name, value) => {
    const variable = `INTERLEAVINGS_${name}`;

    expect(() => runOf(interleavings, { [variable]: value })).toThrow(
      `${variable} must be a whole number`,
    );
  });

  it.each([-(2 ** 31), 2 ** 31 - 1])(
    'may be a single sequence of the seed %i, the range’s end',
    (seed) => {
      const variables = { INTERLEAVINGS_SEED: String(seed), INTERLEAVINGS_RUNS: '1' };

      expect(runOf(interleavings, variables)).toEqual({ seed, sequences: 1 });
    },
  );
});

describe('the bound of a generated test', () => {
  afterEach(() => {
    vi.resetModules();
  });

  it.each([
    ['1', { gate: 95_000, fresh: 175_000 }],
    ['2', { gate: 190_000, fresh: 350_000 }],
  ])('grows with its sequences and the slowness, at slowness %s', async (slowness, bounds) => {
    vi.resetModules();
    vi.stubEnv('COCKPIT_TEST_SLOWNESS', slowness);
    const { timeoutOf } = await import('../support/generated-tests.ts');

    expect({
      gate: timeoutOf(interleavings, {}),
      fresh: timeoutOf(interleavings, { INTERLEAVINGS_RUNS: '4000' }),
    }).toEqual(bounds);
  });
});

/** The error a property that must fail failed with. */
async function failureOf(run: Promise<void>): Promise<Error> {
  try {
    await run;
  } catch (error) {
    return error as Error;
  }
  throw new Error('The property passed');
}

/** The variables the replay command sets, the last line of a failure, as a shell would read them. */
function variablesPrinted(failure: Error, test: GeneratedTest): Record<string, string> {
  const line = failure.message.split('\n').at(-1);
  const [, variables = ''] = /^Replay: (.+) pnpm test (\S+)$/.exec(line ?? '') ?? [];
  expect(line).toBe(`Replay: ${variables} pnpm test ${test.file}`);
  return Object.fromEntries(
    variables.split(' ').map((variable) => {
      const [, name = '', value = ''] = /^(\w+)='?([^']*)'?$/.exec(variable) ?? [];
      return [name, value];
    }),
  );
}

/** Runs a property over lists that fails on one longer than three, and keeps each list tried. */
async function failOnLongLists(fault: Error) {
  const tried: number[][] = [];
  const property = fc.asyncProperty(fc.array(fc.nat(9)), async (list) => {
    tried.push(list);
    if (list.length > 3) throw fault;
  });
  return { failure: await failureOf(checkGenerated(historySeam, property)), tried };
}

/** A command that notes its name as it runs; one named `skipped` never runs. */
class Step implements fc.AsyncCommand<object, string[]> {
  readonly #name: string;

  constructor(name: string) {
    this.#name = name;
  }

  check(): boolean {
    return this.#name !== 'skipped';
  }

  async run(_model: object, ran: string[]): Promise<void> {
    ran.push(this.#name);
    if (ran.filter((name) => name === 'b').length > 3) throw new Error('b ran four times');
  }

  toString(): string {
    return this.#name;
  }
}

/** Runs a property over commands that fails once `b` ran four times, and keeps what ran of each sequence tried. */
async function failOnTheFourthB() {
  const tried: string[][] = [];
  const { replayPath } = runOf(interleavings);
  const steps = ['a', 'b', 'skipped', 'skipped'].map((name) => fc.constant(new Step(name)));
  const property = fc.asyncProperty(
    fc.commands(steps, replayPath === undefined ? {} : { replayPath }),
    async (commands) => {
      const ran: string[] = [];
      tried.push(ran);
      await fc.asyncModelRun(() => ({ model: {}, real: ran }), commands);
    },
  );
  return { failure: await failureOf(checkGenerated(interleavings, property)), tried };
}

describe('a generated test, run', () => {
  it('tries the same values in the same order each time, with no variable set', async () => {
    setVariables();
    const run = async () => {
      const tried: number[] = [];
      const property = fc.asyncProperty(fc.integer(), async (value) => {
        tried.push(value);
      });
      await checkGenerated(historySeam, property);
      return tried;
    };

    const first = await run();

    expect(first).toHaveLength(GATE_SEQUENCES);
    expect(await run()).toEqual(first);
  });

  it('fails with the counterexample, its cause and, last, a command that goes straight back to it', async () => {
    const fault = new Error('a list too long');
    setVariables();

    const { failure } = await failOnLongLists(fault);

    expect(failure.message).toContain('Counterexample: [[0,0,0,0]]');
    expect(failure.cause).toBe(fault);
    setVariables(variablesPrinted(failure, historySeam));
    expect((await failOnLongLists(fault)).tried[0]).toEqual([0, 0, 0, 0]);
  });

  it('fails with a command that goes straight back to a sequence of commands, some of which did not run', async () => {
    setVariables();

    const { failure } = await failOnTheFourthB();

    setVariables(variablesPrinted(failure, interleavings));
    expect((await failOnTheFourthB()).tried[0]).toEqual(['b', 'b', 'b', 'b']);
  });
});

/** What of fast-check runs a property, or draws values, on a seed of its own. */
const RUNNERS = ['assert', 'check', 'sample', 'statistics'];

/** How a file runs generated values: with fast-check itself, and through the helper, by the entry it names. */
interface Uses {
  readonly ofItsOwn: readonly string[];
  readonly entries: readonly string[];
}

function usesIn(source: SourceFile): Uses {
  const ofItsOwn: string[] = [];
  const entries: string[] = [];
  let library: string | undefined;
  const visit = (node: Node): void => {
    if (
      isImportDeclaration(node) &&
      isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text === 'fast-check'
    ) {
      // `import fc from` alone: any other import could name a runner without `fc.` before it.
      const clause = node.importClause?.getText(source) ?? '';
      if (/^\w+$/.test(clause)) library = clause;
      else ofItsOwn.push(node.getText(source));
    }
    if (isCallExpression(node)) {
      const called = node.expression;
      if (
        isPropertyAccessExpression(called) &&
        called.expression.getText(source) === library &&
        RUNNERS.includes(called.name.text)
      ) {
        ofItsOwn.push(called.getText(source));
      }
      if (isIdentifier(called) && called.text === 'checkGenerated') {
        entries.push(node.arguments[0]?.getText(source) ?? '');
      }
    }
    node.forEachChild(visit);
  };
  visit(source);
  return { ofItsOwn, entries };
}

describe('the tests that use fast-check', () => {
  const folder = join(import.meta.dirname, '..');
  const own = ['support/generated-tests.ts', 'unit/generated-tests.test.ts'];
  const files = readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && !own.includes(file))
    .map((file) => join(folder, file));
  const uses = [...readParsed(files, (_path, source) => usesIn(source))].map(([path, use]) => ({
    file: `test/${relative(folder, path)}`,
    ...use,
  }));

  it('never run it themselves, which would take a random seed', () => {
    const runners = uses.flatMap(({ file, ofItsOwn }) => ofItsOwn.map((call) => ({ file, call })));

    expect(runners).toEqual([]);
  });

  it('are the table’s, each run once, by its own entry, in the file the entry names', () => {
    const run = uses.flatMap(({ file, entries }) => entries.map((entry) => `${entry} in ${file}`));

    expect(run.sort()).toEqual(
      EACH_TEST.map(([name, { file }]) => `GENERATED_TESTS.${name} in ${file}`).sort(),
    );
  });
});
