/**
 * Claude Code's one-shot call: `claude -p`, bare, its prompt on standard
 * input, its answer the JSON result it prints. What a call must not get
 * from the person's setup is turned off by the command line itself: no
 * tool, no MCP server, no settings file, no slash command, no session
 * written. The reading never takes success from the result's `subtype`,
 * which says `success` on an API error: only `is_error`, the exit status
 * and the answer's facts do.
 *
 * @packageDocumentation
 */

import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  OneShotAnswer,
  OneShotCall,
  OneShotCommand,
  ProgramEnding,
} from '../server/driver.js';
import type { OneShotUsage } from '../server/one-shot.js';
import { CockpitError } from '../shared/cockpit-error.js';
import { WORDING } from './agent-wording.js';
import { AGENT_COMMAND, agentEnvironment, MAX_ARGUMENT_BYTES } from './launching.js';

/** The file of a call's folder that holds its system prompt. */
const SYSTEM_PROMPT_FILE = 'system-prompt.txt';

/** The kind of result the agent prints when its model never gave an object that fits the schema. */
const SCHEMA_NEVER_MET = 'error_max_structured_output_retries';

/**
 * Prepares a one-shot call of Claude Code: its system prompt written to the
 * call's folder (a command line could not carry a long one), its schema
 * given as JSON on the command line, its prompt on standard input (an
 * argument would be read as an option when it begins with `-`, and is
 * bounded).
 *
 * @param call - The call.
 * @returns The command, its arguments, environment and input.
 * @throws `CockpitError` `invalid-options` (on `['output']`) for a schema
 * whose JSON is past the bound of one argument.
 */
export async function oneShotCommand(call: OneShotCall): Promise<OneShotCommand> {
  const args = [
    '-p',
    '--output-format',
    'json',
    '--tools',
    '',
    '--strict-mcp-config',
    '--no-session-persistence',
    '--setting-sources',
    '',
    '--disable-slash-commands',
    '--model',
    call.model,
  ];
  if (call.system !== undefined) {
    const file = join(call.files, SYSTEM_PROMPT_FILE);
    await writeFile(file, call.system, { mode: 0o600 });
    args.push('--system-prompt-file', file);
  }
  if (call.schema !== undefined) args.push('--json-schema', schemaArgument(call.schema));
  return {
    command: AGENT_COMMAND,
    args,
    // The agent's own temporary files stay in the call's folder, removed with it.
    environment: { ...agentEnvironment(call.environment), TMPDIR: call.files },
    input: call.prompt,
  };
}

function schemaArgument(schema: Readonly<Record<string, unknown>>): string {
  const json = JSON.stringify(schema);
  const bytes = Buffer.byteLength(json);
  if (bytes > MAX_ARGUMENT_BYTES) {
    throw new CockpitError('invalid-options', 'The output schema is too long for the agent.', {
      issues: [
        {
          path: ['output'],
          message: `The schema's JSON is ${bytes} bytes; the agent takes ${MAX_ARGUMENT_BYTES} at most.`,
        },
      ],
    });
  }
  return json;
}

/** The fields of the agent's printed result the reading needs. */
interface PrintedResult {
  readonly type: 'result';
  readonly subtype?: unknown;
  readonly is_error?: unknown;
  readonly result?: unknown;
  readonly structured_output?: unknown;
  readonly total_cost_usd?: unknown;
  readonly duration_ms?: unknown;
  readonly usage?: unknown;
  readonly api_error_status?: unknown;
  readonly terminal_reason?: unknown;
  readonly errors?: unknown;
}

/**
 * Reads how Claude Code's one-shot call ended: its answer, or the error
 * its printed result names.
 *
 * @param ending - How its process ended.
 * @param call - The call.
 * @returns The answer.
 * @throws `CockpitError` `not-logged-in` (a 401, or no login),
 * `model-unavailable` (a 404, the call's model), `invalid-output` (no object
 * the schema took, after the agent's own attempts), `api-error` (any other
 * status, or none on a request that failed), `agent-not-found` (no start,
 * no result, or a result of a kind this driver does not know).
 */
export function readOneShot(ending: ProgramEnding, call: OneShotCall): OneShotAnswer {
  if (ending.startFailure !== undefined) {
    throw agentNotFound(`The agent could not be started: ${ending.startFailure}.`);
  }
  const printed = printedResult(ending.output);
  if (printed === undefined) {
    throw agentNotFound(`The agent ended (${howItEnded(ending)}) with no result.`, {
      cause: new Error(ending.errors),
    });
  }
  const answer = answerOf(printed, ending);
  if (answer !== undefined) return answer;
  throw failureOf(printed, call);
}

/** The result line: the last line of the output that is a JSON result; lines before it are skipped. */
function printedResult(output: string): PrintedResult | undefined {
  for (const line of output.split('\n').reverse()) {
    const parsed = parsedLine(line.trim());
    if (isObject(parsed) && parsed.type === 'result') return parsed as unknown as PrintedResult;
  }
  return undefined;
}

function parsedLine(line: string): unknown {
  if (!line.startsWith('{')) return undefined;
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

function answerOf(printed: PrintedResult, ending: ProgramEnding): OneShotAnswer | undefined {
  if (printed.is_error !== false || ending.status !== 0) return undefined;
  const { result, total_cost_usd: cost, duration_ms: durationMs } = printed;
  const usage = usageOf(printed.usage);
  if (typeof result !== 'string' || typeof cost !== 'number' || typeof durationMs !== 'number') {
    return undefined;
  }
  if (usage === undefined) return undefined;
  return {
    text: result,
    ...(printed.structured_output === undefined ? {} : { output: printed.structured_output }),
    cost,
    usage,
    durationMs,
  };
}

/** The call's tokens from the agent's `usage`; `undefined` when a count is missing. */
function usageOf(usage: unknown): OneShotUsage | undefined {
  if (!isObject(usage)) return undefined;
  const counts = {
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheReadInputTokens: usage.cache_read_input_tokens,
    cacheCreationInputTokens: usage.cache_creation_input_tokens,
  };
  return Object.values(counts).every((count) => typeof count === 'number')
    ? (counts as OneShotUsage)
    : undefined;
}

/** The error a failed call's result names. */
function failureOf(printed: PrintedResult, call: OneShotCall): CockpitError {
  // A result that says no error, yet is no answer (a non-zero exit, a fact missing), is none of these.
  if (printed.is_error !== true) return unknownEnding(printed);
  const detail = typeof printed.result === 'string' ? printed.result : '';
  if (printed.subtype === SCHEMA_NEVER_MET) {
    const errors = Array.isArray(printed.errors) ? printed.errors.map(String) : [];
    return new CockpitError(
      'invalid-output',
      'The model never gave an object that fits the schema.',
      {
        issues: [{ path: [], message: errors.join('\n') }],
        raw: '',
      },
    );
  }
  const status = printed.api_error_status;
  if (typeof status === 'number') {
    if (status === 404) {
      return new CockpitError('model-unavailable', `The model ${call.model} cannot be used.`, {
        model: call.model,
      });
    }
    if (status === 401) return notLoggedIn();
    return new CockpitError('api-error', `The model's API answered ${status}.`, { status, detail });
  }
  if (detail.startsWith(WORDING.notLoggedIn.words.text)) return notLoggedIn();
  if (printed.terminal_reason === 'api_error') {
    return new CockpitError('api-error', 'The request to the model’s API failed.', { detail });
  }
  return unknownEnding(printed);
}

function unknownEnding(printed: PrintedResult): CockpitError<'agent-not-found'> {
  return agentNotFound(
    `The agent ended with a result this driver does not know: ${kindOf(printed)}.`,
  );
}

function notLoggedIn(): CockpitError<'not-logged-in'> {
  return new CockpitError('not-logged-in', 'The agent is not logged in.', {});
}

function agentNotFound(message: string, options: { cause?: unknown } = {}) {
  return new CockpitError('agent-not-found', message, { command: AGENT_COMMAND, ...options });
}

/** The kind of a result, in the agent's words. */
function kindOf(printed: PrintedResult): string {
  return `${String(printed.subtype)}${printed.is_error === true ? ', an error' : ''}`;
}

function howItEnded(ending: ProgramEnding): string {
  return ending.status === null ? `by ${ending.signal}` : `status ${ending.status}`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
