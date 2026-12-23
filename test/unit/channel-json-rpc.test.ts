import { describe, expect, it } from 'vitest';
import { classify, isJsonRpcId } from '../../src/channel-server/json-rpc.ts';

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
    expect(classify(message)).toEqual({ kind: 'response', id: message.id });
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

  it('takes an id of 256 characters and none longer: a request’s, a response’s, the one a cancellation names', () => {
    const [most, over] = ['x'.repeat(256), 'x'.repeat(257)];

    expect(classify({ jsonrpc: '2.0', id: most, method: 'ping' })).toMatchObject({ id: most });
    expect(classify({ jsonrpc: '2.0', id: most, result: {} })).toMatchObject({ kind: 'response' });
    expect(isJsonRpcId(most)).toBe(true);

    expect(classify({ jsonrpc: '2.0', id: over, method: 'ping' })).toEqual({ kind: 'invalid' });
    expect(classify({ jsonrpc: '2.0', id: over, result: {} })).toEqual({ kind: 'invalid' });
    // What the endpoint reads the `requestId` of a cancellation with.
    expect(isJsonRpcId(over)).toBe(false);
  });
});
