import { getEventListeners } from 'node:events';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { type AgentVersion, createAgentStatus } from '../../src/server/agent-status.ts';
import type { Cockpit } from '../../src/server/create-cockpit.ts';
import type {
  Driver,
  OneShotAnswer,
  OneShotCall,
  OneShotCommand,
  ProgramEnding,
} from '../../src/server/driver.ts';
import { makeOneShot, type OneShotResult } from '../../src/server/one-shot.ts';
import type { ProgramRun, ProgramToRun } from '../../src/server/program-run.ts';
import { CockpitError, isCockpitError } from '../../src/shared/cockpit-error.ts';
import { DRIVER_DEFAULTS } from '../support/driver-defaults.ts';

/**
 * The core's one-shot call over doubles: a driver whose members log their
 * calls, a runner the test settles, a folder double, the real status of
 * the agent. Every test reads the order of what happened on one log.
 */

const RANGE = { oldest: '2.0.0', newest: '2.0.0' } as const;
const TESTED: AgentVersion = { found: true, version: '2.0.0', standing: 'tested' };
const STATE_FOLDER = '/state';
const CALL_FOLDER = '/state/one-shot/a1b2';
const SERVER_ENVIRONMENT = { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' };
const COMMAND: OneShotCommand = {
  command: 'claude',
  args: ['-p'],
  environment: { PATH: '/usr/bin:/bin' },
  input: 'Hello',
};
const ENDING: ProgramEnding = { output: '{}', errors: '', status: 0, signal: null };
const ANSWER: OneShotAnswer = {
  text: 'Chào buổi sáng',
  cost: 0.0125,
  usage: { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 2, cacheCreationInputTokens: 1 },
  durationMs: 812,
};

/** Something the test settles itself: a pending reading, command or run. */
interface Gate<T> {
  readonly promise: Promise<T>;
  open(value: T): void;
  fail(error: unknown): void;
}

function gate<T>(): Gate<T> {
  let open: (value: T) => void = () => {};
  let fail: (error: unknown) => void = () => {};
  const promise = new Promise<T>((resolve, reject) => {
    open = resolve;
    fail = reject;
  });
  return { promise, open, fail };
}

interface Setup {
  /** Every move of the call, in order, then `settled` once its promise settled. */
  readonly log: string[];
  /** What the driver was given, by each of its members. */
  readonly calls: OneShotCall[];
  /** Each program the runner was given, with the gate that ends its run. */
  readonly runs: { readonly program: ProgramToRun; readonly finish: Gate<ProgramRun> }[];
  /** The folders removed. */
  readonly removed: string[];
  /** Calls the core, logging `settled` once the call settled. */
  call(prompt: unknown, options: unknown): Promise<OneShotResult<unknown>>;
  /** Begins the cockpit's close: the flag, then the calls' close. */
  close(): Promise<void>;
  /** Sets the closing flag alone, as a cockpit closing before the call came. */
  setClosing(): void;
}

interface SetupOptions {
  /** The driver's members the test gives. */
  readonly driver?: Partial<Driver>;
  /** Whether the runner holds each run until the test finishes it; it ends at once with ENDING by default. */
  readonly holdRuns?: boolean;
  /** Handlers of an untested version. */
  readonly untested?: (version: string) => void;
}

function setUp(options: SetupOptions = {}): Setup {
  const log: string[] = [];
  const calls: OneShotCall[] = [];
  const runs: { program: ProgramToRun; finish: Gate<ProgramRun> }[] = [];
  const removed: string[] = [];
  let closing = false;
  const agentStatus = createAgentStatus(RANGE);
  if (options.untested !== undefined) {
    const told = options.untested;
    agentStatus.onUntested((event) => told(event.agentVersion));
  }
  const driver: Driver = {
    ...(DRIVER_DEFAULTS as Driver),
    testedRange: RANGE,
    agentVersion: async () => TESTED,
    oneShotCommand: async () => COMMAND,
    readOneShot: () => ANSWER,
    ...options.driver,
  };
  const loggedDriver: Driver = {
    ...driver,
    agentVersion(environment) {
      log.push('version');
      return driver.agentVersion(environment);
    },
    oneShotCommand(call) {
      log.push('command');
      calls.push(call);
      return driver.oneShotCommand(call);
    },
    readOneShot(ending, call) {
      log.push('read');
      return driver.readOneShot(ending, call);
    },
  };
  const { oneShot, closeCalls } = makeOneShot({
    driver: loggedDriver,
    environment: () => SERVER_ENVIRONMENT,
    agentStatus,
    stateFolder: STATE_FOLDER,
    folders: {
      async prepare() {
        log.push('prepare');
        return CALL_FOLDER;
      },
      async remove(folder) {
        log.push('remove');
        removed.push(folder);
      },
    },
    closing: () => closing,
    run(program) {
      log.push('run');
      const finish = gate<ProgramRun>();
      runs.push({ program, finish });
      if (options.holdRuns !== true) finish.open({ ended: false, ending: ENDING });
      return finish.promise;
    },
  });
  return {
    log,
    calls,
    runs,
    removed,
    call: (prompt, callOptions) =>
      // biome-ignore lint/suspicious/noExplicitAny: the core takes what an app in JavaScript gives.
      oneShot(prompt as string, callOptions as any).finally(() => log.push('settled')),
    close() {
      closing = true;
      return closeCalls();
    },
    setClosing() {
      closing = true;
    },
  };
}

/** Lets every pending reaction of the call run. */
async function settledMoves(): Promise<void> {
  await nextTurn();
}

/** Tells whether a promise has settled by now, without waiting for it. */
async function hasSettled(promise: Promise<unknown>): Promise<boolean> {
  let settled = false;
  promise.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await settledMoves();
  return settled;
}

/** An `Error` the cockpit rejects with once closed: no `CockpitError`, no code. */
function expectNoCode(error: unknown): void {
  expect(error).toBeInstanceOf(Error);
  expect(isCockpitError(error)).toBe(false);
  expect(Object.hasOwn(error as object, 'code')).toBe(false);
}

const MODEL = { model: 'haiku' } as const;

describe("the core's one-shot call", () => {
  it('reads the version, makes the folder, runs the command, reads it, removes the folder, then settles with the answer', async () => {
    const setup = setUp();

    const result = await setup.call('Hello', MODEL);

    expect(setup.log).toEqual([
      'version',
      'prepare',
      'command',
      'run',
      'read',
      'remove',
      'settled',
    ]);
    expect(result).toEqual({
      result: ANSWER.text,
      cost: ANSWER.cost,
      usage: ANSWER.usage,
      duration: ANSWER.durationMs,
    });
    expect(setup.removed).toEqual([CALL_FOLDER]);
  });

  it('gives the driver the call in the state folder, its own folder, the server’s environment; runs what the driver says there', async () => {
    const setup = setUp();

    await setup.call('Hello', { model: 'haiku', system: 'Translate.' });

    expect(setup.calls).toEqual([
      {
        prompt: 'Hello',
        model: 'haiku',
        system: 'Translate.',
        directory: STATE_FOLDER,
        files: CALL_FOLDER,
        environment: SERVER_ENVIRONMENT,
      },
    ]);
    expect(setup.runs[0]?.program).toMatchObject({
      command: COMMAND.command,
      args: COMMAND.args,
      environment: COMMAND.environment,
      input: COMMAND.input,
      directory: STATE_FOLDER,
    });
  });

  it('gives the driver the schema’s input side as draft-07, and resolves with zod’s parse of the output', async () => {
    const output = z.object({
      n: z.number().default(1),
      s: z.string().transform((value) => value.length),
    });
    const setup = setUp({ driver: { readOneShot: () => ({ ...ANSWER, output: { s: 'abc' } }) } });

    const { result } = await setup.call('Hello', { model: 'haiku', output });

    const schema = setup.calls[0]?.schema as Record<string, unknown>;
    expect(schema.$schema).toBe('http://json-schema.org/draft-07/schema#');
    expect(schema.required).toEqual(['s']);
    expect(schema.properties).toMatchObject({ n: { type: 'number' }, s: { type: 'string' } });
    expect(result).toEqual({ n: 1, s: 3 });
  });

  it('refuses an answer with no structured output where a schema asked for one: invalid-output, raw the text', async () => {
    const setup = setUp();

    const error = await setup
      .call('Hello', { model: 'haiku', output: z.object({ s: z.string() }) })
      .catch((thrown) => thrown);

    expect(error).toMatchObject({
      code: 'invalid-output',
      issues: [{ path: [], message: expect.any(String) }],
      raw: ANSWER.text,
    });
  });

  it('checks the output again with the app’s schema: a refinement the agent cannot check refuses it', async () => {
    const output = { s: 'abc' };
    const setup = setUp({ driver: { readOneShot: () => ({ ...ANSWER, output }) } });

    const error = await setup
      .call('Hello', {
        model: 'haiku',
        output: z.object({ s: z.string().refine((value) => value.length > 3, 'Too short.') }),
      })
      .catch((thrown) => thrown);

    expect(error).toMatchObject({
      code: 'invalid-output',
      issues: [{ path: ['s'], message: 'Too short.' }],
      raw: JSON.stringify(output),
    });
  });

  it('passes the driver’s typed error through, unchanged, once the folder is removed', async () => {
    const thrown = new CockpitError('api-error', 'Rate limited.', { status: 429, detail: 'x' });
    const setup = setUp({
      driver: {
        readOneShot: () => {
          throw thrown;
        },
      },
    });

    const error = await setup.call('Hello', MODEL).catch((caught) => caught);

    expect(error).toBe(thrown);
    expect(setup.log.slice(-2)).toEqual(['remove', 'settled']);
  });

  it('removes the folder when the driver refuses the command, no program run', async () => {
    const thrown = new CockpitError('invalid-options', 'Too long.', {
      issues: [{ path: ['output'], message: 'Too long.' }],
    });
    const setup = setUp({
      driver: {
        oneShotCommand: async () => {
          throw thrown;
        },
      },
    });

    const error = await setup.call('Hello', MODEL).catch((caught) => caught);

    expect(error).toBe(thrown);
    expect(setup.log).toEqual(['version', 'prepare', 'command', 'remove', 'settled']);
  });

  it('starts nothing for a signal already aborted: aborted, its reason the cause', async () => {
    const setup = setUp();
    const reason = new Error('The page went away.');

    const error = await setup
      .call('Hello', { ...MODEL, signal: AbortSignal.abort(reason) })
      .catch((caught) => caught);

    expect(error).toMatchObject({ code: 'aborted' });
    expect(error.cause).toBe(reason);
    expect(setup.log).toEqual(['settled']);
  });

  it('makes no folder when the signal aborts while the version is read', async () => {
    const reading = gate<AgentVersion>();
    const setup = setUp({ driver: { agentVersion: () => reading.promise } });
    const controller = new AbortController();

    const call = setup.call('Hello', { ...MODEL, signal: controller.signal });
    controller.abort();
    reading.open(TESTED);

    await expect(call).rejects.toMatchObject({ code: 'aborted' });
    expect(setup.log).toEqual(['version', 'settled']);
  });

  it('starts no program when the signal aborts while the command is made; the folder removed', async () => {
    const making = gate<OneShotCommand>();
    const setup = setUp({ driver: { oneShotCommand: () => making.promise } });
    const controller = new AbortController();

    const call = setup.call('Hello', { ...MODEL, signal: controller.signal });
    await settledMoves();
    controller.abort();
    making.open(COMMAND);

    await expect(call).rejects.toMatchObject({ code: 'aborted' });
    expect(setup.log).toEqual(['version', 'prepare', 'command', 'remove', 'settled']);
  });

  it('ends the run on an abort, and rejects only once the program ended', async () => {
    const setup = setUp({ holdRuns: true });
    const controller = new AbortController();
    const reason = new Error('Enough.');
    const call = setup.call('Hello', { ...MODEL, signal: controller.signal });
    await settledMoves();
    const [run] = setup.runs;

    controller.abort(reason);
    await settledMoves();

    expect(run?.program.signal?.aborted).toBe(true);
    expect(await hasSettled(call)).toBe(false);
    run?.finish.open({ ended: true, ending: { ...ENDING, status: null, signal: 'SIGKILL' } });
    const error = await call.catch((caught) => caught);
    expect(error).toMatchObject({ code: 'aborted' });
    expect(error.cause).toBe(reason);
    expect(setup.log.slice(-3)).toEqual(['run', 'remove', 'settled']);
  });

  it('keeps the answer of a program that ended by itself, the signal aborting after', async () => {
    const setup = setUp({ holdRuns: true });
    const controller = new AbortController();
    const call = setup.call('Hello', { ...MODEL, signal: controller.signal });
    await settledMoves();

    setup.runs[0]?.finish.open({ ended: false, ending: ENDING });
    controller.abort();

    await expect(call).resolves.toMatchObject({ result: ANSWER.text });
  });

  it('tells a timeout by its cause: the signal’s TimeoutError', async () => {
    const setup = setUp({ holdRuns: true });
    const signal = AbortSignal.timeout(1);
    const call = setup.call('Hello', { ...MODEL, signal });
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    await settledMoves();

    setup.runs[0]?.finish.open({ ended: true, ending: ENDING });

    const error = await call.catch((caught) => caught);
    expect(error).toMatchObject({ code: 'aborted' });
    expect(error.cause.name).toBe('TimeoutError');
  });

  it('leaves no listener on the app’s signal once the call settled: resolved, refused or aborted', async () => {
    const throwing = setUp({
      driver: {
        readOneShot: () => {
          throw new CockpitError('not-logged-in', 'No login.');
        },
      },
    });
    const resolved = new AbortController();
    const refused = new AbortController();
    const aborted = new AbortController();
    const holding = setUp({ holdRuns: true });

    await setUp().call('Hello', { ...MODEL, signal: resolved.signal });
    await throwing.call('Hello', { ...MODEL, signal: refused.signal }).catch(() => undefined);
    const call = holding.call('Hello', { ...MODEL, signal: aborted.signal });
    await settledMoves();
    aborted.abort();
    holding.runs[0]?.finish.open({ ended: true, ending: ENDING });
    await call.catch(() => undefined);

    for (const { signal } of [resolved, refused, aborted]) {
      expect(getEventListeners(signal, 'abort')).toEqual([]);
    }
  });

  it('admits the agent as a launch does: missing, or older than tested, refused', async () => {
    const missing = setUp({
      driver: { agentVersion: async () => ({ found: false, command: 'claude' }) },
    });
    const older = setUp({
      driver: {
        agentVersion: async () => ({ found: true, version: '1.0.0', standing: 'older' }),
      },
    });

    await expect(missing.call('Hello', MODEL)).rejects.toMatchObject({
      code: 'agent-not-found',
      command: 'claude',
    });
    await expect(older.call('Hello', MODEL)).rejects.toMatchObject({
      code: 'agent-too-old',
      found: '1.0.0',
      oldestTested: RANGE.oldest,
    });
    expect(missing.log).toEqual(['version', 'settled']);
    expect(older.log).toEqual(['version', 'settled']);
  });

  it('runs an untested newer version, telling it once', async () => {
    const told: string[] = [];
    const setup = setUp({
      driver: {
        agentVersion: async () => ({ found: true, version: '9.0.0', standing: 'newer' }),
      },
      untested: (version) => told.push(version),
    });

    await setup.call('Hello', MODEL);
    await setup.call('Hello', MODEL);

    expect(told).toEqual(['9.0.0']);
  });

  it('checks the arguments first: invalid-options on a closing cockpit with an aborted signal, nothing done', async () => {
    const setup = setUp();
    setup.setClosing();

    const error = await setup
      .call('Hello', { model: '', signal: AbortSignal.abort() })
      .catch((caught) => caught);

    expect(error).toMatchObject({
      code: 'invalid-options',
      issues: [{ path: ['model'], message: expect.any(String) }],
    });
    expect(setup.log).toEqual(['settled']);
  });

  it('types the result: the text without a schema, the schema’s output with one', () => {
    const cockpit = {} as Cockpit;
    const output = z.object({
      n: z.number().default(1),
      s: z.string().transform((value) => value.length),
    });

    // Never called: the types alone are under test.
    const text = () => cockpit.oneShot('Hello', MODEL);
    const parsed = () => cockpit.oneShot('Hello', { model: 'haiku', output });

    expectTypeOf(text).returns.resolves.toEqualTypeOf<OneShotResult<string>>();
    expectTypeOf(parsed).returns.resolves.toEqualTypeOf<OneShotResult<{ n: number; s: number }>>();
  });
});

describe("the core's one-shot calls as the cockpit closes", () => {
  it('makes no folder for a call whose version is read as the close begins: no code', async () => {
    const reading = gate<AgentVersion>();
    const setup = setUp({ driver: { agentVersion: () => reading.promise } });

    const call = setup.call('Hello', MODEL);
    const closed = setup.close();
    reading.open(TESTED);

    expectNoCode(await call.catch((caught) => caught));
    await closed;
    expect(setup.log).toEqual(['version', 'settled']);
  });

  it('holds the close while a call writes its command, until its folder is removed', async () => {
    const making = gate<OneShotCommand>();
    const setup = setUp({ driver: { oneShotCommand: () => making.promise } });
    const call = setup.call('Hello', MODEL).catch((caught) => caught);
    await settledMoves();

    const closed = setup.close().then(() => setup.log.push('closed'));
    await settledMoves();
    expect(setup.log).not.toContain('closed');
    making.open(COMMAND);
    await closed;

    expectNoCode(await call);
    expect(setup.log).toEqual(['version', 'prepare', 'command', 'remove', 'settled', 'closed']);
  });

  it('ends a running call on the close, and resolves the close once its program ended and its folder is removed', async () => {
    const setup = setUp({ holdRuns: true });
    const call = setup.call('Hello', MODEL).catch((caught) => caught);
    await settledMoves();
    const [run] = setup.runs;

    const closed = setup.close().then(() => setup.log.push('closed'));
    await settledMoves();

    expect(run?.program.signal?.aborted).toBe(true);
    expect(setup.log).not.toContain('closed');
    run?.finish.open({ ended: true, ending: ENDING });
    await closed;
    expectNoCode(await call);
    expect(setup.log.slice(-4)).toEqual(['run', 'remove', 'settled', 'closed']);
  });

  it('rejects with no code when the app’s signal and the close both end the run', async () => {
    const setup = setUp({ holdRuns: true });
    const controller = new AbortController();
    const call = setup.call('Hello', { ...MODEL, signal: controller.signal });
    await settledMoves();

    controller.abort();
    const closed = setup.close();
    setup.runs[0]?.finish.open({ ended: true, ending: ENDING });

    expectNoCode(await call.catch((caught) => caught));
    await closed;
  });

  it('refuses a call once the cockpit closed, with no code, doing nothing', async () => {
    const setup = setUp();
    await setup.close();

    expectNoCode(await setup.call('Hello', MODEL).catch((caught) => caught));
    expect(setup.log).toEqual(['settled']);
  });
});
