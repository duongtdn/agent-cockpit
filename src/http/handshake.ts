import { STATUS_CODES } from 'node:http';
import type { Duplex } from 'node:stream';
import { headersOf, type WireAnswer } from './wire-answers.js';

/** A WebSocket handshake a handler took: the one way to refuse it, and whether its client is still there. */
export interface Handshake {
  /** Whether its connection was lost since: nobody is there to be answered. */
  readonly gone: boolean;
  /**
   * Refuses it: writes the answer on its socket, then ends that. A browser
   * cannot read the answer; every other client can.
   *
   * @param answer - The answer.
   */
  refuse(answer: WireAnswer): void;
}

/**
 * Takes a WebSocket handshake, before anything is read of it. Node leaves
 * the socket of an upgrade without an error listener: from here on it has
 * one, so that a client that resets its connection, while it is checked or
 * as it is refused, does not crash the server.
 *
 * @param socket - The connection's socket, as the server's `upgrade` gives it.
 * @returns The handshake.
 */
export function takeHandshake(socket: Duplex): Handshake {
  socket.on('error', () => socket.destroy());
  return {
    get gone() {
      return socket.destroyed;
    },
    refuse(answer) {
      const lines = [
        `HTTP/1.1 ${answer.status} ${STATUS_CODES[answer.status] ?? ''}`,
        ...Object.entries({
          ...headersOf(answer),
          connection: 'close',
          'content-length': String(Buffer.byteLength(answer.body ?? '')),
        }).map(([name, value]) => `${name}: ${value}`),
      ];
      socket.end(`${lines.join('\r\n')}\r\n\r\n${answer.body ?? ''}`, () => socket.destroy());
    },
  };
}
