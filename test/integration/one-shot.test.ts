import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { claudeCode } from '../../src/claude-code/index.ts';
import { TESTED_RANGE } from '../../src/claude-code/tested-range.ts';
import { type Cockpit, createCockpit } from '../../src/server/index.ts';
import { isCockpitError } from '../../src/shared/cockpit-error.ts';
import { eventually } from '../support/eventually.ts';
import { recordedEnding, recordedResult } from '../support/one-shot-endings.ts';

/**
 * A one-shot call through a real cockpit, its real state folder, and as its
 * agent a `claude` of the test's own on the server's `PATH`: it logs what it
 * was given, then prints the pinned agent's recorded ending, or holds until
 * the test lets it go. What only real processes and files show: the pieces
 * joined, a real process ended, the call's folder gone.
 */

let root: string;
let logs: string;
let bin: string;
let stateDirectory: string;
const cockpits: Cockpit[] = [];

/** The variable the app hides from its agents, which a call never gets. */
const HIDDEN = 'ONE_SHOT_TEST_SECRET';

/** The test's `claude`: `--version` (held while `hold-version` exists), or a call it logs and answers. */
function writeAgent(): void {
  const agent = join(bin, 'claude');
  writeFileSync(
    agent,
    [
      '#!/bin/sh',
      `logs='${logs}'`,
      'if [ "$1" = "--version" ]; then',
      '  echo version >> "$logs/runs"',
      '  while [ -e "$logs/hold-version" ]; do sleep 0.02; done',
      `  echo '${TESTED_RANGE.newest} (Claude Code)'`,
      '  exit 0',
      'fi',
      'echo call >> "$logs/runs"',
      'echo $$ > "$logs/pid"',
      'pwd > "$logs/cwd"',
      'printf %s "$TMPDIR" > "$logs/tmpdir"',
      'env > "$logs/env"',
      'printf "%s\\n" "$@" > "$logs/args"',
      'cat > "$logs/stdin"',
      'previous=""',
      'for argument in "$@"; do',
      '  [ "$previous" = "--system-prompt-file" ] && cp "$argument" "$logs/system"',
      '  previous="$argument"',
      'done',
      '[ -e "$logs/leave-in-tmpdir" ] && mkdir -p "$TMPDIR/fswatch-probe-x" && touch "$TMPDIR/fswatch-probe-x/probe"',
      'while [ -e "$logs/hold" ]; do sleep 0.02; done',
      'cat "$logs/ending"',
    ].join('\n'),
  );
  chmodSync(agent, 0o755);
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'cockpit-one-shot-')));
  logs = join(root, 'logs');
  bin = join(root, 'bin');
  stateDirectory = join(root, 'state');
  for (const folder of [logs, bin, join(root, 'work'), join(root, 'config')]) mkdirSync(folder);
  writeAgent();
  writeFileSync(join(logs, 'ending'), recordedEnding('text').output);
  vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'config'));
  vi.stubEnv(HIDDEN, 'hidden from the agent');
});

afterEach(async () => {
  rmSync(join(logs, 'hold'), { force: true });
  rmSync(join(logs, 'hold-version'), { force: true });
  for (const cockpit of cockpits.splice(0)) await cockpit.close();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

async function newCockpit(): Promise<Cockpit> {
  const cockpit = await createCockpit({
    name: `one-shot-${process.pid}-${Math.random().toString(36).slice(2)}`,
    directory: join(root, 'work'),
    driver: claudeCode(),
    jobs: [],
    stateDirectory,
    hiddenEnv: [HIDDEN],
  });
  cockpits.push(cockpit);
  return cockpit;
}

function logged(name: string): string {
  return readFileSync(join(logs, name), 'utf8');
}

function callFolders(): string[] {
  return readdirSync(join(stateDirectory, 'one-shot'));
}

/** The agent's process, once the held call started it. */
function heldAgent(): Promise<number> {
  return eventually(() => {
    const pid = Number(logged('pid'));
    if (!(pid > 0)) throw new Error('No agent yet.');
    return pid;
  });
}

function isGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
}

describe('a one-shot call through the cockpit, its agent a program of the test’s', () => {
  it('runs the agent in the state folder, its TMPDIR the call’s folder, the prompt on its input; resolves with its answer; leaves no folder', async () => {
    const cockpit = await newCockpit();
    const answer = recordedResult('text');

    const result = await cockpit.oneShot('Translate "good morning".', { model: 'haiku' });

    expect(result).toMatchObject({ result: answer.result, cost: answer.total_cost_usd });
    expect(logged('cwd').trim()).toBe(stateDirectory);
    expect(logged('tmpdir').startsWith(`${join(stateDirectory, 'one-shot')}/`)).toBe(true);
    expect(logged('stdin')).toBe('Translate "good morning".');
    expect(logged('env')).not.toContain(HIDDEN);
    expect(callFolders()).toEqual([]);
  });

  it('ends the agent’s process on the signal’s abort, rejects aborted, and removes the call’s folder', async () => {
    const cockpit = await newCockpit();
    writeFileSync(join(logs, 'hold'), '');
    const controller = new AbortController();
    const call = cockpit
      .oneShot('Hello', { model: 'haiku', signal: controller.signal })
      .catch((error) => error);
    const pid = await heldAgent();

    controller.abort();

    expect(await call).toMatchObject({ code: 'aborted' });
    expect(isGone(pid)).toBe(true);
    expect(callFolders()).toEqual([]);
  });

  it('ends a running call on close, before the lock is released: no code, no process, no folder', async () => {
    const cockpit = await newCockpit();
    writeFileSync(join(logs, 'hold'), '');
    const call = cockpit.oneShot('Hello', { model: 'haiku' }).catch((error) => error);
    const pid = await heldAgent();

    const atClose = await cockpit.close().then(() => ({ gone: isGone(pid), left: callFolders() }));

    const error = await call;
    expect(error).toBeInstanceOf(Error);
    expect(isCockpitError(error)).toBe(false);
    expect(atClose).toEqual({ gone: true, left: [] });
    await expect(newCockpit()).resolves.toBeDefined();
  });

  it('removes what the agent left in its TMPDIR with the call’s folder', async () => {
    const cockpit = await newCockpit();
    writeFileSync(join(logs, 'leave-in-tmpdir'), '');

    await cockpit.oneShot('Hello', { model: 'haiku' });

    expect(existsSync(join(logged('tmpdir'), 'fswatch-probe-x', 'probe'))).toBe(false);
    expect(callFolders()).toEqual([]);
  });

  it('gives a system prompt past the command line’s bound through a file', async () => {
    const cockpit = await newCockpit();
    const system = `Translate. ${'y'.repeat(200_000)}`;

    await cockpit.oneShot('Hello', { model: 'haiku', system });

    expect(logged('args').split('\n')).toContain('--system-prompt-file');
    expect(logged('system')).toBe(system);
  });

  it('starts no agent once close began while the call read the version: no code', async () => {
    const cockpit = await newCockpit();
    writeFileSync(join(logs, 'hold-version'), '');
    // A new file: the driver reads its version anew, which holds.
    writeAgent();
    rmSync(join(logs, 'runs'), { force: true });
    const call = cockpit.oneShot('Hello', { model: 'haiku' }).catch((error) => error);
    await eventually(() => expect(logged('runs')).toBe('version\n'));

    const closed = cockpit.close();
    rmSync(join(logs, 'hold-version'));

    const error = await call;
    await closed;
    expect(error).toBeInstanceOf(Error);
    expect(isCockpitError(error)).toBe(false);
    expect(logged('runs')).toBe('version\n');
  });
});
