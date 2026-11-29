import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as zm from 'zod/mini';
import { defineChannel, notice, request } from '../../src/channel/index.ts';
import { createChannelServer, declarationIssues } from '../../src/channel-server/index.ts';
import { CockpitError, type Issue } from '../../src/shared/cockpit-error.ts';
import { closeServedChannels, rpcJson, serveChannel } from '../support/channel-client.ts';

/**
 * The declaration's check, when the runtime is created: a declaration the
 * agent could not use is refused with `invalid-options`, every issue at
 * once, each path starting at the message's name.
 */

afterEach(closeServedChannels);

const fine = notice({ description: 'Fine.', input: z.object({ a: z.string() }) });

/** The issues `createChannelServer` refuses a declaration with. */
function refusedIssues(declaration: unknown): readonly Issue[] {
  let thrown: unknown;
  try {
    createChannelServer({
      declaration: declaration as never,
      serverInfo: { name: 'house', version: '0.0.0' },
      authenticate: () => undefined,
      sinks: {
        notice: () => {},
        requestOpened: () => {},
        requestSettled: () => {},
        callRefused: () => {},
      },
      reportFailure: () => {},
    });
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(CockpitError);
  const error = thrown as CockpitError<'invalid-options'>;
  expect(error.code).toBe('invalid-options');
  return error.issues;
}

/** Their paths. */
function refusedPaths(declaration: unknown): unknown[] {
  return refusedIssues(declaration).map(({ path }) => path);
}

/** The tools a declaration is served as, read through `tools/list`. */
async function toolsOf(declaration: unknown): Promise<unknown> {
  const { base } = await serveChannel({ declaration: declaration as never });
  const { body } = await rpcJson(base, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  return (body as { result: { tools: unknown } }).result.tools;
}

const SCHEMA = 'https://json-schema.org/draft/2020-12/schema';

describe("the declaration's check", () => {
  it.each([null, 'house', 42])('refuses a declaration that is no object: %j', (declaration) => {
    expect(refusedPaths(declaration)).toEqual([[]]);
  });

  it('refuses a declaration with no message', () => {
    expect(refusedPaths({})).toEqual([[]]);
  });

  it.each(['', 'a'.repeat(65), 'a.b', 'a b', 'é', 'mcp/x'])('refuses the name %j', (name) => {
    expect(refusedPaths({ fine, [name]: fine })).toEqual([[name]]);
  });

  it('takes a name of exactly 64 characters, and letters, digits, _ and -', async () => {
    const long = 'a'.repeat(64);
    const tools = (await toolsOf({ [long]: fine, a_B9: fine, 'a-b': fine })) as { name: string }[];

    expect(tools.map(({ name }) => name)).toEqual([long, 'a_B9', 'a-b']);
  });

  it.each([
    { description: 'No kind.', input: z.object({}) },
    { kind: 'event', description: 'Another kind.', input: z.object({}) },
  ])('refuses a message with no kind of its own: %#', (message) => {
    expect(refusedPaths({ fine, m: message })).toEqual([['m']]);
  });

  it.each([undefined, '', 42])('refuses the description %j', (description) => {
    const message = { kind: 'notice', description, input: z.object({}) };
    expect(refusedPaths({ fine, m: message })).toEqual([['m', 'description']]);
  });

  it.each([
    ['no zod schema', {}],
    ['a string schema', z.string()],
    ['an array schema', z.array(z.string())],
  ])('refuses an input that is %s', (_, input) => {
    const message = { kind: 'notice', description: 'M.', input };
    expect(refusedPaths({ fine, m: message })).toEqual([['m', 'input']]);
  });

  it.each([
    ['a date', z.object({ d: z.date() }), 'Date cannot be represented in JSON Schema'],
    ['a bigint', z.object({ b: z.bigint() }), 'BigInt cannot be represented in JSON Schema'],
    [
      'a bare transform',
      z.object({ t: z.transform((value) => value) }),
      'Transforms cannot be represented in JSON Schema',
    ],
  ])('refuses an input JSON Schema cannot describe: %s', (_, input, said) => {
    const issues = refusedIssues({ fine, m: notice({ description: 'M.', input }) });

    expect(issues.map(({ path }) => path)).toEqual([['m', 'input']]);
    expect(issues[0]?.message).toContain(said);
  });

  it('takes a transform behind a type, described as the input it takes', async () => {
    const input = z.object({ t: z.string().transform((text) => text.length) });
    const tools = (await toolsOf({ m: notice({ description: 'M.', input }) })) as {
      inputSchema: unknown;
    }[];

    expect(tools[0]?.inputSchema).toEqual({
      $schema: SCHEMA,
      type: 'object',
      properties: { t: { type: 'string' } },
      required: ['t'],
    });
  });

  it("takes an object schema of another copy of zod's", async () => {
    const input = zm.object({ a: zm.string() });
    const message = { kind: 'notice', description: 'M.', input };
    const tools = (await toolsOf({ m: message })) as { inputSchema: unknown }[];

    expect(tools[0]?.inputSchema).toEqual(
      z.toJSONSchema(input, { io: 'input', unrepresentable: 'throw' }),
    );
  });

  it.each([
    ['missing', undefined],
    ['no zod schema', {}],
  ])('refuses a request whose output is %s', (_, output) => {
    const message = { kind: 'request', description: 'M.', input: z.object({}), output };
    expect(refusedPaths({ fine, m: message })).toEqual([['m', 'output']]);
  });

  it('gives every issue at once, in the order of the declaration', () => {
    expect(
      refusedPaths({
        'a b': fine,
        fine,
        quiet: { kind: 'notice', description: '', input: z.object({}) },
        ask: { kind: 'request', description: 'Ask.', input: z.object({}), output: {} },
      }),
    ).toEqual([['a b'], ['quiet', 'description'], ['ask', 'output']]);
  });

  it('serves each message as a read-only tool, in the order of the declaration', async () => {
    const declaration = defineChannel({
      publishModel: notice({
        description: 'Publish the house model for the page to show.',
        input: z.object({
          rooms: z.array(z.object({ name: z.string() })),
          floors: z.number().default(1),
        }),
      }),
      awaitReview: request({
        description: 'Wait for the person to review the model.',
        input: z.object({ summary: z.string() }),
        output: z.object({ approved: z.boolean() }),
      }),
    });

    expect(await toolsOf(declaration)).toEqual([
      {
        name: 'publishModel',
        description: 'Publish the house model for the page to show.',
        inputSchema: {
          $schema: SCHEMA,
          type: 'object',
          properties: {
            rooms: {
              type: 'array',
              items: {
                type: 'object',
                properties: { name: { type: 'string' } },
                required: ['name'],
              },
            },
            floors: { default: 1, type: 'number' },
          },
          required: ['rooms'],
        },
        annotations: { readOnlyHint: true },
      },
      {
        name: 'awaitReview',
        description: 'Wait for the person to review the model.',
        inputSchema: {
          $schema: SCHEMA,
          type: 'object',
          properties: { summary: { type: 'string' } },
          required: ['summary'],
        },
        annotations: { readOnlyHint: true },
      },
    ]);
  });
});

describe("the declaration's issues, read without creating the runtime", () => {
  it.each([
    ['a declaration that fits', { fine }],
    ['no object', 'house'],
    ['no message', {}],
    [
      'several messages that do not fit',
      {
        'bad name': fine,
        loose: { kind: 'notice', description: '', input: z.object({}) },
        ask: { kind: 'request', description: 'Ask.', input: z.string() },
      },
    ],
  ])('are those the runtime refuses: %s', (_title, declaration) => {
    const issues = declarationIssues(declaration);
    if (issues.length === 0) expect(() => refusedIssues(declaration)).toThrow();
    else expect(issues).toEqual(refusedIssues(declaration));
  });

  it('are none for the declaration the tests serve', async () => {
    const { HOUSE } = await import('../support/channel-client.ts');
    expect(declarationIssues(HOUSE)).toEqual([]);
  });
});
