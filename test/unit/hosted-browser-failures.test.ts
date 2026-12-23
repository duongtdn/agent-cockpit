import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { request } from '../../src/channel/index.ts';
import {
  CHANNEL_CANCEL_PATH,
  CHANNEL_RESPOND_PATH,
  FOLLOW_CHANNEL_PATH,
} from '../../src/shared/wire.ts';
import { QUEST } from '../support/channel-client.ts';
import { eventually } from '../support/eventually.ts';
import { HANDSHAKE, handshakeText } from '../support/handshake-text.ts';
import { type HostedPage, pass, SITE, SITE_HOST } from '../support/hosted-pages.ts';
import {
  ANN,
  BOB,
  type HeldLookup,
  held,
  hostedUser,
  idsOpened,
  messagesFor,
  pendingOf,
  refusalIn,
} from '../support/hosted-users.ts';
import {
  consoleSaid,
  failing,
  HOSTED,
  type HostedWorld,
  hostedWorld,
  PAGES,
  settle,
  useHostedWorlds,
} from '../support/hosted-world.ts';
import { type Loopback, type LoopbackConnection, startLoopback } from '../support/loopback.ts';
import { uncaughtIn } from '../support/uncaught.ts';

/**
 * What fails while a page is served, whom it is told, and that nothing of it
 * ends the process or outlives it. A reset is over a real loopback socket: a
 * pair in memory has none of its own.
 */

useHostedWorlds();

let loopbacks: Loopback[] = [];

afterEach(async () => {
  for (const loopback of loopbacks.splice(0)) await loopback.close();
  loopbacks = [];
});

/** The world's pages on a real server, and what Ann's browser writes to it. */
async function onLoopback(world: HostedWorld) {
  const loopback = await startLoopback(world.cockpit);
  loopbacks.push(loopback);
  const cookie = `session=${world.cookieOf(ANN)}`;
  const own = { host: SITE_HOST, origin: SITE, cookie };
  return {
    loopback,
    handshake: (headers: Record<string, string | undefined> = {}, path = FOLLOW_CHANNEL_PATH) =>
      handshakeText(path, { ...HANDSHAKE, ...own, ...headers }),
    /** A request with a body, of which some may be left out. */
    post(path: string, body: object, sent = 1): string {
      const text = JSON.stringify(body);
      const length = String(Buffer.byteLength(text));
      const head = handshakeText(path, { ...own, 'content-length': length }, 'POST');
      return head + text.slice(0, Math.floor(text.length * sent));
    },
    /** What the next request is answered: the probe of the socket's path. */
    async next() {
      const answer = await loopback.answerTo(handshakeText(FOLLOW_CHANNEL_PATH, own));
      return answer.status;
    },
  };
}

const errorsOf = (world: HostedWorld) => world.errors.map(({ where, cause }) => [where, cause]);

describe('a handshake whose browser resets its connection', () => {
  const thrown = new Error('The sessions are away.');

  /** When it is reset: as the app is handed it, or at a later moment. */
  interface Reset {
    readonly when: string;
    readonly before?: (world: HostedWorld) => unknown;
    readonly headers?: Record<string, string | undefined>;
    readonly path?: string;
    readonly at?: (world: HostedWorld, connection: LoopbackConnection) => void;
    readonly next?: number;
    readonly told?: readonly unknown[];
  }

  let lookup: HeldLookup;

  const RESETS: readonly Reset[] = [
    {
      when: 'while browserUser is out',
      before: (world) => {
        lookup = held(ANN);
        world.signs(world.cookieOf(ANN), lookup.lookup);
      },
      at: (world) => expect(world.browserAsked).toHaveLength(1),
    },
    {
      when: 'as it is refused by a closed cockpit',
      before: (world) => world.cockpit.close(),
      next: 503,
    },
    { when: 'as it is refused for its Host', headers: { host: 'evil.example' } },
    { when: 'as it is refused for its Origin', headers: { origin: 'https://evil.example' } },
    {
      when: 'as it is refused as nobody’s',
      before: (world) => world.signs(world.cookieOf(ANN), () => undefined),
    },
    {
      when: 'as it is refused for a lookup that failed',
      before: (world) => world.signs(world.cookieOf(ANN), failing(thrown)),
      told: [['browserUser', thrown]],
    },
    {
      when: 'as it is refused over the bound of sockets',
      before: async (world) => {
        for (let page = 0; page < PAGES.sockets; page += 1) world.opens(ANN);
        await settle();
      },
      next: 403,
    },
    { when: 'as it is refused for its path', path: '/nope' },
    { when: 'as ws refuses it, with no key', headers: { 'sec-websocket-key': undefined } },
    {
      when: 'once it is open',
      at: (_world, { answer }) => expect(answer?.status).toBe(101),
    },
  ];

  it.each(RESETS)('ends nothing but itself, and leaves nothing: $when', async (reset) => {
    const world = hostedWorld();
    const browser = await onLoopback(world);
    await reset.before?.(world);
    const timers = vi.getTimerCount();

    const found = await uncaughtIn(async () => {
      const connection = await browser.loopback.connect();
      const over = reset.at === undefined ? connection.resetsAsServed() : undefined;
      connection.write(browser.handshake(reset.headers, reset.path));
      await (over ??
        eventually(() => reset.at?.(world, connection)).then(() => connection.reset()));
      lookup?.end();
      await settle();
    });

    expect(found).toEqual([]);
    expect(errorsOf(world)).toEqual(reset.told ?? []);
    expect(vi.getTimerCount()).toBe(timers);
    world.signs(world.cookieOf(ANN), () => ANN);
    expect(await browser.next()).toBe(reset.next ?? 426);
  });
});

/** Opens so many pages of Ann's. */
async function pagesOpen(world: HostedWorld, count: number): Promise<void> {
  const pages = Array.from({ length: count }, () => world.opens(ANN));
  await settle();
  expect(pages.filter(({ open }) => open)).toHaveLength(count);
}

describe('a handshake that ws refuses', () => {
  it.each([
    ['no key', { headers: { 'sec-websocket-key': undefined } }, 400],
    ['a version it does not know', { headers: { 'sec-websocket-version': '12' } }, 400],
    ['a list of subprotocols that is none', { headers: { 'sec-websocket-protocol': ',,' } }, 400],
    ['a method that is not GET', { method: 'POST' }, 405],
  ])(
    'is answered by ws, its connection ended, and takes no place: %s',
    async (_name, given, status) => {
      const world = hostedWorld();
      await pagesOpen(world, PAGES.sockets - 1);
      const timers = vi.getTimerCount();

      const handshake = world.handshake(ANN, given);
      await settle();

      expect([handshake.answer?.status, handshake.over]).toEqual([status, true]);
      expect([vi.getTimerCount(), world.errors]).toEqual([timers, []]);
      expect((await world.page(ANN)).open).toBe(true);
    },
  );
});

describe('a request whose browser resets its connection', () => {
  it.each(['while browserUser is out', 'its body on its way', 'as its answer is written'] as const)(
    'ends nothing but itself: %s',
    async (when) => {
      const world = hostedWorld();
      const browser = await onLoopback(world);
      const { id } = await (await hostedUser(world, ANN)).asks('Which?');
      const lookup = held(ANN);
      if (when === 'while browserUser is out') world.signs(world.cookieOf(ANN), lookup.lookup);
      const answers = () => world.told.filter(({ line }) => line.startsWith('app ask')).length;

      const found = await uncaughtIn(async () => {
        const connection = await browser.loopback.connect();
        const written = new Promise<void>((resolve) => {
          world.onTold = (line) => {
            if (line.startsWith('app ask')) resolve(connection.reset());
          };
        });
        const whole = when !== 'its body on its way';
        const body = { id, output: { answer: 'x' } };
        connection.write(browser.post(CHANNEL_RESPOND_PATH, body, whole ? 1 : 0.5));
        if (when === 'as its answer is written') await written;
        else {
          await eventually(() => expect(world.browserAsked).toHaveLength(1));
          await settle();
          await connection.reset();
        }
        lookup.end();
        await settle();
      });

      expect(found).toEqual([]);
      expect(answers()).toBe(when === 'as its answer is written' ? 1 : 0);
      expect(world.errors).toEqual([]);
      world.signs(world.cookieOf(ANN), () => ANN);
      expect(await browser.next()).toBe(426);
    },
  );
});

/** `QUEST`, its request's answer checked by a function that throws. */
const thrown = new Error('The check broke.');
const BROKEN_CHECK = {
  ...QUEST,
  ask: request({
    description: 'Ask the person a question.',
    input: z.object({ question: z.string() }),
    output: z.object({ answer: z.string() }).refine(() => {
      throw thrown;
    }),
  }),
} as unknown as typeof QUEST;

describe('a request that fails', () => {
  const answer = (id: string) => ({ id, output: { answer: 'x' } });

  it('in the check of its answer is answered 500 with no word of it, the app told once', async () => {
    const world = hostedWorld({ channel: BROKEN_CHECK });
    const { id } = await (await hostedUser(world, ANN)).asks('Which?');

    const failed = await world.posted(ANN, CHANNEL_RESPOND_PATH, answer(id));

    expect([failed.status, failed.body]).toEqual([500, undefined]);
    expect(errorsOf(world)).toEqual([['handler', thrown]]);
    expect(await pendingOf(world, ANN)).toEqual([id]);
  });

  it('because the cockpit closed while its agent was asked for is answered 503, and is no failure', async () => {
    const world = hostedWorld();
    const ann = await hostedUser(world, ANN);
    const { id } = await ann.asks('Which?');
    ann.works.pings = 'never';

    const waits = await world.posted(ANN, CHANNEL_RESPOND_PATH, answer(id));
    expect(waits.status).toBeUndefined();
    await world.cockpit.close();
    await settle();

    expect([waits.status, waits.body, world.errors]).toEqual([503, undefined, []]);
  });

  it('because its agent’s token could not be judged is answered 503, told once, and its request is open: the next answer is taken', async () => {
    const world = hostedWorld();
    const ann = await hostedUser(world, ANN);
    const { id } = await ann.asks('Which?');
    const away = new Error('The tokens are away.');
    ann.works.pings = 'never';
    world.lookups(ann.works.token, failing(away));

    const waits = await world.posted(ANN, CHANNEL_RESPOND_PATH, answer(id));
    await pass(HOSTED.pingWithinMs);

    expect([waits.status, waits.body]).toEqual([503, undefined]);
    expect(errorsOf(world)).toEqual([['authenticate', away]]);
    ann.works.pings = 'at-once';
    world.lookups(ann.works.token, () => ANN);
    expect((await world.posted(ANN, CHANNEL_RESPOND_PATH, answer(id))).status).toBe(204);
  });

  it('by a code of the cockpit’s is answered as that code, the app told nothing', async () => {
    const world = hostedWorld();

    const failed = await world.posted(ANN, CHANNEL_CANCEL_PATH, { id: 'none' });

    expect([failed.status, refusalIn(failed.body), world.errors]).toEqual([
      404,
      { code: 'unknown-id', id: 'none' },
      [],
    ]);
  });
});

describe('a handshake that fails', () => {
  const broken = new Error('The connection broke.');

  it.each([
    ['ws cannot write its answer', 'write', { refused: 500, closed: undefined }],
    ['its first message cannot be sent', 'cork', { refused: undefined, closed: 1011 }],
  ] as const)(
    'is told the app each time it comes again, nothing left of it, and the next page opens: %s',
    async (_name, at, ends) => {
      const world = hostedWorld();
      await hostedUser(world, ANN);
      const timers = vi.getTimerCount();

      for (let time = 1; time <= 2; time += 1) {
        const page = await world.page(ANN, { failsNext: { at, cause: broken } });

        expect(page.messages).toEqual([]);
        expect(page.closed).toBe(ends.closed ?? page.closed);
        expect(page.refused?.status).toBe(ends.refused);
        expect(page.refused?.body).toBeUndefined();
        expect(page.open).toBe(false);
        expect(errorsOf(world)).toEqual(Array(time).fill(['handler', broken]));
        expect(vi.getTimerCount()).toBe(timers);
      }

      const next = await world.page(ANN);
      expect(next.first.presence).toHaveLength(1);
    },
  );
});

describe('what cannot be sent to one open page', () => {
  const broken = new Error('The connection broke.');

  it.each(['a record', 'a ping'] as const)(
    'ends that page alone, the app told once; all else is told every page and the app, in order: %s',
    async (what) => {
      const world = hostedWorld();
      const [ann, bob] = [await hostedUser(world, ANN), await hostedUser(world, BOB)];
      const page = await world.page(ANN);
      const [beside, other] = [await world.page(ANN), await world.page(BOB)];
      const from = world.told.length;
      // A ping carries nothing: its one write is the first thing done of it.
      page.failsNext(broken, what === 'a record' ? 'cork' : 'write');

      if (what === 'a record') await ann.says('The first.');
      else await pass(PAGES.beatMs);
      expect(page.closed).toBe(1011);
      await bob.says('Hello.');
      await ann.says('The next.');

      expect([page.open, page.closed, page.live]).toEqual([false, 1011, []]);
      expect(errorsOf(world)).toEqual([['handler', broken]]);
      const told = world.told.slice(from);
      expect(told.filter(({ line }) => line.startsWith('notice'))).toHaveLength(
        what === 'a record' ? 3 : 2,
      );
      expect(beside.live).toEqual(messagesFor(told, ANN));
      expect(other.live).toEqual(messagesFor(told, BOB));
      expect(consoleSaid()).toEqual([]);
      expect((await world.page(ANN)).open).toBe(true);
    },
  );
});

/** `QUEST`, a question so named one that JSON cannot write. */
const UNWRITABLE = 'unwritable';
const unwritten = {
  toJSON() {
    throw new Error('It cannot be written.');
  },
};
const UNWRITTEN = {
  ...QUEST,
  ask: request({
    description: 'Ask the person a question.',
    input: z.object({
      question: z.string().transform((text) => (text === UNWRITABLE ? unwritten : text)),
    }),
    output: z.object({ answer: z.string() }),
  }),
} as unknown as typeof QUEST;

describe('a call whose input JSON cannot write', () => {
  const linesOfIt = () =>
    consoleSaid().filter((line) => line.some((each) => String(each).includes('ask')));

  it.each(['open as the page comes', 'told while the page is open'] as const)(
    'is left out, all else told, the page open; said once on the console for all of its user’s pages: %s',
    async (when) => {
      const world = hostedWorld({ channel: UNWRITTEN });
      const ann = await hostedUser(world, ANN);
      const early = when === 'open as the page comes';
      if (early) await ann.asks(UNWRITABLE);
      const pages: HostedPage[] = [await world.page(ANN), await world.page(ANN)];
      const from = early ? world.told.length : 0;
      if (!early) await ann.asks(UNWRITABLE);
      const [broken = ''] = idsOpened(world, ANN);
      const { id } = await ann.asks('Which?');
      await world.cockpit.channel.respond(broken, { answer: 'x' });
      await settle();
      pages[0]?.leaves('closed');
      const again = await world.page(ANN);

      expect(world.told.map(({ line }) => line)).toContain(`app ask ${ANN}/k1`);
      for (const page of pages) {
        expect(page.first.pending).toEqual([]);
        const told = messagesFor(world.told.slice(from), ANN).filter(
          (message) => message.type !== 'channel-call' || message.call.id !== broken,
        );
        expect(page.live).toEqual(told.slice(-page.live.length));
        expect(page.live.map(({ type }) => type)).toEqual(['channel-call', 'channel-settled']);
      }
      expect(again.first.pending.map((each) => each.id)).toEqual([id]);
      expect(again.first.settled.map((each) => each.id)).toEqual([broken]);
      expect([pages[1]?.open, again.open]).toEqual([true, true]);
      expect(linesOfIt()).toHaveLength(1);
      expect(world.errors).toEqual([]);
    },
  );
});
