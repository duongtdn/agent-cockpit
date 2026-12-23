import { afterEach, describe, expect, it, vi } from 'vitest';
import { toolCall } from '../support/channel-client.ts';
import { eventually } from '../support/eventually.ts';
import { handshakeText } from '../support/handshake-text.ts';
import {
  HOSTED,
  type HostedAgent,
  type HostedWorld,
  hostedWorld,
  isHeld,
  settle,
  useHostedWorlds,
} from '../support/hosted-world.ts';
import { type Loopback, type LoopbackConnection, startLoopback } from '../support/loopback.ts';

/**
 * What an agent's requests leave behind when they came one behind another on
 * one connection, and that is lost. Over a real loopback socket: Node
 * answers the requests of a connection in line, and tells the ones that wait
 * nothing of its end.
 */

useHostedWorlds();

let loopback: Loopback | undefined;

afterEach(async () => {
  await loopback?.close();
  loopback = undefined;
});

/** A connection to the agents' endpoint. */
async function connectTo(world: HostedWorld): Promise<LoopbackConnection> {
  loopback = await startLoopback({
    handle: (request, response) => world.cockpit.handleAgent(request, response),
    upgrade: world.cockpit.upgrade,
  });
  return loopback.connect();
}

/** A message of an agent's as its client writes it. */
function written({ target, token, session }: HostedAgent, message: object): string {
  const text = JSON.stringify(message);
  const head = {
    host: '127.0.0.1',
    authorization: `Bearer ${token}`,
    'mcp-session-id': session,
    'content-length': String(Buffer.byteLength(text)),
  };
  return handshakeText(`/${target.key}`, head, 'POST') + text;
}

/** As many requests of the person as a user may have open, in line. */
const askedInLine = (agent: HostedAgent): string =>
  Array.from({ length: HOSTED.callsPerUser }, (_, index) =>
    written(agent, toolCall(`c${index}`, 'ask', { question: 'Which?' })),
  ).join('');

describe('the calls of an agent in line behind one held, on a connection that is lost', () => {
  it('are held no more: each request settled, the user’s room back, no timer left', async () => {
    const world = hostedWorld();
    const agent = await world.connected('ann', 'k1');
    const before = vi.getTimerCount();
    const connection = await connectTo(world);

    connection.write(askedInLine(agent));
    await eventually(() => expect(world.linesSince(0)).toHaveLength(HOSTED.callsPerUser));
    expect(isHeld(await agent.ask())).toBe(false);
    await connection.reset();
    await settle();

    expect(world.linesSince(HOSTED.callsPerUser)).toEqual(
      Array.from({ length: HOSTED.callsPerUser }, () => 'cancelled ask ann/k1'),
    );
    expect(vi.getTimerCount()).toBe(before);
    expect(isHeld(await agent.ask())).toBe(true);
  });
  it('are not held where it was lost as their token was asked about', async () => {
    const world = hostedWorld();
    const agent = await world.connected('ann', 'k1');
    const before = vi.getTimerCount();
    let known = (): void => {};
    const asked = new Promise<string>((resolve) => {
      known = () => resolve('ann');
    });
    const from = world.asked.length;
    world.lookups(agent.token, () => asked);
    const connection = await connectTo(world);

    connection.write(askedInLine(agent));
    await eventually(() => expect(world.asked.slice(from)).toHaveLength(HOSTED.callsPerUser));
    await connection.reset();
    known();
    await settle();

    expect(world.linesSince(0)).toEqual([]);
    expect(vi.getTimerCount()).toBe(before);
    expect(isHeld(await agent.ask())).toBe(true);
  });
});
