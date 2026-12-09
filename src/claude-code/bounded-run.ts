import type { ProgramEnding } from '../server/driver.js';
import { cutText, runProgram } from '../server/program-run.js';

/** The most of what a program printed a run keeps: enough for an error's first lines. */
const MOST_OUTPUT_CHARACTERS = 4096;

/** What a bounded run of a program gave. */
export interface BoundedRun {
  /** What it printed, its output and its errors together, cut to a few kilobytes. */
  readonly output: string;
  /**
   * Why it failed, in words that follow the command's (`exited with status
   * 1`, `did not answer within 10 s`); absent when it exited with status 0.
   */
  readonly failure?: string;
}

/**
 * Runs a program the driver asks something of before a launch (the agent's
 * version, the sandbox's probe), for a bounded time. It runs in a process
 * group of its own, so that on a timeout it and whatever it started are
 * ended together, and the answer never waits on a child still holding its
 * output.
 *
 * @param program - The program's path.
 * @param args - Its arguments.
 * @param environment - Its whole environment.
 * @param timeoutMs - How long it may take.
 * @returns What it printed, and why it failed when it did; it never rejects.
 */
export async function runBounded(
  program: string,
  args: readonly string[],
  environment: Readonly<Record<string, string>>,
  timeoutMs: number,
): Promise<BoundedRun> {
  const { ending, ended } = await runProgram({
    command: program,
    args,
    environment,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const output = cutText(`${ending.output}${ending.errors}`, MOST_OUTPUT_CHARACTERS);
  const failure = failureOf(ending, ended, timeoutMs);
  return { output, ...(failure === undefined ? {} : { failure }) };
}

function failureOf(ending: ProgramEnding, ended: boolean, timeoutMs: number): string | undefined {
  if (ending.startFailure !== undefined) return `could not be started: ${ending.startFailure}`;
  if (ended) return `did not answer within ${timeoutMs / 1000} s`;
  if (ending.status === 0) return undefined;
  return ending.status === null
    ? `ended by ${ending.signal}`
    : `exited with status ${ending.status}`;
}
