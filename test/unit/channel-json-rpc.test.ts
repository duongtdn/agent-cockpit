import { describe, expect, it } from 'vitest';
import { classify } from '../../src/channel-server/json-rpc.ts';

/** What a parsed body is to the endpoint: a request, a notification, a client's response, or invalid. */

describe('classifying a JSON-RPC message', () => {
  it.each([
    [{ jsonrpc: '2.0', id: 1, method: 'ping' }, 1],
    [{ jsonrpc: '2.0', id: 'a', method: 'ping' }, 'a'],
    [{ jsonrpc: '2.0', id: 0, method: 'ping' }, 0],
  ])('takes a request with its id, of its own type: %j', (message, id) => {
    expect(classify(message)).toEqual({ kind: 'request', id, method: 'ping', params: undefined });
  });

  it("keeps a request's params", () => {
    expect(
      classify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: { cursor: 'x' } }),
    ).toEqual({ kind: 'request', id: 2, method: 'tools/list', params: { cursor: 'x' } });
  });

  it('takes a notification: a method and no id member', () => {
    expect(
      classify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 3 } }),
    ).toEqual({
      kind: 'notification',
      method: 'notifications/cancelled',
      params: { requestId: 3 },
    });
  });

  it.each([
    { jsonrpc: '2.0', id: 4, result: {} },
    { jsonrpc: '2.0', id: 'x', error: { code: -1, message: 'no' } },
  ])("takes a response of the client's: %j", (message) => {
    expect(classify(message)).toEqual({ kind: 'response' });
  });

  it.each([
    [[{ jsonrpc: '2.0', id: 1, method: 'ping' }]],
    [3],
    [null],
    [{ jsonrpc: '1.0', id: 1, method: 'ping' }],
    [{ id: 1, method: 'ping' }],
    [{ jsonrpc: '2.0', id: null, method: 'ping' }],
    [{ jsonrpc: '2.0', id: {}, method: 'ping' }],
    [{ jsonrpc: '2.0', id: true, method: 'ping' }],
    [{ jsonrpc: '2.0', id: 1, method: 4 }],
    [{ jsonrpc: '2.0', id: 1 }],
  ])('finds invalid: %j', (message) => {
    expect(classify(message)).toEqual({ kind: 'invalid' });
  });
});
