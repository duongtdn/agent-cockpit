/**
 * The one-shot call: one bare, headless call of the agent from the app's
 * server, with no session, no terminal and no tool, answering with text or
 * with a value the app's schema checked. The driver says how to run its
 * agent and reads how it ended; the core checks the arguments, admits the
 * agent, gives the call a folder of its own, runs the agent, ends it on an
 * abort or a close, and checks the answer.
 *
 * @packageDocumentation
 */

import { z } from 'zod';
import { CockpitError, type Issue, issuesOf } from '../shared/cockpit-error.js';
import type { AgentStatus } from './agent-status.js';
import { isZodSchema } from './cockpit-options.js';
import type { Driver, OneShotAnswer, OneShotCall } from './driver.js';
import type { ProgramRun, ProgramToRun } from './program-run.js';

/** The tokens of a one-shot call, summed over the requests the agent made for it. */
export interface OneShotUsage {
  /** The input tokens not read from the cache. */
  readonly inputTokens: number;
  /** The output tokens. */
  readonly outputTokens: number;
  /** The input tokens read from the cache. */
  readonly cacheReadInputTokens: number;
  /** The input tokens written to the cache. */
  readonly cacheCreationInputTokens: number;
}

/** What `cockpit.oneShot` resolves with. */
export interface OneShotResult<T> {
  /** The model's text, or, with `output`, the schema's parse of the object the model gave. */
  readonly result: T;
  /**
   * What the call cost, in US dollars: the agent's estimate at list
   * prices, summed over the call's requests.
   */
  readonly cost: number;
  /** The tokens of the call's requests, summed. */
  readonly usage: OneShotUsage;
  /** How long the call took, in milliseconds, as the agent counts it: its process's start left out. */
  readonly duration: number;
}

/** The options of `cockpit.oneShot`. */
export interface OneShotOptions<S extends z.ZodType | undefined = undefined> {
  /** The model, in the driver's names (`haiku`, a full id), passed as given. Required. */
  readonly model: string;
  /** The system prompt, which replaces the agent's own; `''` gives an empty one. */
  readonly system?: string;
  /**
   * A zod schema of an object: the model answers with an object it
   * describes, which the cockpit checks again, and `result` is its parse.
   */
  readonly output?: S;
  /** Ends the call: rejected `aborted`, its agent ended. */
  readonly signal?: AbortSignal;
}

/** The arguments of a call, checked. */
export interface CheckedOneShot {
  readonly prompt: string;
  readonly model: string;
  readonly system?: string;
  readonly output?: z.ZodType;
  /** The output's input side as JSON Schema draft-07, the agent's dialect. */
  readonly schema?: Record<string, unknown>;
  readonly signal?: AbortSignal;
}

/** The options this version takes; any other is refused. */
const OPTION_NAMES: readonly string[] = ['model', 'system', 'output', 'signal'];

/**
 * Checks a call's arguments, and writes its output schema as the agent
 * reads one.
 *
 * @param prompt - The prompt, unchecked: an app in JavaScript gives anything.
 * @param options - The options, unchecked.
 * @returns The arguments, checked, with the output's JSON Schema.
 * @throws `CockpitError` `invalid-options` with every issue found: a
 * prompt that is no text or only whitespace, a model that is no text or
 * empty, a system prompt that is no text, an output that is no zod
 * schema, that JSON Schema cannot describe or whose top is not an object,
 * a signal that is no `AbortSignal`, an option this version does not take.
 */
export function checkOneShot(prompt: unknown, options: unknown): CheckedOneShot {
  const issues: Issue[] = [];
  if (typeof prompt !== 'string') {
    issues.push({ path: ['prompt'], message: 'Expected the prompt, a string.' });
  } else if (prompt.trim() === '') {
    issues.push({ path: ['prompt'], message: 'The prompt is empty or only whitespace.' });
  }
  if (typeof options !== 'object' || options === null) {
    issues.push({ path: [], message: 'Expected the options, an object with a model.' });
    throw invalidOptions(issues);
  }
  const given = options as Record<string, unknown>;
  const { model, system, output, signal } = given;
  if (typeof model !== 'string' || model === '') {
    issues.push({ path: ['model'], message: 'Expected the model, a string that is not empty.' });
  }
  if (system !== undefined && typeof system !== 'string') {
    issues.push({ path: ['system'], message: 'Expected the system prompt, a string.' });
  }
  const schema = output === undefined ? undefined : schemaOf(output, issues);
  if (signal !== undefined && !(signal instanceof AbortSignal)) {
    issues.push({ path: ['signal'], message: 'Expected an AbortSignal.' });
  }
  for (const name of Object.keys(given)) {
    if (!OPTION_NAMES.includes(name)) {
      issues.push({ path: [name], message: 'Not an option of this version of the cockpit.' });
    }
  }
  if (issues.length > 0) throw invalidOptions(issues);
  return {
    prompt: prompt as string,
    model: model as string,
    ...(system === undefined ? {} : { system: system as string }),
    ...(schema === undefined ? {} : { output: output as z.ZodType, schema }),
    ...(signal === undefined ? {} : { signal: signal as AbortSignal }),
  };
}

/**
 * The output's JSON Schema, as the agent's validator takes one: draft-07,
 * of the input side (what the model writes and zod parses). Its top must
 * be an object: the agent's tool takes an object, and a schema of
 * anything else is never met, each attempt paid for.
 */
function schemaOf(output: unknown, issues: Issue[]): Record<string, unknown> | undefined {
  if (!isZodSchema(output)) {
    issues.push({ path: ['output'], message: 'Expected a zod schema.' });
    return undefined;
  }
  let schema: Record<string, unknown>;
  try {
    schema = z.toJSONSchema(output, { target: 'draft-7', io: 'input', unrepresentable: 'throw' });
  } catch (error) {
    issues.push({ path: ['output'], message: (error as Error).message });
    return undefined;
  }
  if (schema.type !== 'object') {
    issues.push({
      path: ['output'],
      message: 'Expected a schema of an object: the model answers with an object.',
    });
    return undefined;
  }
  return schema;
}

function invalidOptions(issues: readonly Issue[]): CockpitError<'invalid-options'> {
  return new CockpitError('invalid-options', 'The one-shot call’s arguments do not fit.', {
    issues,
  });
}

/** The calls' own folders in the state folder. */
export interface OneShotFolders {
  /** Makes a new folder for a call, which only the app's user can read. */
  prepare(): Promise<string>;
  /** Removes a call's folder, with what it holds. */
  remove(folder: string): Promise<void>;
}

/** What the cockpit's calls are made of. */
export interface OneShotDependencies {
  /** The driver: its agent's version, its command and its reading of an ending. */
  readonly driver: Pick<Driver, 'agentVersion' | 'oneShotCommand' | 'readOneShot'>;
  /** The environment a call starts from: the server's, without the variables the app hides. */
  readonly environment: () => Readonly<Record<string, string>>;
  /** The cockpit's status of the agent, which admits it as for a launch. */
  readonly agentStatus: Pick<AgentStatus, 'admit'>;
  /** The state folder, where every call runs. */
  readonly stateFolder: string;
  /** The calls' own folders. */
  readonly folders: OneShotFolders;
  /** Whether the cockpit's close began. */
  readonly closing: () => boolean;
  /** Runs a program: the core's runner. */
  readonly run: (program: ProgramToRun) => Promise<ProgramRun>;
}

/** The one-shot calls of a cockpit. */
export interface OneShots {
  /**
   * Calls the agent once; `cockpit.oneShot`, typed there.
   *
   * @throws See `Cockpit.oneShot`.
   */
  oneShot(
    prompt: string,
    options: OneShotOptions<z.ZodType | undefined>,
  ): Promise<OneShotResult<unknown>>;
  /**
   * Ends every call under way, which rejects with no code, once the
   * closing flag is set.
   *
   * @returns Once each has settled: its agent ended, its folder removed.
   */
  closeCalls(): Promise<void>;
}

/** A call under way: what ends it, and its end. */
interface CallUnderWay {
  readonly controller: AbortController;
  readonly settled: Promise<unknown>;
}

/**
 * Makes the cockpit's one-shot calls.
 *
 * @param dependencies - See {@link OneShotDependencies}.
 * @returns The calls, and their close.
 */
export function makeOneShot(dependencies: OneShotDependencies): OneShots {
  const { driver, agentStatus, folders, closing } = dependencies;
  const underWay = new Set<CallUnderWay>();

  /** Rejects a call that must not go on: the close wins over the app's abort. */
  function refuseIfStopped(signal: AbortSignal | undefined): void {
    if (closing()) throw closedError();
    if (signal?.aborted === true) throw abortedError(signal);
  }

  async function oneShot(
    prompt: string,
    options: OneShotOptions<z.ZodType | undefined>,
  ): Promise<OneShotResult<unknown>> {
    const checked = checkOneShot(prompt, options);
    const { signal } = checked;
    refuseIfStopped(signal);
    const environment = dependencies.environment();
    agentStatus.admit(await driver.agentVersion(environment));
    refuseIfStopped(signal);
    const controller = new AbortController();
    const end = () => controller.abort();
    signal?.addEventListener('abort', end, { once: true });
    const running = runCall(checked, environment, controller.signal);
    // Joined before its folder is made: the close waits for every write in the state folder.
    const call: CallUnderWay = { controller, settled: running.catch(() => undefined) };
    underWay.add(call);
    try {
      return await running;
    } finally {
      underWay.delete(call);
      signal?.removeEventListener('abort', end);
    }
  }

  async function runCall(
    checked: CheckedOneShot,
    environment: Readonly<Record<string, string>>,
    ending: AbortSignal,
  ): Promise<OneShotResult<unknown>> {
    const files = await folders.prepare();
    try {
      const call: OneShotCall = {
        prompt: checked.prompt,
        model: checked.model,
        ...(checked.system === undefined ? {} : { system: checked.system }),
        ...(checked.schema === undefined ? {} : { schema: checked.schema }),
        directory: dependencies.stateFolder,
        files,
        environment,
      };
      const command = await driver.oneShotCommand(call);
      refuseIfStopped(checked.signal);
      const { ending: how, ended } = await dependencies.run({
        command: command.command,
        args: command.args,
        environment: command.environment,
        directory: call.directory,
        input: command.input,
        signal: ending,
      });
      // An answer the agent gave before the abort is kept: only a run ended by it is refused.
      if (ended) refuseIfStopped(checked.signal);
      return resultOf(driver.readOneShot(how, call), checked.output);
    } finally {
      await folders.remove(files);
    }
  }

  return {
    oneShot,
    async closeCalls() {
      const calls = [...underWay];
      for (const call of calls) call.controller.abort();
      await Promise.all(calls.map((call) => call.settled));
    },
  };
}

/**
 * The call's result from the driver's answer: its text, or with a schema,
 * the schema's parse of the object the agent gave, checked again (the
 * agent's own check knows no refinement and no transform).
 *
 * @throws `CockpitError` `invalid-output` when the agent gave no object, or one the schema refuses.
 */
function resultOf(answer: OneShotAnswer, output: z.ZodType | undefined): OneShotResult<unknown> {
  const facts = { cost: answer.cost, usage: answer.usage, duration: answer.durationMs };
  if (output === undefined) return { result: answer.text, ...facts };
  if (answer.output === undefined) {
    throw new CockpitError('invalid-output', 'The model answered with no structured output.', {
      issues: [{ path: [], message: 'The model gave no structured output.' }],
      raw: answer.text,
    });
  }
  const parsed = output.safeParse(answer.output);
  if (!parsed.success) {
    throw new CockpitError('invalid-output', 'The model’s output does not fit the schema.', {
      issues: issuesOf(parsed.error.issues),
      raw: JSON.stringify(answer.output),
    });
  }
  return { result: parsed.data, ...facts };
}

function closedError(): Error {
  return new Error('The cockpit is closed: it runs no one-shot call.');
}

function abortedError(signal: AbortSignal): CockpitError<'aborted'> {
  return new CockpitError('aborted', 'The one-shot call was aborted by its signal.', {
    cause: signal.reason,
  });
}
