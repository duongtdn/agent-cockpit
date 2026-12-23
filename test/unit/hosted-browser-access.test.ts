import { describe, expect, it, vi } from 'vitest';
import {
  CHANNEL_CANCEL_PATH,
  CHANNEL_RESPOND_PATH,
  FOLLOW_CHANNEL_PATH,
  WIRE_SUBPROTOCOL,
} from '../../src/shared/wire.ts';
import type { InMemoryExchange } from '../support/channel-in-memory.ts';
import type { HandshakeAnswer } from '../support/handshake-text.ts';
import {
  type BrowserLookup,
  OTHER_SITE,
  type PageHandshake,
  type PageRequest,
  pass,
  SITE,
  SITE_HOST,
} from '../support/hosted-pages.ts';
import { ANN, BOB, hostedUser, pendingOf, refusalIn } from '../support/hosted-users.ts';
import { fullPages } from '../support/hosted-weights.ts';
import {
  type HostedWorld,
  hostedWorld,
  isHeld,
  PAGES,
  settle,
  useHostedWorlds,
} from '../support/hosted-world.ts';

/**
 * Who of the browsers is served, and what the others are told: each check
 * alone, and each before the one after it, for a request and for a handshake
 * alike. Each cockpit has the agents' own bounds at other values than the
 * pages', which are no option: one read for the other is seen.
 */

useHostedWorlds();

const LIMIT = { code: 'refused', cause: 'limit' };
const AGENTS_LIMITS = { callBytes: 8 * PAGES.bodyBytes, callsPerUser: 3 };

const worldOf = (origins: readonly string[] = [SITE, OTHER_SITE]) =>
  hostedWorld({ limits: AGENTS_LIMITS, origins });

/** A world whose Ann has a request open, asked by her agent. */
async function asked() {
  const world = worldOf();
  const ann = await hostedUser(world, ANN);
  return { world, ann, ...(await ann.asks('Which?')) };
}
type Asked = Awaited<ReturnType<typeof asked>>;

/** An answer, whole but for the words of its body and for how its connection ends. */
interface Answered {
  readonly status: number | undefined;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

function answeredBy(answer: InMemoryExchange | HandshakeAnswer | undefined): Answered {
  const { connection: _c, 'content-length': _l, ...headers } = answer?.headers ?? {};
  const body = bodyIn(answer?.body);
  return { status: answer?.status, headers, body };
}

/** A body without its message, and without the issues' words. */
function bodyIn(given: unknown): unknown {
  const body = typeof given === 'string' && given !== '' ? JSON.parse(given) : given;
  if (body === undefined || body === '') return undefined;
  const { error } = body as { error?: Record<string, unknown> };
  if (error === undefined) return body;
  const { name, message, issues, ...rest } = error;
  expect([name, typeof message]).toEqual(['CockpitError', 'string']);
  const paths = (issues as { path: unknown }[] | undefined)?.map(({ path }) => path);
  return paths === undefined ? rest : { ...rest, paths };
}

const PLAIN = { 'cache-control': 'no-store' };
const JSON_TOO = { ...PLAIN, 'content-type': 'application/json' };
const nothing = (status: number, headers = {}): Answered => ({
  status,
  headers: { ...PLAIN, ...headers },
  body: undefined,
});
const refused = (status: number, body: object, headers = {}): Answered => ({
  status,
  headers: { ...JSON_TOO, ...headers },
  body,
});

const EVIL = 'https://evil.example';

/** What stops a request, in the order it is checked: how it comes about, and what it is answered. */
interface Stop {
  /** Before the request is sent. */
  readonly before?: (made: Asked) => unknown;
  /** How the request differs. */
  readonly given?: PageRequest;
  readonly path?: string;
  readonly body?: (made: Asked) => object;
  /** Once its body is on its way, the last of it held. */
  readonly meanwhile?: (made: Asked) => unknown;
  readonly answer: Answered;
}

/** Rows named by what stops each. */
const titled = <Name extends string>(rows: readonly (readonly [first: Name, then?: Name])[]) =>
  rows.map(([first, then]) => ({
    first,
    then,
    title: then === undefined ? first : `${first}, and ${then}`,
  }));

/** A user's requests at their bound, each with its body on its way. */
function fillRequests(world: HostedWorld): InMemoryExchange[] {
  return Array.from({ length: PAGES.requests }, () =>
    world.post(ANN, CHANNEL_CANCEL_PATH, { id: 'none' }, { bodyHeld: true }),
  );
}

const REQUEST_STOPS = {
  closed: { before: ({ world }) => world.cockpit.close(), answer: nothing(503) },
  Host: {
    given: { headers: { host: 'evil.example' } },
    answer: refused(403, { code: 'refused', cause: 'host' }),
  },
  Origin: {
    given: { headers: { origin: EVIL } },
    answer: refused(403, { code: 'refused', cause: 'origin' }),
  },
  nobody: {
    before: ({ world }) => world.signs(world.cookieOf(ANN), () => undefined),
    answer: refused(401, { code: 'no-user' }),
  },
  'a lookup that fails': {
    before: ({ world }) =>
      world.signs(world.cookieOf(ANN), () => {
        throw new Error('The sessions are away.');
      }),
    answer: nothing(503),
  },
  '32 requests': {
    before: ({ world }) => {
      fillRequests(world);
      return settle();
    },
    answer: refused(403, { code: 'refused', cause: 'limit' }),
  },
  path: { path: '/nope', answer: nothing(404) },
  method: { given: { method: 'PUT' }, answer: nothing(405, { allow: 'POST' }) },
  'a body too large': {
    given: { declaredLength: PAGES.bodyBytes + 1 },
    answer: nothing(413),
  },
  'revoked meanwhile': {
    meanwhile: ({ world }) => world.cockpit.revoke(ANN),
    answer: { status: 503, headers: { ...JSON_TOO, 'retry-after': '1' }, body: { retry: true } },
  },
  'closed meanwhile': {
    meanwhile: ({ world }) => world.cockpit.close(),
    answer: nothing(503),
  },
  'an unknown id': {
    body: () => ({ id: 'none', output: { answer: 'x' } }),
    answer: refused(404, { code: 'unknown-id', id: 'none' }),
  },
  'an answer that does not fit': {
    body: ({ id }) => ({ id, output: { answer: 7 } }),
    answer: refused(400, { code: 'invalid-answer', id: expect.any(String), paths: [['answer']] }),
  },
} satisfies Record<string, Stop>;
type RequestStop = keyof typeof REQUEST_STOPS;

/** Before each of these, no lookup; before each of the next, no byte of the body. */
const BEFORE_LOOKUP: readonly RequestStop[] = ['closed', 'Host', 'Origin'];
const BEFORE_BODY: readonly RequestStop[] = [
  ...BEFORE_LOOKUP,
  'nobody',
  'a lookup that fails',
  '32 requests',
  'path',
  'method',
  'a body too large',
];

/** Each alone, then each with the one after it. */
const REQUEST_ROWS: readonly (readonly [first: RequestStop, then?: RequestStop])[] = [
  ['closed'],
  ['Host'],
  ['Origin'],
  ['nobody'],
  ['a lookup that fails'],
  ['32 requests'],
  ['path'],
  ['method'],
  ['a body too large'],
  ['an unknown id'],
  ['closed', 'Host'],
  ['Host', 'Origin'],
  ['Origin', 'nobody'],
  ['nobody', 'path'],
  ['a lookup that fails', 'path'],
  ['32 requests', 'path'],
  ['32 requests', 'method'],
  ['path', 'a body too large'],
  ['method', 'a body too large'],
  ['a body too large', 'revoked meanwhile'],
  ['revoked meanwhile', 'an unknown id'],
  ['closed meanwhile', 'an unknown id'],
  ['an unknown id', 'an answer that does not fit'],
];

/** Sends a page's request with all that is to stop it, and gives what came of it. */
async function stoppedBy(stops: readonly Stop[]) {
  const made = await asked();
  const { world, id } = made;
  for (const { before } of stops) await before?.(made);
  const lookups = world.browserAsked.length;
  const asIs = { id, output: { answer: 'x' } };
  const output = stops.some(({ body }) => body?.(made) !== undefined)
    ? Object.assign({}, ...stops.map(({ body }) => body?.(made) ?? {}))
    : asIs;
  // An id nobody has, whatever its answer.
  if (stops.includes(REQUEST_STOPS['an unknown id'])) output.id = 'none';
  const headers = Object.assign({}, ...stops.map(({ given }) => given?.headers ?? {}));
  const exchange = await world.posted(
    ANN,
    stops.find(({ path }) => path !== undefined)?.path ?? CHANNEL_RESPOND_PATH,
    output,
    {
      ...Object.assign({}, ...stops.map(({ given }) => given ?? {})),
      headers,
      bodyHeld: stops.some(({ meanwhile }) => meanwhile !== undefined),
    },
  );
  const pulled = exchange.pulled;
  for (const { meanwhile } of stops) await meanwhile?.(made);
  exchange.release();
  await settle();
  return { ...made, exchange, pulled, lookups: world.browserAsked.length - lookups };
}

describe('a request of a page', () => {
  it.each(titled(REQUEST_ROWS))(
    'is answered for the first check it fails: $title',
    async ({ first, then }) => {
      const stops: Stop[] = [REQUEST_STOPS[first], ...(then ? [REQUEST_STOPS[then]] : [])];

      const { world, call, exchange, pulled, lookups } = await stoppedBy(stops);

      expect(answeredBy(exchange)).toEqual(REQUEST_STOPS[first].answer);
      expect(lookups).toBe(BEFORE_LOOKUP.includes(first) ? 0 : 1);
      if (BEFORE_BODY.includes(first)) expect([pulled, exchange.pulled]).toEqual([0, 0]);
      expect(world.linesSince(0).filter((line) => line.startsWith('app'))).toEqual([]);
      if (then !== 'revoked meanwhile' && !/closed|revoked/.test(first)) {
        expect(isHeld(call)).toBe(true);
      }
    },
  );
});

/** What stops a handshake, in the order it is checked. */
interface HandshakeStop {
  readonly before?: (world: HostedWorld) => unknown;
  readonly given?: PageHandshake;
  readonly answer: Answered;
}

/** What `ws` itself answers a handshake that is none: its own words, no body of ours. */
const BY_WS: Answered = {
  status: 400,
  headers: expect.objectContaining({ 'content-type': 'text/html' }),
  body: undefined,
};

const HANDSHAKE_STOPS = {
  closed: { before: (world) => world.cockpit.close(), answer: nothing(503) },
  Host: {
    given: { headers: { host: 'evil.example' } },
    answer: refused(403, { code: 'refused', cause: 'host' }),
  },
  Origin: {
    given: { headers: { origin: EVIL } },
    answer: refused(403, { code: 'refused', cause: 'origin' }),
  },
  nobody: {
    before: (world) => world.signs(world.cookieOf(ANN), () => undefined),
    answer: refused(401, { code: 'no-user' }),
  },
  'a lookup that fails': {
    before: (world) =>
      world.signs(world.cookieOf(ANN), () => {
        throw new Error('The sessions are away.');
      }),
    answer: nothing(503),
  },
  '32 sockets': {
    before: (world) => {
      for (let page = 0; page < PAGES.sockets; page += 1) world.opens(ANN);
      return settle();
    },
    answer: refused(403, { code: 'refused', cause: 'limit' }),
  },
  '64 MiB waiting': {
    before: async (world) =>
      await fullPages(world, await hostedUser(world, ANN), PAGES.waitingInAll + 1),
    answer: refused(403, { code: 'refused', cause: 'limit' }),
  },
  path: { given: { path: '/nope' }, answer: nothing(404) },
  'no key': { given: { headers: { 'sec-websocket-key': undefined } }, answer: BY_WS },
} satisfies Record<string, HandshakeStop>;
type HandshakeStopName = keyof typeof HANDSHAKE_STOPS;

const HANDSHAKE_ROWS: readonly (readonly [first: HandshakeStopName, then?: HandshakeStopName])[] = [
  ['closed'],
  ['Host'],
  ['Origin'],
  ['nobody'],
  ['a lookup that fails'],
  ['32 sockets'],
  ['64 MiB waiting'],
  ['path'],
  ['no key'],
  ['closed', 'Host'],
  ['Host', 'Origin'],
  ['Origin', 'nobody'],
  ['nobody', 'path'],
  ['a lookup that fails', 'path'],
  ['32 sockets', 'path'],
  ['32 sockets', 'no key'],
  ['path', 'no key'],
];

describe('a handshake of a page', () => {
  it.each(titled(HANDSHAKE_ROWS))(
    'is refused for the first check it fails, its connection ended: $title',
    async ({ first, then }) => {
      const world = worldOf();
      const stops: HandshakeStop[] = [
        HANDSHAKE_STOPS[first],
        ...(then ? [HANDSHAKE_STOPS[then]] : []),
      ];
      for (const { before } of stops) await before?.(world);
      const lookups = world.browserAsked.length;

      const handshake = world.handshake(ANN, {
        ...Object.assign({}, ...stops.map(({ given }) => given ?? {})),
        headers: Object.assign({}, ...stops.map(({ given }) => given?.headers ?? {})),
      });
      await settle();

      const { answer } = HANDSHAKE_STOPS[first];
      if (answer === BY_WS) expect(handshake.answer).toMatchObject({ status: 400 });
      else expect(answeredBy(handshake.answer)).toEqual(answer);
      expect(handshake.over).toBe(true);
      const asks = first === 'closed' || first === 'Host' || first === 'Origin' ? 0 : 1;
      expect(world.browserAsked).toHaveLength(lookups + asks);
    },
  );
});

/** What is done between the sending and the reading of what came of it, given the status so far. */
type During = (status: () => number | undefined) => Promise<void>;

/** Sends what a page sends to come to the operation, and what is answered when it does. */
const REACHES = {
  'a request': {
    async send(world: HostedWorld, given: PageRequest = {}, during: During = async () => {}) {
      const exchange = await world.posted(ANN, CHANNEL_RESPOND_PATH, {}, given);
      await during(() => exchange.status);
      return answeredBy(exchange);
    },
    served: 400,
  },
  'a handshake': {
    async send(world: HostedWorld, given: PageRequest = {}, during: During = async () => {}) {
      const handshake = world.handshake(ANN, {
        ...(given.headers === undefined ? {} : { headers: given.headers }),
        ...(given.cookie === undefined ? {} : { cookie: given.cookie }),
      });
      await settle();
      await during(() => handshake.answer?.status);
      const answer = answeredBy(handshake.answer?.status === 101 ? undefined : handshake.answer);
      const status = handshake.answer?.status;
      // An open page ends with its connection.
      if (status === 101) handshake.leaves('destroyed');
      return { ...answer, status };
    },
    served: 101,
  },
} as const;
const WAYS = Object.values(REACHES);

describe('a refusal', () => {
  const HANDSHAKES = Object.keys(HANDSHAKE_STOPS);
  const WORDS: Partial<Record<RequestStop, RegExp>> = {
    Host: /proxy.*Host/i,
    Origin: /origin/i,
    nobody: /user/i,
    '32 requests': /./,
  };

  it.each([
    'closed',
    'Host',
    'Origin',
    'nobody',
    'a lookup that fails',
    '32 requests',
    'path',
    'method',
    'a body too large',
    'revoked meanwhile',
  ] as const)(
    'says its status, its code and what is to be done, and the same to a handshake: %s',
    async (stop) => {
      const { exchange } = await stoppedBy([REQUEST_STOPS[stop]]);
      expect(answeredBy(exchange)).toEqual(REQUEST_STOPS[stop].answer);
      const words = (exchange.body as { error?: { message: string } } | undefined)?.error?.message;
      const expected = WORDS[stop];
      if (expected === undefined) expect(words).toBeUndefined();
      else expect(words).toMatch(expected);

      if (!HANDSHAKES.includes(stop)) return;
      const world = worldOf();
      const { before, given }: HandshakeStop = HANDSHAKE_STOPS[stop as HandshakeStopName];
      await before?.(world);
      const handshake = world.handshake(ANN, given);
      await settle();
      expect(answeredBy(handshake.answer)).toEqual(REQUEST_STOPS[stop].answer);
      if (words !== undefined) {
        expect(handshake.answer?.body).toEqual(exchange.body);
      }
      expect(handshake.over).toBe(true);
    },
  );

  it('of a probe that passes every check says that the path is a socket’s', async () => {
    const world = worldOf();
    const probe = await world.posted(ANN, FOLLOW_CHANNEL_PATH, undefined, { method: 'GET' });

    expect(answeredBy(probe)).toEqual(nothing(426, { upgrade: 'websocket' }));
  });
});

describe('a probe that sends the page’s own text', () => {
  const PATH = `${FOLLOW_CHANNEL_PATH}?page=0123456789abcdef0123456789abcdef`;
  const probed = (world: HostedWorld, given: PageRequest = {}) =>
    world.posted(ANN, PATH, undefined, { method: 'GET', ...given });

  it('is told whose the page is by now, by the mark of its first message, beside what any is told', async () => {
    const world = worldOf();
    const page = await world.page(ANN, { path: PATH });
    const { viewer } = page.first;
    expect(viewer).toMatch(/^[\w-]{43}$/);

    expect(answeredBy(await probed(world))).toEqual(
      nothing(426, { upgrade: 'websocket', 'cockpit-viewer': viewer }),
    );
    // Another signs in to the same browser: the page's socket stays as it was opened.
    world.signs(world.cookieOf(ANN), () => BOB);
    const now = await probed(world);

    const bobs = await world.page(BOB, { path: PATH });
    expect(now.status).toBe(426);
    expect(now.headers['cockpit-viewer']).toBe(bobs.first.viewer);
    expect(now.headers['cockpit-viewer']).not.toBe(viewer);
    expect(page.open).toBe(true);
  });

  it.each<[string, (world: HostedWorld) => void]>([
    [
      'pages',
      (world) => {
        for (let more = 1; more < PAGES.sockets; more += 1) world.opens(ANN);
      },
    ],
    ['requests being served', fillRequests],
  ])(
    'is told whose the page is by the refusal at the limit of the person’s %s too, which is else as it was',
    async (_of, fill) => {
      const world = worldOf();
      const page = await world.page(ANN, { path: PATH });
      fill(world);
      await settle();

      const refusal = await probed(world);
      const plain = await world.posted(ANN, FOLLOW_CHANNEL_PATH, undefined, { method: 'GET' });

      expect([refusal.status, refusalIn(refusal.body)]).toEqual([403, LIMIT]);
      expect(refusal.headers['cockpit-viewer']).toBe(page.first.viewer);
      const { 'cockpit-viewer': _mark, ...others } = refusal.headers;
      expect(plain.headers).not.toHaveProperty('cockpit-viewer');
      expect([refusal.body, others]).toEqual([plain.body, plain.headers]);
    },
  );

  it('is told of no page at the limit of requests on another path than the socket’s', async () => {
    const world = worldOf();
    fillRequests(world);
    const path = PATH.replace(FOLLOW_CHANNEL_PATH, CHANNEL_CANCEL_PATH);

    const refusal = await world.posted(ANN, path, { id: 'none' });

    expect([refusal.status, refusalIn(refusal.body)]).toEqual([403, LIMIT]);
    expect(refusal.headers).not.toHaveProperty('cockpit-viewer');
  });

  it.each<[string, number, PageRequest, (world: HostedWorld) => unknown]>([
    ['nobody signed in', 401, { cookie: null }, () => {}],
    ['another origin', 403, { headers: { origin: EVIL } }, () => {}],
    [
      'a lookup that fails',
      503,
      {},
      (world) =>
        world.signs(world.cookieOf(ANN), () => {
          throw new Error('The sessions are away.');
        }),
    ],
  ])('is told of no page when it is refused: %s', async (_why, status, given, before) => {
    const world = worldOf();
    before(world);
    await settle();

    const refusal = await probed(world, given);

    expect(refusal.status).toBe(status);
    expect(Object.keys(refusal.headers)).not.toContain('cockpit-viewer');
  });
});

describe('the origin of a page', () => {
  it.each([
    ['the first listed', SITE, SITE_HOST, true],
    ['the second', OTHER_SITE, 'other.example', true],
    ['one with the other’s host', OTHER_SITE, SITE_HOST, true],
    ['none that is known', 'null', SITE_HOST, false],
    ['another port', `${SITE}:8443`, SITE_HOST, false],
    ['another scheme', 'http://quest.example', SITE_HOST, false],
    ['a subdomain beside it', 'https://evil.quest.example', SITE_HOST, false],
    ['a slash after it', `${SITE}/`, SITE_HOST, false],
    ['capitals', 'https://Quest.example', SITE_HOST, false],
    ['two', `${SITE}, ${SITE}`, SITE_HOST, false],
    ['localhost', 'http://localhost:3000', SITE_HOST, false],
    ['the loopback address', 'http://127.0.0.1', SITE_HOST, false],
  ])(
    'is one of the list, as a browser sends it, or it is refused: %s',
    async (_name, origin, host, served) => {
      const world = worldOf();
      const headers = { origin, host };

      for (const way of WAYS) {
        const { status, body } = await way.send(world, { headers });
        expect(status).toBe(served ? way.served : 403);
        if (!served) expect(body).toEqual({ code: 'refused', cause: 'origin' });
      }
      const probe = await world.posted(ANN, FOLLOW_CHANNEL_PATH, undefined, {
        method: 'GET',
        headers,
      });
      expect(probe.status).toBe(served ? 426 : 403);
    },
  );

  it.each([
    ['GET', FOLLOW_CHANNEL_PATH, 426],
    ['GET', CHANNEL_RESPOND_PATH, 405],
    ['GET', CHANNEL_CANCEL_PATH, 405],
    ['GET', '/nope', 404],
    ['HEAD', FOLLOW_CHANNEL_PATH, 403],
    ['POST', CHANNEL_RESPOND_PATH, 403],
    ['PUT', CHANNEL_RESPOND_PATH, 403],
    ['DELETE', CHANNEL_RESPOND_PATH, 403],
    ['OPTIONS', CHANNEL_RESPOND_PATH, 403],
    ['a handshake', FOLLOW_CHANNEL_PATH, 403],
  ])(
    'may be left out of a GET alone, which is then checked on: %s %s, %d',
    async (method, path, status) => {
      const world = worldOf();
      const headers = { origin: undefined };

      if (method === 'a handshake') {
        expect((await REACHES['a handshake'].send(world, { headers })).status).toBe(status);
      } else {
        const answer = await world.posted(ANN, path, undefined, { method, headers });
        expect(answer.status).toBe(status);
      }
      expect(world.browserAsked).toHaveLength(status === 403 ? 0 : 1);
    },
  );
});

describe('the host a page names', () => {
  it.each<[string, Record<string, string | undefined>, boolean]>([
    ['a listed origin’s', { host: SITE_HOST }, true],
    ['the same in capitals', { host: 'QUEST.example' }, true],
    ['the second’s', { host: 'other.example' }, true],
    ['another port', { host: `${SITE_HOST}:8443` }, false],
    ['localhost', { host: 'localhost' }, false],
    ['the loopback address', { host: '127.0.0.1' }, false],
    ['a name under it', { host: `evil.${SITE_HOST}` }, false],
    ['none', { host: undefined }, false],
    [
      'another, a header of a proxy’s naming one',
      { host: 'evil.example', 'x-forwarded-host': SITE_HOST },
      false,
    ],
    [
      'another, the standard header naming one',
      { host: 'evil.example', forwarded: `host=${SITE_HOST}` },
      false,
    ],
  ])(
    'is that of a listed origin, whatever a proxy adds, or it is refused: %s',
    async (_name, headers, served) => {
      const world = worldOf();

      for (const way of WAYS) {
        const { status, body } = await way.send(world, { headers });
        expect(status).toBe(served ? way.served : 403);
        if (!served) expect(body).toEqual({ code: 'refused', cause: 'host' });
      }
    },
  );

  it('is a local one only where its origin is listed, its port with it', async () => {
    const origin = 'http://localhost:3000';
    const world = worldOf([origin]);

    for (const way of WAYS) {
      const listed = await way.send(world, { headers: { origin, host: 'localhost:3000' } });
      const beside = await way.send(world, { headers: { origin, host: 'localhost:3001' } });
      expect([listed.status, beside.status]).toEqual([way.served, 403]);
    }
  });
});

describe('what the app’s browserUser gives', () => {
  const thrown = new Error('The sessions are away.');
  const NOTHING_IN_TIME = 'nothing in time';
  const late = (ms: number) => () =>
    new Promise((resolve) => {
      setTimeout(() => resolve(ANN), ms);
    });
  const NO_ID = /neither a user's id/;

  it.each<[string, BrowserLookup, 'served' | 'nobody' | unknown]>([
    ['undefined', () => undefined, 'nobody'],
    ['null', () => null, 'nobody'],
    ['an empty text', () => '', NO_ID],
    ['a text of 257 characters', () => 'u'.repeat(257), NO_ID],
    ['a number', () => 7, NO_ID],
    [
      'a throw',
      () => {
        throw thrown;
      },
      thrown,
    ],
    ['a rejection', () => Promise.reject(thrown), thrown],
    ['nothing for 10 seconds', late(PAGES.lookupMs + 1), NOTHING_IN_TIME],
    ['an id at once', () => ANN, 'served'],
    ['an id by a promise', async () => ANN, 'served'],
    ['an id just before 10 seconds', late(PAGES.lookupMs - 1), 'served'],
    ['an id of 256 characters', () => 'u'.repeat(256), 'served'],
  ])(
    'is whose the page is, or nobody, or a failure of the app’s: %s',
    async (_name, lookup, comes) => {
      for (const way of WAYS) {
        const world = worldOf();
        const cookie = world.cookieOf(ANN);
        world.signs(cookie, lookup);

        const answer = await way.send(world, {}, async (status) => {
          await pass(PAGES.lookupMs - 1);
          if (comes === NOTHING_IN_TIME) {
            expect([status(), world.errors]).toEqual([undefined, []]);
          }
          // To the bound, then past what comes after it.
          await pass(1);
          if (comes === NOTHING_IN_TIME) expect(world.errors).toHaveLength(1);
          await pass(PAGES.lookupMs);
        });

        expect(world.browserAsked).toHaveLength(1);
        expect(world.browserAsked[0]?.request.headers.cookie).toContain(cookie);
        if (comes === 'served') expect(answer.status).toBe(way.served);
        else if (comes === 'nobody') {
          expect(answer).toEqual(refused(401, { code: 'no-user' }));
        } else expect(answer).toEqual(nothing(503));
        if (comes === 'served' || comes === 'nobody') {
          expect(world.errors).toEqual([]);
          continue;
        }
        expect(world.errors).toHaveLength(1);
        const [error] = world.errors;
        expect(error).toMatchObject({ code: 'internal-failure', where: 'browserUser' });
        expect(error?.message).toBe(
          "The app's browserUser failed for a page's request: whose it is, is not known.",
        );
        if (comes === thrown) expect(error?.cause).toBe(thrown);
        else if (comes === NO_ID) {
          expect(error?.cause).toMatchObject({ message: expect.stringMatching(NO_ID) });
        } else {
          expect(error?.cause).toMatchObject({ message: expect.stringMatching(/10 seconds/) });
        }
      }
    },
  );
});

describe('each path of a page', () => {
  it.each([
    [FOLLOW_CHANNEL_PATH, 'GET', 426, undefined],
    [CHANNEL_RESPOND_PATH, 'POST', 400, undefined],
    [CHANNEL_CANCEL_PATH, 'POST', 400, undefined],
    [FOLLOW_CHANNEL_PATH, 'POST', 405, 'GET'],
    [CHANNEL_RESPOND_PATH, 'GET', 405, 'POST'],
    [CHANNEL_CANCEL_PATH, 'DELETE', 405, 'POST'],
  ])('takes its method, and says it to another: %s %s, %d', async (path, method, status, allow) => {
    const world = worldOf();

    const answer = await world.posted(ANN, path, method === 'POST' ? {} : undefined, { method });

    expect([answer.status, answer.headers.allow]).toEqual([status, allow]);
  });

  it('takes a handshake with the wire’s own subprotocol chosen', async () => {
    const world = worldOf();
    const handshake = world.handshake(ANN);
    await settle();

    expect(handshake.answer).toMatchObject({
      status: 101,
      headers: { 'sec-websocket-protocol': WIRE_SUBPROTOCOL },
    });
  });
});

describe('the body of a page’s request', () => {
  /** An answer to a request, spaces after it up to a size. */
  const answerOf = (id: string, bytes?: number): string =>
    JSON.stringify({ id, output: { answer: 'x' } }).padEnd(bytes ?? 0, ' ');

  it('is taken up to 1 MiB, whatever the agents’ own bound', async () => {
    const { world, id } = await asked();

    const answer = await world.posted(ANN, CHANNEL_RESPOND_PATH, undefined, {
      text: answerOf(id, PAGES.bodyBytes),
    });

    expect([answer.status, answer.pulled]).toEqual([204, PAGES.bodyBytes]);
  });

  it('is refused 413 one byte over: not read when it is declared so, read no further when it comes', async () => {
    const { world, id } = await asked();
    const declared = await world.posted(ANN, CHANNEL_RESPOND_PATH, undefined, {
      text: answerOf(id, PAGES.bodyBytes + 1),
      declaredLength: PAGES.bodyBytes + 1,
    });
    expect([declared.status, declared.pulled]).toEqual([413, 0]);

    const text = answerOf(id, PAGES.bodyBytes);
    const comes = await world.posted(ANN, CHANNEL_RESPOND_PATH, undefined, { openBody: text });
    expect(comes.status).toBeUndefined();
    comes.push(' ');
    await settle();
    expect(comes.status).toBe(413);
    comes.push(' ');
    await settle();
    expect(comes.pulled).toBe(PAGES.bodyBytes + 1);
    expect(await pendingOf(world, ANN)).toEqual([id]);
  });

  it('is waited for 30 seconds, then refused 408; whole just before, it is served', async () => {
    const { world, id } = await asked();
    const [late, justInTime] = [0, 1].map(() =>
      world.post(ANN, CHANNEL_RESPOND_PATH, JSON.parse(answerOf(id)), { bodyHeld: true }),
    ) as [InMemoryExchange, InMemoryExchange];

    await pass(PAGES.bodyMs - 1);
    expect(late.status).toBeUndefined();
    justInTime.release();
    await settle();
    expect(justInTime.status).toBe(204);
    await pass(1);
    expect(late.status).toBe(408);
  });

  it('is refused 500 when something of the app’s read it before, the app told how to mount the cockpit', async () => {
    const { world, id } = await asked();

    const answer = await world.posted(ANN, CHANNEL_RESPOND_PATH, undefined, {
      text: answerOf(id),
      parsed: true,
    });

    expect(answeredBy(answer)).toEqual(nothing(500));
    expect(world.errors.map(({ where, message }) => [where, message])).toEqual([
      [
        'handler',
        "The body of a request was read before it reached the cockpit: mount the cockpit's handlers ahead of any body parser.",
      ],
    ]);
    expect(await pendingOf(world, ANN)).toEqual([id]);
  });

  it.each([
    ['no JSON', '{', []],
    ['no id', '{"output":{"answer":"x"}}', ['id']],
  ])('is refused 400 with its issues when it does not fit: %s', async (_name, text, path) => {
    const { world, id } = await asked();

    const answer = await world.posted(ANN, CHANNEL_RESPOND_PATH, undefined, { text });

    expect(answeredBy(answer)).toEqual(refused(400, { code: 'invalid-arguments', paths: [path] }));
    expect(await pendingOf(world, ANN)).toEqual([id]);
  });
});

describe('the connection of a request that is refused', () => {
  const refusedWith = (world: HostedWorld, given: PageRequest = {}) =>
    world.posted(
      ANN,
      CHANNEL_RESPOND_PATH,
      { id: 'none' },
      {
        bodyHeld: true,
        ...given,
        headers: { origin: EVIL },
      },
    );

  it('ends a second after the answer while its body is on its way, that the answer be read', async () => {
    const world = worldOf();
    const timers = vi.getTimerCount();
    const answer = await refusedWith(world);
    const leaves = await refusedWith(world);

    expect(answer.headers.connection).toBe('close');
    expect(bodyIn(answer.body)).toEqual({ code: 'refused', cause: 'origin' });
    expect([answer.ended, vi.getTimerCount()]).toEqual([false, timers + 2]);
    leaves.close();
    await settle();
    expect(vi.getTimerCount()).toBe(timers + 1);

    await pass(PAGES.refusedBodyMs - 1);
    expect([answer.ended, answer.requestDestroyed]).toEqual([false, false]);
    await pass(1);
    expect([answer.ended, answer.requestDestroyed]).toEqual([true, true]);
    expect([answer.pulled, vi.getTimerCount()]).toEqual([0, timers]);
  });

  it('is kept, its answer over at once, where no body is on its way: a GET’s, and one read whole', async () => {
    const world = worldOf();
    const timers = vi.getTimerCount();

    const answers = [
      await world.posted(ANN, FOLLOW_CHANNEL_PATH, undefined, { method: 'GET' }),
      await world.posted(ANN, FOLLOW_CHANNEL_PATH, undefined, {
        method: 'GET',
        headers: { origin: EVIL },
      }),
      await world.posted(BOB, CHANNEL_CANCEL_PATH, { id: 'none' }),
    ];

    expect(answers.map(({ status, ended }) => [status, ended])).toEqual([
      [426, true],
      [403, true],
      [404, true],
    ]);
    for (const { headers } of answers) expect(headers.connection).toBeUndefined();
    expect(vi.getTimerCount()).toBe(timers);
  });
});
