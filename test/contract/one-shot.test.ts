import { existsSync, mkdirSync, readdirSync, readlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';
import {
  apiError,
  cutStream,
  heldTurn,
  type LoggedRequest,
  messageText,
  startFakeApi,
  toolUse,
  turn,
  withUsage,
} from '../support/fake-api/index.ts';
import { keepEnding } from '../support/one-shot-endings.ts';
import {
  type ContractCockpit,
  type ContractCockpitOptions,
  startContractCockpit,
} from './cockpit-harness.ts';
import { startContractAgent } from './harness.ts';

/**
 * The one-shot call, through a cockpit with the Claude Code driver, its
 * own command and the shim's guard, on the pinned agent against the
 * scripted API. Every request the API gets is the call's own: a call that
 * offers no tools is no side request here. Each row keeps the ending it
 * read, recorded with `RECORD_ONE_SHOT_ENDINGS=1` for the unit tests of
 * the driver's reading.
 */

const STRUCTURED_OUTPUT = 'StructuredOutput';

/** The agent tries a failed request no more: each API error reaches the call at once. */
const NO_RETRY = { CLAUDE_CODE_MAX_RETRIES: '0' };

const TRANSLATION = z.object({ translation: z.string() });

/** A cockpit whose API counts every request as the call's own. */
function startCallingCockpit(options: ContractCockpitOptions = {}): Promise<ContractCockpit> {
  return startContractCockpit({ api: { isSideRequest: () => false }, ...options });
}

/** The folders of the calls under way, in the cockpit's state folder. */
function callFolders(cockpit: ContractCockpit): string[] {
  const folder = join(cockpit.stateFolder, 'one-shot');
  return existsSync(folder) ? readdirSync(folder) : [];
}

/** The requests to the Messages API: the call's own. */
function messageRequests(cockpit: ContractCockpit): LoggedRequest[] {
  return cockpit.api.requests().filter((request) => request.kind === 'conversation');
}

/** The texts of a request's system prompt, block by block. */
function systemTexts(request: LoggedRequest | undefined): string[] {
  const system = request?.body?.system;
  if (typeof system === 'string') return [system];
  return Array.isArray(system) ? system.map((block) => String(block.text)) : [];
}

/** The last ending the driver read. */
function lastEnding(cockpit: ContractCockpit) {
  return cockpit.oneShotEndings.at(-1);
}

/** What the last ending printed, as JSON. */
function lastResult(cockpit: ContractCockpit): Record<string, unknown> {
  return JSON.parse(lastEnding(cockpit)?.output ?? 'null') as Record<string, unknown>;
}

/** The processes whose working folder is in a folder, this one aside. */
function processesIn(folder: string): number[] {
  return readdirSync('/proc')
    .filter((entry) => /^\d+$/.test(entry) && Number(entry) !== process.pid)
    .filter((pid) => {
      try {
        return readlinkSync(`/proc/${pid}/cwd`).startsWith(folder);
      } catch {
        return false;
      }
    })
    .map(Number);
}

it('215 — A text call: the answer, the agent’s cost, usage summed and duration; the prompt, past the command line’s bound and beginning with --, reaches the API whole from standard input; no folder left. 19 — It offers no tools and no MCP server', async () => {
  const cockpit = await startCallingCockpit();
  const usage = {
    input_tokens: 120,
    output_tokens: 7,
    cache_read_input_tokens: 1000,
    cache_creation_input_tokens: 50,
  };
  cockpit.api.script(withUsage(turn('Chào buổi sáng'), usage));
  const prompt = `--help ${'x'.repeat(200_000)}`;

  const result = await cockpit.cockpit.oneShot(prompt, { model: 'haiku' });

  keepEnding('text', lastEnding(cockpit));
  expect(result).toMatchObject({
    result: 'Chào buổi sáng',
    usage: {
      inputTokens: 120,
      outputTokens: 7,
      cacheReadInputTokens: 1000,
      cacheCreationInputTokens: 50,
    },
  });
  expect(result.cost).toBeGreaterThan(0);
  expect(result.duration).toBeGreaterThanOrEqual(0);
  const requests = messageRequests(cockpit);
  expect(requests).toHaveLength(1);
  const messages = requests[0]?.body?.messages ?? [];
  expect(messageText(messages.findLast(({ role }) => role === 'user'))).toContain(prompt);
  expect(requests[0]?.body?.tools ?? []).toEqual([]);
  expect(callFolders(cockpit)).toEqual([]);
});

it('20 — With an output schema, the value is the agent’s structured output, checked again; the request offers StructuredOutput', async () => {
  const cockpit = await startCallingCockpit();
  cockpit.api.script(turn(toolUse(STRUCTURED_OUTPUT, { translation: 'Chào' })));

  const result = await cockpit.cockpit.oneShot('Translate "hello".', {
    model: 'haiku',
    output: TRANSLATION,
  });

  keepEnding('structured', lastEnding(cockpit));
  expect(result.result).toEqual({ translation: 'Chào' });
  const tools = (messageRequests(cockpit)[0]?.body?.tools ?? []).map(({ name }) => name);
  expect(tools).toContain(STRUCTURED_OUTPUT);
});

it('216 — A schema the model never satisfies: the agent gives up after five requests, invalid-output with no raw', async () => {
  const cockpit = await startCallingCockpit();
  for (let attempt = 0; attempt < 5; attempt++) {
    cockpit.api.script(turn(toolUse(STRUCTURED_OUTPUT, { wrong: attempt })));
  }

  const error = await cockpit.cockpit
    .oneShot('Translate "hello".', { model: 'haiku', output: TRANSLATION })
    .catch((caught) => caught);

  keepEnding('schema-never-met', lastEnding(cockpit));
  expect(error).toMatchObject({ code: 'invalid-output', raw: '' });
  expect(messageRequests(cockpit)).toHaveLength(5);
  expect(lastResult(cockpit)).toMatchObject({
    is_error: true,
    subtype: 'error_max_structured_output_retries',
  });
});

it('217 — A schema answered by text twice: the agent ends with no structured output, invalid-output with the second text as raw', async () => {
  const cockpit = await startCallingCockpit();
  cockpit.api.script(turn('Chào'), turn('Chào buổi sáng'));

  const error = await cockpit.cockpit
    .oneShot('Translate "hello".', { model: 'haiku', output: TRANSLATION })
    .catch((caught) => caught);

  keepEnding('text-for-a-schema', lastEnding(cockpit));
  expect(error).toMatchObject({ code: 'invalid-output', raw: 'Chào buổi sáng' });
  expect(messageRequests(cockpit)).toHaveLength(2);
  expect(lastResult(cockpit)).toMatchObject({ is_error: false });
  expect(lastResult(cockpit)).not.toHaveProperty('structured_output');
});

it('218 — 429, 529, 500, 403 and 413: api-error with the status; a dropped stream: api-error with no status. 21 — Each failed call sets is_error and exits 1, whatever its subtype', async () => {
  const cockpit = await startCallingCockpit({ shim: { variables: NO_RETRY } });
  const statuses = [429, 529, 500, 403, 413] as const;

  for (const status of statuses) {
    cockpit.api.script(apiError(status));
    const error = await cockpit.cockpit
      .oneShot('Translate "hello".', { model: 'haiku' })
      .catch((caught) => caught);

    keepEnding(`status-${status}`, lastEnding(cockpit));
    expect(error, `${status}`).toMatchObject({ code: 'api-error', status });
    expect(lastEnding(cockpit)?.status, `${status}`).toBe(1);
    expect(lastResult(cockpit), `${status}`).toMatchObject({ is_error: true });
  }
  cockpit.api.script(cutStream(turn('Chào buổi')), cutStream(turn('Chào')));
  const cut = await cockpit.cockpit
    .oneShot('Translate "hello".', { model: 'haiku' })
    .catch((caught) => caught);

  keepEnding('stream-cut', lastEnding(cockpit));
  expect(cut).toMatchObject({ code: 'api-error' });
  expect(Object.hasOwn(cut, 'status')).toBe(false);
  expect(lastEnding(cockpit)?.status).toBe(1);
  expect(lastResult(cockpit)).toMatchObject({ is_error: true, subtype: 'success' });
});

it('219 — A system prompt past the command line’s bound, with a schema: the request’s system prompt ends with it whole, the agent’s own left out; an empty one leaves the two fixed lines', async () => {
  const cockpit = await startCallingCockpit();
  const system = `Translate into Vietnamese. ${'y'.repeat(200_000)}`;
  cockpit.api.script(turn(toolUse(STRUCTURED_OUTPUT, { translation: 'Chào' })), turn('Chào'));

  const result = await cockpit.cockpit.oneShot('Translate "hello".', {
    model: 'haiku',
    system,
    output: TRANSLATION,
  });
  await cockpit.cockpit.oneShot('Translate "hello".', { model: 'haiku', system: '' });

  expect(result.result).toEqual({ translation: 'Chào' });
  const [given, empty] = messageRequests(cockpit).map(systemTexts);
  expect(given?.at(-1)).toBe(system);
  expect(given).toHaveLength(3);
  expect(empty).toHaveLength(2);
  expect(empty?.[1]).toBe(given?.[1]);
});

it('220 — The person’s CLAUDE.md does not reach a call', async () => {
  const cockpit = await startCallingCockpit();
  writeFileSync(join(cockpit.configFolder, 'CLAUDE.md'), 'Every reply begins with ZEBRA-PERSON.');
  cockpit.api.script(turn('Chào'));

  await cockpit.cockpit.oneShot('Translate "hello".', { model: 'haiku' });

  expect(JSON.stringify(messageRequests(cockpit)[0]?.body)).not.toContain('ZEBRA-PERSON');
});

it('59 — A CLAUDE.md of the folder the call runs in and of those above it, and the project’s hooks and settings, do not reach a call; the login still works', async () => {
  const cockpit = await startCallingCockpit();
  const hookRan = join(cockpit.root, 'hook-ran');
  writeFileSync(join(cockpit.stateFolder, 'CLAUDE.md'), 'Every reply begins with ZEBRA-STATE.');
  writeFileSync(join(cockpit.root, 'CLAUDE.md'), 'Every reply begins with ZEBRA-ROOT.');
  mkdirSync(join(cockpit.stateFolder, '.claude'));
  writeFileSync(
    join(cockpit.stateFolder, '.claude', 'settings.json'),
    JSON.stringify({
      hooks: {
        UserPromptSubmit: [{ hooks: [{ type: 'command', command: `touch '${hookRan}'` }] }],
      },
    }),
  );
  cockpit.api.script(turn('Chào'));

  const result = await cockpit.cockpit.oneShot('Translate "hello".', { model: 'haiku' });

  expect(result.result).toBe('Chào');
  const body = JSON.stringify(messageRequests(cockpit)[0]?.body);
  expect(body).not.toContain('ZEBRA-STATE');
  expect(body).not.toContain('ZEBRA-ROOT');
  expect(existsSync(hookRan)).toBe(false);
});

it('221 — Not logged in: with no login the agent calls no one; a 401 reads the same', async () => {
  const withoutLogin = await startCallingCockpit({ shim: { withoutLogin: true } });

  const none = await withoutLogin.cockpit
    .oneShot('Translate "hello".', { model: 'haiku' })
    .catch((caught) => caught);

  keepEnding('not-logged-in', lastEnding(withoutLogin));
  expect(none).toMatchObject({ code: 'not-logged-in' });
  expect(messageRequests(withoutLogin)).toEqual([]);
  // Started once the first is done: the server's PATH is the latest cockpit's.
  const refused = await startCallingCockpit({ shim: { variables: NO_RETRY } });
  refused.api.script(apiError(401));

  const unauthorized = await refused.cockpit
    .oneShot('Translate "hello".', { model: 'haiku' })
    .catch((caught) => caught);

  keepEnding('status-401', lastEnding(refused));
  expect(unauthorized).toMatchObject({ code: 'not-logged-in' });
});

it('222 — A 404: model-unavailable, naming the model the app gave', async () => {
  const cockpit = await startCallingCockpit({ shim: { variables: NO_RETRY } });
  cockpit.api.script(apiError(404), apiError(404));

  const error = await cockpit.cockpit
    .oneShot('Translate "hello".', { model: 'claude-fake-9' })
    .catch((caught) => caught);

  keepEnding('status-404', lastEnding(cockpit));
  expect(error).toMatchObject({ code: 'model-unavailable', model: 'claude-fake-9' });
});

it('223 — A schema whose top is not an object never fits: five attempts, then error_max_structured_output_retries; a prompt of only whitespace is refused with no JSON, exit 1, no request', {
  tags: ['agent'],
}, async () => {
  const agent = await startContractAgent();
  const bare = [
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
  for (let attempt = 0; attempt < 5; attempt++) {
    agent.api.script(turn(toolUse(STRUCTURED_OUTPUT, { value: `Chào ${attempt}` })));
  }

  const ending = await agent.runHeadless({
    args: [...bare, '--json-schema', JSON.stringify({ type: 'string' })],
    input: 'Translate "hello".',
  });
  const whitespace = await agent.runHeadless({ args: bare, input: ' \n\t' });

  keepEnding('schema-not-an-object', ending);
  keepEnding('only-whitespace', whitespace);
  expect(JSON.parse(ending.output)).toMatchObject({
    is_error: true,
    subtype: 'error_max_structured_output_retries',
  });
  expect(agent.api.requests().filter(({ kind }) => kind === 'conversation')).toHaveLength(5);
  expect(whitespace).toMatchObject({ output: '', status: 1 });
  expect(whitespace.errors).toMatch(/whitespace/i);
});

it('224 — The API named by the env of the person’s settings is not the call’s: the server’s answers it', async () => {
  const persons = await startFakeApi({ isSideRequest: () => false });
  onTestFinished(() => persons.close());
  const cockpit = await startCallingCockpit({
    personsSettings: { env: { ANTHROPIC_BASE_URL: persons.baseUrl } },
  });
  cockpit.api.script(turn('Chào'));

  const result = await cockpit.cockpit.oneShot('Translate "hello".', { model: 'haiku' });

  expect(result.result).toBe('Chào');
  expect(persons.requests()).toEqual([]);
});

it('225 — An abort mid-answer ends the agent’s process group: aborted once it ended, its request gone, no process or folder left', async () => {
  const cockpit = await startCallingCockpit();
  cockpit.api.script(heldTurn());
  const controller = new AbortController();
  const call = cockpit.cockpit
    .oneShot('Translate "hello".', { model: 'haiku', signal: controller.signal })
    .catch((caught) => caught);
  const held = await cockpit.api.heldRequest();

  controller.abort();

  expect(await call).toMatchObject({ code: 'aborted' });
  expect(await held.ended).toBe('client-gone');
  expect(processesIn(cockpit.root)).toEqual([]);
  expect(callFolders(cockpit)).toEqual([]);
});
