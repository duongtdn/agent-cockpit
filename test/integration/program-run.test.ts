import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MOST_ERROR_CHARACTERS, runProgram } from '../../src/server/program-run.ts';
import { eventually } from '../support/eventually.ts';

/**
 * The core's runner over real processes: what only a real pipe, a real
 * process group and a real working folder show. Each program is a shell
 * script written for the test.
 */

let folder: string;

beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), 'cockpit-program-run-')));
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

const ENVIRONMENT = { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' };

/** Writes a shell script, its body the test's, and gives its path. */
function program(body: string): string {
  const path = join(folder, `program-${Math.random().toString(36).slice(2)}`);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

/** The variables a shell sets itself in what `env` prints. */
const SHELLS_OWN = ['PWD', 'OLDPWD', 'SHLVL', '_'];

function isGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

describe("the core's runner of a program", () => {
  it('gives the program its standard input whole, and closes it', async () => {
    const input = 'x'.repeat(300_000);

    const run = await runProgram({
      command: program('cat'),
      args: [],
      environment: ENVIRONMENT,
      input,
    });

    expect(run.ended).toBe(false);
    expect(run.ending.status).toBe(0);
    expect(run.ending.output).toBe(input);
  });

  it('keeps the standard output whole, the error output cut to its bound', async () => {
    const run = await runProgram({
      command: program(
        'head -c 1048576 /dev/zero | tr "\\0" a; head -c 100000 /dev/zero | tr "\\0" e >&2',
      ),
      args: [],
      environment: ENVIRONMENT,
    });

    expect(run.ending.output).toBe('a'.repeat(1_048_576));
    expect(run.ending.errors.length).toBeLessThanOrEqual(MOST_ERROR_CHARACTERS + 1);
    expect(run.ending.errors.startsWith('e'.repeat(MOST_ERROR_CHARACTERS))).toBe(true);
  });

  it('runs the program in the folder given, with exactly the environment given', async () => {
    const work = realpathSync(mkdtempSync(join(folder, 'work-')));
    const environment = { ...ENVIRONMENT, ONE_SHOT_PROBE: 'given' };

    const run = await runProgram({
      command: program('pwd; env'),
      args: [],
      environment,
      directory: work,
    });

    const [printedFolder, ...variables] = run.ending.output.trim().split('\n');
    expect(printedFolder).toBe(work);
    const printed = Object.fromEntries(
      variables
        .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])
        .filter(([name]) => !SHELLS_OWN.includes(name as string)),
    );
    expect(printed).toEqual(environment);
  });

  it('ends the whole process group on an abort, and resolves once the program closed', async () => {
    const pidFile = join(folder, 'pid');
    const controller = new AbortController();
    const running = runProgram({
      command: program(`sleep 1000 &\necho $! > '${pidFile}'\nwait`),
      args: [],
      environment: ENVIRONMENT,
      signal: controller.signal,
    });
    const child = await eventually(() => {
      const pid = Number(readFileSync(pidFile, 'utf8'));
      if (!(pid > 0)) throw new Error('No pid yet.');
      return pid;
    });

    controller.abort();
    const run = await running;

    expect(run.ended).toBe(true);
    expect(run.ending.signal).toBe('SIGKILL');
    await eventually(() => expect(isGone(child)).toBe(true));
  });

  it('tells a program that exited by itself from one it ended, the signal aborting after', async () => {
    const controller = new AbortController();
    const running = runProgram({
      command: program('exit 4'),
      args: [],
      environment: ENVIRONMENT,
      signal: controller.signal,
    });

    const run = await running;
    controller.abort();

    expect(run).toMatchObject({ ended: false, ending: { status: 4, signal: null } });
  });

  it('resolves with the start failure of a program that does not exist; it never rejects', async () => {
    const run = await runProgram({
      command: join(folder, 'missing'),
      args: [],
      environment: ENVIRONMENT,
    });

    expect(run.ended).toBe(false);
    expect(run.ending.startFailure).toContain('ENOENT');
  });

  it('resolves with the start failure of an argument past the system’s bound, which Node refuses at once', async () => {
    const run = await runProgram({
      command: program('exit 0'),
      args: ['x'.repeat(300_000)],
      environment: ENVIRONMENT,
    });

    expect(run.ended).toBe(false);
    expect(run.ending.startFailure).toContain('E2BIG');
  });

  it('reads the ending of a program that exits before reading a long input: no error goes unhandled', async () => {
    const run = await runProgram({
      command: program('exit 3'),
      args: [],
      environment: ENVIRONMENT,
      input: 'x'.repeat(1_048_576),
    });

    expect(run.ending.status).toBe(3);
  });

  it('reads the start failure of a program that does not exist, an input given: no error goes unhandled', async () => {
    const run = await runProgram({
      command: join(folder, 'missing'),
      args: [],
      environment: ENVIRONMENT,
      input: 'x'.repeat(1_048_576),
    });

    expect(run.ending.startFailure).toContain('ENOENT');
  });
});
