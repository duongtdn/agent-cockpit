import { afterEach, describe, expect, it } from 'vitest';
import {
  CHANNEL_CANCEL_PATH,
  CHANNEL_RESPOND_PATH,
  FOLLOW_CHANNEL_PATH,
} from '../../src/shared/wire.ts';
import { eventually } from '../support/eventually.ts';
import { handshakeText } from '../support/handshake-text.ts';
import { SITE, SITE_HOST } from '../support/hosted-pages.ts';
import { ANN, hostedUser } from '../support/hosted-users.ts';
import {
  answerTo,
  type HostedWorld,
  hostedWorld,
  PAGES,
  settle,
  useHostedWorlds,
} from '../support/hosted-world.ts';
import { type Loopback, startLoopback } from '../support/loopback.ts';
import { uncaughtIn } from '../support/uncaught.ts';

/**
 * What a page's requests leave behind when their connection, or the app
 * itself, ends them in a way of its own. Over a real loopback socket: Node
 * answers the requests of one connection in line, and many of its versions
 * tell the ones that wait nothing of its end.
 */

useHostedWorlds();

let loopback: Loopback | undefined;

afterEach(async () => {
  await loopback?.close();
  loopback = undefined;
});

/** A request of Ann's page as its browser writes it. */
function written(world: HostedWorld, path: string, body: object): string {
  const text = JSON.stringify(body);
  const head = {
    host: SITE_HOST,
    origin: SITE,
    cookie: `session=${world.cookieOf(ANN)}`,
    'content-length': String(Buffer.byteLength(text)),
  };
  return handshakeText(path, head, 'POST') + text;
}

describe('the requests in line behind one that waits, on a connection that is lost', () => {
  it('count against their user no more, but the one that waits, until its agent was heard', async () => {
    const world = hostedWorld();
    const ann = await hostedUser(world, ANN);
    const { call, id } = await ann.asks('Which?');
    ann.works.pings = 'never';
    loopback = await startLoopback(world.cockpit);
    const connection = await loopback.connect();
    const waits = written(world, CHANNEL_RESPOND_PATH, { id, output: { answer: 'x' } });
    const inLine = written(world, CHANNEL_CANCEL_PATH, { id: 'none' });

    connection.write(waits + inLine.repeat(PAGES.requests - 1));
    await eventually(() => expect(world.browserAsked).toHaveLength(PAGES.requests));
    await settle();
    const over = await world.posted(ANN, FOLLOW_CHANNEL_PATH, undefined, { method: 'GET' });
    expect(over.status).toBe(403);
    await connection.reset();
    await settle();

    const all = Array.from({ length: PAGES.requests }, () =>
      world.post(ANN, CHANNEL_CANCEL_PATH, { id: 'none' }, { bodyHeld: true }),
    );
    await settle();
    expect(all.map(({ status }) => status)).toEqual([
      ...Array(PAGES.requests - 1).fill(undefined),
      403,
    ]);

    const { id: ping } = call.frames.at(-1) as { id: string };
    await ann.works.answer(ping);
    expect(answerTo(call)).toBeDefined();
    const next = world.post(ANN, CHANNEL_CANCEL_PATH, { id: 'none' }, { bodyHeld: true });
    await settle();
    expect(next.status).toBeUndefined();
  });
});

describe('a request the app answered itself while it was served', () => {
  it('ends nothing, and is told the app', async () => {
    const world = hostedWorld();
    let ends = (): void => {};
    loopback = await startLoopback({
      handle(request, response) {
        world.cockpit.handle(request, response);
        // As a guard of the app's that gives up on what is slow: its head at once.
        response.writeHead(504).flushHeaders();
        ends = () => void response.end();
      },
      upgrade: world.cockpit.upgrade,
    });

    const server = loopback;
    const found = await uncaughtIn(async () => {
      const answer = server.answerTo(written(world, CHANNEL_CANCEL_PATH, { id: 'none' }));
      await eventually(() => expect(world.browserAsked).toHaveLength(1));
      await settle();
      ends();
      expect((await answer).status).toBe(504);
    });

    expect(found).toEqual([]);
    expect(world.errors.map(({ where }) => where)).toEqual(['handler']);
  });
});
