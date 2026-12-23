import { describe, expect, it, vi } from 'vitest';
import {
  ANN,
  BOB,
  connectedPage,
  DELAYS_MS,
  expectAllLost,
  expectEnded,
  type FollowedPage,
  followedPage,
  holdsBob,
  MINUTE,
  type PageRequest,
  pass,
  QUESTION_MS,
  SECOND,
  SOCKET,
  settled,
  useFollowedPages,
} from '../support/followed-page.ts';
import {
  AGAIN,
  limitOf,
  NOBODIES,
  NOBODY,
  NOBODY_BY_A_PROXY,
  type Reply,
  TELLS_NOTHING,
  whose,
} from '../support/page-answers.ts';
import {
  all,
  CONNECTED,
  type FirstMessage,
  firstMessage,
  liveMessages,
  OF_ANN,
  type Told,
} from '../support/page-records.ts';

/**
 * Whose a hosted page is: its first user's, for as long as it is open. The
 * browser is used by two people, one after the other, or by nobody; what the
 * page is told, and what it sends, is looked at in every order of the two.
 */

useFollowedPages();

const CALLS = ['respond', 'cancel'] as const;
type Call = (typeof CALLS)[number];

/** What each call is answered when it is served. */
const served = ({ url }: Pick<PageRequest, 'url'>): Reply =>
  url.endsWith('/respond')
    ? { status: 204 }
    : { status: 200, body: '{"action":"cancelled","state":"cancelled"}' };

const errorsOf = (told: readonly Told[]) => told.filter(([handler]) => handler === 'error');
const withoutErrors = (told: readonly Told[]) => told.filter(([handler]) => handler !== 'error');

/** Holds that both calls are sent, and served. */
async function expectServed(page: FollowedPage): Promise<void> {
  for (const what of CALLS) {
    const [before, sent] = [page.posted.length, page.sends(what)];
    await settled();
    expect(page.posted).toHaveLength(before + 1);
    const request = page.posted.at(-1) as PageRequest;
    await request.answers(served(request));
    expect(sent.outcome).toBe('resolved');
  }
}

/** Holds that both calls reject `no-user`, and that nothing was sent. */
async function expectRefused(page: FollowedPage): Promise<void> {
  const before = page.requests.length;
  for (const what of CALLS) {
    const sent = page.sends(what);
    await settled();
    expect(sent.outcome).toBe('no-user');
  }
  expect(page.requests).toHaveLength(before);
}

describe('the page’s own text', () => {
  it('is 32 hex digits in the address of its socket, the same at each connection, another for another client, and in nothing else it asks', async () => {
    const page = await connectedPage();
    const { text } = page;
    expect(text).toMatch(/^[0-9a-f]{32}$/);
    expect(page.socket.url).toBe(`${SOCKET}?page=${text}`);

    await page.reconnects(ANN);
    expect(page.socket.url).toBe(`${SOCKET}?page=${text}`);
    page.stops();
    page.follows();
    expect(page.socket.url).toBe(`${SOCKET}?page=${text}`);
    await expectServed(page);

    expect(page.posted.map(({ url, body }) => `${url} ${body}`).join()).not.toContain(text);
    page.stops();
    const other = followedPage();
    expect(other.text).toMatch(/^[0-9a-f]{32}$/);
    expect(other.text).not.toBe(text);
  });
});

describe('a page whose browser another person signs in to', () => {
  const NO_USER = 'no-user';
  /** An order of who is signed in at each connection: what is told, by lines, an error by its code. */
  type Order = (page: FollowedPage) => Promise<unknown>;
  const linesOf = (page: FollowedPage) =>
    page.told.map((line) => (line[0] === 'error' ? (line[1] as { code: string }).code : line));

  it('is theirs from the start when they signed in before its first connection', async () => {
    const page = followedPage();
    page.isBobs = true;

    await page.connects(BOB);

    expect(page.told).toEqual([...all(BOB), CONNECTED]);
    expect(holdsBob(page)).toBe(true);
  });

  it.each<[string, Order, unknown[], 'served' | 'ended']>([
    [
      'nobody before any first message, then Ann',
      async (page) => {
        await page.cannotOpen(NOBODY);
        await page.retries(DELAYS_MS[0]);
        await page.connects(ANN);
      },
      [NO_USER, ...all(ANN), CONNECTED],
      'served',
    ],
    [
      'Ann, then Bob at a reconnection',
      async (page) => {
        await page.connects(ANN);
        await page.reconnects(BOB);
      },
      [...all(ANN), CONNECTED, NO_USER],
      'ended',
    ],
    [
      'Ann, Bob, Ann, a connection of Bob’s between',
      async (page) => {
        await page.connects(ANN);
        await page.reconnects(BOB);
        page.socket.deliver(firstMessage(ANN));
        page.socket.closeWith(1000);
        await pass(MINUTE);
      },
      [...all(ANN), CONNECTED, NO_USER],
      'ended',
    ],
    [
      'Ann, Bob, Ann, no connection of Bob’s',
      async (page) => {
        await page.connects(ANN);
        await page.reconnects(ANN);
      },
      [...all(ANN), CONNECTED, CONNECTED],
      'served',
    ],
    [
      'Ann, nobody, Bob',
      async (page) => {
        await page.connects(ANN);
        await page.drops();
        await page.cannotOpen(NOBODY);
        await page.retries(DELAYS_MS[1]);
        await page.connects(BOB);
      },
      [...all(ANN), CONNECTED, NO_USER, NO_USER],
      'ended',
    ],
    [
      'Ann, then Bob on a server started anew',
      async (page) => {
        await page.connects(ANN);
        await page.reconnects(BOB, { restarted: true });
      },
      [...all(ANN), CONNECTED, NO_USER],
      'ended',
    ],
  ])('is told this, exactly: %s', async (_order, happens, told, then) => {
    const page = followedPage();

    await happens(page);

    expect(linesOf(page)).toEqual(told);
    if (then === 'ended') await expectEnded(page);
    else await expectServed(page);
    expect(holdsBob(page)).toBe(false);
  });

  it('is told what a server started anew no longer knows, then that it is connected, when Ann is still who is signed in', async () => {
    const page = await connectedPage();
    const before = page.told.length;

    await page.reconnects(ANN, { restarted: true });

    expectAllLost(page.told.slice(before));
  });

  it('is over at once: its calls reject and nothing is sent, its socket is closed and no other opened, no timer is left', async () => {
    const page = await connectedPage();
    page.reply = (request) => (request.method === 'POST' ? served(request) : undefined);

    await page.reconnects(BOB);

    await expectEnded(page);
  });

  it('is told nothing by the answer that explains a failed socket, on its way as the page is ended', async () => {
    const page = await connectedPage();
    page.shown.focuses();
    await page.drops();
    const explains = await page.cannotOpen();
    const [question] = page.asked;
    await question?.answers(whose(BOB));
    await expectEnded(page);

    await explains.answers(NOBODY);

    await expectEnded(page);
    expect(page.errors).toEqual(['no-user']);
  });

  it('gives a follower added after the end nothing and opens nothing: `no-user` is told again, once for each', async () => {
    const page = await connectedPage();
    await page.reconnects(BOB);
    const { opened } = page;

    const late = page.follows();
    await settled();

    expect(page.errors).toEqual(['no-user', 'no-user', 'no-user', 'no-user', 'no-user']);
    const told = page.told.length;
    page.stops();
    await pass(MINUTE);
    expect(late).toEqual([]);
    expect(page.told).toHaveLength(told);
    expect(page.opened).toBe(opened);
    expect(page.requests).toEqual([]);
  });

  it('is given nothing more of the ended socket before it closes: no live message, no first message of either', async () => {
    const page = await connectedPage();
    await page.reconnects(BOB);
    const told = page.told.length;

    for (const message of [
      ...liveMessages(BOB),
      ...liveMessages(ANN),
      firstMessage(ANN),
      firstMessage(BOB),
    ]) {
      page.socket.deliver(message);
    }
    await settled();

    expect(page.told).toHaveLength(told);
  });

  const NONE: FirstMessage = { viewer: null };
  describe.each([
    ['at a reconnection', false],
    ['with a 401 between', true],
  ])('compares the marks as they are, %s', (_when, isRefusedBetween) => {
    it.each<[string, FirstMessage, FirstMessage, 'ends' | 'goes on']>([
      ['a mark, then none', {}, NONE, 'ends'],
      ['none, then a mark', NONE, {}, 'ends'],
      ['none, and none', NONE, NONE, 'goes on'],
    ])('%s', async (_marks, before, after, outcome) => {
      const page = followedPage();
      await page.connects(ANN, before);
      await page.drops();
      if (isRefusedBetween) {
        await page.cannotOpen(NOBODY);
        await page.retries(DELAYS_MS[1]);
      }
      const told = page.told.length;

      await page.connects(ANN, after);

      if (outcome === 'ends') {
        expect(errorsOf(page.told.slice(told))).toHaveLength(1);
        expect(withoutErrors(page.told.slice(told))).toEqual([]);
        await expectEnded(page);
      } else expect(page.told.slice(told)).toEqual([CONNECTED]);
    });
  });

  it('is still the first person’s once everyone stopped following: the next connection, another’s, ends it', async () => {
    const page = await connectedPage();
    page.stops();
    const told = page.told.length;

    page.follows();
    await page.connects(BOB);

    expect(page.told.slice(told).map(([handler]) => handler)).toEqual(['error']);
    await expectEnded(page);
  });

  it('is told no time by the other’s first message, nor that it is connected', async () => {
    const page = await connectedPage();
    const ahead = () => page.client.serverTime().getTime() - Date.now();
    const before = ahead();

    await page.reconnects(BOB, { at: new Date(Date.now() + 9 * MINUTE).toISOString() });

    expect(ahead()).toBe(before);
    expect(page.connections).toBe(1);
    await expectEnded(page);
  });
});

describe('a socket that does not open', () => {
  it.each<[string, Reply]>([
    ['the path lets through', whose(ANN)],
    ['no mark', whose(undefined)],
    ...TELLS_NOTHING.filter(([name]) => !name.startsWith('503')),
    ...NOBODIES,
  ])('is told of by its path, never with the page’s own text: %s', async (_name, why) => {
    const page = await connectedPage();
    await page.drops();

    await page.cannotOpen(why);

    const errors = errorsOf(page.told);
    expect(errors).toHaveLength(1);
    expect(JSON.stringify(page.told)).not.toContain(page.text);
    if (why !== 'no network' && why.status === 426) {
      expect(page.errors).toEqual(['unreachable']);
      expect(JSON.stringify(errors)).toContain('/follow/channel');
    }
  });

  it.each([
    ['the answer', whose(BOB)],
    ['the refusal at the limit of pages', limitOf(BOB)],
  ])('ends the page when %s that explains it carries another’s mark', async (_what, why) => {
    const page = await connectedPage();
    await page.drops();

    await page.cannotOpen(why);

    expect(page.errors).toEqual(['no-user']);
    await expectEnded(page);
  });

  it('is told of as refused at the limit of the person’s own pages, and tried again', async () => {
    const page = await connectedPage();
    await page.drops();

    await page.cannotOpen(limitOf(ANN));

    expect(errorsOf(page.told)).toEqual([
      ['error', expect.objectContaining({ code: 'refused', cause: 'limit' })],
    ]);
    await page.retries(DELAYS_MS[1]);
    await page.connects(ANN);
    expect(page.connections).toBe(2);
  });

  it.each<[string, Reply | undefined, string]>([
    ['no answer', undefined, 'unreachable'],
    ['a body that never ends', { status: 403, hangs: true }, 'unreachable'],
    ['a 401 whose body never ends', { status: 401, hangs: true }, 'no-user'],
  ])('is explained for 15 seconds at most, then tried again: %s', async (_what, why, code) => {
    const page = await connectedPage();
    await page.drops();
    const explains = await page.cannotOpen(why);
    await pass(QUESTION_MS - 1);
    expect([page.errors, page.opened, explains.aborted]).toEqual([[], 2, false]);

    await pass(1);

    expect([page.errors, page.opened, explains.aborted]).toEqual([[code], 2, true]);
    await page.retries(DELAYS_MS[1]);
    await page.connects(ANN);
    expect(page.connections).toBe(2);
  });

  it('has every call rejected as a 401 arrives, its body still to come', async () => {
    const page = await connectedPage();
    await page.drops();

    await page.cannotOpen({ status: 401, hangs: true });

    const sent = page.sends('respond');
    await settled();
    expect(sent.outcome).toBe('no-user');
    expect(page.posted).toEqual([]);
  });

  it.each<[string, Reply | undefined]>([
    ['unanswered', undefined],
    ['its body still to come', { status: 401, hangs: true }],
  ])('leaves no timer once the last follower stops: %s', async (_where, why) => {
    const page = await connectedPage();
    await page.drops();
    const explains = await page.cannotOpen(why);

    page.stops();

    expect([explains.aborted, vi.getTimerCount()]).toEqual([true, 0]);
    await pass(QUESTION_MS);
    expect([page.errors, page.opened]).toEqual([[], 2]);
  });

  it.each(Array.from({ length: 8 }, (_none, turns) => turns))(
    'leaves no refusal behind by a 401 that arrives as the last follower stops: the page is as it was at the stop, %i turns after',
    async (turns) => {
      const page = await connectedPage();
      await page.drops();
      const explains = await page.cannotOpen();

      void explains.answers(NOBODY);
      for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
      page.stops();
      const [atTheStop, told] = [page.sends('respond'), page.told.length];
      await settled();
      const later = page.sends('respond');
      await settled();

      expect(later.outcome).toBe(atTheStop.outcome);
      expect(page.told).toHaveLength(told);
    },
  );

  it('is `unreachable` with the page’s own mark, and tried again', async () => {
    const page = await connectedPage();
    await page.drops();

    await page.cannotOpen(whose(ANN));

    expect(page.errors).toEqual(['unreachable']);
    await page.retries(DELAYS_MS[1]);
    await page.connects(ANN);
    expect(page.connections).toBe(2);
  });

  it.each<[string, readonly Reply[], string[]]>([
    ['at once', [whose(BOB)], ['unreachable']],
    ['after a 401', [NOBODY, whose(BOB)], ['no-user', 'unreachable']],
  ])(
    'does not make the page of whom it names before any first message: %s',
    async (_when, answers, errors) => {
      const page = followedPage();
      for (const [index, answer] of answers.entries()) {
        await page.cannotOpen(answer);
        await page.retries(DELAYS_MS[index] as number);
      }

      await page.connects(ANN);

      expect(page.errors).toEqual(errors);
      expect(withoutErrors(page.told)).toEqual([...all(ANN), CONNECTED]);
    },
  );

  it.each(NOBODIES)('says that nobody is signed in by any 401: %s', async (_name, nobody) => {
    const page = followedPage();
    await page.cannotOpen(nobody);
    expect(page.errors).toEqual(['no-user']);
    await expectRefused(page);

    await page.retries(DELAYS_MS[0]);
    await page.connects(ANN);

    expect(withoutErrors(page.told)).toEqual([...all(ANN), CONNECTED]);
  });

  it('is `unreachable` after a refusal too, with the page’s own mark, and the page is refused still', async () => {
    const page = await connectedPage();
    await page.drops();
    await page.cannotOpen(NOBODY);
    await page.retries(DELAYS_MS[1]);

    await page.cannotOpen(whose(ANN));

    expect(page.errors).toEqual(['no-user', 'unreachable']);
    await expectRefused(page);
    await page.retries(DELAYS_MS[2]);
    await page.connects(ANN);
    await expectServed(page);
  });
});

/** Brings a page into each state from the one where it follows. */
const LEAVES = {
  following: async () => {},
  down: async (page: FollowedPage) => {
    await page.drops();
  },
  refused: async (page: FollowedPage) => {
    await page.drops();
    await page.cannotOpen(NOBODY);
  },
  ended: async (page: FollowedPage) => {
    await page.reconnects(BOB);
  },
  stopped: async (page: FollowedPage) => {
    page.stops();
  },
} as const;
type Left = keyof typeof LEAVES;

describe('a call sent while the page follows', () => {
  const ANSWERS: [string, Reply, string][] = [
    ['taken', { status: 204 }, 'resolved'],
    [
      'refused',
      {
        status: 404,
        body: JSON.stringify({
          error: { name: 'CockpitError', code: 'unknown-id', message: 'None.', id: 'r' },
        }),
      },
      'unknown-id',
    ],
    ['nobody signed in', NOBODY, 'no-user'],
    ['a proxy’s 401', NOBODY_BY_A_PROXY, 'unreachable'],
  ];
  it.each(
    (Object.keys(LEAVES) as Left[]).flatMap((left) =>
      ANSWERS.map(([name, reply, outcome]) => ({ left, name, reply, outcome })),
    ),
  )(
    'ends as the server says and changes nothing else, the page $left by then: $name',
    async ({ left, reply, outcome }) => {
      const page = await connectedPage();
      const sent = page.sends('respond');
      await settled();
      await LEAVES[left](page);
      const [told, opened, asked] = [page.told.length, page.opened, page.asked.length];
      expect(sent.outcome).toBe('under way');

      await page.posted[0]?.answers(reply);

      expect(sent.outcome).toBe(outcome);
      expect([page.told.length, page.opened, page.asked.length]).toEqual([told, opened, asked]);
      if (left !== 'following') return;
      page.socket.deliver(liveMessages(ANN)[0] as string);
      expect(page.told.at(-1)).toEqual(['say', OF_ANN.notice]);
      await expectServed(page);
    },
  );
});

describe('a call the server asks to be made again', () => {
  const refusedWithNoMark = async (page: FollowedPage) => {
    await page.cannotOpen(NOBODY);
  };
  type Row = [
    when: string,
    begins: () => Promise<FollowedPage>,
    before: (page: FollowedPage) => Promise<unknown>,
    after: (page: FollowedPage) => Promise<unknown>,
  ];
  const nothing = async () => {};
  const REFUSED: Row[] = [
    ['ended in its wait', connectedPage, nothing, LEAVES.ended],
    ['refused in its wait', connectedPage, nothing, LEAVES.refused],
    ['refused in its wait, no mark yet', async () => followedPage(), nothing, refusedWithNoMark],
    ['ended before the server asked', connectedPage, LEAVES.ended, nothing],
    ['refused before', connectedPage, LEAVES.refused, nothing],
    ['refused before, no mark yet', async () => followedPage(), refusedWithNoMark, nothing],
    [
      'refused before, and stopped since',
      connectedPage,
      async (page) => {
        await LEAVES.refused(page);
        page.stops();
      },
      nothing,
    ],
    [
      'refused with no mark, and stopped since',
      async () => followedPage(),
      async (page) => {
        await refusedWithNoMark(page);
        page.stops();
      },
      nothing,
    ],
  ];

  it.each(CALLS.flatMap((what) => REFUSED.map((row) => [what, ...row] as const)))(
    'rejects `no-user` at once and is sent no more, no timer left: %s, the page %s',
    async (what, _when, begins, before, after) => {
      const page = await begins();
      const sent = page.sends(what);
      await settled();
      await before(page);
      const answered = page.posted[0]?.answers(AGAIN);
      await after(page);
      await answered;

      expect(sent.outcome).toBe('no-user');
      page.stops();
      expect(vi.getTimerCount()).toBe(0);
      await pass(MINUTE);
      expect(page.posted).toHaveLength(1);
    },
  );

  const SENT: [string, () => Promise<FollowedPage>][] = [
    ['idle', async () => followedPage([], { follows: false })],
    ['connecting', async () => followedPage()],
    ['following', connectedPage],
    [
      'down',
      async () => {
        const page = await connectedPage();
        await page.drops();
        return page;
      },
    ],
    [
      'stopped',
      async () => {
        const page = await connectedPage();
        page.stops();
        return page;
      },
    ],
  ];
  it.each(CALLS.flatMap((what) => SENT.map((row) => [what, ...row] as const)))(
    'is sent once more after a second where nothing refuses it: %s, the page %s',
    async (what: Call, _state, begins) => {
      const page = await begins();
      const sent = page.sends(what);
      await settled();
      await page.posted[0]?.answers(AGAIN);

      await pass(SECOND - 1);
      expect(page.posted).toHaveLength(1);
      await pass(1);
      expect(page.posted).toHaveLength(2);
      const again = page.posted[1] as PageRequest;
      expect(again.body).toBe(page.posted[0]?.body);
      await again.answers(served(again));

      expect(sent.outcome).toBe('resolved');
    },
  );
});

describe('a call begun', () => {
  it.each<[string, () => Promise<FollowedPage>]>([
    ['idle', async () => followedPage([], { follows: false })],
    ['connecting', async () => followedPage()],
    [
      'down',
      async () => {
        const page = await connectedPage();
        await page.drops();
        return page;
      },
    ],
    [
      'stopped',
      async () => {
        const page = await connectedPage();
        page.stops();
        return page;
      },
    ],
  ])('is sent, the page %s', async (_state, begins) => {
    await expectServed(await begins());
  });

  it.each([
    ['the page had connected, and follows still', true, false],
    ['the page had connected, and everyone stopped since', true, true],
    ['the page never had, and follows still', false, false],
    ['the page never had, and everyone stopped since', false, true],
  ])(
    'rejects `no-user` and is not sent once nobody was signed in, until a first message comes: %s',
    async (_name, hadConnected, stopped) => {
      const page = hadConnected ? await connectedPage() : followedPage();
      if (hadConnected) await page.drops();
      await page.cannotOpen(NOBODY);
      if (stopped) page.stops();

      await expectRefused(page);

      if (stopped) page.follows();
      else await page.retries(DELAYS_MS[hadConnected ? 1 : 0]);
      await expectRefused(page);
      await page.connects(ANN);
      await expectServed(page);
    },
  );

  it.each(NOBODIES)(
    'refuses no other by a 401 of its own, on a page that never followed: %s',
    async (_name, nobody) => {
      const page = followedPage([], { follows: false });
      const sent = page.sends('respond');
      await settled();
      await page.posted[0]?.answers(nobody);
      expect(sent.outcome).toBe(nobody === NOBODY ? 'no-user' : 'unreachable');

      await expectServed(page);
      expect(page.told).toEqual([]);
    },
  );
});

describe('followers that come and go while the page is not connected', () => {
  interface Unconnected {
    readonly begins: () => Promise<FollowedPage>;
    /** What one that joins is given at once. */
    readonly joined: Told[];
    readonly hasMark: boolean;
    readonly isRefused: boolean;
    /** Which wait of the stream's comes next. */
    readonly delay: number;
  }
  const STATES: [string, Unconnected][] = [
    [
      'connecting',
      {
        begins: async () => followedPage(),
        joined: [],
        hasMark: false,
        isRefused: false,
        delay: 0,
      },
    ],
    [
      'down',
      {
        begins: async () => {
          const page = await connectedPage();
          await page.drops();
          return page;
        },
        joined: all(ANN),
        hasMark: true,
        isRefused: false,
        delay: 1,
      },
    ],
    [
      'refused, once it had connected',
      {
        begins: async () => {
          const page = await connectedPage();
          await page.drops();
          await page.cannotOpen(NOBODY);
          await page.retries(DELAYS_MS[1]);
          return page;
        },
        joined: [],
        hasMark: true,
        isRefused: true,
        delay: 2,
      },
    ],
    [
      'refused before it ever had',
      {
        begins: async () => {
          const page = followedPage();
          await page.cannotOpen(NOBODY);
          await page.retries(DELAYS_MS[0]);
          return page;
        },
        joined: [],
        hasMark: false,
        isRefused: true,
        delay: 1,
      },
    ],
  ];

  it.each(STATES)(
    'one that joins is given what last stood, or nothing: %s',
    async (_state, { begins, joined }) => {
      const page = await begins();
      const { opened } = page;

      const late = page.follows();
      await settled();

      expect(late).toEqual(joined);
      expect(page.opened).toBe(opened);
      await page.connects(ANN);
      expect(late).toEqual(all(ANN));
    },
  );

  it.each(STATES)(
    'the last that stops closes the socket and leaves no timer, and what comes late tells nothing: %s',
    async (_state, { begins }) => {
      const page = await begins();
      const { socket } = page;
      const [told, opened, asked] = [page.told.length, page.opened, page.asked.length];

      page.stops();

      expect(socket.closedByPage).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      socket.accept();
      for (const late of [firstMessage(ANN), firstMessage(BOB), ...liveMessages(ANN)]) {
        socket.deliver(late);
      }
      socket.closeWith(1000);
      await pass(MINUTE);
      expect([page.told.length, page.opened, page.asked.length]).toEqual([told, opened, asked]);
    },
  );

  it.each(
    STATES.flatMap(([state, given]) =>
      (
        [
          ['nobody', NOBODY],
          ['another person', whose(BOB)],
          ['no network', 'no network'],
        ] as [string, Reply][]
      ).map(([name, why]) => ({ state, name, why, ...given })),
    ),
  )(
    'the answer that explains a failed socket tells nothing once the last stopped: $state, $name',
    async ({ begins, why }) => {
      const page = await begins();
      const explains = await page.cannotOpen();
      const told = page.told.length;
      page.stops();

      await explains.answers(why);
      await pass(MINUTE);

      expect(page.told).toHaveLength(told);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(STATES)(
    'one that follows again is given nothing before a first message, and the page is whose it was: %s',
    async (_state, { begins, hasMark, isRefused }) => {
      const page = await begins();
      page.stops();
      const told = page.told.length;

      const again = page.follows();
      await settled();
      expect(again).toEqual([]);
      if (isRefused) await expectRefused(page);
      // Another's: the page is theirs where it was nobody's yet.
      page.isBobs = !hasMark;
      await page.connects(BOB);

      if (hasMark) {
        expect(page.told.slice(told).map(([handler]) => handler)).toEqual(['error']);
        await expectEnded(page);
      } else expect(page.told.slice(told)).toEqual([...all(BOB), CONNECTED]);
    },
  );

  it.each(STATES)(
    'one that follows again is given all once its own user connects, and calls are sent: %s',
    async (_state, { begins }) => {
      const page = await begins();
      page.stops();
      const told = page.told.length;

      page.follows();
      await page.connects(ANN);

      expect(page.told.slice(told)).toEqual([...all(ANN), CONNECTED]);
      await expectServed(page);
    },
  );

  it('one that joins a page followed again, which was told nothing since, is given nothing', async () => {
    const page = await connectedPage();
    page.stops();
    page.follows();

    expect(page.follows()).toEqual([]);
  });
});

describe('on(‘connected’)', () => {
  it('is called with nothing, once at each connection, after every follower had all of its first message', async () => {
    const page = followedPage();
    await page.connects(ANN);
    expect(page.told).toEqual([...all(ANN), CONNECTED]);

    await page.reconnects(ANN, { restarted: true });

    expectAllLost(page.told.slice(all(ANN).length + 1));
  });

  it('is stopped by the function it returns, one subscription at a time, though a handler was given twice', async () => {
    const page = await connectedPage();
    let calls = 0;
    const handler = () => {
      calls += 1;
    };
    const stops = [page.client.on('connected', handler), page.client.on('connected', handler)];

    await page.reconnects(ANN);
    expect(calls).toBe(2);
    stops[0]?.();
    await page.reconnects(ANN);
    expect(calls).toBe(3);
    stops[1]?.();
    await page.reconnects(ANN);
    expect(calls).toBe(3);
  });

  it('goes on past a handler that throws: it is said on the console, the others are called, and the next message is given', async () => {
    const page = followedPage();
    const failure = new Error('The app’s own.');
    page.client.on('connected', () => {
      throw failure;
    });
    let calls = 0;
    page.client.on('connected', () => {
      calls += 1;
    });

    await page.connects(ANN);
    page.socket.deliver(liveMessages(ANN)[0] as string);

    expect(console.error).toHaveBeenCalledExactlyOnceWith(
      'agent-cockpit: a handler of the app threw:',
      failure,
    );
    expect(calls).toBe(1);
    expect(page.told.at(-1)).toEqual(['say', OF_ANN.notice]);
  });

  it('is not called for the connection there is when it is added, nor for a second follower of it', async () => {
    const page = await connectedPage();
    let calls = 0;
    page.client.on('connected', () => {
      calls += 1;
    });
    page.follows();
    await settled();
    expect([calls, page.connections]).toEqual([0, 1]);

    await page.reconnects(ANN);
    expect([calls, page.connections]).toEqual([1, 2]);
  });

  it('opens no stream by itself', async () => {
    const page = followedPage([], { follows: false });
    page.client.on('connected', () => {});

    await pass(MINUTE);

    expect(page.opened).toBe(0);
  });

  it.each<[string, Reply]>([
    ['refused', NOBODY],
    ['failed', 'no network'],
    ['let through and not opened', whose(ANN)],
  ])('is not called after a connection that was %s', async (_how, why) => {
    const page = await connectedPage();
    await page.drops();
    page.socket.accept();
    page.socket.drop();
    await page.retries(DELAYS_MS[1]);

    await page.cannotOpen(why);

    expect(page.connections).toBe(1);
  });

  it('is not called when the last follower stopped within that first message', async () => {
    const page = followedPage([], { follows: false });
    const stop = page.client.channel.follow('ask', () => stop());

    await page.connects(ANN);

    expect(page.socket.closedByPage).toBe(true);
    expect(page.connections).toBe(0);
  });
});
