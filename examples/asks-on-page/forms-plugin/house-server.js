// The example's MCP server, given to the sessions by the app's own plugin:
// over stdio (newline-delimited JSON-RPC), with no dependency. Its one
// tool, `describe_house`, asks the person to describe a house through an
// MCP elicitation (a form), and returns what they answered, for the model
// to read. The agent passes the request on: in this example the cockpit
// offers it to the page.

import { createInterface } from 'node:readline';

const HOUSE_FORM = {
  mode: 'form',
  message: 'Describe the house you would like.',
  requestedSchema: {
    type: 'object',
    properties: {
      roof: {
        type: 'string',
        title: 'Roof',
        enum: ['flat', 'pitched'],
        description: 'The shape of the roof',
      },
      floors: { type: 'integer', title: 'Floors', minimum: 1, maximum: 5 },
      garden: { type: 'boolean', title: 'Garden', default: false },
      name: { type: 'string', title: 'Name', maxLength: 40 },
    },
    required: ['roof'],
  },
};

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

let asked = 0;
/** The tool calls waiting on their elicitation, by the elicitation's id. */
const waiting = new Map();

createInterface({ input: process.stdin }).on('line', (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = message;
  if (method === undefined && id !== undefined) {
    // The client's answer to an elicitation: the call waiting on it returns it.
    const call = waiting.get(id);
    if (call === undefined) return;
    waiting.delete(id);
    const answer = message.result ?? message.error;
    send({
      jsonrpc: '2.0',
      id: call,
      result: {
        content: [{ type: 'text', text: `The person answered: ${JSON.stringify(answer)}` }],
      },
    });
    return;
  }
  if (id === undefined) return;
  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'house', version: '0.0.0' },
      },
    });
  } else if (method === 'tools/list') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        tools: [
          {
            name: 'describe_house',
            description: 'Asks the person to describe the house they would like, and returns it.',
            inputSchema: { type: 'object', properties: {} },
          },
        ],
      },
    });
  } else if (method === 'tools/call' && params?.name === 'describe_house') {
    asked += 1;
    const elicitation = `house-${asked}`;
    waiting.set(elicitation, id);
    send({ jsonrpc: '2.0', id: elicitation, method: 'elicitation/create', params: HOUSE_FORM });
  } else if (method === 'tools/call') {
    send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'No such tool.' } });
  } else {
    send({ jsonrpc: '2.0', id, result: {} });
  }
});
