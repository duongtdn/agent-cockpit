import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type ChannelCall,
  type ChannelRequest,
  type ChannelSettled,
  type CockpitClient,
  CockpitError,
  createCockpitClient,
} from '../../src/client/index.ts';
import {
  CHANNEL_RESPOND_PATH,
  type ChannelServerMessage,
  wireSubprotocols,
} from '../../src/shared/wire.ts';
import { openPage } from '../support/browser-page.ts';
import { HOUSE } from '../support/channel-client.ts';
import { FakeWebSocket } from '../support/fake-web-socket.ts';
import { startWireServer, type WireServer } from '../support/wire-server.ts';

const token = 'kq3J_x-9Zt0aPbXw2eYc8vRm4nLs6uHd1oQiGfAjK7E';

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

function sent(message: ChannelServerMessage): string {
  return JSON.stringify(message);
}

function snapshot(
  pending: readonly ChannelRequest[],
  settled: readonly ChannelSettled[] = [],
): string {
  return sent({ type: 'channel', pending, settled });
}

function settledOf(request: ChannelRequest, by: ChannelSettled['by'] = 'app'): ChannelSettled {
  return {
    id: request.id,
    message: request.message,
    by,
    at: '2026-11-29T11:00:00.000Z',
    connection: request.connection,
    session: { key: 'explain-a' },
  };
}

describe("client.channel, over the channel's WebSocket", () => {
  let client: CockpitClient<typeof HOUSE>;
  let stops: (() => void)[];

  beforeEach(() => {
    vi.useFakeTimers();
    openPage(`http://127.0.0.1:8765/#cockpit=${token}`);
    FakeWebSocket.install();
    vi.stubGlobal('fetch', async () =>
      Response.json(
        { error: { name: 'CockpitError', code: 'no-token', message: 'No valid token.' } },
        { status: 401 },
      ),
    );
    client = createCockpitClient({ baseUrl: '/cockpit', channel: HOUSE });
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

  it('opens one stream with the first on or follow, the token in its subprotocols, and closes it with the last stop', () => {
    expect(FakeWebSocket.created).toEqual([]);
    const stopOn = client.channel.on('publishModel', () => {});
    const stopFollow = client.channel.follow('awaitReview', () => {});

    expect(FakeWebSocket.created.map((socket) => socket.url)).toEqual([
      'ws://127.0.0.1:8765/cockpit/follow/channel',
    ]);
    expect(FakeWebSocket.last().protocols).toEqual(wireSubprotocols(token));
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
    );

    expect(followed).toEqual([review, second, third]);
    expect(settled).toEqual([settledOf(second)]);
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
      (c: CockpitClient<typeof HOUSE>) => c.channel.on('nope' as never, () => {}),
    ],
    [
      'follow, a name the declaration lacks',
      (c: CockpitClient<typeof HOUSE>) => c.channel.follow('nope' as never, () => {}),
    ],
    [
      'follow, a notice',
      (c: CockpitClient<typeof HOUSE>) => c.channel.follow('publishModel' as never, () => {}),
    ],
  ])('throws TypeError for %s, opening no stream', (_title, act) => {
    expect(() => act(client)).toThrow(TypeError);
    expect(FakeWebSocket.created).toEqual([]);
  });

  it('throws TypeError for any name with no declaration', () => {
    const bare = createCockpitClient({ baseUrl: '/cockpit' });

    expect(() => bare.channel.on('awaitReview' as never, (() => {}) as never)).toThrow(TypeError);
    expect(() => bare.channel.follow('awaitReview' as never, (() => {}) as never)).toThrow(
      TypeError,
    );
  });
});

describe('client.channel.respond, over HTTP', () => {
  let server: WireServer;
  let client: CockpitClient<typeof HOUSE>;

  beforeEach(async () => {
    server = await startWireServer();
    openPage(`http://127.0.0.1:8765/#cockpit=${token}`);
    client = createCockpitClient({ baseUrl: server.baseUrl, channel: HOUSE });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await server.close();
  });

  it('posts the id and the output with the token, and resolves with nothing on 204', async () => {
    server.answer(CHANNEL_RESPOND_PATH, { status: 204, body: '' });

    const answered = await client.channel.respond('r-1', { approved: true });

    expect(answered).toBeUndefined();
    expect(server.requests).toEqual([
      {
        method: 'POST',
        path: CHANNEL_RESPOND_PATH,
        token,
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
  ])('rejects a refusal %i with the CockpitError, its code and fields', async (status, refusal) => {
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
  });
});
