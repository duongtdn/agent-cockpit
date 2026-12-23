import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type CockpitClient, createCockpitClient } from '../../src/client/index.ts';
import { openPage } from '../support/browser-page.ts';
import { QUEST } from '../support/channel-client.ts';
import { FakeWebSocket } from '../support/fake-web-socket.ts';

/**
 * The server's clock as the page reads it: from the time the first message
 * tells, carried on by the page's own clock.
 */

const NOW = Date.parse('2026-11-29T10:00:00.000Z');
const SECOND = 1000;
const MINUTE = 60 * SECOND;

/** The client's first wait before it reconnects. */
const FIRST_DELAY_MS = 500;

/** How far the page's clock is behind the server's. */
const BEHIND = 5 * MINUTE;

let client: CockpitClient<typeof QUEST>;
let stop: () => void;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  openPage('http://127.0.0.1:8765/#cockpit=kq3J_x-9Zt0aPbXw2eYc8vRm4nLs6uHd1oQiGfAjK7E');
  FakeWebSocket.install();
  client = createCockpitClient({ baseUrl: '/cockpit', channel: QUEST });
  stop = client.channel.on('say', () => {});
  FakeWebSocket.last().accept();
});

afterEach(() => {
  stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const LISTS = { pending: [], settled: [], assignments: [], assignmentsSettled: [], presence: [] };

/** The first message, telling a time; none for a server that told none. */
function snapshot(at?: number): string {
  const time = at === undefined ? {} : { at: new Date(at).toISOString() };
  return JSON.stringify({ type: 'channel', epoch: '0123456789ab', ...time, ...LISTS });
}

const read = (): number => client.serverTime().getTime();

describe("the server's time", () => {
  it('is the page’s own before anything was told, then the time told, going on by the page’s clock', async () => {
    expect(read()).toBe(NOW);

    FakeWebSocket.last().deliver(snapshot(NOW + BEHIND));
    expect(read()).toBe(NOW + BEHIND);

    await vi.advanceTimersByTimeAsync(7 * SECOND);
    expect(read()).toBe(NOW + BEHIND + 7 * SECOND);
  });

  it('is told by the first message alone, whatever time a live one carries', async () => {
    FakeWebSocket.last().deliver(snapshot(NOW + BEHIND));
    await vi.advanceTimersByTimeAsync(SECOND);

    FakeWebSocket.last().deliver(
      JSON.stringify({
        type: 'channel-settled',
        id: 'r-1',
        message: 'ask',
        by: 'app',
        at: new Date(NOW).toISOString(),
        connection: 'c-1',
      }),
    );

    expect(read()).toBe(NOW + BEHIND + SECOND);
  });

  it('is that of the last connection, each telling its own; one that tells none changes nothing', async () => {
    FakeWebSocket.last().deliver(snapshot(NOW + BEHIND));
    /** Loses the connection and has another, its first message as given for the time it comes. */
    const reconnected = async (at: (now: number) => number | undefined) => {
      const before = FakeWebSocket.created.length;
      FakeWebSocket.last().drop();
      await vi.advanceTimersByTimeAsync(FIRST_DELAY_MS);
      expect(FakeWebSocket.created).toHaveLength(before + 1);
      FakeWebSocket.last().accept();
      FakeWebSocket.last().deliver(snapshot(at(Date.now())));
    };

    await reconnected((now) => now - MINUTE);
    expect(read()).toBe(Date.now() - MINUTE);

    await reconnected(() => undefined);
    expect(read()).toBe(Date.now() - MINUTE);
  });

  it('is another Date at each call: one an app changed changes no other', () => {
    FakeWebSocket.last().deliver(snapshot(NOW + BEHIND));

    client.serverTime().setTime(0);

    expect(client.serverTime()).toEqual(new Date(NOW + BEHIND));
    expect(client.serverTime()).not.toBe(client.serverTime());
  });
});
