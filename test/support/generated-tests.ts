/**
 * What the generated tests try, in one place: how many sequences, and on
 * which seed.
 *
 * With no variable set they try a fixed seed, so that the same code gives
 * the same result wherever a gate runs them. A test's variables, named by
 * its prefix ({@link GeneratedTest.variables}), say otherwise: `_SEED`,
 * `_RUNS` (how many sequences), and `_PATH` and `_REPLAY_PATH`, which lead
 * straight to one failure. A failure prints the command that sets them, and
 * `pnpm test:interleavings` (`ci/fresh-seeds.ts`) sets them to try fresh seeds.
 */
import fc from 'fast-check';
import { PATIENCE } from './patience.ts';

/** The seed of every run given none. Never changed to make a failure go away. */
export const FIXED_SEED = 20_261_222;

/** How many sequences of each test a run given no number tries: a few seconds on a laptop. */
export const GATE_SEQUENCES = 2000;

/** One generated test. */
export interface GeneratedTest {
  /** Its file, from the repository's root. */
  readonly file: string;
  /** What the names of its variables begin with. */
  readonly variables: string;
  /** How many fresh seeds `pnpm test:interleavings` gives it. */
  readonly freshSeeds: number;
}

/** Every generated test. */
export const GENERATED_TESTS = {
  interleavings: {
    file: 'test/unit/session-interleavings.test.ts',
    variables: 'INTERLEAVINGS',
    freshSeeds: 24,
  },
  historySeam: {
    file: 'test/unit/activity-history-seam.test.ts',
    variables: 'HISTORY_SEAM',
    freshSeeds: 4,
  },
  assignmentLoop: {
    file: 'test/unit/channel-assignment-interleavings.test.ts',
    variables: 'ASSIGNMENT_LOOP',
    freshSeeds: 8,
  },
  hostedLoop: {
    file: 'test/unit/hosted-interleavings.test.ts',
    variables: 'HOSTED_LOOP',
    freshSeeds: 8,
  },
  hostedPages: {
    file: 'test/unit/client-hosted-interleavings.test.ts',
    variables: 'HOSTED_PAGES',
    freshSeeds: 8,
  },
} as const satisfies Record<string, GeneratedTest>;

/** What one run of a generated test tries. */
export interface GeneratedRun {
  readonly seed: number;
  readonly sequences: number;
  /** Where fast-check finds a failure at once, as it reported it. */
  readonly path?: string;
  /** Which commands of that failure ran, for a property over `fc.commands`. */
  readonly replayPath?: string;
}

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * Reads what a generated test tries.
 *
 * @param test - The test.
 * @param env - The variables; a variable set empty counts as not set.
 * @returns What its variables say, and for the rest the fixed seed, {@link GATE_SEQUENCES} and no path.
 * @throws Error naming the variable when a seed is not a 32-bit integer or a number of sequences not a
 * whole number of at least 1: a typo must not try something else, or nothing.
 */
export function runOf(test: GeneratedTest, env: Environment = process.env): GeneratedRun {
  const path = givenIn(`${test.variables}_PATH`, env);
  const replayPath = givenIn(`${test.variables}_REPLAY_PATH`, env);
  return {
    seed: wholeNumberOf(`${test.variables}_SEED`, env, -(2 ** 31), 2 ** 31 - 1) ?? FIXED_SEED,
    sequences:
      wholeNumberOf(`${test.variables}_RUNS`, env, 1, Number.MAX_SAFE_INTEGER) ?? GATE_SEQUENCES,
    ...(path === undefined ? {} : { path }),
    ...(replayPath === undefined ? {} : { replayPath }),
  };
}

function givenIn(variable: string, env: Environment): string | undefined {
  return env[variable] || undefined;
}

function wholeNumberOf(
  variable: string,
  env: Environment,
  least: number,
  most: number,
): number | undefined {
  const value = givenIn(variable, env);
  if (value === undefined) return undefined;
  const number = /^-?\d+$/.test(value) ? Number(value) : Number.NaN;
  if (number >= least && number <= most) return number;
  throw new Error(`${variable} must be a whole number from ${least} to ${most}, not "${value}"`);
}

/**
 * The bound of a generated test, whole: it grows with the number of sequences it tries.
 *
 * @param test - The test.
 * @param env - The variables {@link runOf} reads.
 * @returns The bound in milliseconds, scaled as every one of `PATIENCE` is.
 */
export function timeoutOf(test: GeneratedTest, env: Environment = process.env): number {
  return PATIENCE.generatedTest + runOf(test, env).sequences * PATIENCE.generatedSequence;
}

/** What is known of a failure: where fast-check found it, or only what was being tried. */
export type GeneratedFailure =
  | { readonly seed: number; readonly path: string; readonly replayPath?: string }
  | { readonly seed: number; readonly sequences: number };

/**
 * The command that runs a failure of a generated test again, from the repository's root.
 *
 * @param test - The test.
 * @param failure - The failure: straight to it by its path, or by all the sequences of its seed.
 * @returns The command, for a POSIX shell.
 */
export function replayCommand(test: GeneratedTest, failure: GeneratedFailure): string {
  const variables =
    'path' in failure
      ? [
          `SEED=${failure.seed}`,
          `PATH=${failure.path}`,
          ...(failure.replayPath === undefined ? [] : [`REPLAY_PATH='${failure.replayPath}'`]),
        ]
      : [`SEED=${failure.seed}`, `RUNS=${failure.sequences}`];
  return [
    ...variables.map((variable) => `${test.variables}_${variable}`),
    `pnpm test ${test.file}`,
  ].join(' ');
}

/**
 * Runs a generated test's property on what {@link runOf} says. Every
 * generated test runs through it, never through `fc.assert`, which would
 * take a random seed. A property over `fc.commands` also gives them the
 * run's `replayPath`.
 *
 * @param test - The test.
 * @param property - The property.
 * @throws Error when the property fails: fast-check's report, then, as the last line, `Replay: ` and the
 * command that runs the failure again; its cause is the error the property threw.
 */
export async function checkGenerated<T>(
  test: GeneratedTest,
  property: fc.IAsyncProperty<T>,
): Promise<void> {
  const { seed, sequences, path } = runOf(test);
  const outcome = await fc.check(property, {
    seed,
    numRuns: sequences,
    ...(path === undefined ? {} : { path }),
  });
  if (!outcome.failed) return;
  const report = (await fc.asyncDefaultReportMessage(outcome)) ?? 'The property failed';
  // fast-check gives the commands' path nowhere but in its report's text.
  const [, replayPath] = /replayPath="([^"]+)"/.exec(report) ?? [];
  const command = replayCommand(test, {
    seed: outcome.seed,
    path: outcome.counterexamplePath ?? '',
    ...(replayPath === undefined ? {} : { replayPath }),
  });
  throw new Error(`${report}\n\nReplay: ${command}`, { cause: outcome.errorInstance });
}
