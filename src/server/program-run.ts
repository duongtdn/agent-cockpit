/**
 * The core's runner of a program a driver names: a one-shot call's agent,
 * a version's or a sandbox's probe. It runs in a process group of its own,
 * so that ending it ends whatever it started, and the run never waits on a
 * child still holding its output.
 *
 * @packageDocumentation
 */

import { spawn } from 'node:child_process';
import type { ProgramEnding } from './driver.js';

/** The most of a program's error output a run keeps: enough for an error's first lines. */
export const MOST_ERROR_CHARACTERS = 4096;

/** A program to run, and how. */
export interface ProgramToRun {
  /** The program: a name looked up on the environment's `PATH`, or a path. */
  readonly command: string;
  /** Its arguments, each passed as it is, with no shell between. */
  readonly args: readonly string[];
  /** Its whole environment: nothing of the server's reaches it otherwise. */
  readonly environment: Readonly<Record<string, string>>;
  /** The folder it runs in; the server's working folder when left out. */
  readonly directory?: string;
  /** What it reads on its standard input, which is then closed; none leaves it closed. */
  readonly input?: string;
  /** Ends the program, and whatever it started, when it aborts. */
  readonly signal?: AbortSignal;
}

/** How a run went: how the program ended, and whether the run ended it. */
export interface ProgramRun {
  /** How the program's process ended. */
  readonly ending: ProgramEnding;
  /** Whether the signal ended it; `false` for a program that ended by itself, or never started. */
  readonly ended: boolean;
}

/**
 * Runs a program, its standard output kept whole, its error output cut to
 * {@link MOST_ERROR_CHARACTERS}. On the signal's abort, its process group
 * is ended with SIGKILL: what it was doing is not kept. An error of its
 * standard input (a program that exits before reading it all, one that
 * never started) is no failure of the run: its ending tells.
 *
 * @param program - What to run, and how.
 * @returns Once its process closed, or failed to start: never rejects.
 */
export function runProgram(program: ProgramToRun): Promise<ProgramRun> {
  return new Promise((resolve) => {
    const output: Buffer[] = [];
    let errors = '';
    let ended = false;
    let settled = false;
    const settle = (ending: ProgramEnding) => {
      if (settled) return;
      settled = true;
      program.signal?.removeEventListener('abort', end);
      resolve({ ending, ended });
    };
    const startFailure = (error: Error) =>
      settle({ output: '', errors: '', status: null, signal: null, startFailure: error.message });
    const end = () => {
      ended = true;
      endGroup(child?.pid);
    };
    let child: ReturnType<typeof spawn> | undefined;
    try {
      child = spawn(program.command, program.args, {
        env: program.environment,
        ...(program.directory === undefined ? {} : { cwd: program.directory }),
        detached: true,
        stdio: [program.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      // An argument list past the system's bound throws at once (E2BIG).
      startFailure(error as Error);
      return;
    }
    child.on('error', startFailure);
    child.stdout?.on('data', (chunk: Buffer) => output.push(chunk));
    child.stderr?.on('data', (chunk: Buffer) => {
      if (errors.length <= MOST_ERROR_CHARACTERS) errors += chunk.toString('utf8');
    });
    child.on('close', (status, signal) => {
      settle({
        output: Buffer.concat(output).toString('utf8'),
        errors: cutText(errors, MOST_ERROR_CHARACTERS),
        status,
        signal,
      });
    });
    if (child.stdin !== null) {
      // A program that exits before reading it all, or never started: its ending tells.
      child.stdin.on('error', () => {});
      child.stdin.end(program.input);
    }
    if (program.signal?.aborted === true) end();
    else program.signal?.addEventListener('abort', end, { once: true });
  });
}

function endGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // Gone already.
  }
}

/**
 * Cuts a program's text to a bound, an ellipsis marking what was left out.
 *
 * @param text - What the program printed.
 * @param most - The most characters kept.
 * @returns The text, or its first `most` characters and `…`.
 */
export function cutText(text: string, most: number): string {
  return text.length <= most ? text : `${text.slice(0, most)}…`;
}
