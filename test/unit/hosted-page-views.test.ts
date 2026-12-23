import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelWatcher } from '../../src/channel-server/page-channel.ts';
import { PageViews } from '../../src/hosted/page-views.ts';
import * as wire from '../../src/shared/wire.ts';
import {
  CHANNEL_CANCEL_PATH,
  CHANNEL_RESPOND_PATH,
  type ChannelMessage,
  type ChannelServerMessage,
  FOLLOW_CHANNEL_PATH,
} from '../../src/shared/wire.ts';
import {
  ANN,
  BOB,
  firstOf,
  type HostedUser,
  hostedUser,
  type Lists,
  messagesFor,
  refusalIn,
  standingAfter,
} from '../support/hosted-users.ts';
import {
  answerTo,
  connectionOf,
  type HostedWorld,
  hostedWorld,
  isHeld,
  settle,
  useHostedWorlds,
} from '../support/hosted-world.ts';

/**
 * What a user's page is told of the channel, and what it may do on it: its
 * own user's alone. First the views on a source the test tells, then the
 * pages of a whole hosted cockpit, whose second user is built to collide with
 * the first.
 */

type Snapshot = Omit<ChannelMessage, 'type'>;
type Kind = keyof typeof RECORDS;

const AT = '2026-11-29T10:00:00.000Z';

const ann = { user: 'ann', key: 'k1' };
const bob = { user: 'bob', key: 'k1' };

const call = {
  id: 'r-1',
  message: 'ask',
  kind: 'request',
  input: { question: 'Which?' },
  since: AT,
  connection: 'c-1',
} as const;
const settled = { id: 'r-1', message: 'ask', by: 'app', at: AT, connection: 'c-1' } as const;
const assignment = {
  id: 'a-1',
  message: 'check',
  input: { code: 'x' },
  since: AT,
  connection: 'c-1',
  state: 'taken',
  takenAt: AT,
} as const;
const presence = { state: 'waiting', since: AT, connection: 'c-1' } as const;

/** A record of each kind a watcher is told, with no target: its connection's place is gone. */
const RECORDS = { call, settled, assignment, presence };

/** A record of each list of the first message, with no target: a list more on the wire does not compile until it has its row. */
const LISTED: { readonly [L in keyof Lists]: Lists[L][number] } = {
  pending: call,
  settled,
  assignments: assignment,
  assignmentsSettled: { ...assignment, state: 'done', settledAt: AT, output: { passed: true } },
  presence,
};

const KINDS = Object.keys(RECORDS) as Kind[];

describe('the views, on a source of the test’s own', () => {
  /** The source the views are of: told by the test, and counted. */
  let source: {
    snapshot(): Snapshot;
    watch: ReturnType<typeof vi.fn<(watcher: ChannelWatcher) => () => void>>;
  };
  let stopped: number;
  let watchers: Set<ChannelWatcher>;
  let lists: Lists;
  let views: PageViews;

  beforeEach(() => {
    stopped = 0;
    watchers = new Set();
    lists = { pending: [], settled: [], assignments: [], assignmentsSettled: [], presence: [] };
    source = {
      snapshot: () => ({ epoch: '0123456789ab', at: AT, ...lists }),
      watch: vi.fn((watcher: ChannelWatcher) => {
        watchers.add(watcher);
        return () => {
          stopped += 1;
          watchers.delete(watcher);
        };
      }),
    };
    views = new PageViews(source);
  });

  /** Tells a record of a kind as the channel does. */
  function tell(kind: Kind, record: object): void {
    for (const watcher of watchers) (watcher[kind] as (record: object) => void)(record);
  }

  /** A page's watcher of a user, what it is told noted. */
  function watching(user: string) {
    const told: [Kind, unknown][] = [];
    const failures: unknown[] = [];
    const watcher = Object.fromEntries(
      KINDS.map((kind) => [kind, (record: unknown) => told.push([kind, record])]),
    ) as unknown as ChannelWatcher;
    const stop = views
      .viewOf(user)
      .watch({ ...watcher, failed: (cause: unknown) => failures.push(cause) });
    return { told, failures, stop };
  }

  describe('a record with no target, whose connection has no place', () => {
    it.each(KINDS)(
      'told live is told to no page and throws nothing, the next one told: %s',
      (kind) => {
        const page = watching('ann');

        expect(() => tell(kind, RECORDS[kind])).not.toThrow();
        tell(kind, { ...RECORDS[kind], target: ann });

        expect(page.told).toEqual([[kind, { ...RECORDS[kind], target: { key: 'k1' } }]]);
        expect(page.failures).toEqual([]);
      },
    );

    it.each(Object.keys(LISTED) as (keyof Lists)[])(
      'in a list of the first message is in no page’s: %s',
      (list) => {
        const record = LISTED[list];
        lists = { ...lists, [list]: [record, { ...record, target: ann }, record] };

        expect(views.viewOf('ann').snapshot()[list]).toEqual([
          { ...record, target: { key: 'k1' } },
        ]);
        expect(views.viewOf('bob').snapshot()[list]).toEqual([]);
      },
    );
  });

  describe('the pages of the views', () => {
    it('are all served by one watch of the channel', () => {
      for (const user of ['ann', 'ann', 'bob']) watching(user);
      views.viewOf('ann').snapshot();

      expect(source.watch).toHaveBeenCalledTimes(1);
    });

    it('that stopped are told no more; another of the same user is', () => {
      const [gone, stays, other] = [watching('ann'), watching('ann'), watching('bob')];
      tell('call', { ...call, target: ann });

      gone.stop();
      tell('settled', { ...settled, target: ann });
      tell('call', { ...call, target: bob });

      expect(gone.told.map(([kind]) => kind)).toEqual(['call']);
      expect(stays.told.map(([kind]) => kind)).toEqual(['call', 'settled']);
      expect(other.told.map(([kind]) => kind)).toEqual(['call']);
    });

    it('are told nothing once the views are closed, their one watch ended', () => {
      const page = watching('ann');
      const [channel] = watchers;

      views.close();
      channel?.call({ ...call, target: ann });

      expect(stopped).toBe(1);
      expect(watchers.size).toBe(0);
      expect(page.told).toEqual([]);
    });
  });
});

describe('the pages of two users with the same keys, messages and call ids', () => {
  useHostedWorlds();

  /** What a user does, with a text of its own, for a kind of message or a list to hold something of it. */
  type Making = (user: HostedUser, world: HostedWorld) => Promise<unknown>;

  const asks: Making = (user, world) => user.asks(world.mark(user.user));
  const answered: Making = async (user, world) => {
    const { id } = await user.asks('Which?');
    await world.cockpit.channel.respond(id, { answer: world.mark(user.user) });
    await settle();
  };
  /** Work taken, and work in line behind it. */
  const worked: Making = async (user, world) => {
    await user.comesForWork();
    await user.handed(world.mark(user.user));
    await user.handed(world.mark(user.user));
  };
  const returned: Making = async (user, world) => {
    await user.comesForWork();
    const { id } = await user.handed(world.mark(user.user));
    await user.returns(id, world.mark(user.user));
  };
  const comes: Making = (user) => user.comesForWork();

  /** How each live message comes about for a user. */
  const LIVE: Record<Exclude<ChannelServerMessage['type'], 'channel'>, Making> = {
    'channel-call': async (user, world) => {
      await user.says(world.mark(user.user));
      await asks(user, world);
    },
    'channel-settled': answered,
    'channel-assignment': returned,
    'channel-presence': comes,
  };

  /** How each part of the first message comes to hold something of a user's. */
  const PARTS: Record<Exclude<keyof ChannelMessage, 'type' | 'epoch' | 'at'>, Making> = {
    pending: asks,
    settled: answered,
    assignments: worked,
    assignmentsSettled: returned,
    presence: comes,
  };

  /** Who comes first is seen both ways: the first one's sent to all, and the last one's. */
  const ORDERS = [
    [BOB, ANN],
    [ANN, BOB],
  ] as const;

  it.each(Object.entries(LIVE))(
    'are each sent exactly what the app was told of its own user, in the order told: %s',
    async (type, make) => {
      for (const order of ORDERS) {
        const world = hostedWorld();
        const users = [
          await hostedUser(world, order[0]),
          await hostedUser(world, order[1]),
        ] as const;
        const pages = [await world.page(order[0]), await world.page(order[1])] as const;
        const from = world.told.length;

        for (const user of [...users, users[0]]) await make(user, world);

        const told = world.told.slice(from);
        for (const [index, { user }] of users.entries()) {
          const live = pages[index]?.live ?? [];
          expect(live).toEqual(messagesFor(told, user));
          expect(live.filter((message) => message.type === type)).not.toEqual([]);
        }
      }
    },
  );

  it.each(Object.entries(PARTS) as [keyof Lists, Making][])(
    'are each told first exactly what stands of its own user, in order: %s',
    async (list, make) => {
      for (const order of ORDERS) {
        const world = hostedWorld();
        const users = [
          await hostedUser(world, order[0]),
          await hostedUser(world, order[1]),
        ] as const;

        for (const user of [...users, users[0]]) await make(user, world);

        for (const { user } of users) {
          const own = standingAfter(messagesFor(world.told, user))[list];
          expect((await firstOf(world, user))[list]).toEqual(own);
          expect(own).not.toEqual([]);
        }
      }
    },
  );

  it('are told first the whole of a channel and no more: two agents of one key, two keys, something in every list', async () => {
    const world = hostedWorld();
    const [ann, bob] = [await hostedUser(world, ANN), await hostedUser(world, BOB)];
    const before = await world.connected(ANN, 'k1');
    await before.call('ask', { question: world.mark(ANN) });
    for (const user of [ann, bob]) {
      await answered(user, world);
      await returned(user, world);
      await worked(user, world);
      await asks(user, world);
    }

    const [first, other] = [await firstOf(world, ANN), await firstOf(world, BOB)];

    expect(first).toStrictEqual({
      type: 'channel',
      epoch: expect.stringMatching(/^[0-9a-f]{12}$/),
      at: new Date().toISOString(),
      ...standingAfter(messagesFor(world.told, ANN)),
    });
    expect(other.epoch).toBe(first.epoch);
    expect(first.pending.map(({ connection }) => connection)).toEqual([
      await connectionOf(world, before),
      await connectionOf(world, ann.works),
    ]);
    expect(first.presence.map(({ target }) => target)).toEqual([{ key: 'k2' }, { key: 'k1' }]);
  });

  /** The two requests of a page that name a thing by its id, with an output no schema of the declaration takes. */
  const ROUTES = {
    [CHANNEL_RESPOND_PATH]: (id: string) => ({ id, output: { answer: 7 } }),
    [CHANNEL_CANCEL_PATH]: (id: string) => ({ id }),
  } as const;
  type Route = keyof typeof ROUTES;

  /** Every id of Ann's a page of Bob's could come by, and some that are no one's. */
  async function idsOfAnn(world: HostedWorld, ann: HostedUser) {
    const { channel } = world.cockpit;
    const forgotten = await ann.asks('Forgotten?');
    await ann.comesForWork();
    const lost = await ann.handed('forgotten');
    await world.cockpit.revoke(ANN);
    await settle();

    const again = await hostedUser(world, ANN);
    const settled = await again.asks('Settled?');
    await channel.respond(settled.id, { answer: 'Hers.' });
    await again.comesForWork();
    const done = await again.handed('done');
    await again.returns(done.id, 'Hers.');
    await again.comesForWork();
    const taken = await again.handed('taken');
    const queued = await again.handed('queued');
    await again.says('Hello.');
    const notice = world.told.at(-1)?.record as unknown as { id: string; connection: string };
    const open = await again.asks('Open?');
    const byRoute = (respond: string, cancel: string) => ({
      [CHANNEL_RESPOND_PATH]: respond,
      [CHANNEL_CANCEL_PATH]: cancel,
    });
    return {
      ann: again,
      open: byRoute(open.id, taken.id),
      settled: byRoute(settled.id, done.id),
      forgotten: byRoute(forgotten.id, lost.id),
      'in line': byRoute(queued.id, queued.id),
      'a notice’s': byRoute(notice.id, notice.id),
      'her connection': byRoute(notice.connection, notice.connection),
    };
  }

  const HERS = ['open', 'settled', 'forgotten', 'in line', 'a notice’s', 'her connection'] as const;
  const NAMED = 'open, with her name beside it';
  const WHAT = [...HERS, 'empty', '__proto__', 'constructor', NAMED] as const;

  it.each(
    (Object.keys(ROUTES) as Route[]).flatMap((route) => WHAT.map((what) => [route, what] as const)),
  )(
    'get for an id of the other’s what an id never known gets, the thing left as it was: %s, %s',
    async (route, what) => {
      const world = hostedWorld();
      const [annAtFirst] = [await hostedUser(world, ANN), await hostedUser(world, BOB)];
      const { ann, ...ids } = await idsOfAnn(world, annAtFirst);
      const id =
        what === 'empty'
          ? ''
          : what === NAMED
            ? ids.open[route]
            : what === '__proto__' || what === 'constructor'
              ? what
              : ids[what][route];
      const standing = { ...(await firstOf(world, ANN)), at: '' };
      const told = world.told.length;
      /** Bob's page sends an id; the answer whole, but for that id. */
      async function answered(sent: string, path: string = route, more: object = {}) {
        const answer = await world.posted(BOB, path, { ...ROUTES[route](sent), ...more });
        const { error } = answer.body as { error: { id: string; message: string } };
        expect(error.id).toBe(sent);
        return {
          status: answer.status,
          headers: answer.headers,
          body: { ...error, id: '', message: error.message.replace(JSON.stringify(sent), '') },
        };
      }

      const names = { user: ANN, owner: ANN, target: { user: ANN, key: 'k1' } };
      const answer =
        what === NAMED
          ? await answered(id, `${route}?user=${encodeURIComponent(ANN)}`, names)
          : await answered(id);

      expect(answer).toEqual(await answered(id.replaceAll(/[a-z0-9]/g, '0')));
      expect(answer).toMatchObject({ status: 404, body: { code: 'unknown-id' } });
      expect(world.told).toHaveLength(told);
      expect({ ...(await firstOf(world, ANN)), at: '' }).toEqual(standing);
      expect(
        (await world.posted(ANN, CHANNEL_CANCEL_PATH, { id: ids.open[CHANNEL_CANCEL_PATH] })).body,
      ).toEqual({ action: 'cancelled', state: 'cancelled' });
      expect(ann.works.target).toEqual({ user: ANN, key: 'k1' });
    },
  );

  it('answer a request of their own, from any browser: once, as its schema has it, and its agent reads it', async () => {
    const world = hostedWorld();
    const ann = await hostedUser(world, ANN);
    const { call, id } = await ann.asks('Which?');
    const answer = { id, output: { answer: world.mark(ANN) } };

    const misfit = await world.posted(ANN, CHANNEL_RESPOND_PATH, { id, output: { answer: 7 } });
    expect([misfit.status, refusalIn(misfit.body)]).toEqual([
      400,
      { code: 'invalid-answer', id, issues: [{ path: ['answer'], message: expect.any(String) }] },
    ]);
    expect(isHeld(call)).toBe(true);

    const taken = await world.posted(ANN, CHANNEL_RESPOND_PATH, answer, {
      cookie: world.cookie(ANN),
    });
    expect([taken.status, taken.body, taken.ended]).toEqual([204, undefined, true]);
    expect(answerTo(call)).toMatchObject({
      content: [{ type: 'text', text: JSON.stringify(answer.output) }],
    });

    const again = await world.posted(ANN, CHANNEL_RESPOND_PATH, answer);
    expect([again.status, refusalIn(again.body)]).toEqual([
      409,
      { code: 'already-settled', id, by: 'app' },
    ]);
  });

  it('cancel an assignment of their own: once, then told how it ended', async () => {
    const world = hostedWorld();
    const ann = await hostedUser(world, ANN);
    await ann.comesForWork();
    const { id } = await ann.handed(world.mark(ANN));

    const cancelled = await world.posted(ANN, CHANNEL_CANCEL_PATH, { id });
    const again = await world.posted(
      ANN,
      CHANNEL_CANCEL_PATH,
      { id },
      { cookie: world.cookie(ANN) },
    );

    expect([cancelled.status, cancelled.body]).toEqual([
      200,
      { action: 'cancelled', state: 'cancelled' },
    ]);
    expect([again.status, again.body]).toEqual([
      200,
      { action: 'nothing-to-cancel', state: 'cancelled' },
    ]);
  });

  it('find three paths of the wire’s and no other, by any method and by a handshake: none assigns', async () => {
    const world = hostedWorld();
    await hostedUser(world, ANN);
    const from = world.told.length;
    const paths = Object.entries(wire).flatMap(([name, path]) =>
      name.endsWith('_PATH') ? [path as string] : [],
    );
    /** What each answers to a `GET`, a `POST` with nothing in its body, and a handshake. */
    const KNOWN: Readonly<Record<string, readonly (number | undefined)[]>> = {
      [FOLLOW_CHANNEL_PATH]: [426, 405, undefined],
      [CHANNEL_RESPOND_PATH]: [405, 400, 404],
      [CHANNEL_CANCEL_PATH]: [405, 400, 404],
    };

    const found: Record<string, unknown> = {};
    for (const path of [...paths, '/channel/assign', '/k1']) {
      const got = await world.posted(ANN, path, undefined, { method: 'GET' });
      const posted = await world.posted(ANN, path, {});
      const page = await world.page(ANN, { path });
      found[path] = [got.status, posted.status, page.refused?.status];
    }

    expect(paths).toEqual(expect.arrayContaining(Object.keys(KNOWN)));
    const all = [...paths, '/channel/assign', '/k1'];
    expect(found).toEqual(
      Object.fromEntries(all.map((path) => [path, KNOWN[path] ?? [404, 404, 404]])),
    );
    expect(world.told).toHaveLength(from);
  });
});
