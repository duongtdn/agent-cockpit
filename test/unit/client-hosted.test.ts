import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type CockpitError,
  createHostedCockpitClient,
  isCockpitError,
} from '../../src/client/index.ts';
import { WIRE_SUBPROTOCOL } from '../../src/shared/wire.ts';
import { loadAfresh, openPage } from '../support/browser-page.ts';
import { QUEST } from '../support/channel-client.ts';
import { ofAHostedPage } from '../support/channel-clients.ts';
import { FakeWebSocket } from '../support/fake-web-socket.ts';

/**
 * The client of a hosted cockpit's page, where it differs from that of a
 * cockpit of sessions: it holds no token, its server is the page's own, and
 * who the page is may end while it runs. What both do is tested on both.
 */

const SITE = 'https://quest.example';

/** The client's first two waits before it reconnects. */
const FIRST_DELAY_MS = 500;
const SECOND_DELAY_MS = 1000;

beforeEach(() => {
  vi.useFakeTimers();
  FakeWebSocket.install();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('createHostedCockpitClient', () => {
  it('has the channel, the errors and the server’s time, and nothing of a session', () => {
    openPage(`${SITE}/quest`);

    const client = createHostedCockpitClient({ baseUrl: '/cockpit', channel: QUEST });

    expect(Object.keys(client).toSorted()).toEqual(['channel', 'on', 'serverTime']);
  });

  it.each([
    ['another host', 'https://other.example/cockpit'],
    ['another port', `${SITE}:8443/cockpit`],
    ['another scheme', 'http://quest.example/cockpit'],
    ['another host, the scheme left out', '//other.example/cockpit'],
  ])('refuses a server of another origin as it is created: %s', (_name, baseUrl) => {
    openPage(`${SITE}/quest`);
    const error = (() => {
      try {
        createHostedCockpitClient({ baseUrl, channel: QUEST });
      } catch (thrown) {
        return thrown;
      }
      return expect.fail('It returned a client.');
    })();

    expect(isCockpitError(error, 'invalid-options')).toBe(true);
    expect((error as CockpitError<'invalid-options'>).issues.map(({ path }) => path)).toEqual([
      ['baseUrl'],
    ]);
    expect(FakeWebSocket.created).toEqual([]);
  });

  it.each([
    ['a path', '/cockpit', 'wss://quest.example/cockpit/follow/channel'],
    ['a path ending in a slash', '/cockpit/', 'wss://quest.example/cockpit/follow/channel'],
    ['a relative path', 'cockpit', 'wss://quest.example/quest/cockpit/follow/channel'],
    ['the page’s origin', SITE, 'wss://quest.example/follow/channel'],
  ])('reaches a server given as %s', (_name, baseUrl, url) => {
    openPage(`${SITE}/quest/3`);
    const client = createHostedCockpitClient({ baseUrl, channel: QUEST });

    const stop = client.channel.on('say', () => {});

    expect(FakeWebSocket.created.map((socket) => socket.url)).toEqual([ofAHostedPage(url)]);
    stop();
  });

  it('takes no token of a link: the address and the storage stay as they were, and a new link opens nothing', async () => {
    const token = 'kq3J_x-9Zt0aPbXw2eYc8vRm4nLs6uHd1oQiGfAjK7E';
    const page = openPage(`${SITE}/quest#cockpit=${token}`);
    const headers: unknown[] = [];
    vi.stubGlobal('fetch', async (_url: unknown, init?: RequestInit) => {
      headers.push(init?.headers);
      return new Response(null, { status: 204 });
    });
    // What listens to the window does as it is loaded.
    const { createHostedCockpitClient: create } = await loadAfresh(
      () => import('../../src/client/index.ts'),
    );

    const client = create({ baseUrl: '/cockpit', channel: QUEST });
    const stop = client.channel.on('say', () => {});
    FakeWebSocket.last().accept();
    await client.channel.respond('r-1', { answer: 'x' });
    page.followFragment(`cockpit=${token.toLowerCase()}`);

    expect(page.address()).toBe(`${SITE}/quest#cockpit=${token.toLowerCase()}`);
    expect(page.storage).toHaveLength(0);
    expect(FakeWebSocket.created.map(({ protocols }) => protocols)).toEqual([[WIRE_SUBPROTOCOL]]);
    expect(headers).toEqual([{ 'content-type': 'application/json' }]);
    stop();
  });

  it('is told at each attempt that its person is signed out, goes on trying, and follows once they are back', async () => {
    openPage(`${SITE}/quest`);
    const refusal = { name: 'CockpitError', code: 'no-user', message: 'The app knows no user.' };
    vi.stubGlobal('fetch', async () => Response.json({ error: refusal }, { status: 401 }));
    const client = createHostedCockpitClient({ baseUrl: '/cockpit', channel: QUEST });
    const codes: string[] = [];
    const seen: string[] = [];
    client.on('error', ({ code }) => codes.push(code));
    const stop = client.channel.follow('ask', ({ id }) => void seen.push(id));

    FakeWebSocket.last().drop();
    await vi.advanceTimersByTimeAsync(FIRST_DELAY_MS);
    expect([codes, FakeWebSocket.created.length]).toEqual([['no-user'], 2]);
    FakeWebSocket.last().drop();
    await vi.advanceTimersByTimeAsync(SECOND_DELAY_MS);
    expect([codes, FakeWebSocket.created.length]).toEqual([['no-user', 'no-user'], 3]);

    const request = {
      id: 'r-1',
      message: 'ask',
      kind: 'request',
      input: { question: 'Which?' },
      since: '2026-11-29T10:00:00.000Z',
      connection: 'c-1',
      target: { key: 'k1' },
    };
    FakeWebSocket.last().accept();
    FakeWebSocket.last().deliver(
      JSON.stringify({
        type: 'channel',
        epoch: '0123456789ab',
        at: '2026-11-29T10:00:01.000Z',
        pending: [request],
        settled: [],
        assignments: [],
        assignmentsSettled: [],
        presence: [],
      }),
    );

    expect([seen, codes]).toEqual([['r-1'], ['no-user', 'no-user']]);
    stop();
  });
});
