import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_ARGUMENT_BYTES } from '../../src/claude-code/launching.ts';
import { oneShotCommand, readOneShot } from '../../src/claude-code/one-shot.ts';
import type { OneShotCall, ProgramEnding } from '../../src/server/driver.ts';
import { type CockpitError, isCockpitError } from '../../src/shared/cockpit-error.ts';
import { recordedEnding, recordedResult } from '../support/one-shot-endings.ts';

let files: string;

beforeEach(() => {
  files = mkdtempSync(join(tmpdir(), 'cockpit-one-shot-'));
});

afterEach(() => {
  rmSync(files, { recursive: true, force: true });
});

function callOf(changes: Partial<OneShotCall> = {}): OneShotCall {
  return {
    prompt: 'Translate "good morning" into Vietnamese.',
    model: 'haiku',
    directory: '/state',
    files,
    environment: { PATH: '/usr/bin:/bin' },
    ...changes,
  };
}

/** What reading an ending throws; it must throw a `CockpitError`. */
function refusal(ending: ProgramEnding, call: OneShotCall = callOf()): CockpitError {
  try {
    readOneShot(ending, call);
  } catch (error) {
    if (isCockpitError(error)) return error;
    throw error;
  }
  throw new Error('The ending was read as an answer.');
}

/** The ending of a recorded kind with its printed result changed: each change the test names. */
function withResult(
  kind: Parameters<typeof recordedEnding>[0],
  change: (result: Record<string, unknown>) => void,
  ending: Partial<ProgramEnding> = {},
): ProgramEnding {
  const result = recordedResult(kind);
  change(result);
  return recordedEnding(kind, { output: `${JSON.stringify(result)}\n`, ...ending });
}

describe("the Claude Code driver's command of a one-shot call", () => {
  const BARE = [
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
    'haiku',
  ];

  it('gives exactly the bare call’s arguments, in order, and no prompt among them', async () => {
    const command = await oneShotCommand(callOf());

    expect(command.args).toEqual(BARE);
  });

  it('writes the system prompt, byte for byte, to a file it names; an empty one too', async () => {
    const system = 'Translate into Vietnamese. «Chào» — ✓\n';
    const file = join(files, 'system-prompt.txt');

    const given = await oneShotCommand(callOf({ system }));
    expect(given.args).toEqual([...BARE, '--system-prompt-file', file]);
    expect(readFileSync(file)).toEqual(Buffer.from(system));

    const empty = await oneShotCommand(callOf({ system: '' }));
    expect(empty.args).toEqual([...BARE, '--system-prompt-file', file]);
    expect(readFileSync(file, 'utf8')).toBe('');
  });

  it('gives the output schema as its JSON text', async () => {
    const schema = { type: 'object', properties: { translation: { type: 'string' } } };

    const command = await oneShotCommand(callOf({ schema }));

    expect(command.args).toEqual([...BARE, '--json-schema', JSON.stringify(schema)]);
  });

  it('refuses a schema whose JSON is one byte past the bound of one argument, counted in bytes', async () => {
    const atTheBound = schemaOfBytes(MAX_ARGUMENT_BYTES);
    const oneOver = schemaOfBytes(MAX_ARGUMENT_BYTES + 1);

    await expect(oneShotCommand(callOf({ schema: atTheBound }))).resolves.toMatchObject({
      args: expect.arrayContaining(['--json-schema']),
    });
    const refused = await oneShotCommand(callOf({ schema: oneOver })).catch((error) => error);
    expect(isCockpitError(refused, 'invalid-options')).toBe(true);
    expect(refused.issues).toEqual([{ path: ['output'], message: expect.any(String) }]);
  });

  it('gives the agent the call’s environment, Claude Code’s own variables removed, TMPDIR the call’s folder', async () => {
    const environment = {
      PATH: '/usr/bin:/bin',
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:4010',
      HTTPS_PROXY: 'http://proxy.example:3128',
      CLAUDE_CODE_SSE_PORT: '4242',
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDECODE: '1',
      TMPDIR: '/tmp',
    };

    const command = await oneShotCommand(callOf({ environment }));

    expect(command.environment).toEqual({
      PATH: '/usr/bin:/bin',
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:4010',
      HTTPS_PROXY: 'http://proxy.example:3128',
      TMPDIR: files,
    });
  });

  it('gives the prompt, unchanged, as the standard input', async () => {
    for (const prompt of ['--help me ', 'x'.repeat(200_000)]) {
      const command = await oneShotCommand(callOf({ prompt }));

      expect(command.input).toBe(prompt);
      expect(command.args).not.toContain(prompt);
    }
  });

  it('runs the claude of the call environment’s PATH', async () => {
    expect((await oneShotCommand(callOf())).command).toBe('claude');
  });
});

describe("the Claude Code driver's reading of a one-shot call's ending", () => {
  it('reads a text answer with the agent’s own cost, usage and duration', () => {
    const result = recordedResult('text');
    const usage = result.usage as Record<string, number>;

    const answer = readOneShot(recordedEnding('text'), callOf());

    expect(answer).toEqual({
      text: result.result,
      cost: result.total_cost_usd,
      usage: {
        inputTokens: usage.input_tokens,
        outputTokens: usage.output_tokens,
        cacheReadInputTokens: usage.cache_read_input_tokens,
        cacheCreationInputTokens: usage.cache_creation_input_tokens,
      },
      durationMs: result.duration_ms,
    });
  });

  it('reads the structured output as the object the agent gave', () => {
    const result = recordedResult('structured');

    const answer = readOneShot(
      recordedEnding('structured'),
      callOf({ schema: { type: 'object' } }),
    );

    expect(answer.output).toEqual(result.structured_output);
    expect(answer.text).toBe(result.result);
  });

  it('reads a schema the model never met as invalid-output: the agent’s last error, no raw', () => {
    const errors = recordedResult('schema-never-met').errors as string[];

    const error = refusal(
      recordedEnding('schema-never-met'),
      callOf({ schema: { type: 'object' } }),
    );

    expect(error).toMatchObject({
      code: 'invalid-output',
      issues: [{ path: [], message: errors.join('\n') }],
      raw: '',
    });
  });

  it('reads a 404 as model-unavailable, naming the model the call asked for', () => {
    expect(refusal(recordedEnding('status-404'), callOf({ model: 'claude-fake-9' }))).toMatchObject(
      { code: 'model-unavailable', model: 'claude-fake-9' },
    );
  });

  it('reads a 401, and no login at all, as not-logged-in', () => {
    expect(refusal(recordedEnding('status-401')).code).toBe('not-logged-in');
    expect(refusal(recordedEnding('not-logged-in')).code).toBe('not-logged-in');
  });

  it.each(['status-429', 'status-529', 'status-500', 'status-403', 'status-413'] as const)(
    'reads %s as api-error with its status, the agent’s text its detail',
    (kind) => {
      const result = recordedResult(kind);

      expect(refusal(recordedEnding(kind))).toMatchObject({
        code: 'api-error',
        status: result.api_error_status,
        detail: result.result,
      });
    },
  );

  it('reads a stream cut as api-error with no status at all', () => {
    const error = refusal(recordedEnding('stream-cut'));

    expect(error).toMatchObject({ code: 'api-error', detail: recordedResult('stream-cut').result });
    expect(Object.hasOwn(error, 'status')).toBe(false);
  });

  it('never reads an error as an answer by its subtype: is_error with success and a status', () => {
    expect(recordedResult('status-429')).toMatchObject({ is_error: true, subtype: 'success' });
    expect(refusal(recordedEnding('status-429')).code).toBe('api-error');
  });

  it('reads an ending with no JSON as agent-not-found: its exit status said, its error output the cause', () => {
    const ending = recordedEnding('only-whitespace');

    const error = refusal(ending);

    expect(error).toMatchObject({ code: 'agent-not-found', command: 'claude' });
    expect(error.message).toContain(`status ${ending.status}`);
    expect((error.cause as Error).message).toBe(ending.errors);
  });

  it('reads an agent ended by a signal, nothing printed, as agent-not-found naming the signal', () => {
    // Changed: ended by SIGKILL, nothing printed on either output.
    const ending = recordedEnding('only-whitespace', {
      output: '',
      errors: '',
      status: null,
      signal: 'SIGKILL',
    });

    const error = refusal(ending);

    expect(error.code).toBe('agent-not-found');
    expect(error.message).toContain('SIGKILL');
    expect(error.message).not.toContain('null');
  });

  it('reads an agent that could not be started as agent-not-found', () => {
    for (const startFailure of ['spawn claude ENOENT', 'spawn E2BIG']) {
      const error = refusal({ output: '', errors: '', status: null, signal: null, startFailure });

      expect(error.code, startFailure).toBe('agent-not-found');
      expect(error.message, startFailure).toContain('could not be started');
      expect(error.message, startFailure).toContain(startFailure);
    }
  });

  it('reads an ending it does not know as agent-not-found, naming its kind, never as an answer', () => {
    const unknown = [
      // Changed: exit status 1 after a success.
      recordedEnding('text', { status: 1 }),
      // Changed: another kind of error, no API error status.
      withResult('schema-never-met', (result) => {
        result.subtype = 'error_max_turns';
      }),
      // Changed: no usage.
      withResult('text', (result) => {
        delete result.usage;
      }),
    ];

    for (const ending of unknown) {
      const error = refusal(ending);
      expect(error.code, ending.output).toBe('agent-not-found');
    }
    expect(refusal(unknown[1] as ProgramEnding).message).toContain('error_max_turns');
  });

  it('reads the result object past a JSON line the agent printed before it', () => {
    // Changed: a line of the agent's own before the result.
    const ending = recordedEnding('text', {
      output: `${JSON.stringify({ type: 'system', subtype: 'warning' })}\n${recordedEnding('text').output}`,
    });

    expect(readOneShot(ending, callOf()).text).toBe(recordedResult('text').result);
  });
});

/** An object schema whose JSON is exactly so many UTF-8 bytes, written with characters of two bytes. */
function schemaOfBytes(bytes: number): Record<string, unknown> {
  const bare = Buffer.byteLength(JSON.stringify({ type: 'object', description: '' }));
  const fill = bytes - bare;
  const description = `${'a'.repeat(fill % 2)}${'é'.repeat(Math.floor(fill / 2))}`;
  const schema = { type: 'object', description };
  if (Buffer.byteLength(JSON.stringify(schema)) !== bytes) throw new Error('Miscounted.');
  return schema;
}
