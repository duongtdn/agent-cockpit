import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import { knownProcess, stillRuns } from '../../src/server/session-host/known-process.ts';
import { eventually } from '../support/eventually.ts';

/** Which process an id names, on the system's own process table. */

const children: ChildProcess[] = [];

afterEach(() => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
});

function run(command: string, args: readonly string[]): ChildProcess {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'inherit'] });
  children.push(child);
  return child;
}

function known(pid: number | undefined) {
  const found = knownProcess(pid ?? 0);
  if (found === undefined) throw new Error(`No process ${pid} runs.`);
  return found;
}

describe('a process known by its id', () => {
  it('still runs until it ends', async () => {
    const child = run('sleep', ['60']);
    const process = known(child.pid);
    expect(stillRuns(process)).toBe(true);

    child.kill('SIGKILL');
    await once(child, 'exit');

    expect(stillRuns(process)).toBe(false);
    expect(knownProcess(process.pid)).toBeUndefined();
  });

  it('runs no more once it ended, though its parent never reaps it', async () => {
    // The shell gives its place to a program that waits for no child.
    const parent = run('sh', ['-c', 'true & echo $!; exec sleep 60']);
    const [printed] = await once(parent.stdout as NodeJS.ReadableStream, 'data');
    const pid = Number(String(printed));

    await eventually(() => expect(knownProcess(pid)).toBeUndefined());

    expect(() => process.kill(pid, 0)).not.toThrow();
    expect(stillRuns({ pid })).toBe(false);
  });

  it('is not another process that has its id since', () => {
    const own = known(process.pid);

    expect(stillRuns(own)).toBe(true);
    expect(stillRuns({ ...own, startTime: `${own.startTime}0` })).toBe(false);
  });
});
