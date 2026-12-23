import { describe, expect, it, vi } from 'vitest';
import {
  CHANNEL_CANCEL_PATH,
  CHANNEL_RESPOND_PATH,
  FOLLOW_CHANNEL_PATH,
} from '../../src/shared/wire.ts';
import type { InMemoryExchange } from '../support/channel-in-memory.ts';
import { type HostedPage, pass } from '../support/hosted-pages.ts';
import {
  ANN,
  BOB,
  type HeldLookup,
  type HostedUser,
  held,
  hostedUser,
  messagesFor,
  refusalIn,
} from '../support/hosted-users.ts';
import { FULL_FRAME, fullPages, saysBytes } from '../support/hosted-weights.ts';
import {
  type HostedWorld,
  hostedWorld,
  isHeld,
  PAGES,
  settle,
  useHostedWorlds,
} from '../support/hosted-world.ts';
import { uncaughtIn } from '../support/uncaught.ts';

/**
 * A user's open pages: how many there may be, how much may wait for them, how
 * each is asked about, and that nothing is left of one that ended. The agents'
 * own bounds are at other values than the pages', which are no option.
 */

useHostedWorlds();

/** Room for a first message of several MiB, and for no more calls than three. */
const worldOf = () => hostedWorld({ limits: { callBytes: 8 * PAGES.bodyBytes, callsPerUser: 3 } });

const BEAT = PAGES.beatMs;

const LIMIT = { code: 'refused', cause: 'limit' };

const probe = (world: HostedWorld, user = ANN) =>
  world.posted(user, FOLLOW_CHANNEL_PATH, undefined, { method: 'GET' });

/** Opens so many pages of a user's. */
async function opened(world: HostedWorld, count: number, user = ANN): Promise<HostedPage[]> {
  const pages = Array.from({ length: count }, () => world.opens(user));
  await settle();
  expect(pages.filter(({ open }) => open)).toHaveLength(count);
  return pages;
}

/** What a page is told that was told of its user since a point of `world.told`. */
const toldSince = (world: HostedWorld, from: number, user = ANN) =>
  messagesFor(world.told.slice(from), user);

describe('the first message of a page that sends its own text', () => {
  const PATH = `${FOLLOW_CHANNEL_PATH}?page=0123456789abcdef0123456789abcdef`;
  /** Made by OpenSSL: the HMAC-SHA256 of the user's id, keyed by that text. */
  const ANNS_MARK = 'vEHS2H1I_qODxX8MAflo1cl-qOl_0n1sBh278ocbyfU';

  it('says whose the page is by a mark, no later message does, and a cockpit started anew gives the same', async () => {
    const world = worldOf();
    const ann = await hostedUser(world, ANN);
    const page = await world.page(ANN, { path: PATH });
    await ann.says('Hello.');
    await ann.asks('Which?');

    expect(page.first.viewer).toBe(ANNS_MARK);
    expect(page.live).toHaveLength(2);
    for (const message of page.live) expect(JSON.stringify(message)).not.toContain(ANNS_MARK);
    await world.cockpit.close();
    expect((await worldOf().page(ANN, { path: PATH })).first.viewer).toBe(ANNS_MARK);
  });
});

describe('the sockets of one user', () => {
  it('are 32 over all their browsers: one more is refused, and its probe, nothing else of theirs or another’s touched', async () => {
    const world = worldOf();
    const ann = await hostedUser(world, ANN);
    const other = { cookie: world.cookie(ANN) };
    const pages = [...(await opened(world, PAGES.sockets - 1)), ...[await world.page(ANN, other)]];

    const over = await world.page(ANN, other);

    expect([over.refused?.status, refusalIn(over.refused?.body)]).toEqual([403, LIMIT]);
    const probed = await probe(world);
    expect([probed.status, refusalIn(probed.body)]).toEqual([403, LIMIT]);
    const { id } = await ann.asks('Which?');
    const answer = { id, output: { answer: 'x' } };
    expect((await world.posted(ANN, CHANNEL_RESPOND_PATH, answer)).status).toBe(204);
    for (const page of pages) expect(page.live).toHaveLength(2);
    expect((await world.page(BOB)).open).toBe(true);
    expect((await probe(world, BOB)).status).toBe(426);
  });

  it('take one of two handshakes that come at once for the last place', async () => {
    const world = worldOf();
    await opened(world, PAGES.sockets - 1);
    const lookup = held(ANN);
    world.signs(world.cookieOf(ANN), lookup.lookup);

    const two = [world.opens(ANN), world.opens(ANN)];
    await settle();
    lookup.end();
    await settle();

    expect(two.map(({ open }) => open)).toEqual([true, false]);
    expect(two[1]?.refused?.status).toBe(403);
  });
});

describe('the requests of one user', () => {
  /** Requests with their bodies on their way, on both routes. */
  function onTheirWay(world: HostedWorld, count: number): InMemoryExchange[] {
    return Array.from({ length: count }, (_, index) =>
      world.post(
        ANN,
        index % 2 === 0 ? CHANNEL_CANCEL_PATH : CHANNEL_RESPOND_PATH,
        { id: 'none' },
        { bodyHeld: true },
      ),
    );
  }

  it('are 32: one more is refused, the probe too, not a byte of it read; their pages, their agents and others are served', async () => {
    const world = worldOf();
    const ann = await hostedUser(world, ANN);
    const all = onTheirWay(world, PAGES.requests);
    await settle();

    const over = await world.posted(ANN, CHANNEL_CANCEL_PATH, { id: 'none' });
    const probed = await probe(world);

    for (const { status, body, pulled } of [over, probed]) {
      expect([status, refusalIn(body), pulled]).toEqual([403, LIMIT, 0]);
    }
    expect(all.map(({ status }) => status)).toEqual(all.map(() => undefined));
    expect((await world.page(ANN)).open).toBe(true);
    expect((await ann.says('Hello.')).status).toBe(200);
    expect((await world.posted(BOB, CHANNEL_CANCEL_PATH, { id: 'none' })).status).toBe(404);
  });

  /** How one of them ends. */
  type Ending = (world: HostedWorld, ann: HostedUser) => Promise<unknown>;

  it.each<[string, Ending]>([
    ['answered', (world) => world.posted(ANN, CHANNEL_CANCEL_PATH, { id: 'none' })],
    [
      'its body too large',
      async (world) => {
        const declaredLength = PAGES.bodyBytes + 1;
        await world.posted(ANN, CHANNEL_CANCEL_PATH, { id: 'none' }, { declaredLength });
        await pass(PAGES.refusedBodyMs);
      },
    ],
    [
      'gone in its lookup',
      async (world) => {
        const lookup = held(ANN);
        const cookie = world.cookie();
        world.signs(cookie, lookup.lookup);
        (await world.posted(ANN, CHANNEL_CANCEL_PATH, { id: 'none' }, { cookie })).close();
        lookup.end();
      },
    ],
    [
      'gone in its body',
      async (world) => {
        const given = { bodyHeld: true };
        (await world.posted(ANN, CHANNEL_CANCEL_PATH, { id: 'none' }, given)).close();
      },
    ],
    [
      'gone while its agent is asked for, which then answered',
      async (world, ann) => {
        const { id } = await ann.asks('Which?');
        ann.works.pings = 1;
        const answer = { id, output: { answer: 'x' } };
        const waits = await world.posted(ANN, CHANNEL_RESPOND_PATH, answer);
        expect(waits.status).toBeUndefined();
        waits.close();
        await pass(1);
      },
    ],
    [
      'refused over the bound',
      async (world) => {
        const last = onTheirWay(world, 1);
        await settle();
        expect((await world.posted(ANN, CHANNEL_CANCEL_PATH, { id: 'none' })).status).toBe(403);
        for (const each of last) each.release();
      },
    ],
  ])('leave room for one, and for one alone, once one of them ended: %s', async (_name, ends) => {
    const world = worldOf();
    const ann = await hostedUser(world, ANN);
    onTheirWay(world, PAGES.requests - 1);
    await settle();

    await ends(world, ann);
    await settle();

    const [one, more] = [onTheirWay(world, 1)[0], onTheirWay(world, 1)[0]];
    await settle();
    expect([one?.status, more?.status]).toEqual([undefined, 403]);
  });

  it('count for as long as what they asked for goes on, though their browsers left: each gives its place back as that settles', async () => {
    const world = worldOf();
    const ann = await hostedUser(world, ANN);
    const { id } = await ann.asks('Which?');
    ann.works.pings = 'never';
    const lookups: HeldLookup[] = [];
    world.lookups(ann.works.token, () => {
      const lookup = held(() => {
        throw new Error('The tokens are away.');
      });
      lookups.push(lookup);
      return lookup.lookup();
    });
    const answers = Array.from({ length: PAGES.requests }, () =>
      world.post(ANN, CHANNEL_RESPOND_PATH, { id, output: { answer: 'x' } }),
    );
    await settle();
    expect(lookups).toHaveLength(PAGES.requests);

    for (const each of answers) each.close();
    await settle();

    expect((await world.posted(ANN, CHANNEL_CANCEL_PATH, { id: 'none' })).status).toBe(403);
    for (const { end } of lookups) {
      end();
      await settle();
      const [one, more] = [onTheirWay(world, 1)[0], onTheirWay(world, 1)[0]];
      await settle();
      expect([one?.status, more?.status]).toEqual([undefined, 403]);
    }
  });

  it('leave room for all once they were too late, or revoked', async () => {
    const world = worldOf();
    for (const ends of [
      () => pass(PAGES.bodyMs + PAGES.refusedBodyMs),
      () => world.cockpit.revoke(ANN),
    ]) {
      const all = onTheirWay(world, PAGES.requests);
      await settle();
      await ends();
      for (const each of all) each.release();
      await settle();
      expect(new Set(all.map(({ status }) => status)).size).toBe(1);

      const next = onTheirWay(world, PAGES.requests + 1);
      await settle();
      expect(next.map(({ status }) => status)).toEqual([
        ...Array(PAGES.requests).fill(undefined),
        403,
      ]);
      for (const each of next) each.close();
      await settle();
    }
  });
});

/** A question larger than all a page may let wait beside its first message. */
const LARGE = 'q'.repeat(5 * 1024 * 1024);

describe('what waits for one page that does not read', () => {
  it.each([
    ['at 4 MiB', 0],
    ['one byte over', 1],
  ])(
    'is let grow by one record more at the bound, and ends the socket over it, at once: %s',
    async (_name, over) => {
      const world = worldOf();
      const ann = await hostedUser(world, ANN);
      const timers = vi.getTimerCount();
      const reads = await world.page(ANN);
      const page = await world.page(ANN);
      const one = vi.getTimerCount() - timers;
      page.reads(false);
      const from = world.told.length;
      await saysBytes(world, ann, PAGES.waitingOnOne + over);
      expect(page.open).toBe(true);

      await ann.says('One more.');

      if (over === 0) {
        expect(page.open).toBe(true);
        await ann.says('And one.');
      }
      expect([page.open, page.closed]).toEqual([false, 1006]);
      expect(vi.getTimerCount()).toBe(timers + one / 2);
      await ann.says('To who reads.');
      expect(reads.live).toEqual(toldSince(world, from));
      expect(world.errors).toEqual([]);
    },
  );

  it.each([
    ['none of it read, at 4 MiB after it', 0, 0],
    ['none of it read, one byte over', 0, 1],
    ['a part of it read, at 4 MiB after it', 2 * 1024 * 1024, 0],
    ['a part of it read, one byte over', 2 * 1024 * 1024, 1],
    ['read whole, at 4 MiB after it', Number.POSITIVE_INFINITY, 0],
    ['read whole, one byte over', Number.POSITIVE_INFINITY, 1],
  ])(
    'is counted beside its first message, whatever the size of that: %s',
    async (_name, readFirst, over) => {
      const world = worldOf();
      const ann = await hostedUser(world, ANN);
      await ann.asks(LARGE);
      const page = await world.page(ANN, { reads: false });
      page.readsSome(readFirst);
      await settle();
      page.reads(false);
      const from = world.told.length;
      await saysBytes(world, ann, PAGES.waitingOnOne + over);

      await ann.says('One more.');

      if (over === 1) expect([page.open, page.closed]).toEqual([false, 1006]);
      else {
        const told = toldSince(world, from);
        expect(page.open).toBe(true);
        page.reads(true);
        await settle();
        expect(page.first.pending).toHaveLength(1);
        expect(page.live).toEqual(told);
      }
    },
  );
});

describe('what waits for a page, in a language of many bytes to a character', () => {
  it('is counted by its bytes', async () => {
    const world = worldOf();
    const ann = await hostedUser(world, ANN);
    const page = await world.page(ANN);
    page.reads(false);
    const text = '語'.repeat(PAGES.bodyBytes / 2);
    for (let said = 0; said * Buffer.byteLength(text) <= PAGES.waitingOnOne; said += 1) {
      expect(page.open).toBe(true);
      await ann.says(text);
    }

    await ann.says('One more.');

    expect([page.open, page.closed]).toEqual([false, 1006]);
  });
});

describe('what waits for all the pages of one user that do not read', () => {
  it.each([
    ['at 64 MiB', 0, [true, false, true, true]],
    ['one byte over', 1, [false, true, true, true]],
  ])(
    'ends as many as bring it under the bound, the first told first, and no other: %s',
    async (_name, over, stay) => {
      const world = worldOf();
      const ann = await hostedUser(world, ANN);
      const bob = await hostedUser(world, BOB);
      const others = await world.page(BOB);
      const pages = await fullPages(world, ann, PAGES.waitingInAll + over);
      const probed = await probe(world);
      expect(probed.status).toBe(over === 0 ? 426 : 403);
      if (over === 1) {
        expect(refusalIn(probed.body)).toEqual(LIMIT);
        expect((await world.page(ANN)).refused?.status).toBe(403);
      }
      const from = world.told.length;

      await ann.says('One more.');

      expect(pages.map(({ open }) => open)).toEqual(stay);
      for (const page of pages.filter(({ open }) => open)) {
        page.reads(true);
        await settle();
        expect(page.live.at(-1)).toEqual(toldSince(world, from)[0]);
      }
      await bob.says('Hello.');
      expect(others.live).toHaveLength(1);
    },
  );

  it('is what they have not read of a message, one of them part way through its first', async () => {
    const world = worldOf();
    const ann = await hostedUser(world, ANN);
    const [page] = await fullPages(world, ann, PAGES.waitingInAll + 1);
    expect((await probe(world)).status).toBe(403);

    page?.readsSome(FULL_FRAME);
    await settle();

    expect((await probe(world)).status).toBe(426);
  });

  it('lets one more open at the bound', async () => {
    const world = worldOf();
    const ann = await hostedUser(world, ANN);
    await fullPages(world, ann, PAGES.waitingInAll);

    expect((await world.page(ANN)).open).toBe(true);
    expect((await probe(world)).status).toBe(426);
  });
});

describe('a page part way through a large message', () => {
  /** Ann's page, some of its first message read and the rest waiting. */
  async function partWay(bytes = 1024 * 1024) {
    const world = worldOf();
    const ann = await hostedUser(world, ANN);
    await ann.asks(LARGE);
    const timers = vi.getTimerCount();
    const page = await world.page(ANN, { reads: false });
    page.readsSome(bytes);
    await settle();
    expect([page.open, page.messages]).toEqual([true, []]);
    return { world, ann, page, timers, from: world.told.length };
  }

  it('is sent the rest of it, then what was told meanwhile, small and large, in order', async () => {
    const { world, ann, page, from } = await partWay();

    await ann.says('Before.');
    page.readsSome(1024 * 1024);
    await ann.says('x'.repeat(3 * PAGES.frameBytes));
    await ann.says('After.');
    page.reads(true);
    await settle();
    await ann.says('Read.');

    expect(page.first.pending.map(({ input }) => input)).toEqual([{ question: LARGE }]);
    expect(page.live).toHaveLength(4);
    expect(page.live).toEqual(toldSince(world, from));
  });

  it('is asked whether it is there between two parts of it, and answers', async () => {
    const { page } = await partWay();

    await pass(BEAT);
    page.readsSome(2 * FULL_FRAME);
    await settle();

    expect([page.pinged, page.pongedAt !== undefined, page.messages]).toEqual([1, true, []]);
  });

  it('is told, its user revoked, the rest and what that settled, nothing later, then closed', async () => {
    const { world, ann, page, from } = await partWay();
    await ann.says('Before.');

    expect(await world.cockpit.revoke(ANN)).toEqual({ action: 'revoked' });
    expect(page.closed).toBeUndefined();
    const told = toldSince(world, from);
    expect(told.map(({ type }) => type)).toContain('channel-settled');
    const again = await hostedUser(world, ANN);
    await again.says('Anew.');
    expect(toldSince(world, from).length).toBeGreaterThan(told.length);
    await pass(PAGES.closeMs - 1);
    const waiting = vi.getTimerCount();
    page.reads(true);
    await settle();

    expect(page.live).toEqual(told);
    expect([page.open, page.closed]).toEqual([false, 1008]);
    // Its beat, and the 30 seconds it was given.
    expect(vi.getTimerCount()).toBe(waiting - 2);
  });

  it('is told nothing more once its user was revoked, and keeps its place, 30 seconds at most, reading still', async () => {
    const { world, page } = await partWay();
    // One by one: at once, more would wait for them all than may.
    for (let other = 1; other < PAGES.sockets; other += 1) await world.page(ANN);
    await world.cockpit.revoke(ANN);
    const from = world.told.length;
    const again = await hostedUser(world, ANN);
    await again.says('Anew.');
    expect(world.told.length).toBeGreaterThan(from);

    await pass(PAGES.closeMs - 1);
    page.readsSome(FULL_FRAME);
    await settle();
    expect(page.closed).toBeUndefined();
    await opened(world, PAGES.sockets - 1);
    expect((await world.page(ANN)).refused?.status).toBe(403);
    await pass(1);

    expect([page.closed, page.messages]).toEqual([1006, []]);
    expect((await world.page(ANN)).open).toBe(true);
  });

  it.each<[string, (page: HostedPage, world: HostedWorld) => unknown, number, readonly string[]]>([
    ['its connection was reset', (page) => page.leaves('reset'), 1006, []],
    ['the cockpit was closed', (_page, world) => world.cockpit.close(), 1006, []],
    [
      'the next part of it could not be sent',
      (page) => {
        page.failsNext(new Error('The connection broke.'));
        page.reads(true);
      },
      1011,
      ['handler'],
    ],
  ])('leaves nothing of it: %s', async (_name, ends, code, told) => {
    const { world, ann, page, timers } = await partWay();
    const beside = await world.page(ANN);
    const from = world.told.length;

    await ends(page, world);
    await settle();

    expect([page.open, page.closed, page.messages]).toEqual([false, code, []]);
    expect(world.errors.map(({ where }) => where)).toEqual(told);
    if (beside.open) {
      await ann.says('To who is there.');
      expect(beside.live).toEqual(toldSince(world, from));
      beside.leaves('closed');
      await settle();
      expect(vi.getTimerCount()).toBe(timers);
    } else expect(vi.getTimerCount()).toBe(0);
  });
});

describe('a page’s user, asked for again while it is open', () => {
  it('is asked for with the page’s own handshake at 40 seconds and not before, then every 40, each page for itself', async () => {
    const world = worldOf();
    const page = await world.page(ANN);
    const [handshake] = world.browserAsked;
    const at = (index: number) => world.browserAsked[index]?.at ?? 0;
    const start = at(0);
    await pass(BEAT / 4);
    await world.page(BOB);

    await pass((3 * BEAT) / 4 - 1);
    expect(world.browserAsked).toHaveLength(2);
    await pass(1);
    expect(world.browserAsked).toHaveLength(3);
    expect(world.browserAsked[2]?.request).toBe(handshake?.request);
    await pass(BEAT);

    expect(world.browserAsked.map((each) => each.at - start)).toEqual([
      0,
      BEAT / 4,
      BEAT,
      (5 * BEAT) / 4,
      2 * BEAT,
    ]);
    expect(page.open).toBe(true);
  });

  it.each([
    ['nobody', undefined],
    ['another user', BOB],
  ])('has the page closed when it is no more: %s', async (_name, now) => {
    const world = worldOf();
    const ann = await hostedUser(world, ANN);
    const page = await world.page(ANN);
    world.signs(world.cookieOf(ANN), () => now);

    await pass(BEAT - 1);
    expect(page.open).toBe(true);
    await pass(1);
    expect([page.open, page.closed]).toEqual([false, 1008]);
    await ann.says('Hello.');
    expect(page.live).toEqual([]);
    expect(world.errors).toEqual([]);
  });

  it.each([
    [
      'a throw',
      () => {
        throw new Error('The sessions are away.');
      },
    ],
    ['nothing in 10 seconds', () => new Promise(() => {})],
  ])(
    'leaves the page open when it cannot be told, the app told once, and is asked for at the next: %s',
    async (_name, lookup) => {
      const world = worldOf();
      const ann = await hostedUser(world, ANN);
      const page = await world.page(ANN);
      world.signs(world.cookieOf(ANN), lookup);
      const from = world.told.length;

      await pass(BEAT + PAGES.lookupMs);
      expect(world.errors.map(({ where }) => where)).toEqual(['browserUser']);
      await ann.says('Hello.');
      expect(page.live).toEqual(toldSince(world, from));
      world.signs(world.cookieOf(ANN), () => undefined);
      await pass(BEAT - PAGES.lookupMs);
      expect([page.closed, world.browserAsked.length]).toEqual([1008, 3]);
    },
  );
});

describe('a page asked whether it is there', () => {
  /** What is done, by the time since the page opened. */
  type Script = readonly (readonly [
    at: number,
    does: (page: HostedPage, world: HostedWorld, ann: HostedUser) => unknown,
  ])[];
  const says = (_page: HostedPage, _world: HostedWorld, ann: HostedUser) => ann.says('Hello.');
  const silent = (page: HostedPage) => page.pongs(false);
  const readsNothing = (page: HostedPage) => page.reads(false);
  const saysMuch = (_page: HostedPage, _world: HostedWorld, ann: HostedUser) =>
    ann.says('x'.repeat(3 * 1024 * 1024));
  const readsAPart = (page: HostedPage) => page.readsSome(2 * FULL_FRAME);

  it.each<[string, Script, number | 'stays']>([
    ['it answers at once', [], 'stays'],
    ['it answers just before the next is due', [[0, (page) => page.pongs(BEAT - 1)]], 'stays'],
    ['it never answers', [[0, silent]], 2 * BEAT],
    ['it answered the first and no other', [[BEAT + 1, silent]], 3 * BEAT],
    [
      'it never answers, nothing waited at the last, and what was sent since was taken',
      [
        [0, silent],
        [BEAT + 10, says],
      ],
      2 * BEAT,
    ],
    [
      'it reads nothing of what waited at the last, more told since',
      [
        [0, readsNothing],
        [1, says],
        [BEAT + 10, says],
      ],
      2 * BEAT,
    ],
    [
      'it read some of what waited, though more was told than it read, and then nothing',
      [
        [0, readsNothing],
        [1, says],
        [2, says],
        [BEAT + 10, (page) => page.readsOne()],
        [BEAT + 11, says],
        [BEAT + 12, says],
      ],
      3 * BEAT,
    ],
    [
      'it reads a part of one large message between any two, and answers nothing',
      [
        [0, silent],
        [0, readsNothing],
        [1, saysMuch],
        [BEAT + 10, readsAPart],
        [2 * BEAT + 10, readsAPart],
        [3 * BEAT + 10, readsAPart],
      ],
      'stays',
    ],
    [
      'it reads a part of one large message, and then nothing',
      [
        [0, silent],
        [0, readsNothing],
        [1, saysMuch],
        [BEAT + 10, readsAPart],
      ],
      3 * BEAT,
    ],
    [
      'it reads nothing of one large message',
      [
        [0, readsNothing],
        [1, saysMuch],
      ],
      2 * BEAT,
    ],
  ])(
    'is let go at the second beat with no answer, unless it reads what waited: %s',
    async (_name, script, gone) => {
      const world = worldOf();
      const ann = await hostedUser(world, ANN);
      const page = await world.page(ANN);
      let now = 0;
      const until = async (at: number) => {
        if (at > now) await pass(at - now);
        now = Math.max(now, at);
      };

      for (const [at, does] of script) {
        await until(at);
        await does(page, world, ann);
      }

      if (gone === 'stays') {
        await until(4 * BEAT + 1);
        expect(page.open).toBe(true);
        page.reads(true);
        await settle();
        expect(page.pinged).toBe(4);
        return;
      }
      await until(gone - 1);
      expect(page.open).toBe(true);
      await until(gone);
      expect([page.open, page.closed]).toEqual([false, 1006]);
    },
  );
});

describe('what a page sends', () => {
  const sends = (...messages: (string | Buffer)[]) => messages;

  it.each([
    ['a text', sends('{"type":"channel"}'), 1008],
    ['bytes', sends(Buffer.from([1, 2, 3])), 1008],
    ['nothing', sends(''), 1008],
    ['1 KiB', sends('x'.repeat(PAGES.messageBytes)), 1008],
    ['one byte more', sends('x'.repeat(PAGES.messageBytes + 1)), 1009],
    ['two on each other’s heels', sends('one', 'two'), 1008],
  ])('ends its socket, whatever it is, and does nothing: %s', async (_name, messages, code) => {
    const world = worldOf();
    const ann = await hostedUser(world, ANN);
    const { call } = await ann.asks('Which?');
    const page = await world.page(ANN);
    const from = world.told.length;

    const found = await uncaughtIn(async () => {
      for (const message of messages) page.sends(message);
      await settle();
    });

    expect(found).toEqual([]);
    expect([page.open, page.closed]).toEqual([false, code]);
    expect([world.told.length, isHeld(call), page.live, world.errors]).toEqual([
      from,
      true,
      [],
      [],
    ]);
    expect((await world.page(ANN)).open).toBe(true);
  });
});

describe('a page that ended', () => {
  type Ending = (page: HostedPage, world: HostedWorld, ann: HostedUser) => unknown;

  /** The page's browser signed in as somebody else, or as nobody. */
  const ENDINGS: readonly (readonly [string, Ending, number])[] = [
    ['it closed', (page) => page.leaves('closed'), 1005],
    ['its connection was reset', (page) => page.leaves('reset'), 1006],
    ['it sent a message', (page) => page.sends('x'), 1008],
    [
      'too much waited for it',
      async (page, world, ann) => {
        page.reads(false);
        await saysBytes(world, ann, PAGES.waitingOnOne + 1);
        await ann.says('One more.');
      },
      1006,
    ],
    [
      'its person signed out',
      (_page, world) => {
        world.signs(world.cookieOf(ANN), () => undefined);
        return pass(BEAT);
      },
      1008,
    ],
    [
      'it answered no ping',
      (page) => {
        page.pongs(false);
        return pass(2 * BEAT);
      },
      1006,
    ],
    [
      'a record could not be sent to it',
      (page, _world, ann) => {
        page.failsNext(new Error('The connection broke.'));
        return ann.says('Hello.');
      },
      1011,
    ],
  ];

  it.each(ENDINGS)(
    'leaves nothing: its place is free, no timer more: %s',
    async (_name, ends, code) => {
      const world = worldOf();
      const ann = await hostedUser(world, ANN);
      const timers = vi.getTimerCount();
      const page = await world.page(ANN);

      await ends(page, world, ann);
      await settle();

      expect([page.open, page.closed]).toEqual([false, code]);
      expect(vi.getTimerCount()).toBe(timers);
      world.signs(world.cookieOf(ANN), () => ANN);
      const pages = await opened(world, PAGES.sockets);
      expect((await world.page(ANN)).refused?.status).toBe(403);
      for (const each of pages) each.leaves('closed');
      await settle();
      expect(vi.getTimerCount()).toBe(timers);
    },
  );

  it('leaves nothing once its user was revoked: every place is free, no timer more', async () => {
    const world = worldOf();
    const timers = vi.getTimerCount();
    const before = await opened(world, PAGES.sockets);

    await world.cockpit.revoke(ANN);
    await settle();

    expect(before.map(({ closed }) => closed)).toEqual(before.map(() => 1008));
    expect(vi.getTimerCount()).toBe(timers);
    await opened(world, PAGES.sockets);
  });

  it('is counted while it answers no closing, 30 seconds at most', async () => {
    const world = worldOf();
    const timers = vi.getTimerCount();
    await opened(world, PAGES.sockets - 1);
    const page = await world.page(ANN);
    page.sends('x');
    page.freezes();
    await settle();

    await pass(PAGES.closeMs - 1);
    expect((await world.page(ANN)).refused?.status).toBe(403);
    await pass(1);
    expect((await world.page(ANN)).open).toBe(true);
    expect((await world.page(ANN)).refused?.status).toBe(403);
    expect(vi.getTimerCount()).toBeGreaterThan(timers);
  });
});
