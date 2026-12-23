import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { request } from '../../src/channel/index.ts';
import {
  CHANNEL_CANCEL_PATH,
  CHANNEL_RESPOND_PATH,
  FOLLOW_CHANNEL_PATH,
} from '../../src/shared/wire.ts';
import { type Gate, gate, QUEST } from '../support/channel-client.ts';
import { type HostedPage, pass } from '../support/hosted-pages.ts';
import {
  ANN,
  BOB,
  firstOf,
  type HostedUser,
  held,
  hostedUser,
  idsOpened,
  messagesFor,
} from '../support/hosted-users.ts';
import {
  answerTo,
  type HostedWorld,
  hostedWorld,
  isHeld,
  PAGES,
  settle,
  useHostedWorlds,
} from '../support/hosted-world.ts';

/**
 * A user revoked, the cockpit closed and a browser gone, at each moment of
 * what a page does: on its way in, open, and asked about.
 */

useHostedWorlds();

/** The wire's "come again", and an answer with nothing in it. */
const COME_AGAIN = { status: 503, body: { retry: true }, after: '1' };
const CLOSED = { status: 503, body: undefined, after: undefined };

const answered = ({
  status,
  body,
  headers,
}: {
  readonly status: number | undefined;
  readonly body: unknown;
  readonly headers: Readonly<Record<string, string>>;
}) => ({ status, body, after: headers['retry-after'] });

const HOW = ['revoke', 'close'] as const;
type How = (typeof HOW)[number];

/** Revokes a user, or closes the cockpit. */
const does = (world: HostedWorld, how: How, user = ANN): Promise<unknown> =>
  how === 'revoke' ? world.cockpit.revoke(user) : world.cockpit.close();

const answeredByApp = (world: HostedWorld) =>
  world.told.filter(({ line }) => line.startsWith('app ask'));

const cancelledByPage = (world: HostedWorld) =>
  world.told.filter(({ line }) => line.startsWith('cancelled x'));

/** Has a user's browser be looked up slowly. */
function slowly(world: HostedWorld, ends: string | undefined = ANN) {
  const lookup = held(ends);
  world.signs(world.cookieOf(ANN), lookup.lookup);
  return lookup;
}

describe('a request on its way', () => {
  /** `QUEST`, the check of its request's answer waiting on a gate. */
  const slowlyChecked = (check: Gate) =>
    ({
      ...QUEST,
      ask: request({
        description: 'Ask the person a question.',
        input: z.object({ question: z.string() }),
        output: z.object({ answer: z.string() }).refine(async () => {
          await check.wait();
          return true;
        }),
      }),
    }) as unknown as typeof QUEST;

  /** Has the request wait at a point; gives what ends that wait. */
  type Point = (made: {
    readonly world: HostedWorld;
    readonly ann: HostedUser;
    readonly check: Gate;
  }) => () => void;

  const POINTS: Readonly<Record<string, Point>> = {
    'its user looked up': ({ world }) => slowly(world).end,
    'its body arriving': () => () => {},
    'its answer checked': ({ check }) => check.release,
    'its agent asked for': ({ ann, check }) => {
      ann.works.pings = 'never';
      check.release();
      return () => {};
    },
    // Asked beside the ping: the agent answers that, and its token is not judged yet.
    'its agent’s token looked up': ({ world, ann, check }) => {
      check.release();
      const lookup = held(ANN);
      world.lookups(ann.works.token, lookup.lookup);
      return lookup.end;
    },
  };
  const BEFORE_ITS_OPERATION = ['its user looked up', 'its body arriving'];

  it.each(
    Object.keys(POINTS).flatMap((point) =>
      HOW.flatMap((how) => {
        const both = BEFORE_ITS_OPERATION.includes(point);
        return (both ? ['respond', 'cancel'] : ['respond']).map(
          (route) => [route, point, how] as const,
        );
      }),
    ),
  )(
    'does nothing once its user is revoked or the cockpit closed, and is told to come again or nothing: %s, %s, %s',
    async (route, point, how) => {
      const check = gate();
      const world = hostedWorld({ channel: slowlyChecked(check) });
      const ann = await hostedUser(world, ANN);
      await ann.comesForWork();
      const work = await ann.handed('x');
      const { call, id } = await ann.asks('Which?');
      const ends = POINTS[point]?.({ world, ann, check });
      const sent = await (route === 'respond'
        ? world.posted(
            ANN,
            CHANNEL_RESPOND_PATH,
            { id, output: { answer: 'x' } },
            { bodyHeld: point === 'its body arriving' },
          )
        : world.posted(
            ANN,
            CHANNEL_CANCEL_PATH,
            { id: work.id },
            { bodyHeld: point === 'its body arriving' },
          ));
      expect(sent.status).toBeUndefined();

      await does(world, how);
      await settle();
      if (how === 'close' && point === 'its user looked up') expect(sent.status).toBe(503);
      if (point === 'its body arriving') expect(sent.status).toBeUndefined();
      ends?.();
      sent.release();
      await settle();

      if (how === 'close') expect(answered(sent)).toEqual(CLOSED);
      else if (BEFORE_ITS_OPERATION.includes(point)) expect(answered(sent)).toEqual(COME_AGAIN);
      else expect([404, 409]).toContain(sent.status);
      expect(answeredByApp(world)).toEqual([]);
      expect(answerTo(call)).toBeUndefined();
      expect([cancelledByPage(world), world.errors]).toEqual([[], []]);
    },
  );
});

describe('a handshake on its way', () => {
  it.each(HOW)('opens no page once its user is revoked or the cockpit closed: %s', async (how) => {
    const world = hostedWorld();
    await hostedUser(world, BOB);
    const timers = vi.getTimerCount();
    const lookup = slowly(world);
    const page = await world.page(ANN);
    expect(page.refused).toBeUndefined();

    await does(world, how);
    await settle();
    const early = page.refused?.status;
    lookup.end();
    await settle();

    expect(early).toBe(how === 'close' ? 503 : undefined);
    expect(page.refused && answered(page.refused)).toEqual(how === 'close' ? CLOSED : COME_AGAIN);
    expect([page.messages, page.open, world.errors]).toEqual([[], false, []]);
    if (how === 'revoke') expect(vi.getTimerCount()).toBe(timers);
    else expect(vi.getTimerCount()).toBe(0);
  });
});

describe('the very step a lookup ends in', () => {
  /** Enough turns of the loop for either to come first many times over. */
  const TURNS = 48;

  /** Lets so many turns pass: of what waits on a promise first, then of what waits for the end of a step. */
  async function turned(turns: number): Promise<void> {
    for (let turn = 0; turn < turns; turn += 1) {
      if (turn < TURNS / 2) await Promise.resolve();
      else await new Promise<void>((resolve) => process.nextTick(resolve));
    }
  }

  it.each(
    HOW.flatMap((how) =>
      (['a request', 'a handshake'] as const).map((what) => [how, what] as const),
    ),
  )(
    'is before it or after it, never between, at whatever turn it comes: %s, %s',
    async (how, what) => {
      const seen = new Set<string>();
      for (let turns = 0; turns < TURNS; turns += 1) {
        const world = hostedWorld();
        const ann = await hostedUser(world, ANN);
        await ann.comesForWork();
        const { id } = await ann.handed('x');
        const lookup = slowly(world);
        const sent =
          what === 'a request' ? world.post(ANN, CHANNEL_CANCEL_PATH, { id }) : undefined;
        const page = what === 'a handshake' ? world.opens(ANN) : undefined;
        await settle();

        lookup.end();
        await turned(turns);
        const done = does(world, how);
        const toldBefore = cancelledByPage(world).length;
        await done;
        // A refused body's connection has its second: past it, nothing is left.
        await pass(PAGES.refusedBodyMs);

        expect({ turns, errors: world.errors }).toEqual({ turns, errors: [] });
        if (how === 'close')
          expect({ turns, timers: vi.getTimerCount() }).toEqual({ turns, timers: 0 });
        if (sent !== undefined) {
          const first = sent.status === 200;
          seen.add(first ? 'it' : how);
          expect({ turns, told: cancelledByPage(world).length }).toEqual({
            turns,
            told: first ? 1 : 0,
          });
          if (first) expect({ turns, toldBefore }).toEqual({ turns, toldBefore: 1 });
          else {
            expect({ turns, status: sent.status }).toEqual({
              turns,
              status: how === 'close' ? 503 : expect.toBeOneOf([404, 409, 503]),
            });
          }
        }
        if (page !== undefined) {
          const first = page.messages.length > 0;
          seen.add(first ? 'it' : how);
          expect({ turns, open: page.open }).toEqual({ turns, open: false });
          if (first) expect(page.closed).toBe(how === 'close' ? 1006 : 1008);
          else expect({ turns, status: page.refused?.status }).toEqual({ turns, status: 503 });
        }
        await world.cockpit.close();
      }
      expect([...seen].toSorted()).toEqual([how, 'it'].toSorted());
    },
  );
});

describe('an open page whose user is revoked', () => {
  it.each(['by the app', 'from inside a handler of the app’s'] as const)(
    'is told what that settled, in the app’s order, then closed; another user’s is told nothing and stays: %s',
    async (from) => {
      const world = hostedWorld();
      const [ann, bob] = [await hostedUser(world, ANN), await hostedUser(world, BOB)];
      for (const user of [ann, bob]) {
        await user.comesForWork();
        await user.handed('taken');
        await user.handed('queued');
        await user.asks('Which?');
      }
      const [page, other] = [await world.page(ANN), await world.page(BOB)];
      const start = world.told.length;

      if (from === 'by the app') await world.cockpit.revoke(ANN);
      else {
        let revoked: Promise<unknown> | undefined;
        world.onTold = (line) => {
          if (line.startsWith('notice')) revoked ??= world.cockpit.revoke(ANN);
        };
        await ann.says('Now.');
        await revoked;
      }
      await settle();

      const told = world.told.slice(start);
      const lines = told.map(({ line }) => line.split(' ').slice(0, 2).join(' '));
      expect(lines).toEqual(expect.arrayContaining(['lost taken', 'lost queued', 'cancelled ask']));
      expect(told.filter(({ line }) => line.startsWith('absent'))).toHaveLength(2);
      expect(page.live).toEqual(messagesFor(told, ANN));
      expect([page.open, page.closed]).toEqual([false, 1008]);
      expect([other.open, other.live]).toEqual([true, []]);
      await bob.says('Hello.');
      expect(other.live).toHaveLength(1);
    },
  );
});

describe('what a revocation says it did', () => {
  /** Ends the lookup a page is on its way in. */
  let ends: () => void;

  beforeEach(() => {
    ends = () => {};
  });

  type Has = (world: HostedWorld) => Promise<HostedPage | undefined>;

  it.each<[string, Has, 'revoked' | 'nothing-to-revoke']>([
    [
      'an agent was connected',
      async (world) => {
        await world.connected(ANN, 'k1');
        return undefined;
      },
      'revoked',
    ],
    ['a page was open', (world) => world.page(ANN), 'revoked'],
    [
      'both were',
      async (world) => {
        await world.connected(ANN, 'k1');
        return await world.page(ANN);
      },
      'revoked',
    ],
    [
      'a page had gone before',
      async (world) => {
        const page = await world.page(ANN);
        page.leaves('closed');
        await settle();
        return page;
      },
      'nothing-to-revoke',
    ],
    [
      'a page was on its way alone',
      (world) => {
        const lookup = slowly(world);
        ends = lookup.end;
        return world.page(ANN);
      },
      'nothing-to-revoke',
    ],
  ])('is that it revoked, or found nothing to revoke: %s', async (_name, has, action) => {
    const world = hostedWorld();
    await world.connected(BOB, 'k1');
    await world.page(BOB);
    const page = await has(world);

    expect(await world.cockpit.revoke(ANN)).toEqual({ action });
    ends();
    await settle();

    expect(page?.open ?? false).toBe(false);
  });
});

describe('a page that comes again after its user was revoked', () => {
  it('is served afresh, its person signed in still: nothing of before, and every id of before unknown', async () => {
    const world = hostedWorld();
    const ann = await hostedUser(world, ANN);
    await ann.asks('Which?');
    await ann.comesForWork();
    await ann.handed('x');
    await world.page(ANN);

    await world.cockpit.revoke(ANN);
    await settle();

    expect(await firstOf(world, ANN)).toMatchObject({
      pending: [],
      settled: [],
      assignments: [],
      assignmentsSettled: [],
      presence: [],
    });
    const [id] = idsOpened(world, ANN);
    const answer = await world.posted(ANN, CHANNEL_RESPOND_PATH, { id, output: { answer: 'x' } });
    expect(answer.status).toBe(404);
    const again = await world.page(ANN);
    await (await hostedUser(world, ANN)).says('Hello.');
    expect(again.live.map(({ type }) => type)).toContain('channel-call');
  });
});

describe('a page whose user is being asked for again', () => {
  /** A page whose beat is out; its lookup ends in a user. */
  async function askedAbout(ends: string | undefined) {
    const world = hostedWorld();
    const [ann, bob] = [await hostedUser(world, ANN), await hostedUser(world, BOB)];
    const page = await world.page(ANN);
    const lookup = slowly(world, ends);
    await pass(PAGES.beatMs);
    expect(world.browserAsked).toHaveLength(2);
    return { world, ann, bob, page, lookup };
  }

  it('is closed once by the revocation of its user, told all of it first', async () => {
    const { world, page, lookup } = await askedAbout(ANN);
    const from = world.told.length;

    await world.cockpit.revoke(ANN);
    lookup.end();
    await settle();

    expect(page.live.slice(-2)).toEqual(messagesFor(world.told.slice(from), ANN).slice(-2));
    expect([page.open, page.closed, world.errors]).toEqual([false, 1008, []]);
  });

  it('is closed when the lookup ends in another user, though that one was revoked meanwhile', async () => {
    const { world, page, lookup } = await askedAbout(BOB);

    await world.cockpit.revoke(BOB);
    expect(page.open).toBe(true);
    lookup.end();
    await settle();

    expect([page.open, page.closed, world.errors]).toEqual([false, 1008, []]);
  });

  it.each<[string, (made: { world: HostedWorld; page: HostedPage }) => unknown, number]>([
    ['the cockpit is closed', ({ world }) => world.cockpit.close(), 1006],
    ['its browser leaves', ({ page }) => page.leaves('closed'), 1005],
    ['it is closed for a message it sent', ({ page }) => page.sends('x'), 1008],
  ])('ends as it does, the lookup then doing nothing: %s', async (_name, how, code) => {
    const { world, page, lookup } = await askedAbout(undefined);

    await how({ world, page });
    await settle();
    const closedAt = page.closedAt;
    lookup.end();
    await settle();

    expect([page.closed, page.closedAt, world.errors]).toEqual([code, closedAt, []]);
  });
});

describe('a browser that leaves', () => {
  const answer = { output: { answer: 'x' } };

  it.each(['its user looked up', 'its body arriving'])(
    'as its request is on its way has nothing of it done: %s',
    async (point) => {
      const world = hostedWorld();
      const { call, id } = await (await hostedUser(world, ANN)).asks('Which?');
      const timers = vi.getTimerCount();
      const lookup = point === 'its user looked up' ? slowly(world) : undefined;
      const given = lookup === undefined ? { bodyHeld: true } : {};
      const sent = await world.posted(ANN, CHANNEL_RESPOND_PATH, { id, ...answer }, given);

      sent.close();
      lookup?.end();
      await settle();

      expect([sent.status, answeredByApp(world), world.errors]).toEqual([undefined, [], []]);
      if (lookup !== undefined) expect(sent.pulled).toBe(0);
      expect([isHeld(call), vi.getTimerCount()]).toEqual([true, timers]);
    },
  );

  it('as its answer waits for the agent has that agent answered all the same', async () => {
    const world = hostedWorld();
    const ann = await hostedUser(world, ANN);
    const { call, id } = await ann.asks('Which?');
    ann.works.pings = 1;
    const sent = await world.posted(ANN, CHANNEL_RESPOND_PATH, { id, ...answer });

    sent.close();
    await pass(1);

    expect(sent.status).toBeUndefined();
    expect(answerTo(call)).toMatchObject({ content: [{ text: '{"answer":"x"}' }] });
    expect(world.errors).toEqual([]);
  });

  it.each([
    ['ended', false],
    ['destroyed', false],
    ['destroyed', true],
  ] as const)(
    'as its handshake is on its way has no page: %s, in the step before the lookup ends: %s',
    async (how, atTheEnd) => {
      const world = hostedWorld();
      await hostedUser(world, ANN);
      const timers = vi.getTimerCount();
      const lookup = slowly(world);
      const handshake = world.handshake(ANN);
      await settle();

      handshake.leaves(how);
      // The app's end is told of it before the lookup ends, or in the same turn of the loop.
      if (!atTheEnd) await settle();
      lookup.end();
      await settle();

      expect([handshake.answer, handshake.over, world.errors]).toEqual([undefined, true, []]);
      expect(vi.getTimerCount()).toBe(timers);
      expect(await world.cockpit.revoke(ANN)).toEqual({ action: 'revoked' });
    },
  );
});

describe('another user’s, on its way as one is revoked', () => {
  it.each(['a request, its user looked up', 'a request, its body arriving', 'a handshake'])(
    'is served: %s',
    async (what) => {
      const world = hostedWorld();
      await hostedUser(world, ANN);
      const lookup = what === 'a request, its body arriving' ? undefined : slowlyOf(world, BOB);
      const sent =
        what === 'a handshake'
          ? undefined
          : await world.posted(
              BOB,
              CHANNEL_CANCEL_PATH,
              { id: 'none' },
              { bodyHeld: lookup === undefined },
            );
      const page = sent === undefined ? await world.page(BOB) : undefined;

      await world.cockpit.revoke(ANN);
      lookup?.end();
      sent?.release();
      await settle();

      if (sent !== undefined) expect(sent.status).toBe(404);
      if (page !== undefined) expect(page.open).toBe(true);
    },
  );

  function slowlyOf(world: HostedWorld, user: string) {
    const lookup = held(user);
    world.signs(world.cookieOf(user), lookup.lookup);
    return lookup;
  }
});

describe('a cockpit that is closed', () => {
  it('ends every page at once with nothing told, and refuses all that comes before it asks whose it is; twice is once', async () => {
    const world = hostedWorld();
    for (const user of [ANN, BOB]) await (await hostedUser(world, user)).asks('Which?');
    const pages = [await world.page(ANN), await world.page(ANN), await world.page(BOB)];
    const [told, asked] = [world.told.length, world.browserAsked.length];

    await world.cockpit.close();
    await world.cockpit.close();
    await settle();

    expect(pages.map(({ open, closed, live }) => [open, closed, live])).toEqual(
      pages.map(() => [false, 1006, []]),
    );
    expect(world.told).toHaveLength(told);
    const sent = await world.posted(ANN, CHANNEL_CANCEL_PATH, { id: 'x' });
    const probe = await world.posted(ANN, FOLLOW_CHANNEL_PATH, undefined, { method: 'GET' });
    const page = await world.page(ANN);
    for (const each of [sent, probe, page.refused]) expect(each?.status).toBe(503);
    await pass(PAGES.refusedBodyMs);
    expect([world.browserAsked.length, vi.getTimerCount(), world.errors]).toEqual([asked, 0, []]);
  });
});
