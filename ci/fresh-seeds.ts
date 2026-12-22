/**
 * `pnpm test:interleavings`: runs every generated test
 * (`test/support/generated-tests.ts`) on fresh random seeds, to look for
 * defects the fixed seed of the gates never meets. No gate runs it: its
 * result may change on the same code.
 *
 * Usage: `node ci/fresh-seeds.ts`. Each seed is a process of its own, as
 * many at once as the machine has CPUs. Prints the seeds before it starts,
 * how each ended, a failed one's whole output, and last the command that
 * runs each failure again. Exits with 1 when a seed failed. To try more,
 * run it again. What came of each seed is also kept in {@link RESULTS_FILE},
 * written again as each one ends, so that a run stopped midway tells which
 * seeds had failed and which had not ended (`ci/fresh-seeds-report.ts`).
 */
import { spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import {
  GENERATED_TESTS,
  type GeneratedTest,
  replayCommand,
} from '../test/support/generated-tests.ts';

/** How many sequences each fresh seed tries. */
const FRESH_SEQUENCES = 4000;

const REPOSITORY = join(import.meta.dirname, '..');

/** Where a run keeps what came of each seed, from the repository's root: a folder git ignores. */
export const RESULTS_FILE = 'test-results/fresh-seeds.json';

/** A generated test on one seed. */
export interface Trial {
  readonly test: GeneratedTest;
  readonly seed: number;
}

/** A trial that failed, with the command that runs its failure again. */
export interface Finding extends Trial {
  readonly command: string;
}

/** What came of a trial, with the command that runs it again: straight to its failure where one is known. */
export interface SeedResult {
  readonly result: 'passed' | 'failed' | 'not ended';
  readonly command: string;
}

/**
 * The variables that give a trial's process its seed.
 *
 * @param trial - The trial.
 * @returns All four of its test's variables: a path left in the shell by a replay is emptied, or every
 * seed would try that one failure again.
 */
export function variablesFor({ test, seed }: Trial): Record<string, string> {
  return {
    [`${test.variables}_SEED`]: String(seed),
    [`${test.variables}_RUNS`]: String(FRESH_SEQUENCES),
    [`${test.variables}_PATH`]: '',
    [`${test.variables}_REPLAY_PATH`]: '',
  };
}

/**
 * Reads what a failed trial found.
 *
 * @param failed - The trial, and all its process printed.
 * @returns The finding, its command the one the test printed; when it printed none (it ran out of time,
 * its process died), the one that tries all the seed's sequences again.
 */
export function findingOf({ test, seed, output }: Trial & { readonly output: string }): Finding {
  const [, printed] = /^\s*Replay: (.+)$/m.exec(stripVTControlCharacters(output)) ?? [];
  return {
    test,
    seed,
    command: printed ?? wholeSeedCommand({ test, seed }),
  };
}

/** The command that tries all of a trial's sequences again. */
function wholeSeedCommand({ test, seed }: Trial): string {
  return replayCommand(test, { seed, sequences: FRESH_SEQUENCES });
}

/**
 * Tells what came of every trial, at any moment of a run.
 *
 * @param trials - Every trial of the run.
 * @param passed - Those that passed so far.
 * @param findings - Those that failed so far.
 * @returns Each trial's result, in the order of the trials; one neither passed nor failed has not ended.
 */
export function resultsOf(
  trials: readonly Trial[],
  passed: readonly Trial[],
  findings: readonly Finding[],
): SeedResult[] {
  return trials.map((trial) => {
    const isTrial = ({ test, seed }: Trial) => test === trial.test && seed === trial.seed;
    const finding = findings.find(isTrial);
    if (finding !== undefined) return { result: 'failed', command: finding.command };
    return {
      result: passed.some(isTrial) ? 'passed' : 'not ended',
      command: wholeSeedCommand(trial),
    };
  });
}

/**
 * Writes what a run ends with.
 *
 * @param trials - Every trial of the run.
 * @param findings - Those that failed.
 * @returns How many were tried and failed, then the command of each failure on a line of its own.
 */
export function summaryOf(trials: readonly Trial[], findings: readonly Finding[]): string {
  const counts = `${trials.length} seeds of ${FRESH_SEQUENCES} sequences each, ${findings.length} failed.`;
  if (findings.length === 0) return counts;
  return [`${counts} Replay each:`, ...findings.map(({ command }) => `  ${command}`)].join('\n');
}

/** Draws every trial of a run: each test's number of seeds, over the whole range fast-check takes. */
function drawTrials(): Trial[] {
  return Object.values(GENERATED_TESTS).flatMap((test) =>
    Array.from({ length: test.freshSeeds }, () => ({ test, seed: randomInt(-(2 ** 31), 2 ** 31) })),
  );
}

/** Runs a trial in a process of its own: it passed only when that exits with 0, not killed by a signal. */
function run(trial: Trial): Promise<{ passed: boolean; output: string }> {
  const vitest = ['node_modules/vitest/vitest.mjs', 'run', '--project', 'unit', trial.test.file];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, vitest, {
      cwd: REPOSITORY,
      env: { ...process.env, ...variablesFor(trial) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8').on('data', (text: string) => {
        output += text;
      });
    }
    child.on('error', reject);
    child.on('close', (code) => resolve({ passed: code === 0, output }));
  });
}

async function main(): Promise<void> {
  const trials = drawTrials();
  for (const test of Object.values(GENERATED_TESTS)) {
    const seeds = trials.filter((trial) => trial.test === test).map(({ seed }) => seed);
    console.log(`${test.variables}: ${seeds.join(' ')}`);
  }

  const passes: Trial[] = [];
  const findings: Finding[] = [];
  const keepResults = () => {
    const file = join(REPOSITORY, RESULTS_FILE);
    mkdirSync(dirname(file), { recursive: true });
    const results = `${JSON.stringify(resultsOf(trials, passes, findings), null, 2)}\n`;
    // Whole at any moment, or a run stopped in the middle of a write would leave a file nobody can read.
    writeFileSync(`${file}.part`, results);
    renameSync(`${file}.part`, file);
  };
  keepResults();
  const waiting = trials.values();
  const runWaiting = async () => {
    for (const trial of waiting) {
      const { passed, output } = await run(trial);
      console.log(`${passed ? 'ok  ' : 'FAIL'} ${trial.test.variables} ${trial.seed}`);
      if (passed) {
        passes.push(trial);
      } else {
        console.log(output);
        findings.push(findingOf({ ...trial, output }));
      }
      keepResults();
    }
  };
  await Promise.all(Array.from({ length: availableParallelism() }, runWaiting));

  console.log(summaryOf(trials, findings));
  process.exitCode = findings.length === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
