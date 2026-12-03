import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type ActivityGap,
  type ActivitySnapshot,
  type CockpitClient,
  type CockpitError,
  createCockpitClient,
  type LiveActivityEvent,
} from '../../src/client/index.ts';
import { loadAfresh, openPage } from '../support/browser-page.ts';
import { FakeWebSocket } from '../support/fake-web-socket.ts';

/** The client's follow of a key's activity: its path, its cursor across reconnections, its snapshot. */

const token = 'kq3J_x-9Zt0aPbXw2eYc8vRm4nLs6uHd1oQiGfAjK7E';
const FIRST_DELAY_MS = 500;
const LONGEST_DELAY_MS = 10_000;
const KEY = 'explain-a';
const EPOCH = 'q7f3';
const BASE = 'ws://127.0.0.1:8765/cockpit/follow/activity';

/** The key's snapshot at a place of the stream: every opening carries one. */
const snapshotAt = (place: number): ActivitySnapshot => ({
  key: KEY,
  at: '2026-12-03T10:00:00.000Z',
  session: { key: KEY, state: 'busy', since: '2026-12-03T09:59:00.000Z' },
  asks: [],
  requests: [],
  cursor: `${EPOCH}.${place}`,
});
const snapshot = snapshotAt(40);

/** An event of the key's at a place of the stream. */
function event(place: number, text = `text ${place}`): LiveActivityEvent {
  return {
    type: 'message',
    key: KEY,
    conversation: 'c1',
    at: '2026-12-03T10:00:00.000Z',
    text,
    cursor: `${EPOCH}.${place}`,
  };
}

const opened = (place: number) =>
  JSON.stringify({
    type: 'activity-opened',
    cursor: `${EPOCH}.${place}`,
    snapshot: snapshotAt(place),
  });
const told = (each: LiveActivityEvent | object) =>
  JSON.stringify({ type: 'activity', event: each });

let client: CockpitClient;
let stops: (() => void)[];
let errors: CockpitError[];
/** What the follow gave, in order: `snapshot` for the snapshot handler, the event's text or type for the handler. */
let given: string[];
let events: (LiveActivityEvent | ActivityGap)[];

beforeEach(() => {
  vi.useFakeTimers();
  openPage(`http://127.0.0.1:8765/#cockpit=${token}`);
  FakeWebSocket.install();
  vi.stubGlobal('fetch', async () => Response.json({ retry: true }, { status: 503 }));
  client = createCockpitClient({ baseUrl: '/cockpit' });
  errors = [];
  given = [];
  events = [];
  stops = [client.on('error', (error) => errors.push(error))];
});

afterEach(() => {
  for (const stop of stops) stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Follows the key's activity, with a snapshot handler or none. */
function follow(withSnapshot = true): void {
  stops.push(
    client.activity.follow(
      KEY,
      (each) => {
        events.push(each);
        given.push(each.type === 'message' ? each.text : each.type);
      },
      withSnapshot ? (taken) => given.push(`snapshot ${taken.cursor}`) : undefined,
    ),
  );
}

/** Drops the current socket after it opened, and waits for the next to be made. */
async function dropAndReconnect(): Promise<FakeWebSocket> {
  FakeWebSocket.last().drop();
  await vi.advanceTimersByTimeAsync(FIRST_DELAY_MS);
  return FakeWebSocket.last();
}

describe('activity.follow', () => {
  it('opens the key’s path with the token as a subprotocol, and no cursor', () => {
    follow();

    expect(FakeWebSocket.created).toHaveLength(1);
    expect(FakeWebSocket.last().url).toBe(`${BASE}?key=${KEY}`);
    expect(FakeWebSocket.last().protocols).toEqual([
      'agent-cockpit',
      `agent-cockpit.token.${token}`,
    ]);
  });

  it("gives a first connection's snapshot, at the place before its oldest event, before any event; then each event as sent, its cursor included", () => {
    follow();
    FakeWebSocket.last().accept();
    FakeWebSocket.last().deliver(opened(0));
    FakeWebSocket.last().deliver(told(event(1)));
    FakeWebSocket.last().deliver(told(event(2)));

    expect(events).toEqual([event(1), event(2)]);
    expect(given).toEqual([`snapshot ${EPOCH}.0`, 'text 1', 'text 2']);
  });

  it('reconnects after a drop with the last event’s cursor', async () => {
    follow();
    FakeWebSocket.last().accept();
    FakeWebSocket.last().deliver(opened(1));
    FakeWebSocket.last().deliver(told(event(2)));

    const next = await dropAndReconnect();

    expect(next.url).toBe(`${BASE}?key=${KEY}&after=${EPOCH}.2`);
  });

  it('reconnects with the opening’s cursor when no event came; a gap then reaches the handler with its snapshot', async () => {
    follow();
    FakeWebSocket.last().accept();
    FakeWebSocket.last().deliver(opened(7));

    const next = await dropAndReconnect();
    next.accept();
    const gap = {
      type: 'gap',
      key: KEY,
      at: snapshot.at,
      cursor: `${EPOCH}.9`,
      snapshot: snapshotAt(9),
    };
    next.deliver(opened(9));
    next.deliver(told(gap));

    expect(next.url).toBe(`${BASE}?key=${KEY}&after=${EPOCH}.7`);
    expect(events).toEqual([gap]);
  });

  it('gives a reconnection’s snapshot before any of its events, then the replayed ones', async () => {
    follow();
    FakeWebSocket.last().accept();
    FakeWebSocket.last().deliver(opened(1));
    FakeWebSocket.last().deliver(told(event(1)));

    const next = await dropAndReconnect();
    next.accept();
    next.deliver(opened(1));
    next.deliver(told(event(2)));
    next.deliver(told(event(3)));

    expect(given).toEqual([
      `snapshot ${EPOCH}.1`,
      'text 1',
      `snapshot ${EPOCH}.1`,
      'text 2',
      'text 3',
    ]);
  });

  it('gives a gap’s snapshot, then the gap; the next reconnection is after the gap’s cursor', async () => {
    follow();
    FakeWebSocket.last().accept();
    FakeWebSocket.last().deliver(opened(1));

    const next = await dropAndReconnect();
    next.accept();
    next.deliver(opened(40));
    next.deliver(told({ type: 'gap', key: KEY, at: snapshot.at, cursor: `${EPOCH}.40`, snapshot }));
    const third = await dropAndReconnect();

    expect(given).toEqual([`snapshot ${EPOCH}.1`, `snapshot ${EPOCH}.40`, 'gap']);
    expect(third.url).toBe(`${BASE}?key=${KEY}&after=${EPOCH}.40`);
  });

  it('gives the gap, with its snapshot, to a follow with no snapshot handler', async () => {
    follow(false);
    FakeWebSocket.last().accept();
    FakeWebSocket.last().deliver(opened(1));

    const next = await dropAndReconnect();
    next.accept();
    next.deliver(opened(40));
    next.deliver(told({ type: 'gap', key: KEY, at: snapshot.at, cursor: `${EPOCH}.40`, snapshot }));

    expect(events).toEqual([
      { type: 'gap', key: KEY, at: snapshot.at, cursor: `${EPOCH}.40`, snapshot },
    ]);
  });

  it('skips a message with no cursor, or one it cannot read, and keeps its cursor', async () => {
    follow();
    FakeWebSocket.last().accept();
    FakeWebSocket.last().deliver(opened(3));
    const { cursor: _, ...uncursored } = event(4);
    FakeWebSocket.last().deliver(told(uncursored));
    FakeWebSocket.last().deliver('{not json');
    FakeWebSocket.last().deliver(JSON.stringify({ type: 'activity-opened' }));

    const next = await dropAndReconnect();

    expect(events).toEqual([]);
    expect(next.url).toBe(`${BASE}?key=${KEY}&after=${EPOCH}.3`);
  });

  it('throws TypeError at the call for a key that is no key, and opens no socket', () => {
    for (const key of ['', 'A', 'a b', '../x']) {
      expect(() => client.activity.follow(key, () => {})).toThrow(TypeError);
    }
    expect(FakeWebSocket.created).toEqual([]);
  });

  it('stops: the socket closed, no reconnection; stopped while one is pending, none is made', async () => {
    follow();
    FakeWebSocket.last().accept();
    stops.pop()?.();
    expect(FakeWebSocket.last().closedByPage).toBe(true);
    expect(await socketsAfter(LONGEST_DELAY_MS)).toBe(1);

    follow();
    FakeWebSocket.last().accept();
    FakeWebSocket.last().drop();
    stops.pop()?.();

    expect(await socketsAfter(LONGEST_DELAY_MS)).toBe(2);
  });

  it('a handler that throws: the throw goes to the console, and later events are given', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failure = new Error('The page broke.');
    stops.push(
      client.activity.follow(
        KEY,
        (each) => {
          given.push(each.type === 'message' ? each.text : each.type);
          throw failure;
        },
        () => {
          throw failure;
        },
      ),
    );
    FakeWebSocket.last().accept();
    FakeWebSocket.last().deliver(opened(1));
    FakeWebSocket.last().deliver(told(event(1)));
    const next = await dropAndReconnect();
    next.accept();
    next.deliver(opened(2));
    next.deliver(told(event(2)));

    expect(given).toEqual(['text 1', 'text 2']);
    // Each opening's snapshot and each event: the first connection's snapshot is given too.
    expect(logged.mock.calls.map(([, thrown]) => thrown)).toEqual([
      failure,
      failure,
      failure,
      failure,
    ]);
    expect(errors).toEqual([]);
  });

  it('reconnects at once with the token of a new link, after its last cursor', async () => {
    for (const stop of stops) stop();
    const page = openPage('http://127.0.0.1:8765/');
    const fresh = await loadAfresh(() => import('../../src/client/index.ts'));
    stops = [fresh.createCockpitClient({ baseUrl: '/cockpit' }).activity.follow(KEY, () => {})];
    FakeWebSocket.last().accept();
    FakeWebSocket.last().deliver(opened(5));

    page.followFragment(`cockpit=${token}`);

    expect(FakeWebSocket.last().url).toBe(`${BASE}?key=${KEY}&after=${EPOCH}.5`);
    expect(FakeWebSocket.last().protocols).toEqual([
      'agent-cockpit',
      `agent-cockpit.token.${token}`,
    ]);
  });
});

/** How many sockets the page opened by then. */
async function socketsAfter(milliseconds: number): Promise<number> {
  await vi.advanceTimersByTimeAsync(milliseconds);
  return FakeWebSocket.created.length;
}
