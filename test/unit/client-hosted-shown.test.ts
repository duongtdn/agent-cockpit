import { describe, expect, it, vi } from 'vitest';
import {
  ANN,
  ASKED,
  BOB,
  connectedPage,
  DELAYS_MS,
  expectAllLost,
  expectEnded,
  type FollowedPage,
  followedPage,
  MINUTE,
  type PageRequest,
  pass,
  QUESTION_MS,
  SECOND,
  settled,
  type ToldError,
  useFollowedPages,
} from '../support/followed-page.ts';
import {
  limitOf,
  NOBODIES,
  NOBODY,
  type Reply,
  TELLS_NOTHING,
  whose,
} from '../support/page-answers.ts';
import { all, CONNECTED, firstMessage, liveMessages } from '../support/page-records.ts';

/**
 * A hosted page shown again: it asks whose it is by now, by a request that
 * carries the browser's cookie of that moment, and acts on what it is
 * answered. An event is a tab chosen (`shows`) or a window given the focus.
 */

useFollowedPages();

const EVENTS = [
  ['shown', (page: FollowedPage) => page.shown.shows()],
  ['given the focus', (page: FollowedPage) => page.shown.focuses()],
] as const;

/** How long each wait of a question is that no answer told, one after another. */
const WAITS_MS = [1, 2, 4, 8, 16, 30, 30].map((seconds) => seconds * SECOND);

/** The question on its way, the last asked. */
const question = (page: FollowedPage): PageRequest => page.asked.at(-1) as PageRequest;

/** Has a page ask, once, by an event; the question is held. */
async function asks(page: FollowedPage): Promise<PageRequest> {
  const before = page.asked.length;
  page.shown.focuses();
  await settled();
  expect(page.asked).toHaveLength(before + 1);
  return question(page);
}

/** Holds that nothing more is asked for a minute. */
async function expectNoneAsked(page: FollowedPage): Promise<void> {
  const before = page.asked.length;
  await pass(MINUTE);
  expect(page.asked).toHaveLength(before);
}

/** Has the page refused, its person signed out as its socket failed; the next socket is on its way. */
async function refusedAtASocket(page: FollowedPage, failures: 0 | 1): Promise<void> {
  await page.cannotOpen(NOBODY);
  await page.retries(DELAYS_MS[failures]);
}

describe('a page shown again', () => {
  it.each(EVENTS)('asks once at its socket’s own path, by a plain GET: %s', async (_how, event) => {
    const page = await connectedPage();
    expect(page.requests).toEqual([]);

    event(page);
    await settled();

    expect(page.requests).toHaveLength(1);
    expect(question(page).method).toBe('GET');
    expect(question(page).url).toBe(`${ASKED}?page=${page.text}`);
    expect(question(page).url).toBe(page.socket.url.replace(/^wss:/, 'https:'));
    expect(question(page).body).toBeUndefined();
  });

  it('asks nothing as it is hidden, and at most two questions for one return to its tab, the second once the first is answered', async () => {
    const page = await connectedPage();
    page.shown.hides();
    await expectNoneAsked(page);
    expect(page.asked).toEqual([]);

    page.shown.shows();
    page.shown.focuses();
    await settled();
    expect(page.asked).toHaveLength(1);
    await question(page).answers(whose(ANN));
    expect(page.asked).toHaveLength(2);
    await question(page).answers(whose(ANN));

    await expectNoneAsked(page);
    expect(page.asked).toHaveLength(2);
  });

  it.each<[string, Reply]>([
    ['its own mark', whose(ANN)],
    ['no mark, by a server that gives none', whose(undefined)],
    ['its own mark, at the limit of the person’s pages', limitOf(ANN)],
  ])('goes on as it was when it is answered %s', async (_what, reply) => {
    const page = await connectedPage();
    const told = page.told.length;

    await (await asks(page)).answers(reply);

    await expectNoneAsked(page);
    expect(page.told).toHaveLength(told);
    expect(page.socket.closedByPage).toBe(false);
    expect(page.opened).toBe(1);
  });

  it.each([
    ['', whose(BOB)],
    [', at the limit of that person’s pages', limitOf(BOB)],
  ])(
    'is ended by another’s mark%s: told `no-user` once, its socket closed, for good',
    async (_at, reply) => {
      const page = await connectedPage();
      const told = page.told.length;

      await (await asks(page)).answers(reply);

      expect(page.told.slice(told).map(([handler]) => handler)).toEqual(['error']);
      for (const message of [firstMessage(BOB), ...liveMessages(BOB), firstMessage(ANN)]) {
        page.socket.deliver(message);
      }
      await expectEnded(page);
      const late = page.follows();
      expect(late).toEqual([]);
      expect(page.opened).toBe(1);
    },
  );
});

describe('an event while a question is on its way', () => {
  it.each([['its own mark', whose(ANN)], ['no mark', whose(undefined)], ...TELLS_NOTHING])(
    'has it asked once more, at once and once whatever came, after %s',
    async (_answer, reply) => {
      const page = await connectedPage();
      const first = await asks(page);
      page.shown.shows();
      page.shown.focuses();
      await settled();
      expect(page.asked).toHaveLength(1);

      await first.answers(reply);

      expect(page.asked).toHaveLength(2);
      // No wait goes on beside it.
      await pass(QUESTION_MS - SECOND);
      expect(page.asked).toHaveLength(2);
      await question(page).answers(whose(ANN));
      await expectNoneAsked(page);
      expect(page.errors).toEqual([]);
    },
  );

  it('is remembered after a 401: nothing is asked until the next first message, then one question', async () => {
    const page = await connectedPage();
    const first = await asks(page);
    page.shown.focuses();

    await first.answers(NOBODY);

    expect(page.asked).toHaveLength(1);
    await page.retries(DELAYS_MS[0]);
    expect(page.asked).toHaveLength(1);
    await page.connects(ANN);
    expect(page.asked).toHaveLength(2);
    await question(page).answers(whose(ANN));
    await expectNoneAsked(page);
  });

  it('is of no use after another’s mark: nothing is asked again', async () => {
    const page = await connectedPage();
    const first = await asks(page);
    page.shown.focuses();

    await first.answers(whose(BOB));

    await expectEnded(page);
    expect(page.asked).toHaveLength(1);
  });

  it.each(EVENTS)(
    'has one that waits to be asked again asked at once, in its place, the waits growing on: %s',
    async (_how, event) => {
      const page = await connectedPage();
      await (await asks(page)).answers({ status: 500 });
      await pass(SECOND / 2);

      event(page);
      await settled();
      expect(page.asked).toHaveLength(2);
      await pass(SECOND);
      expect(page.asked).toHaveLength(2);

      await question(page).answers({ status: 500 });
      await pass(2 * SECOND - 1);
      expect(page.asked).toHaveLength(2);
      await pass(1);
      expect(page.asked).toHaveLength(3);
      await question(page).answers(whose(ANN));
      await expectNoneAsked(page);
    },
  );
});

describe('a question answered that nobody is signed in', () => {
  it.each(NOBODIES)(
    'has `no-user` told once, the socket closed and given no more, and the stream tried again: %s',
    async (_who, nobody) => {
      const page = await connectedPage();
      const { socket } = page;
      const told = page.told.length;

      await (await asks(page)).answers(nobody);

      expect(page.errors).toEqual(['no-user']);
      expect(page.told).toHaveLength(told + 1);
      if (nobody === NOBODY) {
        const [, error] = page.told.at(-1) ?? [];
        expect((error as ToldError).message).toBe('The app knows no user here.');
      }
      expect(socket.closedByPage).toBe(true);
      for (const message of liveMessages(ANN)) socket.deliver(message);
      socket.closeWith(1000);
      expect(page.told).toHaveLength(told + 1);

      await page.retries(DELAYS_MS[0]);
      await page.cannotOpen(nobody);
      expect(page.errors).toEqual(['no-user', 'no-user']);
      expect(page.opened).toBe(2);
      await page.retries(DELAYS_MS[1]);
      expect(page.opened).toBe(3);

      const before = page.told.length;
      await page.connects(ANN, { restarted: true });
      expectAllLost(page.told.slice(before));
    },
  );

  it('keeps whose the page is: another person who signs in then ends it', async () => {
    const page = await connectedPage();
    await (await asks(page)).answers(NOBODY);
    await page.retries(DELAYS_MS[0]);

    await page.connects(BOB);

    expect(page.errors).toEqual(['no-user', 'no-user']);
    await expectEnded(page);
  });

  it('has every call rejected unsent until the next first message', async () => {
    const page = await connectedPage();
    await (await asks(page)).answers(NOBODY);

    for (const what of ['respond', 'cancel'] as const) {
      const sent = page.sends(what);
      await settled();
      expect(sent.outcome).toBe('no-user');
    }

    expect(page.posted).toEqual([]);
    expect(page.follows()).toEqual([]);
  });
});

describe('a 401 whose body never ends', () => {
  const UNENDING: Reply = { status: 401, hangs: true };

  it('counts as it arrives: the socket is closed and calls reject at once, `no-user` is told once the question is given up, then the stream is tried again', async () => {
    const page = await connectedPage();
    const { socket } = page;
    const told = page.told.length;
    const asked = await asks(page);
    await pass(QUESTION_MS - SECOND);

    await asked.answers(UNENDING);

    expect(socket.closedByPage).toBe(true);
    for (const message of liveMessages(ANN)) socket.deliver(message);
    for (const what of ['respond', 'cancel'] as const) {
      const sent = page.sends(what);
      await settled();
      expect(sent.outcome).toBe('no-user');
    }
    expect(page.posted).toEqual([]);
    await pass(SECOND - 1);
    expect(page.told).toHaveLength(told);
    await pass(1);
    expect(page.errors).toEqual(['no-user']);
    expect(page.told).toHaveLength(told + 1);
    expect(asked.aborted).toBe(true);
    expect(page.opened).toBe(1);
    await page.retries(DELAYS_MS[0]);
    await page.connects(ANN);
    expect(page.connections).toBe(2);
    await expectNoneAsked(page);
  });

  it('tells nothing, and leaves no timer, once the last follower stopped', async () => {
    const page = await connectedPage();
    const asked = await asks(page);
    await asked.answers(UNENDING);
    const told = page.told.length;

    page.stops();

    expect([asked.aborted, vi.getTimerCount()]).toEqual([true, 0]);
    await expectNoneAsked(page);
    expect(page.told).toHaveLength(told);
    expect(page.opened).toBe(1);
  });

  it('has a look meanwhile remembered: one question right after the next first message', async () => {
    const page = await connectedPage();
    await (await asks(page)).answers(UNENDING);
    page.shown.focuses();
    await pass(QUESTION_MS);
    await page.retries(DELAYS_MS[0]);
    expect(page.asked).toHaveLength(1);

    await page.connects(ANN);

    expect(page.asked).toHaveLength(2);
    await question(page).answers(whose(ANN));
  });
});

describe('a question whose answer does not tell whose the page is', () => {
  it.each(TELLS_NOTHING)(
    'is asked again after 1, 2, 4, 8, 16, 30 and 30 seconds, nothing told, until one tells: %s',
    async (_what, reply) => {
      const page = await connectedPage();
      const told = page.told.length;
      await asks(page);
      for (const [index, wait] of WAITS_MS.entries()) {
        await question(page).answers(reply);
        await pass(wait - 1);
        expect(page.asked).toHaveLength(index + 1);
        await pass(1);
        expect(page.asked).toHaveLength(index + 2);
      }

      await question(page).answers(whose(ANN));
      await expectNoneAsked(page);
      await (await asks(page)).answers(reply);
      const before = page.asked.length;
      await pass(SECOND);

      expect(page.asked).toHaveLength(before + 1);
      expect(page.told).toHaveLength(told);
      expect(page.opened).toBe(1);
    },
  );

  it('is given up after 15 seconds with no answer, and asked again a second later; an answer that comes all the same is ignored', async () => {
    const page = await connectedPage();
    page.goesOn = true;
    const told = page.told.length;
    const first = await asks(page);

    await pass(QUESTION_MS - 1);
    expect([first.aborted, page.asked.length]).toEqual([false, 1]);
    await pass(1);
    expect([first.aborted, page.asked.length]).toEqual([true, 1]);
    await pass(SECOND - 1);
    expect(page.asked).toHaveLength(1);
    await pass(1);
    expect(page.asked).toHaveLength(2);
    await first.answers(whose(BOB));

    expect(page.told).toHaveLength(told);
    expect(page.socket.closedByPage).toBe(false);
    // The second is as the first was: given up in its turn, and asked again after 2 seconds.
    await pass(QUESTION_MS + 2 * SECOND);
    expect(page.asked).toHaveLength(3);
    await question(page).answers(whose(ANN));
    await expectNoneAsked(page);
  });
});

describe('a page hidden', () => {
  it('asks no more while it is, and at once as it is shown', async () => {
    const page = await connectedPage();
    await (await asks(page)).answers({ status: 500 });

    page.shown.hides();
    await expectNoneAsked(page);
    page.shown.shows();
    await settled();

    expect(page.asked).toHaveLength(2);
  });

  it('is not asked about again when its question ends with no answer that tells', async () => {
    const page = await connectedPage();
    const first = await asks(page);
    page.shown.hides();

    await first.answers({ status: 500 });

    await expectNoneAsked(page);
  });

  it.each<[string, () => Promise<FollowedPage>, (page: FollowedPage) => Promise<unknown>]>([
    [
      'a question was on its way',
      async () => {
        const page = await connectedPage();
        await asks(page);
        return page;
      },
      (page) => question(page).answers(whose(ANN)),
    ],
    ['it was connecting', async () => followedPage(), (page) => page.connects(ANN)],
    [
      'its stream was down',
      async () => {
        const page = await connectedPage();
        await page.drops();
        return page;
      },
      (page) => page.connects(ANN),
    ],
    [
      'it was refused',
      async () => {
        const page = await connectedPage();
        await page.drops();
        await refusedAtASocket(page, 1);
        return page;
      },
      (page) => page.connects(ANN),
    ],
    [
      'it was refused before it ever connected',
      async () => {
        const page = followedPage();
        await refusedAtASocket(page, 0);
        return page;
      },
      (page) => page.connects(ANN),
    ],
  ])('forgets that it was shown before: %s', async (_when, begins, goesOn) => {
    const page = await begins();
    const before = page.asked.length;
    page.shown.shows();
    page.shown.focuses();
    page.shown.hides();

    await goesOn(page);

    expect(page.asked).toHaveLength(before);
    await expectNoneAsked(page);
  });
});

describe('a question and the end of what it was asked beside', () => {
  const STANDS = [
    ['on its way', undefined],
    ['waiting to be asked again', { status: 500 }],
  ] as const;

  it.each(STANDS)('leaves no timer once the last follower stops: %s', async (_where, reply) => {
    const page = await connectedPage();
    page.goesOn = true;
    const first = await asks(page);
    if (reply !== undefined) await first.answers(reply);
    const told = page.told.length;

    page.stops();

    expect(vi.getTimerCount()).toBe(0);
    if (reply === undefined) {
      expect(first.aborted).toBe(true);
      await first.answers(whose(BOB));
    }
    await expectNoneAsked(page);
    expect(page.told).toHaveLength(told);
  });

  it.each(STANDS)(
    'leaves no timer once the page is another’s, and tells it once: %s',
    async (where, reply) => {
      const page = await connectedPage();
      const first = await asks(page);
      if (reply !== undefined) await first.answers(reply);

      // On its way still, over a connection that drops and comes back as another's.
      await page.reconnects(BOB);
      await expectEnded(page);
      if (where === 'on its way') await first.answers(whose(BOB));

      await expectEnded(page);
      expect(page.errors).toEqual(['no-user']);
    },
  );

  it('drops its wait as the stream does: nothing is asked while it is down, nor after it is back', async () => {
    const page = await connectedPage();
    await (await asks(page)).answers({ status: 500 });

    await page.drops();
    expect(vi.getTimerCount()).toBe(0);
    await expectNoneAsked(page);
    await page.connects(ANN);

    await expectNoneAsked(page);
    expect(page.errors).toEqual([]);
  });

  const DOWN: [string, (page: FollowedPage) => Promise<unknown>, string[]][] = [
    ['the stream is down', (page) => page.drops(), []],
    [
      'the page is refused',
      async (page) => {
        await page.drops();
        await refusedAtASocket(page, 1);
      },
      ['no-user'],
    ],
  ];
  it.each(
    DOWN.flatMap(([state, goes, errors]) =>
      [
        ['its own mark', whose(ANN)] as const,
        ['no mark', whose(undefined)] as const,
        ...TELLS_NOTHING,
        ...NOBODIES,
      ].map(([answer, reply]) => ({ state, goes, errors, answer, reply })),
    ),
  )(
    'tells nothing and is not asked again by its answer once $state: $answer',
    async ({ goes, errors, reply }) => {
      const page = await connectedPage();
      const first = await asks(page);
      await goes(page);
      const [told, asked, opened] = [page.told.length, page.asked.length, page.opened];

      await first.answers(reply);

      expect(vi.getTimerCount()).toBe(0);
      await pass(MINUTE);
      expect([page.told.length, page.asked.length, page.opened]).toEqual([told, asked, opened]);
      expect(page.errors).toEqual(errors);
      await page.connects(ANN);
      expect(page.asked).toHaveLength(asked);
      expect(page.connections).toBe(2);
    },
  );

  it.each(DOWN)(
    'ends the page all the same by another’s mark once %s',
    async (_state, goes, errors) => {
      const page = await connectedPage();
      const first = await asks(page);
      await goes(page);

      await first.answers(whose(BOB));

      expect(page.errors).toEqual([...errors, 'no-user']);
      await expectEnded(page);
    },
  );

  it.each(DOWN)(
    'an event then asks nothing, and one question is asked right after the page is connected, however many there were: %s',
    async (_state, goes) => {
      const page = await connectedPage();
      await goes(page);
      const before = page.asked.length;
      page.shown.shows();
      page.shown.focuses();
      page.shown.shows();
      await settled();
      expect(page.asked).toHaveLength(before);
      const askedAt: number[] = [];
      page.client.on('connected', () => void askedAt.push(page.asked.length));

      await page.connects(ANN);

      expect(askedAt).toEqual([before]);
      expect(page.asked).toHaveLength(before + 1);
      await question(page).answers(whose(BOB));
      await expectEnded(page);
      expect(page.asked).toHaveLength(before + 1);
    },
  );
});

describe('a page not connected yet', () => {
  it('asks nothing, and leaves no timer, when its last follower stops as it is told that it is connected', async () => {
    const page = await connectedPage();
    await page.drops();
    page.shown.shows();
    page.client.on('connected', () => page.stops());

    await page.connects(ANN);

    expect(page.connections).toBe(2);
    expect(page.requests).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    await expectNoneAsked(page);
  });

  it.each([
    ['connecting', async () => followedPage()],
    [
      'refused',
      async () => {
        const page = followedPage();
        await refusedAtASocket(page, 0);
        return page;
      },
    ],
  ] as const)(
    'asks nothing, and one question right after its first message, however often it was shown: %s',
    async (_state, begins) => {
      const page = await begins();
      const before = page.asked.length;
      page.shown.shows();
      page.shown.focuses();
      page.shown.focuses();
      await settled();
      expect(page.asked).toHaveLength(before);

      await page.connects(ANN);

      expect(page.asked).toHaveLength(before + 1);
      await question(page).answers(whose(ANN));
      await expectNoneAsked(page);
    },
  );

  it('is held back by no question asked before everyone stopped: one that is due is asked right after the first message, and the late answer to the old one ignored', async () => {
    const page = await connectedPage();
    page.goesOn = true;
    const old = await asks(page);
    page.stops();
    page.follows();
    page.shown.shows();
    await page.connects(ANN);
    const told = page.told.length;
    expect(page.asked).toHaveLength(2);

    await old.answers(whose(BOB));

    expect(page.told).toHaveLength(told);
    expect(page.socket.closedByPage).toBe(false);
    expect(page.asked).toHaveLength(2);
    await question(page).answers(whose(ANN));
    await expectNoneAsked(page);
  });

  it('is not kept from asking by a question of before everyone stopped that is never answered', async () => {
    const page = await connectedPage();
    page.goesOn = true;
    await asks(page);
    page.stops();
    page.follows();
    await page.connects(ANN);

    page.shown.focuses();
    await settled();

    expect(page.asked).toHaveLength(2);
    await question(page).answers(whose(ANN));
    await expectNoneAsked(page);
  });
});

describe('a question that outlives its connection', () => {
  /** A page connected again, a question of before that still on its way. */
  async function outlived(): Promise<{ page: FollowedPage; old: PageRequest; told: number }> {
    const page = await connectedPage();
    const old = await asks(page);
    await page.reconnects(ANN);
    expect(page.asked).toHaveLength(1);
    return { page, old, told: page.told.length };
  }

  it.each([['its own mark', whose(ANN)], ['no mark', whose(undefined)], ...TELLS_NOTHING])(
    'does nothing, and is not asked again, by %s',
    async (_answer, reply) => {
      const { page, old, told } = await outlived();

      await old.answers(reply);

      await expectNoneAsked(page);
      expect(page.told).toHaveLength(told);
      expect(page.socket.closedByPage).toBe(false);
    },
  );

  it('ends the page by another’s mark', async () => {
    const { page, old } = await outlived();

    await old.answers(whose(BOB));

    expect(page.errors).toEqual(['no-user']);
    await expectEnded(page);
  });

  it.each(NOBODIES)(
    'is asked anew by a 401, which was so before the connection: nothing is told and the socket stays: %s',
    async (_who, nobody) => {
      const { page, old, told } = await outlived();

      await old.answers(nobody);

      expect(page.asked).toHaveLength(2);
      expect(page.told).toHaveLength(told);
      expect(page.socket.closedByPage).toBe(false);
      await question(page).answers(whose(ANN));
      await expectNoneAsked(page);
    },
  );

  it.each([
    ['its own mark', whose(ANN)],
    ['a 401', NOBODY],
    ['no answer that tells', { status: 503 }],
  ] as const)(
    'holds back the one a page shown while it was down is due, which is asked once, after %s',
    async (_answer, reply) => {
      const page = await connectedPage();
      const old = await asks(page);
      await page.drops();
      page.shown.shows();
      await page.connects(ANN);
      expect(page.asked).toHaveLength(1);

      await old.answers(reply);

      expect(page.asked).toHaveLength(2);
      await question(page).answers(whose(ANN));
      await expectNoneAsked(page);
      expect(page.errors).toEqual([]);
    },
  );

  it('holds it back no longer than 15 seconds when it is never answered', async () => {
    const page = await connectedPage();
    page.goesOn = true;
    const old = await asks(page);
    await page.drops();
    page.shown.shows();
    await page.connects(ANN);

    await pass(QUESTION_MS - DELAYS_MS[0] - 1);
    expect([old.aborted, page.asked.length]).toEqual([false, 1]);
    await pass(1);

    expect([old.aborted, page.asked.length]).toEqual([true, 2]);
    await question(page).answers(whose(ANN));
    await old.answers(whose(BOB));
    await expectNoneAsked(page);
    expect(page.errors).toEqual([]);
  });
});

describe('where there is nothing to be shown', () => {
  it.each([
    ['no document', ['document']],
    ['no window', ['window']],
    ['neither', ['document', 'window']],
  ] as const)('the page is followed as any, and never asks: %s', async (_what, without) => {
    const page = followedPage(without);
    await page.connects(ANN);
    expect(page.told).toEqual([...all(ANN), CONNECTED]);
    page.shown.shows();
    page.shown.focuses();

    await page.reconnects(ANN);
    page.shown.shows();
    page.shown.focuses();
    await page.reconnects(ANN, { restarted: true });
    await pass(MINUTE);

    const later = page.told.slice(all(ANN).length);
    expect(later.slice(0, 2)).toEqual([CONNECTED, CONNECTED]);
    expectAllLost(later.slice(2));
    expect(page.requests).toEqual([]);
  });
});

describe('the listeners of a page', () => {
  it('are none before the first follower, one of each event whatever the followers, and none once the last stopped', async () => {
    const page = followedPage([], { follows: false });
    expect(page.shown.listeners).toBe(0);

    page.follows();
    const { listeners } = page.shown;
    expect(listeners).toBe(2);
    page.follows();
    await page.connects(ANN);
    expect(page.shown.listeners).toBe(listeners);
    page.stops();
    expect(page.shown.listeners).toBe(0);
    page.follows();
    expect(page.shown.listeners).toBe(listeners);
  });

  it('are none once the page is another’s', async () => {
    const page = await connectedPage();
    expect(page.shown.listeners).toBe(2);

    await page.reconnects(BOB);

    expect(page.shown.listeners).toBe(0);
  });
});
