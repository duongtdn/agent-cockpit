// An MCP server over stdio (newline-delimited JSON-RPC), with no
// dependency, whose tools each ask the person through an MCP elicitation
// and return what the client answered: the contract suite's server, given
// to the agent as the person's own or as a plugin's. Every message in and
// out is written, one JSON object a line, to the file named by its first
// argument.
//
//   node elicit-server.mjs [<log-file>]
//
// With no argument, as a plugin's server is started (its arguments name only
// the plugin's files), the log is `mcp.jsonl` beside the folder the program
// is in: a run's root, for a plugin folder of the run.
//
// The tool `choose_roof_given_up` gives up on its elicitation, as a server
// with a request timeout of its own does (`notifications/cancelled`, then
// its result), once a file named `<log-file>.give-up` exists: the test
// writes it when it has seen what it waits for, never after a time.
import { appendFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const LOG = process.argv[2] ?? join(dirname(dirname(fileURLToPath(import.meta.url))), 'mcp.jsonl');
const GIVE_UP = `${LOG}.give-up`;
/** How often the server looks for the file that tells it to give up: an interval, not a bound. */
const GIVE_UP_POLL_MS = 50;

const log = (entry) => appendFileSync(LOG, `${JSON.stringify(entry)}\n`);
const send = (message) => {
  log({ dir: 'out', message });
  process.stdout.write(`${JSON.stringify(message)}\n`);
};

const ROOF = {
  message: 'Which roof should the house have?',
  requestedSchema: {
    type: 'object',
    properties: {
      roof: { type: 'string', title: 'Roof', description: 'The roof', enum: ['flat', 'pitched'] },
    },
    required: ['roof'],
  },
};

/** A form of every field shape MCP gives. */
const EVERY_SHAPE = {
  message: 'Tell me about the house.',
  requestedSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', title: 'Name', minLength: 1, maxLength: 20 },
      email: { type: 'string', title: 'Email', format: 'email' },
      floors: { type: 'integer', title: 'Floors', minimum: 1, maximum: 5, default: 1 },
      height: { type: 'number', title: 'Height (m)' },
      garden: { type: 'boolean', title: 'Garden', default: false },
      color: { type: 'string', title: 'Color', enum: ['red', 'blue'], enumNames: ['Red', 'Blue'] },
      size: {
        type: 'string',
        title: 'Size',
        oneOf: [
          { const: 's', title: 'Small' },
          { const: 'l', title: 'Large' },
        ],
      },
      rooms: {
        type: 'array',
        title: 'Rooms',
        minItems: 1,
        maxItems: 2,
        items: { type: 'string', enum: ['kitchen', 'bath', 'hall'] },
      },
      tags: {
        type: 'array',
        title: 'Tags',
        items: {
          anyOf: [
            { const: 'a', title: 'A' },
            { const: 'b', title: 'B' },
          ],
        },
      },
      when: { type: 'string', title: 'When', format: 'date' },
    },
    required: ['name', 'floors'],
  },
};

const NESTED = {
  message: 'A nested form.',
  requestedSchema: {
    type: 'object',
    properties: { address: { type: 'object', properties: { street: { type: 'string' } } } },
  },
};

const ODD = {
  message: 'Odd keywords.',
  requestedSchema: {
    type: 'object',
    properties: {
      code: { type: 'string', title: 'Code', pattern: '^[A-Z]{3}$', 'x-hint': 'three letters' },
    },
    required: ['code'],
    additionalProperties: false,
  },
};

const TOOLS = {
  choose_roof: { params: () => ({ mode: 'form', ...ROOF }) },
  choose_roof_given_up: { params: () => ({ mode: 'form', ...ROOF }), givesUp: true },
  every_shape: { params: () => ({ mode: 'form', ...EVERY_SHAPE }) },
  nested: { params: () => ({ mode: 'form', ...NESTED }) },
  odd: { params: () => ({ mode: 'form', ...ODD }) },
  open_link: {
    params: () => ({
      mode: 'url',
      message: 'Open the page to connect your account.',
      url: 'https://example.com/connect?state=abc',
      elicitationId: 'elic-url-1',
    }),
  },
};

let counter = 0;
/** The tool calls waiting on their elicitation, by the elicitation's id. */
const waiting = new Map();

function giveUpWhenTold(elicitation, call) {
  const timer = setInterval(() => {
    if (!waiting.has(elicitation)) {
      clearInterval(timer);
      return;
    }
    if (!existsSync(GIVE_UP)) return;
    clearInterval(timer);
    waiting.delete(elicitation);
    send({
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: { requestId: elicitation, reason: 'timed out' },
    });
    send({
      jsonrpc: '2.0',
      id: call,
      result: { content: [{ type: 'text', text: 'No answer: the form timed out.' }] },
    });
  }, GIVE_UP_POLL_MS);
}

function answered(message) {
  const call = waiting.get(message.id);
  if (call === undefined) return;
  waiting.delete(message.id);
  const answer = message.result ?? message.error;
  send({
    jsonrpc: '2.0',
    id: call,
    result: { content: [{ type: 'text', text: `The person answered: ${JSON.stringify(answer)}` }] },
  });
}

function called(id, params) {
  const tool = TOOLS[params.name];
  if (tool === undefined) {
    send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'no such tool' } });
    return;
  }
  counter += 1;
  const elicitation = `el-${counter}`;
  waiting.set(elicitation, id);
  send({ jsonrpc: '2.0', id: elicitation, method: 'elicitation/create', params: tool.params() });
  if (tool.givesUp) giveUpWhenTold(elicitation, id);
}

createInterface({ input: process.stdin }).on('line', (line) => {
  if (line.trim() === '') return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    log({ dir: 'in', unreadable: line });
    return;
  }
  log({ dir: 'in', message });
  if (message.method === undefined && message.id !== undefined) {
    answered(message);
    return;
  }
  if (message.id === undefined) return; // a notification
  const { id, method, params } = message;
  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'elicit', version: '0.0.0' },
      },
    });
  } else if (method === 'tools/list') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        tools: Object.keys(TOOLS).map((name) => ({
          name,
          description: `Asks the person (${name}) and returns the answer.`,
          inputSchema: { type: 'object', properties: {} },
        })),
      },
    });
  } else if (method === 'tools/call') {
    called(id, params);
  } else {
    send({ jsonrpc: '2.0', id, result: {} });
  }
});
