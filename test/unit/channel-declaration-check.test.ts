import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as zm from 'zod/mini';
import { defineChannel, notice, request } from '../../src/channel/index.ts';
import { createChannelServer, declarationIssues } from '../../src/channel-server/index.ts';
import { toolNamesOf } from '../../src/shared/channel-shape.ts';
import { CockpitError, type Issue } from '../../src/shared/cockpit-error.ts';
import {
  closeServedChannels,
  QUEST,
  recordingSinks,
  rpc,
  rpcJson,
  serveChannel,
  toldOf,
  toolCall,
} from '../support/channel-client.ts';
import { eventually } from '../support/eventually.ts';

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
      sinks: recordingSinks([]),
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

/** An assignment as `assignment()` builds one, with what a test changes of it. */
function work(changes: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: 'assignment',
    description: 'Work.',
    input: z.object({}),
    output: z.object({}),
    ...changes,
  };
}

const ask = request({ description: 'Ask.', input: z.object({}), output: z.object({}) });
const READ_ONLY = { readOnlyHint: true };
const NEXT_RESERVED =
  'next_assignment is the tool an agent waits for an assignment on: a declaration with an assignment cannot name a message so.';
const FAIL_RESERVED =
  'fail_assignment is the tool an agent says an assignment cannot be done with: a declaration with an assignment cannot name a message so.';
const returnReserved = (name: string) =>
  `return_${name} is the tool that returns the assignment "${name}": rename one of the two.`;

describe("the declaration's check, of an assignment", () => {
  it('refuses a message of no known kind, naming the three builders', () => {
    const message = { kind: 'event', description: 'Another kind.', input: z.object({}) };

    expect(refusedIssues({ fine, m: message })).toEqual([
      { path: ['m'], message: 'A message is built by notice(), request() or assignment().' },
    ]);
  });

  it('takes an assignment’s name of 57 characters, its result tool’s of 64, beside a notice of 64', async () => {
    const longest = 'a'.repeat(57);
    const notice64 = 'n'.repeat(64);
    const tools = (await toolsOf({ [longest]: work(), [notice64]: fine })) as { name: string }[];

    expect(tools.map(({ name }) => name)).toEqual([
      notice64,
      'next_assignment',
      `return_${longest}`,
      'fail_assignment',
    ]);
    expect(`return_${longest}`).toHaveLength(64);
  });

  it('refuses an assignment’s name of 58 characters, at its name', () => {
    const tooLong = 'a'.repeat(58);

    expect(refusedIssues({ fine, [tooLong]: work() })).toEqual([
      {
        path: [tooLong],
        message:
          "An assignment's name is 1 to 57 letters, digits, _ or -: its tool is return_<name>.",
      },
    ]);
  });

  it.each([undefined, '', 42])('refuses an assignment’s description %j', (description) => {
    expect(refusedIssues({ fine, m: work({ description }) })).toEqual([
      { path: ['m', 'description'], message: 'A description is a non-empty string.' },
    ]);
  });

  it.each([
    ['missing', undefined],
    ['no zod schema', {}],
  ])('refuses an assignment whose input is %s', (_, input) => {
    expect(refusedIssues({ fine, m: work({ input }) })).toEqual([
      { path: ['m', 'input'], message: "An assignment's input is a zod schema." },
    ]);
  });

  it.each([
    ['a string schema', z.string()],
    ['a schema JSON Schema cannot describe', z.object({ big: z.bigint() })],
  ])('takes an assignment whose input is %s: the app sends it, no tool takes it', (_, input) => {
    expect(declarationIssues({ m: work({ input }) })).toEqual([]);
  });

  it.each([
    ['missing', undefined],
    ['no zod schema', {}],
  ])('refuses an assignment whose output is %s', (_, output) => {
    expect(refusedIssues({ fine, m: work({ output }) })).toEqual([
      { path: ['m', 'output'], message: "An assignment's output is a zod schema." },
    ]);
  });

  it.each([
    ['a date', z.date(), 'Date cannot be represented in JSON Schema'],
    ['a bigint', z.object({ b: z.bigint() }), 'BigInt cannot be represented in JSON Schema'],
    [
      'a bare transform',
      z.transform((value) => value),
      'Transforms cannot be represented in JSON Schema',
    ],
  ])('refuses an output JSON Schema cannot describe: %s', (_, output, said) => {
    const issues = refusedIssues({ fine, m: work({ output }) });

    expect(issues.map(({ path }) => path)).toEqual([['m', 'output']]);
    expect(issues[0]?.message).toContain(said);
  });

  it('takes an output with a transform behind a type, described as the result it takes', async () => {
    const output = z.object({ t: z.string().transform((text) => text.length) });
    const tools = (await toolsOf({ m: work({ output }) })) as {
      name: string;
      inputSchema: { properties: { result: unknown } };
    }[];

    expect(tools.find(({ name }) => name === 'return_m')?.inputSchema.properties.result).toEqual({
      type: 'object',
      properties: { t: { type: 'string' } },
      required: ['t'],
    });
  });

  it("takes an output of another copy of zod's", async () => {
    const output = zm.object({ a: zm.string() });
    const tools = (await toolsOf({ m: work({ output }) })) as {
      name: string;
      inputSchema: { properties: { result: unknown } };
    }[];

    expect(tools.find(({ name }) => name === 'return_m')?.inputSchema.properties.result).toEqual({
      type: 'object',
      properties: { a: { type: 'string' } },
      required: ['a'],
    });
  });

  it.each([
    ['a notice named next_assignment', { next_assignment: fine }, NEXT_RESERVED],
    ['a request named fail_assignment', { fail_assignment: ask }, FAIL_RESERVED],
    ['a notice named return_check', { return_check: fine }, returnReserved('check')],
    ['an assignment named next_assignment', { next_assignment: work() }, NEXT_RESERVED],
    ['an assignment named return_check', { return_check: work() }, returnReserved('check')],
  ])(
    'refuses a name of the loop’s tools, in a declaration with an assignment: %s',
    (_title, message, said) => {
      const [name] = Object.keys(message);

      expect(refusedIssues({ check: work(), ...message })).toEqual([
        { path: [name], message: said },
      ]);
    },
  );

  it('takes return_<name> where <name> is no assignment', () => {
    expect(declarationIssues({ check: work(), say: fine, return_say: fine })).toEqual([]);
  });

  it('gives every issue at once, in the order of the declaration: a reserved name with an issue of its own, and the result tool of an assignment that does not fit', () => {
    expect(
      refusedIssues({
        check: work(),
        next_assignment: { kind: 'notice', description: '', input: z.object({}) },
        fail_assignment: fine,
        broken: work({ output: {} }),
        return_broken: fine,
      }),
    ).toEqual([
      { path: ['next_assignment', 'description'], message: 'A description is a non-empty string.' },
      { path: ['next_assignment'], message: NEXT_RESERVED },
      { path: ['fail_assignment'], message: FAIL_RESERVED },
      { path: ['broken', 'output'], message: "An assignment's output is a zod schema." },
      { path: ['return_broken'], message: returnReserved('broken') },
    ]);
  });

  it('reserves no name in a declaration with no assignment: each is the app’s own tool', async () => {
    const declaration = { next_assignment: ask, fail_assignment: fine, return_x: fine };
    const { base, told } = await serveChannel({ declaration: declaration as never });

    const { body } = await rpcJson(base, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    await rpc(base, toolCall(2, 'next_assignment', {}));
    await eventually(() => expect(toldOf(told, 'requestOpened')).toHaveLength(1));

    expect(declarationIssues(declaration)).toEqual([]);
    expect(
      (body as { result: { tools: { name: string; description: string }[] } }).result.tools.map(
        ({ name, description }) => [name, description],
      ),
    ).toEqual([
      ['next_assignment', 'Ask.'],
      ['fail_assignment', 'Fine.'],
      ['return_x', 'Fine.'],
    ]);
    expect(toldOf(told, 'requestOpened')).toEqual([
      expect.objectContaining({ message: 'next_assignment', kind: 'request' }),
    ]);
  });

  it('serves a declaration with assignments as its messages’ tools, then the loop’s: waiting, a result tool per assignment, failing', async () => {
    const tools = (await toolsOf(QUEST)) as { name: string }[];

    expect(tools).toEqual([
      {
        name: 'say',
        description: 'Say something to the person.',
        inputSchema: {
          $schema: SCHEMA,
          type: 'object',
          properties: { text: { type: 'string' } },
          required: ['text'],
        },
        annotations: READ_ONLY,
      },
      {
        name: 'ask',
        description: 'Ask the person a question.',
        inputSchema: {
          $schema: SCHEMA,
          type: 'object',
          properties: { question: { type: 'string' } },
          required: ['question'],
        },
        annotations: READ_ONLY,
      },
      {
        name: 'next_assignment',
        description:
          'Wait for the next assignment from the app. The call stays open until the app hands you one, however long that takes; its result is JSON: { id, kind, input }. Do what that kind of assignment asks, then return the result with return_<kind> (kinds: check, grade), or call fail_assignment with a reason if you cannot do it; both take the id. Then call next_assignment again: keep the loop going until the person tells you to stop. Wait for the result of return_<kind> or fail_assignment before you call next_assignment: never send the two calls together, since next_assignment gives you nothing new while you hold an assignment. You hold one assignment at a time: this call gives you nothing new while you hold one.',
        inputSchema: { type: 'object', properties: {} },
        annotations: READ_ONLY,
      },
      {
        name: 'return_check',
        description:
          'Return the result of the assignment you hold, of kind "check": Check a piece of code. Give its id as `assignment` and the result as `result`. If the result does not fit, you are told how and can call again. Then call next_assignment again. Wait for this call\'s result before you call next_assignment: never send the two calls together, since next_assignment gives you nothing new while you hold an assignment.',
        inputSchema: {
          type: 'object',
          properties: {
            assignment: { type: 'string' },
            result: {
              type: 'object',
              properties: { passed: { type: 'boolean' }, notes: { default: '', type: 'string' } },
              required: ['passed'],
            },
          },
          required: ['assignment', 'result'],
        },
        annotations: READ_ONLY,
      },
      {
        name: 'return_grade',
        description:
          'Return the result of the assignment you hold, of kind "grade": Grade an answer from 0 to 10. Give its id as `assignment` and the result as `result`. If the result does not fit, you are told how and can call again. Then call next_assignment again. Wait for this call\'s result before you call next_assignment: never send the two calls together, since next_assignment gives you nothing new while you hold an assignment.',
        inputSchema: {
          type: 'object',
          properties: {
            assignment: { type: 'string' },
            result: { type: 'integer', minimum: 0, maximum: 10 },
          },
          required: ['assignment', 'result'],
        },
        annotations: READ_ONLY,
      },
      {
        name: 'fail_assignment',
        description:
          "Say that the assignment you hold cannot be done: give its id as `assignment` and the reason, in words the person who asked can read. Use it instead of inventing a result. It is for work whose result cannot be given in the shape its kind asks for: an answer that says no, where that shape can say it, is a result, returned with return_<kind>. Then call next_assignment again. Wait for this call's result before you call next_assignment: never send the two calls together, since next_assignment gives you nothing new while you hold an assignment.",
        inputSchema: {
          type: 'object',
          properties: {
            assignment: { type: 'string' },
            reason: { type: 'string', minLength: 1 },
          },
          required: ['assignment', 'reason'],
        },
        annotations: READ_ONLY,
      },
    ]);
    expect(tools.map(({ name }) => name)).toEqual(toolNamesOf(QUEST));
  });
});

describe("the declaration's issues, read without creating the runtime", () => {
  it('are none for the declaration with assignments the tests serve', () => {
    expect(declarationIssues(QUEST)).toEqual([]);
  });

  it('are those the runtime refuses, for names of the loop’s tools', () => {
    const declaration = {
      check: work(),
      next_assignment: fine,
      return_check: work({ output: {} }),
    };
    const issues = declarationIssues(declaration);

    expect(issues).toHaveLength(3);
    expect(issues).toEqual(refusedIssues(declaration));
  });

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
