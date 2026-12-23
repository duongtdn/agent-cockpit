import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import { openEventStream } from '../../src/channel-server/event-stream.ts';

/**
 * A call's event stream over a response: once its connection is gone it
 * writes nothing, it ends once, and it keeps no listener on a response
 * already closed. A stub response stands in for Node's, so that each way of
 * being gone is reached on its own.
 */

/** A response that records what was written and ended, its state set by the test. */
function stubResponse() {
  const emitter = new EventEmitter();
  const socket = { writable: true };
  const response = Object.assign(emitter, {
    written: [] as string[],
    ends: 0,
    writableEnded: false,
    destroyed: false,
    socket: socket as { writable: boolean } | null,
    req: { socket: Object.assign(new EventEmitter(), { destroyed: false }) },
    writeHead() {
      return response;
    },
    flushHeaders() {},
    write(chunk: string) {
      response.written.push(chunk);
      return true;
    },
    end() {
      response.ends += 1;
      response.writableEnded = true;
      return response;
    },
  });
  return { response, socket, asNode: response as unknown as ServerResponse };
}

describe("a call's event stream", () => {
  it('writes an event while its connection is open', () => {
    const { response, asNode } = stubResponse();

    openEventStream(asNode).send({ jsonrpc: '2.0', id: 1, result: {} });

    expect(response.written).toEqual([
      'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{}}\n\n',
    ]);
  });

  it.each([
    ['its response closed', (stub: ReturnType<typeof stubResponse>) => stub.response.emit('close')],
    ['its response ended', (stub: ReturnType<typeof stubResponse>) => stub.response.end()],
    [
      'its response destroyed',
      (stub: ReturnType<typeof stubResponse>) => {
        stub.response.destroyed = true;
      },
    ],
    [
      'its socket no longer writable, the close not yet told',
      (stub: ReturnType<typeof stubResponse>) => {
        stub.socket.writable = false;
      },
    ],
  ])('writes nothing once gone: %s', (_, goAway) => {
    const stub = stubResponse();
    const stream = openEventStream(stub.asNode);

    goAway(stub);
    stream.send({ jsonrpc: '2.0', id: 1, result: {} });

    expect(stream.gone).toBe(true);
    expect(stub.response.written).toEqual([]);
  });

  it('ends its response once, however often it is ended', () => {
    const { response, asNode } = stubResponse();
    const stream = openEventStream(asNode);

    stream.end();
    stream.end();

    expect(response.ends).toBe(1);
  });

  it('keeps no listener on a response already closed', () => {
    const { response, asNode } = stubResponse();
    const stream = openEventStream(asNode);
    response.emit('close');
    const before = response.listenerCount('close');

    stream.onClose(() => {});

    expect(response.listenerCount('close')).toBe(before);
  });

  it('tells a listener once when its connection closes', () => {
    const { response, asNode } = stubResponse();
    const stream = openEventStream(asNode);
    let told = 0;
    stream.onClose(() => {
      told += 1;
    });

    response.emit('close');
    response.emit('close');

    expect(told).toBe(1);
  });
});
