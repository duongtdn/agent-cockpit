import type { ServerResponse } from 'node:http';
import type { Socket } from 'node:net';

/** What is told once a connection is lost, by one listener for all of its responses in line. */
const TOLD_WHEN_LOST = new WeakMap<Socket, Set<() => void>>();

/**
 * Tells once when a response is over: ended, or its client gone. Node
 * answers the requests of one connection in line, and many of its versions
 * (24.11, not 24.24) tell a response that waits behind another
 * nothing of their connection's end: its own `close` alone would be waited
 * for in vain.
 *
 * @param response - The response, its client not known to be gone.
 * @param told - Called once.
 */
export function onceOver(response: ServerResponse, told: () => void): void {
  const whenLost = toldWhenLost(response.req.socket);
  const over = (): void => {
    response.off('close', over);
    whenLost.delete(over);
    told();
  };
  response.once('close', over);
  whenLost.add(over);
}

/**
 * Tells whether the client of a response is gone. Its request does not say:
 * one read to its end is destroyed too, its client still there.
 *
 * @param response - The response.
 */
export function isClientGone(response: ServerResponse): boolean {
  if (response.destroyed || response.req.socket.destroyed) return true;
  // Closed by its client, though Node has not told it yet; none while it waits in line.
  return response.socket !== null && !response.socket.writable;
}

function toldWhenLost(socket: Socket): Set<() => void> {
  const known = TOLD_WHEN_LOST.get(socket);
  if (known !== undefined) return known;
  const told = new Set<() => void>();
  TOLD_WHEN_LOST.set(socket, told);
  socket.once('close', () => {
    for (const each of [...told]) each();
  });
  return told;
}
