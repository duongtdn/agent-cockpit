import { once } from 'node:events';
import { connect, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineChannel, request } from '../../src/channel/index.ts';
import {
  closeServedChannels,
  gate,
  type ServedChannel,
  serveChannel,
  TOKEN,
  toldOf,
  toolCall,
} from '../support/channel-client.ts';
import { eventually } from '../support/eventually.ts';
import { handshakeText } from '../support/handshake-text.ts';

/**
 * Calls sent one behind another on one connection, and that is lost: Node
 * answers them in line, and many of its versions tell the ones that wait
 * nothing of its end.
 */

afterEach(closeServedChannels);

/** Sends calls in line on a connection of their own. */
async function sendInLine(
  { port }: ServedChannel,
  calls: readonly object[],
): Promise<{ socket: Socket }> {
  const socket = connect(port, '127.0.0.1');
  await once(socket, 'connect');
  const texts = calls.map((call) => JSON.stringify(call));
  const heads = texts.map((text) =>
    handshakeText(
      '/',
      {
        host: '127.0.0.1',
        authorization: `Bearer ${TOKEN}`,
        'content-length': String(Buffer.byteLength(text)),
      },
      'POST',
    ),
  );
  socket.write(texts.map((text, index) => `${heads[index]}${text}`).join(''));
  return { socket };
}

describe('calls in line on a connection that is lost', () => {
  it('are each let go of: their requests are settled', async () => {
    const channel = await serveChannel();
    const calls = [1, 2, 3].map((id) => toolCall(id, 'awaitReview', { summary: `${id}` }));

    const { socket } = await sendInLine(channel, calls);
    await eventually(() => expect(toldOf(channel.told, 'requestOpened')).toHaveLength(3));
    socket.resetAndDestroy();

    await eventually(() => expect(channel.server.pending()).toEqual([]));
    expect(toldOf<{ by: string }>(channel.told, 'requestSettled').map(({ by }) => by)).toEqual([
      'cancelled',
      'cancelled',
      'cancelled',
    ]);
  });

  it('open nothing where their input was still being checked', async () => {
    const held = gate();
    let checks = 0;
    let over = 0;
    const channel = await serveChannel({
      declaration: defineChannel({
        slow: request({
          description: 'Slow.',
          input: z.object({}).refine(async () => {
            checks += 1;
            await held.wait();
            over += 1;
            return true;
          }),
          output: z.string(),
        }),
      }),
    });

    const { socket } = await sendInLine(channel, [toolCall(1, 'slow'), toolCall(2, 'slow')]);
    await eventually(() => expect(checks).toBe(2));
    socket.resetAndDestroy();
    // One or both: a newer Node tells the call that waits in line too.
    await eventually(() => expect(channel.lost()).toBeGreaterThan(0));
    held.release();
    await eventually(() => expect(over).toBe(2));
    await new Promise((resolve) => setImmediate(resolve));

    expect(channel.told).toEqual([]);
  });
});
