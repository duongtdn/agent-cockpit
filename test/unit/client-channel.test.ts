import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { assignment, defineChannel, request } from '../../src/channel/index.ts';
import {
  type CancelResult,
  type ChannelAssignment,
  type ChannelCall,
  type ChannelPresence,
  type ChannelRequest,
  type ChannelSettled,
  CockpitError,
} from '../../src/client/index.ts';
import {
  CHANNEL_CANCEL_PATH,
  CHANNEL_RESPOND_PATH,
  type ChannelServerMessage,
  RETRY_AFTER_SECONDS,
} from '../../src/shared/wire.ts';
import { HOUSE, QUEST } from '../support/channel-client.ts';
import {
  CHANNEL_CLIENTS,
  type ChannelClient,
  type EitherClient,
} from '../support/channel-clients.ts';
import { FakeWebSocket } from '../support/fake-web-socket.ts';
import { startWireServer, type WireServer } from '../support/wire-server.ts';

/** The client's first wait before it reconnects. */
const FIRST_DELAY_MS = 500;

const review: ChannelRequest = {
  id: 'r-1',
  message: 'awaitReview',
  kind: 'request',
  input: { summary: 'Two floors.' },
  since: '2026-11-29T10:00:00.000Z',
  connection: 'c-1',
  session: { key: 'explain-a' },
  target: { key: 'explain-a' },
};
const second: ChannelRequest = { ...review, id: 'r-2', since: '2026-11-29T10:00:01.000Z' };
const third: ChannelRequest = { ...review, id: 'r-3', since: '2026-11-29T10:00:02.000Z' };
const model: ChannelCall = {
  ...review,
  id: 'n-1',
  message: 'publishModel',
  kind: 'notice',
  input: { rooms: [], floors: 1 },
};

/** A declaration of two requests and an assignment. */
const ASKING = defineChannel({
  awaitReview: HOUSE.awaitReview,
  awaitPlan: request({
    description: 'Wait for the person to agree to a plan.',
    input: z.object({ plan: z.string() }),
    output: z.object({ agreed: z.boolean() }),
  }),
  check: assignment({
    description: 'Check a piece of code.',
    input: z.object({ code: z.string(), strict: z.boolean() }),
    output: z.object({ passed: z.boolean() }),
  }),
});

/** A record as a server that named no target told it. */
function untargeted<Told extends { readonly target?: { readonly key: string } }>(
  record: Told,
): Omit<Told, 'target'> {
  const { target: _none, ...rest } = record;
  return rest;
}

function sent(message: ChannelServerMessage): string {
  return JSON.stringify(message);
}

function snapshot(
  pending: readonly ChannelRequest[],
  settled: readonly ChannelSettled[] = [],
): string {
  // The first message as a server with no assignment loop sent it: the client reads the loop's part as empty.
  return JSON.stringify({ type: 'channel', pending, settled });
}

function settledOf(request: ChannelRequest, by: ChannelSettled['by'] = 'app'): ChannelSettled {
  return {
    id: request.id,
    message: request.message,
    by,
    at: '2026-11-29T11:00:00.000Z',
    connection: request.connection,
    session: { key: 'explain-a' },
    target: { key: 'explain-a' },
  };
}

/** When the assignments below were handed, taken and settled. */
const HANDED_AT = '2026-11-29T10:00:00.000Z';
const TAKEN_AT = '2026-11-29T10:00:03.000Z';
const SETTLED_AT = '2026-11-29T10:04:00.000Z';
/** When a first message was taken by the server. */
const FIRST_AT = '2026-11-29T10:05:00.000Z';
const LATER_AT = '2026-11-29T10:09:00.000Z';

/** What every state of an assignment carries. */
function handed(id: string, message: 'check' | 'grade' = 'check', connection = 'c-1') {
  return {
    id,
    message,
    input: message === 'check' ? { code: `code of ${id}`, strict: false } : { answer: id },
    since: HANDED_AT,
    connection,
    session: { key: 'explain-a' },
    target: { key: 'explain-a' },
  };
}

function queuedAt(place: number, ...of: Parameters<typeof handed>): ChannelAssignment {
  return { ...handed(...of), state: 'queued', place };
}

function taken(...of: Parameters<typeof handed>): ChannelAssignment {
  return { ...handed(...of), state: 'taken', takenAt: TAKEN_AT };
}

function done(...of: Parameters<typeof handed>): ChannelAssignment {
  return {
    ...handed(...of),
    state: 'done',
    takenAt: TAKEN_AT,
    settledAt: SETTLED_AT,
    output: { passed: true, notes: '' },
  };
}

const waiting: ChannelPresence = {
  state: 'waiting',
  since: HANDED_AT,
  connection: 'c-1',
  session: { key: 'explain-a' },
  target: { key: 'explain-a' },
};
const working: ChannelPresence = {
  state: 'working',
  since: TAKEN_AT,
  silentSince: TAKEN_AT,
  connection: 'c-1',
  session: { key: 'explain-a' },
  target: { key: 'explain-a' },
};

/** At work on the same assignment, a request of its open. */
const { silentSince: _, ...workingWithoutSilence } = working;

/** The channel's first message, with the assignment loop's part. */
function first(
  given: {
    readonly pending?: readonly ChannelRequest[];
    readonly settled?: readonly ChannelSettled[];
    readonly assignments?: readonly ChannelAssignment[];
    readonly assignmentsSettled?: readonly ChannelAssignment[];
    readonly presence?: readonly ChannelPresence[];
    readonly epoch?: string;
    readonly at?: string;
  } = {},
): string {
  return JSON.stringify({
    type: 'channel',
    pending: given.pending ?? [],
    settled: given.settled ?? [],
    epoch: given.epoch ?? '0123456789ab',
    at: given.at ?? FIRST_AT,
    assignments: given.assignments ?? [],
    assignmentsSettled: given.assignmentsSettled ?? [],
    presence: given.presence ?? [],
  });
}

const assignmentTold = (assignment: ChannelAssignment): string =>
  JSON.stringify({ type: 'channel-assignment', assignment });

const presenceTold = (presence: ChannelPresence): string =>
  JSON.stringify({ type: 'channel-presence', presence });

describe.each(CHANNEL_CLIENTS)('$name', ({ create, page, offers, follows, sends }) => {
  describe("client.channel, over the channel's WebSocket", () => {
    let client: EitherClient<typeof HOUSE>;
    let stops: (() => void)[];

    beforeEach(() => {
      vi.useFakeTimers();
      page();
      FakeWebSocket.install();
      vi.stubGlobal('fetch', async () =>
        Response.json(
          { error: { name: 'CockpitError', code: 'no-token', message: 'No valid token.' } },
          { status: 401 },
        ),
      );
      client = create({ baseUrl: '/cockpit', channel: HOUSE });
      stops = [];
    });

    afterEach(() => {
      for (const stop of stops) stop();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    function connectedWith(...messages: string[]): void {
      const socket = FakeWebSocket.last();
      socket.accept();
      for (const message of messages) socket.deliver(message);
    }

    async function droppedAndReconnected(): Promise<void> {
      const before = FakeWebSocket.created.length;
      FakeWebSocket.last().drop();
      await vi.advanceTimersByTimeAsync(FIRST_DELAY_MS);
      expect(FakeWebSocket.created).toHaveLength(before + 1);
    }

    it('opens one stream with the first on or follow, what says who its page is in its subprotocols, and closes it with the last stop', () => {
      expect(FakeWebSocket.created).toEqual([]);
      const stopOn = client.channel.on('publishModel', () => {});
      const stopFollow = client.channel.follow('awaitReview', () => {});

      expect(FakeWebSocket.created.map((socket) => socket.url)).toEqual([
        follows('ws://127.0.0.1:8765/cockpit/follow/channel'),
      ]);
      expect(FakeWebSocket.last().protocols).toEqual(offers);
      stopOn();
      expect(FakeWebSocket.last().closedByPage).toBe(false);
      stopFollow();
      expect(FakeWebSocket.last().closedByPage).toBe(true);
    });

    it('gives on the calls of its message only', () => {
      const models: ChannelCall[] = [];
      stops.push(client.channel.on('publishModel', (call) => void models.push(call)));

      connectedWith(
        snapshot([]),
        sent({ type: 'channel-call', call: review }),
        sent({ type: 'channel-call', call: model }),
      );

      expect(models).toEqual([model]);
    });

    it("follows a request message: the snapshot's pending in order, then the new ones, settled told for those it gave", () => {
      const followed: ChannelRequest[] = [];
      const settled: ChannelSettled[] = [];
      stops.push(
        client.channel.follow(
          'awaitReview',
          (request) => void followed.push(request),
          (each) => void settled.push(each),
        ),
      );

      connectedWith(
        snapshot([review, second]),
        sent({ type: 'channel-call', call: third }),
        sent({ type: 'channel-settled', ...settledOf(second) }),
        sent({ type: 'channel-settled', ...settledOf({ ...review, id: 'r-never-given' }) }),
        sent({ type: 'channel-settled', ...untargeted(settledOf(third)) }),
      );

      expect(followed).toEqual([review, second, third]);
      expect(settled).toStrictEqual([settledOf(second), untargeted(settledOf(third))]);
    });

    it('gives a follow that joins a stream already open the pending of its message at once, then the new ones and their settlement', () => {
      stops.push(client.channel.on('publishModel', () => {}));
      connectedWith(
        snapshot([review]),
        sent({ type: 'channel-call', call: second }),
        sent({ type: 'channel-settled', ...settledOf(review) }),
      );
      const followed: string[] = [];
      const settled: string[] = [];

      stops.push(
        client.channel.follow(
          'awaitReview',
          (request) => void followed.push(request.id),
          (each) => void settled.push(each.id),
        ),
      );
      expect(followed).toEqual(['r-2']);
      FakeWebSocket.last().deliver(sent({ type: 'channel-call', call: third }));
      FakeWebSocket.last().deliver(sent({ type: 'channel-settled', ...settledOf(second) }));

      expect(FakeWebSocket.created).toHaveLength(1);
      expect(followed).toEqual(['r-2', 'r-3']);
      expect(settled).toEqual(['r-2']);
    });

    it('after a reconnection, follows only the pending it had not given, and tells settled for one given that settled meanwhile', async () => {
      const followed: string[] = [];
      const settled: string[] = [];
      stops.push(
        client.channel.follow(
          'awaitReview',
          (request) => void followed.push(request.id),
          (each) => void settled.push(each.id),
        ),
      );
      connectedWith(snapshot([review, second]));

      await droppedAndReconnected();
      connectedWith(snapshot([second, third], [settledOf(review)]));

      expect(followed).toEqual(['r-1', 'r-2', 'r-3']);
      expect(settled).toEqual(['r-1']);
    });

    it('takes the settlement of a request the server never told it, live and in a snapshot, tells it to no follow, and gives what comes next', () => {
      const followed: string[] = [];
      const settled: string[] = [];
      stops.push(
        client.channel.follow(
          'awaitReview',
          (request) => void followed.push(request.id),
          (each) => void settled.push(each.id),
        ),
      );

      connectedWith(
        snapshot([], [settledOf(second)]),
        sent({ type: 'channel-settled', ...settledOf(third) }),
        sent({ type: 'channel-call', call: review }),
        sent({ type: 'channel-settled', ...settledOf(review) }),
      );

      expect(followed).toEqual(['r-1']);
      expect(settled).toEqual(['r-1']);
    });

    it('tells a request lost to a restart once, to a follow that was given it only, whatever restarts follow', async () => {
      const settled: ChannelSettled[] = [];
      const joinedLate: ChannelSettled[] = [];
      stops.push(
        client.channel.follow(
          'awaitReview',
          () => {},
          (each) => void settled.push(each),
        ),
      );
      connectedWith(snapshot([review]));
      const lost = snapshot([], [settledOf(review, 'lost')]);

      await droppedAndReconnected();
      connectedWith(lost);
      stops.push(
        client.channel.follow(
          'awaitReview',
          () => {},
          (each) => void joinedLate.push(each),
        ),
      );
      await droppedAndReconnected();
      connectedWith(lost);

      expect(settled).toEqual([settledOf(review, 'lost')]);
      expect(joinedLate).toEqual([]);
    });

    it('gives on a request that arrived while the stream was down once, from the next snapshot, never twice', async () => {
      const given: string[] = [];
      stops.push(client.channel.on('awaitReview', (call) => void given.push(call.id)));
      connectedWith(snapshot([]), sent({ type: 'channel-call', call: review }));

      await droppedAndReconnected();
      connectedWith(snapshot([review, second]));
      await droppedAndReconnected();
      connectedWith(snapshot([review, second]));
      await droppedAndReconnected();
      connectedWith(snapshot([second], [settledOf(review)]));
      await droppedAndReconnected();
      connectedWith(snapshot([second]));

      expect(given).toEqual(['r-1', 'r-2']);
    });

    it('gives no notice that arrived while the stream was down: the snapshot holds requests alone', async () => {
      const models: ChannelCall[] = [];
      stops.push(client.channel.on('publishModel', (call) => void models.push(call)));
      connectedWith(snapshot([]));

      await droppedAndReconnected();
      connectedWith(snapshot([review]));

      expect(models).toEqual([]);
    });

    it.each([
      [
        'on, a name the declaration lacks',
        (c: EitherClient<typeof HOUSE>) => c.channel.on('nope' as never, () => {}),
      ],
      [
        'follow, a name the declaration lacks',
        (c: EitherClient<typeof HOUSE>) => c.channel.follow('nope' as never, () => {}),
      ],
      [
        'follow, a notice',
        (c: EitherClient<typeof HOUSE>) => c.channel.follow('publishModel' as never, () => {}),
      ],
    ])('throws TypeError for %s, opening no stream', (_title, act) => {
      expect(() => act(client)).toThrow(TypeError);
      expect(FakeWebSocket.created).toEqual([]);
    });

    it('throws TypeError for any name with no declaration', () => {
      const bare = create({ baseUrl: '/cockpit' });

      expect(() => bare.channel.on('awaitReview' as never, (() => {}) as never)).toThrow(TypeError);
      expect(() => bare.channel.follow('awaitReview' as never, (() => {}) as never)).toThrow(
        TypeError,
      );
    });
  });

  describe('client.channel.respond, over HTTP', () => {
    let server: WireServer;
    let client: EitherClient<typeof HOUSE>;

    beforeEach(async () => {
      server = await startWireServer();
      page(new URL(server.baseUrl).origin);
      client = create({ baseUrl: server.baseUrl, channel: HOUSE });
    });

    afterEach(async () => {
      vi.unstubAllGlobals();
      await server.close();
    });

    it('posts the id and the output, with what says who its page is, and resolves with nothing on 204', async () => {
      server.answer(CHANNEL_RESPOND_PATH, { status: 204, body: '' });

      const answered = await client.channel.respond('r-1', { approved: true });

      expect(answered).toBeUndefined();
      expect(server.requests).toEqual([
        {
          method: 'POST',
          path: CHANNEL_RESPOND_PATH,
          token: sends,
          contentType: 'application/json',
          body: JSON.stringify({ id: 'r-1', output: { approved: true } }),
        },
      ]);
    });

    it('posts an output that does not fit unchecked: the server checks it', async () => {
      server.answer(CHANNEL_RESPOND_PATH, { status: 204, body: '' });

      await client.channel.respond('r-1', { approved: 'yes' } as never);

      expect(server.requests[0]?.body).toBe(
        JSON.stringify({ id: 'r-1', output: { approved: 'yes' } }),
      );
    });

    it.each([
      [404, new CockpitError('unknown-id', 'No request has this id.', { id: 'r-1' })],
      [409, new CockpitError('already-settled', 'Settled.', { id: 'r-1', by: 'cancelled' })],
      [
        400,
        new CockpitError('invalid-answer', 'Does not fit.', {
          id: 'r-1',
          issues: [{ path: ['approved'], message: 'Expected a boolean.' }],
        }),
      ],
    ])(
      'rejects a refusal %i with the CockpitError, its code and fields',
      async (status, refusal) => {
        server.answer(CHANNEL_RESPOND_PATH, {
          status,
          body: JSON.stringify({ error: refusal.toJSON() }),
        });

        const error = await client.channel.respond('r-1', { approved: true }).then(
          () => undefined,
          (thrown: unknown) => thrown,
        );

        expect(error).toBeInstanceOf(CockpitError);
        expect((error as CockpitError).toJSON()).toEqual(refusal.toJSON());
      },
    );
  });

  describe("client.channel's assignments and presence, over the channel's WebSocket", () => {
    let client: EitherClient<typeof QUEST>;
    let stops: (() => void)[];

    beforeEach(() => {
      vi.useFakeTimers();
      page();
      FakeWebSocket.install();
      client = create({ baseUrl: '/cockpit', channel: QUEST });
      stops = [];
    });

    afterEach(() => {
      for (const stop of stops) stop();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    function connectedWith(...messages: string[]): void {
      const socket = FakeWebSocket.last();
      socket.accept();
      for (const message of messages) socket.deliver(message);
    }

    async function droppedAndReconnected(): Promise<void> {
      const before = FakeWebSocket.created.length;
      FakeWebSocket.last().drop();
      await vi.advanceTimersByTimeAsync(FIRST_DELAY_MS);
      expect(FakeWebSocket.created).toHaveLength(before + 1);
    }

    /** Follows the assignments of `check`, each record it is given kept in order. */
    function followingChecks(): ChannelAssignment[] {
      const given: ChannelAssignment[] = [];
      stops.push(client.channel.followAssignments('check', (each) => void given.push(each)));
      return given;
    }

    function followingPresence(): ChannelPresence[] {
      const given: ChannelPresence[] = [];
      stops.push(client.channel.followPresence((each) => void given.push(each)));
      return given;
    }

    it("follows an assignment message: the first message's open ones in order, then each change, a queued one's new place among them, never another message's", () => {
      const given = followingChecks();

      connectedWith(
        first({ assignments: [taken('a-1'), queuedAt(1, 'g-1', 'grade'), queuedAt(2, 'a-2')] }),
        assignmentTold(done('a-1')),
        assignmentTold(taken('g-1', 'grade')),
        assignmentTold(queuedAt(1, 'a-2')),
        assignmentTold(queuedAt(2, 'a-3')),
        assignmentTold(done('g-1', 'grade')),
      );

      expect(given).toEqual([
        taken('a-1'),
        queuedAt(2, 'a-2'),
        done('a-1'),
        queuedAt(1, 'a-2'),
        queuedAt(2, 'a-3'),
      ]);
    });

    it('after a reconnection, gives again only an open assignment listed in another state or at another place', async () => {
      const given = followingChecks();
      connectedWith(
        first({
          assignments: [
            taken('a-1'),
            queuedAt(1, 'a-2'),
            queuedAt(2, 'a-3'),
            queuedAt(1, 'b-1', 'check', 'c-2'),
          ],
        }),
      );
      given.length = 0;

      await droppedAndReconnected();
      connectedWith(
        first({
          assignments: [
            taken('a-1'),
            queuedAt(1, 'a-2'),
            queuedAt(1, 'a-3'),
            taken('b-1', 'check', 'c-2'),
          ],
        }),
      );

      expect(given).toEqual([queuedAt(1, 'a-3'), taken('b-1', 'check', 'c-2')]);
    });

    it('gives the settlement of an assignment it holds from the first message, once, and no result of one it never gave: a page that opens late is given the open assignments alone', async () => {
      const given = followingChecks();
      connectedWith(first({ assignments: [taken('a-1')] }));
      const settledMeanwhile = first({
        assignments: [taken('a-2')],
        assignmentsSettled: [done('a-0'), done('a-1')],
      });

      await droppedAndReconnected();
      connectedWith(settledMeanwhile);
      const openedLate: ChannelAssignment[] = [];
      await droppedAndReconnected();
      stops.push(client.channel.followAssignments('check', (each) => void openedLate.push(each)));
      connectedWith(settledMeanwhile);

      expect(given).toEqual([taken('a-1'), done('a-1'), taken('a-2')]);
      expect(openedLate).toEqual([taken('a-2')]);
    });

    it.each([
      ['queued', queuedAt(1, 'a-1'), { ...handed('a-1'), state: 'lost', settledAt: LATER_AT }],
      [
        'taken',
        taken('a-1'),
        { ...handed('a-1'), state: 'lost', takenAt: TAKEN_AT, settledAt: LATER_AT },
      ],
      [
        'taken, with no target,',
        untargeted(taken('a-1')) as ChannelAssignment,
        { ...untargeted(handed('a-1')), state: 'lost', takenAt: TAKEN_AT, settledAt: LATER_AT },
      ],
    ] as const)(
      "tells an assignment it holds %s lost when a first message of another server's epoch lists it nowhere: once, with no place, whatever restarts follow",
      async (_state, held, lost) => {
        const given = followingChecks();
        connectedWith(first({ assignments: [held], epoch: 'aaaaaaaaaaaa' }));
        const neverGaveIt: ChannelAssignment[] = [];

        await droppedAndReconnected();
        connectedWith(first({ epoch: 'bbbbbbbbbbbb', at: LATER_AT }));
        stops.push(
          client.channel.followAssignments('check', (each) => void neverGaveIt.push(each)),
        );
        await droppedAndReconnected();
        connectedWith(first({ epoch: 'bbbbbbbbbbbb' }));
        await droppedAndReconnected();
        connectedWith(first({ epoch: 'cccccccccccc' }));

        expect(given).toStrictEqual([held, lost]);
        expect(given[1]).not.toHaveProperty('place');
        expect(neverGaveIt).toEqual([]);
      },
    );

    it('tells an assignment it holds that a first message of the same epoch lists nowhere lost, and gives no later settlement of it', async () => {
      const given = followingChecks();
      connectedWith(first({ assignments: [taken('a-1')] }));

      await droppedAndReconnected();
      connectedWith(first({ at: LATER_AT }), assignmentTold(done('a-1')));

      expect(given).toStrictEqual([
        taken('a-1'),
        { ...handed('a-1'), state: 'lost', takenAt: TAKEN_AT, settledAt: LATER_AT },
      ]);
    });

    it("follows presence: each of the first message's, then each change; one it gave is not given again, as it stands, at a reconnection", async () => {
      const given = followingPresence();

      connectedWith(first({ presence: [waiting] }), presenceTold(working));
      await droppedAndReconnected();
      connectedWith(first({ presence: [working] }));
      await droppedAndReconnected();
      connectedWith(first({ presence: [waiting] }));

      expect(given).toEqual([waiting, working, waiting]);
    });

    it.each<[string, ChannelPresence]>([
      ['its last call came later', { ...working, silentSince: SETTLED_AT }],
      ['a request of its opened: no silence to count', workingWithoutSilence],
      ['it left the state and came back to it', { ...working, since: SETTLED_AT }],
    ])(
      'after a reconnection, gives again once an agent in the state it gave whose presence changed: %s',
      async (_title, changed) => {
        const given = followingPresence();
        connectedWith(first({ presence: [working] }));

        await droppedAndReconnected();
        connectedWith(first({ presence: [changed] }));
        await droppedAndReconnected();
        connectedWith(first({ presence: [changed] }));

        expect(given).toEqual([working, changed]);
      },
    );

    it('after a reconnection, tells the agents that left before those in the loop: a session launched anew meanwhile ends on its new agent', async () => {
      const given = followingPresence();
      connectedWith(first({ presence: [waiting] }));

      await droppedAndReconnected();
      const anew: ChannelPresence = { ...waiting, since: SETTLED_AT, connection: 'c-2' };
      connectedWith(first({ at: LATER_AT, presence: [anew] }));

      expect(given).toEqual([
        waiting,
        {
          state: 'absent',
          since: LATER_AT,
          connection: 'c-1',
          session: { key: 'explain-a' },
          target: { key: 'explain-a' },
        },
        anew,
      ]);
    });

    it.each([
      ['the same epoch', '0123456789ab'],
      ['another epoch', 'bbbbbbbbbbbb'],
    ])(
      'tells a connection it was told in the loop absent, once, when a first message of %s does not list it',
      async (_title, epoch) => {
        const given = followingPresence();
        const bare = untargeted({ ...working, connection: 'c-2' });
        connectedWith(first({ presence: [working, bare] }));

        await droppedAndReconnected();
        connectedWith(first({ epoch, at: LATER_AT }));
        await droppedAndReconnected();
        connectedWith(first({ epoch, at: LATER_AT }));

        const absent = {
          state: 'absent',
          since: LATER_AT,
          connection: 'c-1',
          session: { key: 'explain-a' },
          target: { key: 'explain-a' },
        };
        expect(given).toStrictEqual([
          working,
          bare,
          absent,
          untargeted({ ...absent, connection: 'c-2' }),
        ]);
      },
    );

    it('gives a subscriber that joins a stream already told the open assignments of its message and the presences the stream last held, at once, then what follows', () => {
      stops.push(client.channel.on('say', () => {}));
      connectedWith(
        first({ assignments: [taken('a-1'), queuedAt(1, 'g-1', 'grade')], presence: [waiting] }),
        assignmentTold(queuedAt(2, 'a-2')),
        assignmentTold(done('a-1')),
        presenceTold(working),
      );

      const assignments = followingChecks();
      const presences = followingPresence();
      expect(assignments).toEqual([queuedAt(2, 'a-2')]);
      expect(presences).toEqual([working]);
      FakeWebSocket.last().deliver(assignmentTold(taken('a-2')));
      FakeWebSocket.last().deliver(presenceTold(waiting));

      expect(FakeWebSocket.created).toHaveLength(1);
      expect(assignments).toEqual([queuedAt(2, 'a-2'), taken('a-2')]);
      expect(presences).toEqual([working, waiting]);
    });

    it.each([
      ['a name the declaration lacks', 'nope', 'The channel declares no message "nope".'],
      ['a notice', 'say', 'The message "say" is a notice: only an assignment is handed.'],
      ['a request', 'ask', 'The message "ask" is a request: only an assignment is handed.'],
    ])('throws TypeError for followAssignments of %s, opening no stream', (_title, name, text) => {
      expect(() => client.channel.followAssignments(name as never, () => {})).toThrow(
        new TypeError(text),
      );
      expect(FakeWebSocket.created).toEqual([]);
    });

    it('throws TypeError for followAssignments of any name with no declaration', () => {
      const bare = create({ baseUrl: '/cockpit' });

      expect(() => bare.channel.followAssignments('check' as never, (() => {}) as never)).toThrow(
        new TypeError('The cockpit has no channel: no message "check".'),
      );
      expect(FakeWebSocket.created).toEqual([]);
    });

    it('opens the one stream with followPresence alone, what says who its page is in its subprotocols, and closes it with its stop, the last', () => {
      const stop = client.channel.followPresence(() => {});

      expect(FakeWebSocket.created.map((socket) => socket.url)).toEqual([
        follows('ws://127.0.0.1:8765/cockpit/follow/channel'),
      ]);
      expect(FakeWebSocket.last().protocols).toEqual(offers);
      stops.push(client.channel.followAssignments('check', () => {}));
      expect(FakeWebSocket.created).toHaveLength(1);
      stops.pop()?.();
      expect(FakeWebSocket.last().closedByPage).toBe(false);
      stop();
      expect(FakeWebSocket.last().closedByPage).toBe(true);
    });

    it.each([
      ['with a declaration', () => create({ baseUrl: '/cockpit', channel: QUEST })],
      ['with no declaration', () => create({ baseUrl: '/cockpit' })],
    ])(
      'has no way to assign, %s: its members are these, and no assign nor presence',
      (_title, made) => {
        expect(Object.keys(made().channel).sort()).toEqual([
          'cancel',
          'follow',
          'followAssignments',
          'followPresence',
          'on',
          'respond',
        ]);
      },
    );
  });

  describe('what a follower holds, after a gap', () => {
    type Stands = Parameters<typeof first>[0];
    const EPOCH = '0123456789ab';
    const SERVERS = [
      ['the same server', EPOCH],
      ['a server started anew', 'bbbbbbbbbbbb'],
    ] as const;
    let client: EitherClient<typeof ASKING>;
    let stops: (() => void)[];

    beforeEach(() => {
      vi.useFakeTimers();
      page();
      FakeWebSocket.install();
      vi.stubGlobal('fetch', async () => {
        throw new TypeError('fetch failed');
      });
      client = create({ baseUrl: '/cockpit', channel: ASKING });
      stops = [];
    });

    afterEach(() => {
      for (const stop of stops) stop();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    function connectedWith(message: string): void {
      FakeWebSocket.last().accept();
      FakeWebSocket.last().deliver(message);
    }

    /** The stream drops, and is back with this first message. */
    async function backWith(message: string): Promise<void> {
      FakeWebSocket.last().drop();
      await vi.advanceTimersByTimeAsync(FIRST_DELAY_MS);
      connectedWith(message);
    }

    /** Follows a request message, each settlement it is told kept in order. */
    function followingSettled(message: 'awaitReview' | 'awaitPlan'): ChannelSettled[] {
      const settled: ChannelSettled[] = [];
      const kept = (each: ChannelSettled) => void settled.push(each);
      stops.push(client.channel.follow(message, () => {}, kept));
      return settled;
    }

    function followingChecks(): ChannelAssignment[] {
      const given: ChannelAssignment[] = [];
      stops.push(client.channel.followAssignments('check', (each) => void given.push(each)));
      return given;
    }

    /** A client of its own, for the second case of one test. */
    function another(): void {
      for (const stop of stops.splice(0)) stop();
      client = create({ baseUrl: '/cockpit', channel: ASKING });
    }

    /** A request as it is told lost: what it was given with, and no input. */
    function lostRequest(held: ChannelRequest): ChannelSettled {
      const { id, message, connection, session, target } = held;
      return {
        id,
        message,
        by: 'lost',
        at: LATER_AT,
        connection,
        ...(session === undefined ? {} : { session }),
        ...(target === undefined ? {} : { target }),
      };
    }

    const { session: _session, ...withATargetAlone } = review;
    const withNeither: ChannelRequest = untargeted(withATargetAlone);
    it.each<[string, ChannelRequest, Stands, ChannelSettled[]]>([
      ['still pending: nothing', review, { pending: [review] }, []],
      ...(['app', 'cancelled', 'lost'] as const).map(
        (by): [string, ChannelRequest, Stands, ChannelSettled[]] => [
          `settled, by ${by}: its settlement`,
          review,
          { settled: [settledOf(review, by)] },
          [settledOf(review, by)],
        ],
      ),
      ['listed nowhere: lost', review, {}, [lostRequest(review)]],
      [
        'listed nowhere, held with a target alone: lost',
        withATargetAlone,
        {},
        [lostRequest(withATargetAlone)],
      ],
      ['listed nowhere, held with neither: lost', withNeither, {}, [lostRequest(withNeither)]],
    ])('is told of a request once, as it stands: %s', async (_how, held, stands, told) => {
      for (const [server, epoch] of SERVERS) {
        another();
        const settled = followingSettled('awaitReview');
        connectedWith(first({ pending: [held], epoch: EPOCH }));
        const back = first({ ...stands, epoch, at: LATER_AT });

        await backWith(back);
        expect(settled, server).toStrictEqual(told);
        await backWith(back);

        expect(settled, server).toStrictEqual(told);
      }
    });

    const queuedLost: ChannelAssignment = { ...handed('a-1'), state: 'lost', settledAt: LATER_AT };
    const takenLost: ChannelAssignment = { ...queuedLost, takenAt: TAKEN_AT };
    const ended = { ...handed('a-1'), takenAt: TAKEN_AT, settledAt: SETTLED_AT };
    it.each<[string, ChannelAssignment, Stands, ChannelAssignment[]]>([
      ['as it was: nothing', taken('a-1'), { assignments: [taken('a-1')] }, []],
      [
        'moved in the line: its place',
        queuedAt(2, 'a-1'),
        { assignments: [queuedAt(1, 'a-1')] },
        [queuedAt(1, 'a-1')],
      ],
      ['done: its result', taken('a-1'), { assignmentsSettled: [done('a-1')] }, [done('a-1')]],
      ...(['cancelled', 'lost'] as const).map(
        (state): [string, ChannelAssignment, Stands, ChannelAssignment[]] => [
          `${state}: that record`,
          taken('a-1'),
          { assignmentsSettled: [{ ...ended, state }] },
          [{ ...ended, state }],
        ],
      ),
      ['taken, listed nowhere: lost', taken('a-1'), {}, [takenLost]],
      ['queued, listed nowhere: lost, with no place', queuedAt(1, 'a-1'), {}, [queuedLost]],
    ])('is told of an assignment once, as it stands: %s', async (_how, held, stands, told) => {
      for (const [server, epoch] of SERVERS) {
        another();
        const given = followingChecks();
        connectedWith(first({ assignments: [held], epoch: EPOCH }));
        const back = first({ ...stands, epoch, at: LATER_AT });

        await backWith(back);
        expect(given, server).toStrictEqual([held, ...told]);
        await backWith(back);

        expect(given, server).toStrictEqual([held, ...told]);
      }
    });

    it('is told lost to each follow of the message, once each; to no `on`, no follow of another message, and none that asked for no settlement', async () => {
      const said = vi.spyOn(console, 'error').mockImplementation(() => {});
      const [one, two] = [followingSettled('awaitReview'), followingSettled('awaitReview')];
      const ofAnother = followingSettled('awaitPlan');
      const calls: string[] = [];
      stops.push(
        client.channel.on('awaitReview', ({ id }) => void calls.push(`on ${id}`)),
        client.channel.follow('awaitReview', ({ id }) => void calls.push(`follow ${id}`)),
      );
      connectedWith(first({ pending: [review] }));

      await backWith(first({ at: LATER_AT }));
      await backWith(first({ at: LATER_AT }));

      expect(one).toStrictEqual([lostRequest(review)]);
      expect(two).toStrictEqual([lostRequest(review)]);
      expect(ofAnother).toEqual([]);
      expect(calls).toEqual(['on r-1', 'follow r-1']);
      expect(said).not.toHaveBeenCalled();
      said.mockRestore();
    });

    it('counts what a follower was given as it joined, and nothing that was gone before it did', async () => {
      stops.push(client.channel.followPresence(() => {}));
      connectedWith(first({ pending: [review], assignments: [taken('a-1')] }));
      const early = [followingSettled('awaitReview'), followingChecks()];

      await backWith(first({ at: LATER_AT }));
      const late = [followingSettled('awaitReview'), followingChecks()];
      await backWith(first({ at: LATER_AT }));

      expect(early).toStrictEqual([[lostRequest(review)], [taken('a-1'), takenLost]]);
      expect(late).toEqual([[], []]);
    });

    it('is told of by no connection that fails, but by the first message that follows them, once', async () => {
      const codes: string[] = [];
      client.on('error', ({ code }) => codes.push(code));
      const given = [followingSettled('awaitReview'), followingChecks()];
      connectedWith(first({ pending: [review], assignments: [taken('a-1')] }));

      FakeWebSocket.last().drop();
      for (const delay of [FIRST_DELAY_MS, 2 * FIRST_DELAY_MS]) {
        await vi.advanceTimersByTimeAsync(delay);
        FakeWebSocket.last().drop();
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(codes).toEqual(['unreachable', 'unreachable']);
      expect(given).toEqual([[], [taken('a-1')]]);
      await vi.advanceTimersByTimeAsync(4 * FIRST_DELAY_MS);
      connectedWith(first({ at: LATER_AT }));

      expect(given).toStrictEqual([[lostRequest(review)], [taken('a-1'), takenLost]]);
    });
  });

  describe('client.channel.cancel, over HTTP', () => {
    let server: WireServer;
    let client: EitherClient<typeof QUEST>;

    beforeEach(async () => {
      server = await startWireServer();
      page(new URL(server.baseUrl).origin);
      client = create({ baseUrl: server.baseUrl, channel: QUEST });
    });

    afterEach(async () => {
      vi.unstubAllGlobals();
      await server.close();
    });

    it.each<[string, CancelResult]>([
      ['a cancel made', { action: 'cancelled', state: 'cancelled' }],
      ['nothing left to cancel', { action: 'nothing-to-cancel', state: 'done' }],
    ])(
      'posts the id, with what says who its page is, and resolves with the result of the 200: %s',
      async (_title, result) => {
        server.answer(CHANNEL_CANCEL_PATH, { status: 200, body: JSON.stringify(result) });

        const cancelled = await client.channel.cancel('a-1');

        expect(cancelled).toEqual(result);
        expect(server.requests).toEqual([
          {
            method: 'POST',
            path: '/channel/cancel',
            token: sends,
            contentType: 'application/json',
            body: JSON.stringify({ id: 'a-1' }),
          },
        ]);
      },
    );

    it('rejects a 404 with the CockpitError unknown-id, its code and fields', async () => {
      const refusal = new CockpitError('unknown-id', 'No assignment has the id "a-1".', {
        id: 'a-1',
      });
      server.answer(CHANNEL_CANCEL_PATH, {
        status: 404,
        body: JSON.stringify({ error: refusal.toJSON() }),
      });

      const error = await client.channel.cancel('a-1').then(
        () => undefined,
        (thrown: unknown) => thrown,
      );

      expect(error).toBeInstanceOf(CockpitError);
      expect((error as CockpitError).toJSON()).toEqual(refusal.toJSON());
    });
  });
});

describe('createCockpitClient, its app’s token refused', () => {
  const REFUSAL = { name: 'CockpitError', code: 'no-token', message: 'No valid token.' };
  const [{ create, page }] = CHANNEL_CLIENTS as [ChannelClient, ...ChannelClient[]];
  let client: EitherClient<typeof QUEST>;
  let stops: (() => void)[];
  /** The paths of the calls sent, in order. */
  let sentTo: string[];
  /** How many calls the server asks to be made again. */
  let again: number;

  beforeEach(() => {
    vi.useFakeTimers();
    page();
    FakeWebSocket.install();
    [stops, sentTo, again] = [[], [], 0];
    vi.stubGlobal('fetch', async (url: URL, { method }: RequestInit) => {
      if (method === 'GET') return Response.json({ error: REFUSAL }, { status: 401 });
      sentTo.push(url.pathname);
      again -= 1;
      return again < 0
        ? Response.json({ action: 'cancelled', state: 'cancelled' })
        : Response.json({ retry: true }, { status: 503 });
    });
    client = create({ baseUrl: '/cockpit', channel: QUEST });
  });

  afterEach(() => {
    for (const stop of stops) stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** Follows, is told where the channel stands, and is refused as the stream is tried again. */
  async function refused(): Promise<void> {
    const codes: string[] = [];
    client.on('error', ({ code }) => codes.push(code));
    stops.push(client.channel.followAssignments('check', () => {}));
    FakeWebSocket.last().accept();
    FakeWebSocket.last().deliver(first({ assignments: [taken('a-1')], presence: [waiting] }));
    FakeWebSocket.last().drop();
    await vi.advanceTimersByTimeAsync(FIRST_DELAY_MS);
    FakeWebSocket.last().drop();
    await vi.advanceTimersByTimeAsync(0);
    expect(codes).toEqual(['no-token']);
  }

  it('still sends an answer and a cancel, and makes again one it is asked to', async () => {
    await refused();

    await client.channel.respond('r-1', { answer: 'Green.' });
    await client.channel.cancel('a-1');
    expect(sentTo).toEqual(['/cockpit/channel/respond', '/cockpit/channel/cancel']);
    again = 1;
    const cancelled = client.channel.cancel('a-1');
    await vi.advanceTimersByTimeAsync(RETRY_AFTER_SECONDS * 1000);

    expect(await cancelled).toEqual({ action: 'cancelled', state: 'cancelled' });
    expect(sentTo).toHaveLength(4);
  });

  it('still gives one that joins what last stood, at once', async () => {
    await refused();
    const work: ChannelAssignment[] = [];
    const agents: ChannelPresence[] = [];

    stops.push(
      client.channel.followAssignments('check', (each) => void work.push(each)),
      client.channel.followPresence((each) => void agents.push(each)),
    );

    expect([work, agents]).toEqual([[taken('a-1')], [waiting]]);
  });
});
