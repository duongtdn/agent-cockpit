import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { defineChannel, request } from '../../src/channel/index.ts';
import { requestIdOf } from '../../src/server/sessions/request-ids.ts';
import { noChannel } from '../../src/server/sessions/session-channels.ts';
import { LIVENESS_INTERVAL_MS, SCREEN_INTERVAL_MS } from '../../src/server/sessions/sessions.ts';
import type { ChannelCall, ChannelRequest, ChannelSettled } from '../../src/shared/channel.ts';
import { CockpitError, isCockpitError } from '../../src/shared/cockpit-error.ts';
import type { Session } from '../../src/shared/session.ts';
import { HOUSE, QUEST, UUID } from '../support/channel-client.ts';
import {
  type InMemoryExchange,
  resultFrameOf,
  sendInMemory,
} from '../support/channel-in-memory.ts';
import { type ChannelWorld, channelWorld } from '../support/channel-sessions.ts';
import { DRIVER_DEFAULTS } from '../support/driver-defaults.ts';
import {
  ASK_PATH,
  PROMPT_PATH,
  STUB_TASK_TYPE,
  stubScreen,
  taskAskPath,
  taskCallStartedPath,
} from '../support/sessions-doubles.ts';

// The channel in a session, in the core: a request makes its session wait, a notice changes
// nothing, a task's request is the task's; interrupt, end, remove and the cockpit's close over
// one; a launch's channel open exactly while its session opens asks; the public members and
// events; the records the activity listing will read. Calls go into the runtime in memory.

const T0 = new Date('2026-11-29T10:00:00.000Z');
const KEY = 'explain-readme';
const OTHER_KEY = 'explain-license';
const DIRECTORY = '/apps/demo';
const PROMPT = 'Explain README.md';
const SUMMARY = { summary: 'Two floors, four rooms.' };
const ANSWER = { approved: true, note: 'Fine.' };

let world: ChannelWorld;
let exitOnSignal: boolean;
let calls: ChannelCall[];
let requests: ChannelRequest[];
let settlements: ChannelSettled[];
let order: string[];

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  exitOnSignal = true;
  order = [];
  world = channelWorld({
    signal: (pid) => {
      order.push('signal');
      const key = [KEY, OTHER_KEY].find((each) => world.host.pidOf(each) === pid);
      if (exitOnSignal && key !== undefined) world.host.exit(key);
    },
  });
  calls = [];
  requests = [];
  settlements = [];
  world.channels.on('awaitReview', (call) => void calls.push(call));
  world.channels.on('publishModel', (call) => void calls.push(call));
  world.channels.follow(
    'awaitReview',
    (each) => void requests.push(each),
    (settled) => {
      order.push('settled');
      settlements.push(settled);
    },
  );
});

afterEach(() => {
  world.close();
  vi.useRealTimers();
});

/** Lets every promise begun move on: a call's check takes several steps. */
async function settle(): Promise<void> {
  for (let step = 0; step < 5; step++) await vi.advanceTimersByTimeAsync(0);
}

function hook(path: string, key = KEY): void {
  world.sessions.receive({ key, path, body: {} }, world.holds.hold);
}

function sessionOf(key = KEY): Session | undefined {
  return world.sessions.session(key);
}

async function busySession(key = KEY, conversationId = `c-${key}`): Promise<void> {
  const launched = world.sessions.launch({ key, directory: DIRECTORY, conversationId });
  await settle();
  hook('/ready', key);
  await launched;
  world.host.show(key, stubScreen('input-box'));
  hook(`${PROMPT_PATH}${PROMPT}`, key);
  world.host.show(key, 'the agent at work');
}

async function idleSession(key = KEY): Promise<void> {
  await busySession(key);
  hook('/turn-ended-with-a-task', key);
}

/** The agent calls `awaitReview`, its own call unless the ref was started by a task. */
async function requestOf(
  options: { key?: string; ref?: string; rpcId?: number; token?: string } = {},
): Promise<InMemoryExchange> {
  const { key = KEY, ref, rpcId = 1, token } = options;
  const exchange = world.call(key, {
    message: 'awaitReview',
    arguments: SUMMARY,
    rpcId,
    ...(ref === undefined ? {} : { meta: { 'claudecode/toolUseId': ref } }),
    ...(token === undefined ? {} : { token }),
  });
  await settle();
  return exchange;
}

function recordInterruption(): void {
  world.driver.follows.at(-1)?.report([{ type: 'interrupted' }]);
}

function pendingOf(key = KEY): unknown[] {
  const session = sessionOf(key);
  return session?.state === 'waiting' ? [...session.pending] : [];
}

function ping(token: string): InMemoryExchange {
  return sendInMemory(world.channels.handle, token, { jsonrpc: '2.0', id: 7, method: 'ping' });
}

function keysWritten(key = KEY): string[] {
  return world.host.writes.filter((write) => write.startsWith(`${key} `));
}

/** Waits for an end the agent obeys: its going is seen at the liveness watch's next look. */
async function ending<T>(promise: Promise<T>): Promise<T> {
  await settle();
  await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS);
  return promise;
}

async function refusalOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
}

describe('the connection of a launch', () => {
  it('is one per launch, never reused: two launches of a key give two connections, each a UUID', async () => {
    await busySession();
    await requestOf();
    world.host.exit(KEY);
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS);
    await busySession();
    await requestOf();

    const [first, second] = calls;
    expect(first?.connection).toMatch(UUID);
    expect(second?.connection).toMatch(UUID);
    expect(first?.connection).not.toBe(second?.connection);
  });

  it.each([
    ['launching, before SessionStart', 'launching', 200],
    ['live', 'live', 200],
    ['ending', 'ending', 401],
    ['killing', 'killing', 401],
    ['going', 'going', 401],
    ['ended', 'ended', 401],
    ["with an earlier launch's token", 'earlier', 401],
    ['with a token no key owns', 'nobody', 401],
  ] as const)('is authenticated %s: %i', async (_title, phase, status) => {
    exitOnSignal = false;
    let token = 'a-token-nobody-holds';
    if (phase === 'launching') {
      const started = world.host.holdNextStart();
      void world.sessions
        .launch({ key: KEY, directory: DIRECTORY, conversationId: 'c-1' })
        .catch(() => undefined);
      await settle();
      token = world.hooks.tokenOf(KEY) ?? '';
      const exchange = ping(token);
      await settle();
      expect(exchange.status).toBe(status);
      started.open();
      await settle();
      return;
    }
    if (phase !== 'nobody') await busySession();
    token = world.hooks.tokenOf(KEY) ?? token;
    if (phase === 'ending' || phase === 'killing' || phase === 'going' || phase === 'ended') {
      if (phase === 'killing') world.host.holdNextKill();
      if (phase === 'going') world.driver.holdNextResume();
      void world.sessions.end(KEY, 'app').catch(() => undefined);
      await settle();
      if (phase === 'killing') await vi.advanceTimersByTimeAsync(DRIVER_DEFAULTS.ending.boundMs);
      if (phase === 'going' || phase === 'ended') {
        world.host.exit(KEY);
        await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS);
      }
    }
    if (phase === 'earlier') {
      world.host.exit(KEY);
      await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS);
      await busySession();
      token = world.hooks.tokensOf(KEY)[0] ?? '';
    }
    if (phase === 'ended') expect(sessionOf()?.state).toBe('ended');
    const exchange = ping(token);
    await settle();

    expect(exchange.status).toBe(status);
  });
});

describe('a request, a notice and a refusal', () => {
  it("makes its session wait on the session's own request, told to on and follow with its session's key", async () => {
    await busySession();
    await requestOf();

    const [call] = calls;
    expect(sessionOf()).toMatchObject({
      state: 'waiting',
      pending: [{ kind: 'request', id: call?.id }],
    });
    const told = {
      id: expect.any(String),
      message: 'awaitReview',
      kind: 'request',
      input: SUMMARY,
      since: expect.any(String),
      connection: expect.stringMatching(UUID),
      session: { key: KEY },
      target: { key: KEY },
    };
    expect(calls).toEqual([told]);
    expect(requests).toEqual([told]);
    expect('task' in (call as object)).toBe(false);
  });

  it("gives the agent the app's answer as the call's result, settled `app`, the session busy again", async () => {
    await busySession();
    const exchange = await requestOf({ rpcId: 4 });
    const id = calls[0]?.id ?? '';

    await world.channels.respond(id, ANSWER);

    expect(resultFrameOf(exchange)).toEqual({
      jsonrpc: '2.0',
      id: 4,
      result: { content: [{ type: 'text', text: JSON.stringify(ANSWER) }] },
    });
    expect(settlements).toEqual([
      {
        id,
        message: 'awaitReview',
        by: 'app',
        at: expect.any(String),
        connection: calls[0]?.connection,
        session: { key: KEY },
        target: { key: KEY },
      },
    ]);
    expect(sessionOf()?.state).toBe('busy');
  });

  it('lists a request beside a pending ask, in the order they opened', async () => {
    await busySession();
    hook(`${ASK_PATH}call-1`);
    await requestOf();

    const [ask] = world.asks.pending(KEY);
    expect(pendingOf()).toEqual([
      { kind: 'ask', id: ask?.id },
      { kind: 'request', id: calls[0]?.id },
    ]);
  });

  it.each(['busy', 'idle'] as const)(
    'tells a notice to on with its key, the %s session unchanged',
    async (state) => {
      if (state === 'busy') await busySession();
      else await idleSession();
      const before = sessionOf();

      world.call(KEY, { message: 'publishModel', arguments: { rooms: [{ name: 'Hall' }] } });
      await settle();

      expect(calls).toEqual([
        expect.objectContaining({
          message: 'publishModel',
          kind: 'notice',
          input: { rooms: [{ name: 'Hall' }], floors: 1 },
          session: { key: KEY },
          target: { key: KEY },
        }),
      ]);
      expect(sessionOf()).toBe(before);
    },
  );

  it('tells no event of a call whose input does not fit, and keeps one refused record', async () => {
    await busySession();
    world.call(KEY, { message: 'awaitReview', arguments: { summary: 3 } });
    await settle();

    expect(calls).toEqual([]);
    expect(world.records.filter((record) => record.type === 'refused')).toHaveLength(1);
    expect(sessionOf()?.state).toBe('busy');
  });

  it("tells a task's request with its task, the idle session waiting on it, then idle once answered", async () => {
    await idleSession();
    const states = [sessionOf()?.state];
    world.sessions.follow((list) => {
      const state = list.find((each) => each.key === KEY)?.state;
      if (state !== states.at(-1)) states.push(state);
    });
    hook(taskCallStartedPath('a1', 'r1'));
    await requestOf({ ref: 'r1' });

    expect(calls[0]?.task).toEqual({ id: 'a1', type: STUB_TASK_TYPE });
    await world.channels.respond(calls[0]?.id ?? '', ANSWER);
    expect(states).toEqual(['idle', 'waiting', 'idle']);
  });

  it.each([
    ['whose ref no call-started told', 'r9'],
    ['with no ref in its meta', undefined],
  ])("tells a request %s as the session's own", async (_title, ref) => {
    await busySession();
    hook(taskCallStartedPath('a1', 'r1'));
    await requestOf(ref === undefined ? {} : { ref });

    expect('task' in (calls[0] as object)).toBe(false);
  });

  it.each([
    ['its task-finished', '/task-finished'],
    ['a list of tasks without it', '/turn-ended-with-no-task'],
  ])("forgets a task's ref after %s: a call with it is the session's own", async (_title, path) => {
    await busySession();
    hook(taskCallStartedPath('a1', 'r1'));
    hook(path);
    await requestOf({ ref: 'r1' });

    expect('task' in (calls[0] as object)).toBe(false);
  });

  it('keeps a first prompt that waits for the input box from being typed once a request opens', async () => {
    world.driver.promptFitsLaunch = () => false;
    const launched = world.sessions.launch({
      key: KEY,
      directory: DIRECTORY,
      conversationId: 'c-1',
      prompt: PROMPT,
    });
    await settle();
    hook('/ready');
    await requestOf();
    world.host.show(KEY, stubScreen('input-box'));
    await vi.advanceTimersByTimeAsync(4 * SCREEN_INTERVAL_MS);
    await launched.catch(() => undefined);

    expect(keysWritten()).toEqual([]);
    expect(sessionOf()?.state).toBe('waiting');
  });
});

describe('interrupt, end, remove and close over a request', () => {
  it.each([
    ['the cancellation, then the marker', 'cancellation-first'],
    ['the marker, then the cancellation', 'marker-first'],
  ])(
    'interrupts a session waiting on its own request with one press of the busy keys: %s, settled `cancelled` once, `idle`',
    async (_title, how) => {
      await busySession();
      await requestOf({ rpcId: 3 });
      const interrupted = world.sessions.interrupt(KEY);
      await settle();

      expect(keysWritten()).toEqual([`${KEY} Escape`]);
      expect(world.holds.held).toEqual([]);
      if (how === 'cancellation-first') {
        world.cancel(KEY, 3);
        await settle();
        recordInterruption();
      } else {
        recordInterruption();
        world.cancel(KEY, 3);
      }
      await settle();

      await expect(interrupted).resolves.toMatchObject({ action: 'interrupted', state: 'idle' });
      expect(settlements.map(({ by }) => by)).toEqual(['cancelled']);
      expect(sessionOf()?.state).toBe('idle');
      expect(pendingOf()).toEqual([]);
    },
  );

  it('refuses an answer to a request an interrupt cancelled, already-settled `cancelled`', async () => {
    await busySession();
    await requestOf({ rpcId: 3 });
    const interrupted = world.sessions.interrupt(KEY);
    await settle();
    world.cancel(KEY, 3);
    recordInterruption();
    await settle();
    await interrupted;

    const refused = await refusalOf(world.channels.respond(calls[0]?.id ?? '', ANSWER));
    expect(isCockpitError(refused, 'already-settled')).toBe(true);
    expect((refused as CockpitError<'already-settled'>).by).toBe('cancelled');
  });

  it("finds nothing to interrupt beside a task's request over an idle own turn, and stops a busy own turn beside one, the task's request left pending", async () => {
    await idleSession();
    hook(taskCallStartedPath('a1', 'r1'));
    await requestOf({ ref: 'r1' });

    await expect(world.sessions.interrupt(KEY)).resolves.toMatchObject({
      action: 'nothing-to-interrupt',
    });
    expect(keysWritten()).toEqual([]);

    hook(`${PROMPT_PATH}Go on.`);
    const interrupted = world.sessions.interrupt(KEY);
    await settle();
    expect(keysWritten()).toEqual([`${KEY} Escape`]);
    recordInterruption();
    await settle();

    await expect(interrupted).resolves.toMatchObject({ action: 'interrupted', state: 'waiting' });
    expect(pendingOf()).toEqual([{ kind: 'request', id: calls[0]?.id }]);
  });

  it.each([
    ['alone', false],
    ["beside a background task's ask", true],
  ])(
    'finds nothing to interrupt, the session `ended`, when its agent is gone as the key is pressed, its interruption told before its request settled: the request %s',
    async (_title, besideATasksAsk) => {
      await busySession();
      await requestOf();
      if (besideATasksAsk) hook(taskAskPath('a1', 'r1'));
      recordInterruption();
      world.host.exit(KEY);

      await expect(world.sessions.interrupt(KEY)).resolves.toEqual({
        action: 'nothing-to-interrupt',
        state: 'ended',
      });
    },
  );

  it('finds nothing to interrupt, the session `ended`, when its agent is found gone during the wait, its interruption told before its request settled', async () => {
    await busySession();
    await requestOf();
    const interrupted = world.sessions.interrupt(KEY);
    await settle();
    recordInterruption();
    world.host.exit(KEY);
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS);

    await expect(interrupted).resolves.toEqual({ action: 'nothing-to-interrupt', state: 'ended' });
  });

  it("ends a session over its own request by interrupting first: one press, the agent's cancellation settling it, then the signal", async () => {
    await busySession();
    await requestOf({ rpcId: 3 });
    world.host.sendKeys = ((sendKeys) => async (name, keys) => {
      order.push(`keys ${keys.join(' ')}`);
      await sendKeys(name, keys);
    })(world.host.sendKeys.bind(world.host));
    const ended = world.sessions.interruptAndEnd(KEY, 'app');
    await settle();
    world.cancel(KEY, 3);
    recordInterruption();
    await settle();

    await expect(ending(ended)).resolves.toMatchObject({ action: 'ended' });
    expect(order).toEqual(['keys Escape', 'settled', 'signal']);
    expect(settlements.map(({ by }) => by)).toEqual(['cancelled']);
    expect(sessionOf()?.state).toBe('ended');
  });

  it('settles a request whose interrupt went unconfirmed in the step that begins the end, told before the signal, never listed after', async () => {
    await busySession();
    await requestOf();
    world.sessions.follow((list) => {
      const session = list.find((each) => each.key === KEY);
      if (session?.state === 'waiting' && session.pending.some((each) => each.kind === 'request')) {
        order.push('listed');
      }
    });
    order.length = 0;
    const ended = world.sessions.interruptAndEnd(KEY, 'app');
    await settle();
    await vi.advanceTimersByTimeAsync(DRIVER_DEFAULTS.interrupting.boundMs);
    await settle();

    await expect(ending(ended)).resolves.toMatchObject({ action: 'ended' });
    expect(settlements.map(({ by }) => by)).toEqual(['cancelled']);
    expect(order.slice(order.indexOf('settled'))).toEqual(['settled', 'signal']);
  });

  it("settles a task's request as the end begins, before the signal, its stream ended with no result", async () => {
    await idleSession();
    hook(taskCallStartedPath('a1', 'r1'));
    const exchange = await requestOf({ ref: 'r1' });

    await ending(world.sessions.interruptAndEnd(KEY, 'app'));

    expect(order).toEqual(['settled', 'signal']);
    expect(settlements.map(({ by }) => by)).toEqual(['cancelled']);
    expect(exchange.ended).toBe(true);
    expect(resultFrameOf(exchange)).toBeUndefined();
  });

  it('refuses the call the agent sends again once the end began: 401, nothing listed, no event', async () => {
    exitOnSignal = false;
    await idleSession();
    hook(taskCallStartedPath('a1', 'r1'));
    await requestOf({ ref: 'r1' });
    void world.sessions.end(KEY, 'app').catch(() => undefined);
    await settle();

    const again = await requestOf({ ref: 'r1' });

    expect(again.status).toBe(401);
    expect(calls).toHaveLength(1);
    expect(pendingOf()).toEqual([]);
  });

  it('drops a call accepted before the end began whose body arrives after: no event, nothing listed, its stream ended with no frame', async () => {
    exitOnSignal = false;
    await busySession();
    const held = world.call(KEY, { message: 'awaitReview', arguments: SUMMARY, bodyHeld: true });
    await settle();
    void world.sessions.end(KEY, 'app').catch(() => undefined);
    await settle();
    held.release();
    await settle();

    expect(calls).toEqual([]);
    expect(pendingOf()).toEqual([]);
    expect(world.records).toEqual([]);
    expect(held.frames).toEqual([]);
    expect(held.ended).toBe(true);
  });

  it('opens a new call of the launch again once its kill failed, the request the end settled staying settled', async () => {
    exitOnSignal = false;
    await busySession();
    await requestOf({ rpcId: 1 });
    const failure = new Error('tmux could not kill it.');
    world.host.failNextKill(failure);
    const ended = refusalOf(world.sessions.end(KEY, 'app'));
    await settle();
    await vi.advanceTimersByTimeAsync(DRIVER_DEFAULTS.ending.boundMs);
    await settle();
    expect(await ended).toBe(failure);

    await requestOf({ rpcId: 2 });

    expect(pendingOf()).toEqual([{ kind: 'request', id: calls[1]?.id }]);
    const refused = await refusalOf(world.channels.respond(calls[0]?.id ?? '', ANSWER));
    expect((refused as CockpitError<'already-settled'>).by).toBe('cancelled');
  });

  it('settles a request opened while launching once the launch fails, its token refused after', async () => {
    const started = world.host.holdNextStart();
    const launched = refusalOf(
      world.sessions.launch({ key: KEY, directory: DIRECTORY, conversationId: 'c-1' }),
    );
    await settle();
    const token = world.hooks.tokenOf(KEY) ?? '';
    await requestOf({ token });
    expect(calls).toHaveLength(1);

    started.fail(new Error('tmux failed to start it.'));
    await settle();
    await launched;

    expect(settlements.map(({ by }) => by)).toEqual(['cancelled']);
    const after = ping(token);
    await settle();
    expect(after.status).toBe(401);
  });

  it.each([
    ['its agent gone from the host (live → going)', 'gone'],
    ['an end its agent ignores past the bound (live → ending → killing)', 'end-ignored'],
  ])('settles an open request once, `cancelled`, as %s', async (_title, how) => {
    exitOnSignal = false;
    await busySession();
    await requestOf();
    expect(calls).toHaveLength(1);

    if (how === 'gone') {
      world.host.exit(KEY);
      await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS);
    } else {
      void world.sessions.end(KEY, 'app').catch(() => undefined);
      await settle();
      await vi.advanceTimersByTimeAsync(DRIVER_DEFAULTS.ending.boundMs);
    }
    await settle();

    expect(settlements.map(({ by }) => by)).toEqual(['cancelled']);
    expect(pendingOf()).toEqual([]);
  });

  it('tells each of two requests settled exactly once through ending, killing and going', async () => {
    exitOnSignal = false;
    await busySession();
    await requestOf({ rpcId: 1 });
    await requestOf({ rpcId: 2 });
    void world.sessions.end(KEY, 'app').catch(() => undefined);
    await settle();
    await vi.advanceTimersByTimeAsync(DRIVER_DEFAULTS.ending.boundMs);
    await settle();
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS);

    expect(sessionOf()?.state).toBe('ended');
    expect(settlements.map(({ id }) => id).sort()).toEqual(calls.map(({ id }) => id).sort());
  });

  it('lists nothing and tells no event of a request the runtime opens for a connection whose session is ending, and closes that connection', async () => {
    exitOnSignal = false;
    await busySession();
    await requestOf();
    const connection = calls[0]?.connection ?? '';
    void world.sessions.end(KEY, 'app').catch(() => undefined);
    await settle();
    const closing = vi.spyOn(world.channels, 'closeConnection');

    world.channels.sinks.requestOpened({
      id: 'opened-late',
      connection,
      message: 'awaitReview',
      kind: 'request',
      input: SUMMARY,
      since: new Date().toISOString(),
      meta: {},
      arguments: SUMMARY,
    });

    expect(calls).toHaveLength(1);
    expect(pendingOf()).toEqual([]);
    expect(closing).toHaveBeenCalledWith(connection);
  });

  it('tells a settlement of a request no session lists publicly only, with no session', async () => {
    await busySession(OTHER_KEY);
    const before = sessionOf(OTHER_KEY);

    world.channels.sinks.requestSettled({
      id: 'gone-request',
      connection: 'a-connection-no-launch-has',
      message: 'awaitReview',
      by: 'cancelled',
      at: new Date().toISOString(),
    });

    expect(settlements).toEqual([
      {
        id: 'gone-request',
        message: 'awaitReview',
        by: 'cancelled',
        at: expect.any(String),
        connection: 'a-connection-no-launch-has',
      },
    ]);
    expect(sessionOf(OTHER_KEY)).toBe(before);
  });

  it('refuses an answer to a removed key’s request already-settled `cancelled`, not unknown-id', async () => {
    await busySession();
    await requestOf();
    await ending(world.sessions.end(KEY, 'app'));
    world.sessions.forget(KEY);

    const refused = await refusalOf(world.channels.respond(calls[0]?.id ?? '', ANSWER));
    expect(isCockpitError(refused, 'already-settled')).toBe(true);
    expect((refused as CockpitError<'already-settled'>).by).toBe('cancelled');
  });

  it("ends an open request's stream with no frame at the cockpit's close, telling nobody, and refuses an answer after with no code", async () => {
    await busySession();
    const exchange = await requestOf();

    world.close();

    expect(exchange.ended).toBe(true);
    expect(resultFrameOf(exchange)).toBeUndefined();
    expect(settlements).toEqual([]);
    const refused = await refusalOf(world.channels.respond(calls[0]?.id ?? '', ANSWER));
    expect(refused).toBeInstanceOf(Error);
    expect(refused instanceof CockpitError).toBe(false);
  });

  it("lists the launch's denials of the channel in every state but ended, and none when the launch found none", async () => {
    const denial = {
      source: 'user' as const,
      file: '/home/someone/.claude/settings.json',
      rule: 'permissions.deny "mcp__house"',
      messages: 'all' as const,
    };
    world.driver.channelDenied = [denial];
    const seen = new Map<string, unknown>();
    world.sessions.follow((list) => {
      const session = list.find((each) => each.key === KEY);
      if (session !== undefined) {
        seen.set(session.state, 'channelDenied' in session ? session.channelDenied : 'absent');
      }
    });
    await busySession();
    hook(`${ASK_PATH}call-1`);
    await world.asks.answer(world.asks.pending(KEY)[0]?.id ?? '', { allow: true });
    hook('/turn-ended');
    await ending(world.sessions.end(KEY, 'app'));

    expect(Object.fromEntries(seen)).toEqual({
      starting: [denial],
      busy: [denial],
      waiting: [denial],
      idle: [denial],
      ended: 'absent',
    });

    world.driver.channelDenied = undefined;
    await busySession();
    expect('channelDenied' in (sessionOf() as object)).toBe(false);
  });
});

describe('the public members and events', () => {
  it('freeze a call’s input and a settlement to their deepest field', async () => {
    await busySession();
    world.call(KEY, { message: 'publishModel', arguments: { rooms: [{ name: 'Hall' }] } });
    await settle();
    await requestOf();
    await world.channels.respond(calls[1]?.id ?? '', ANSWER);

    const input = calls[0]?.input as { rooms: { name: string }[] };
    expect(Object.isFrozen(input.rooms)).toBe(true);
    expect(Object.isFrozen(input.rooms[0])).toBe(true);
    expect(Object.isFrozen(settlements[0])).toBe(true);
    expect(Object.isFrozen(settlements[0]?.session)).toBe(true);
  });

  it('keep the 1,000 most recent settlements for the snapshot, oldest first', () => {
    for (let each = 0; each <= 1000; each++) {
      world.channels.sinks.requestSettled({
        id: `r-${each}`,
        connection: 'c',
        message: 'awaitReview',
        by: 'cancelled',
        at: new Date().toISOString(),
      });
    }

    const { settled } = world.channels.snapshot();
    expect(settled).toHaveLength(1000);
    expect(settled[0]?.id).toBe('r-1');
    expect(settled.at(-1)?.id).toBe('r-1000');
  });

  it.each([
    ['on, a name the declaration lacks', () => world.channels.on('nope' as never, () => {})],
    [
      'follow, a name the declaration lacks',
      () => world.channels.follow('nope' as never, () => {}),
    ],
    ['follow, a notice', () => world.channels.follow('publishModel' as never, () => {})],
    ['on, with no declaration', () => noChannel().on('awaitReview' as never, () => {})],
    ['follow, with no declaration', () => noChannel().follow('awaitReview' as never, () => {})],
  ])('throw TypeError for %s', (_title, act) => {
    expect(act).toThrow(TypeError);
  });

  it('stop telling a handler once stopped, and tell the next handler when one throws, what it threw to console.error', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const told: string[] = [];
    const stop = world.channels.on('awaitReview', () => void told.push('stopped'));
    stop();
    world.channels.on('awaitReview', () => {
      throw new Error('the handler broke');
    });
    world.channels.on('awaitReview', () => void told.push('next'));
    await busySession();
    await requestOf();

    expect(told).toEqual(['next']);
    expect(errors).toHaveBeenCalledWith(expect.objectContaining({ message: 'the handler broke' }));
    errors.mockRestore();
  });

  it("follow a request message's pending requests in the order they opened, then the new ones, and that message's settlements only", async () => {
    world.close();
    const TWO = defineChannel({
      awaitReview: HOUSE.awaitReview,
      awaitChoice: request({
        description: 'Wait for the person to choose.',
        input: z.object({ options: z.array(z.string()) }),
        output: z.string(),
      }),
    });
    world = channelWorld({ declaration: TWO });
    await busySession();
    await requestOf({ rpcId: 1 });
    await requestOf({ rpcId: 2 });
    world.call(KEY, { message: 'awaitChoice', arguments: { options: ['a'] }, rpcId: 3 });
    await settle();
    const followed: string[] = [];
    const settledOf: string[] = [];
    world.channels.follow(
      'awaitReview',
      (each) => void followed.push(each.id),
      (settled) => void settledOf.push(settled.message),
    );
    await requestOf({ rpcId: 4 });
    const pending = world.channels.snapshot().pending;
    const choice = pending.find((each) => each.message === 'awaitChoice');
    await world.channels.respond(choice?.id ?? '', 'a');
    await world.channels.respond(followed[0] ?? '', ANSWER);

    expect(followed).toEqual(
      pending.filter((each) => each.message === 'awaitReview').map((each) => each.id),
    );
    expect(followed).toHaveLength(3);
    expect(settledOf).toEqual(['awaitReview']);
  });

  it('give a follower that answers the first pending as it is given it the second too, then the settlement', async () => {
    await busySession();
    await requestOf({ rpcId: 1 });
    await requestOf({ rpcId: 2 });
    const [one, two] = world.channels.snapshot().pending.map(({ id }) => id);
    const told: string[] = [];

    world.channels.follow(
      'awaitReview',
      ({ id }) => {
        told.push(`${id} opened`);
        if (id === one) void world.channels.respond(id, ANSWER);
      },
      ({ id, by }) => void told.push(`${id} ${by}`),
    );
    await settle();

    expect(told).toEqual([`${one} opened`, `${two} opened`, `${one} app`]);
  });

  it('give a request once to a follow started from an on handler of its message as it opens', async () => {
    const followed: string[] = [];
    const stopOn = world.channels.on('awaitReview', () => {
      stopOn();
      world.channels.follow('awaitReview', (each) => void followed.push(each.id));
    });
    await busySession();
    await requestOf();

    expect(followed).toEqual([calls[0]?.id]);
  });

  it('give a request once to a follow started from a sessions listener as its session lists it', async () => {
    const followed: string[] = [];
    let started = false;
    world.sessions.follow((sessions) => {
      const waiting = sessions.some((each) => each.key === KEY && each.state === 'waiting');
      if (!waiting || started) return;
      started = true;
      world.channels.follow('awaitReview', (each) => void followed.push(each.id));
    });
    await busySession();
    await requestOf();

    expect(started).toBe(true);
    expect(followed).toEqual([calls[0]?.id]);
  });

  it('refuse every answer unknown-id with no channel', async () => {
    const refused = await refusalOf(noChannel().respond('r-1', ANSWER));

    expect(isCockpitError(refused) && refused.code).toBe('unknown-id');
    expect(refused).toMatchObject({ id: 'r-1' });
  });
});

describe('the records for the activity listing', () => {
  it("carry the call's key, task, ref, connection, arguments and outcome; none for a call dropped while checked", async () => {
    await idleSession();
    hook(taskCallStartedPath('a1', 'r1'));
    await requestOf({ ref: 'r1' });
    const connection = calls[0]?.connection;
    await world.channels.respond(calls[0]?.id ?? '', { approved: true });
    world.call(KEY, {
      message: 'awaitReview',
      arguments: { summary: 3 },
      meta: { 'claudecode/toolUseId': 'r2' },
    });
    world.call(KEY, {
      message: 'publishModel',
      arguments: { rooms: [] },
      meta: { 'claudecode/toolUseId': 'r3' },
    });
    await settle();

    expect(world.records).toEqual([
      expect.objectContaining({
        type: 'call',
        key: KEY,
        task: { id: 'a1', type: STUB_TASK_TYPE },
        ref: 'r1',
        connection,
        message: 'awaitReview',
        kind: 'request',
        arguments: SUMMARY,
        input: SUMMARY,
      }),
      expect.objectContaining({
        type: 'settled',
        key: KEY,
        ref: 'r1',
        connection,
        by: 'app',
        output: { approved: true, note: '' },
      }),
      expect.objectContaining({
        type: 'refused',
        key: KEY,
        ref: 'r2',
        arguments: { summary: 3 },
        issues: [expect.objectContaining({ path: ['summary'] })],
      }),
      expect.objectContaining({
        type: 'call',
        key: KEY,
        ref: 'r3',
        kind: 'notice',
        arguments: { rooms: [] },
        input: { rooms: [], floors: 1 },
      }),
    ]);
  });
});

describe("the records of the assignment loop's calls", () => {
  /** The session's world anew on a declaration with assignments, nothing followed. */
  function questWorld(): void {
    world.close();
    world = channelWorld({ declaration: QUEST });
  }

  function loopCall(tool: string, args: unknown, ref: string, rpcId: number): InMemoryExchange {
    return world.call(KEY, {
      message: tool,
      arguments: args,
      rpcId,
      meta: { 'claudecode/toolUseId': ref },
    });
  }

  it('carry each call of a tool of the loop with its key, task, ref, connection, tool and arguments as sent, whatever came of it; a notice answered with a cancellation is one refused record with what ended; none for a call dropped while checked', async () => {
    questWorld();
    exitOnSignal = false;
    await busySession();
    const connection = world.sessions.channelLaunchOf(KEY)?.connection;
    const at = T0.toISOString();
    const place = { key: KEY, connection, at };
    hook(taskCallStartedPath('a1', 'r1'));

    loopCall('next_assignment', {}, 'r1', 1);
    await settle();
    loopCall('next_assignment', {}, 'r2', 2);
    await settle();

    const waited = {
      type: 'loop',
      ...place,
      task: { id: 'a1', type: STUB_TASK_TYPE },
      ref: 'r1',
      tool: 'next_assignment',
      arguments: {},
      meta: { 'claudecode/toolUseId': 'r1' },
    };
    const refusedWait = {
      type: 'loop',
      ...place,
      ref: 'r2',
      tool: 'next_assignment',
      arguments: {},
      meta: { 'claudecode/toolUseId': 'r2' },
    };
    expect(world.records).toEqual([waited, refusedWait]);

    const { id } = await world.channels.assign({ key: KEY }, 'check', { code: 'x' });
    const misfit = { assignment: id, result: { passed: 'yes' } };
    loopCall('return_check', misfit, 'r3', 3);
    await settle();
    await world.channels.cancel(id);
    loopCall('say', { text: 'Half way.' }, 'r4', 4);
    await settle();
    const held = world.call(KEY, { message: 'next_assignment', rpcId: 5, bodyHeld: true });
    await settle();
    void world.sessions.end(KEY, 'app').catch(() => undefined);
    await settle();
    held.release();
    await settle();

    expect(world.records).toEqual([
      waited,
      refusedWait,
      {
        type: 'loop',
        ...place,
        ref: 'r3',
        tool: 'return_check',
        arguments: misfit,
        meta: { 'claudecode/toolUseId': 'r3' },
      },
      {
        type: 'refused',
        ...place,
        ref: 'r4',
        message: 'say',
        kind: 'notice',
        arguments: { text: 'Half way.' },
        issues: [],
        ended: { assignment: id, state: 'cancelled' },
        meta: { 'claudecode/toolUseId': 'r4' },
      },
    ]);
  });
});

describe('the channel a launch gives the driver', () => {
  it("names the declaration's messages when it has no assignment", async () => {
    await busySession();

    expect(world.driver.launches[0]?.channel?.messages).toEqual(['publishModel', 'awaitReview']);
  });

  it("names the tools the agent is served, not the declaration's keys: the loop's tools in place of each assignment's own name", async () => {
    world.close();
    world = channelWorld({ declaration: QUEST });
    await busySession();

    expect(world.driver.launches[0]?.channel?.messages).toEqual([
      'say',
      'ask',
      'next_assignment',
      'return_check',
      'return_grade',
      'fail_assignment',
    ]);
  });
});

/** A process of the app anew: a world of its own, its follow and handlers as `beforeEach` gives them. */
function restartedWorld(): void {
  world.close();
  world = channelWorld();
  calls = [];
  requests = [];
  settlements = [];
  world.channels.on('awaitReview', (call) => void calls.push(call));
  world.channels.follow(
    'awaitReview',
    (each) => void requests.push(each),
    (settled) => void settlements.push(settled),
  );
}

/** The id a request is given, in a process anew, for a call of a ref in a session of a key and conversation. */
async function idInNewProcess(key: string, conversationId: string, ref: string): Promise<string> {
  restartedWorld();
  await busySession(key, conversationId);
  await requestOf({ key, ref });
  return requests[0]?.id ?? '';
}

describe("a request's id", () => {
  it("is the same in another process for the same key, conversation and agent's call, shaped as a UUID", async () => {
    await busySession(KEY, 'c-1');
    await requestOf({ ref: 'toolu_1' });
    const first = requests[0]?.id;

    const again = await idInNewProcess(KEY, 'c-1', 'toolu_1');

    expect(first).toMatch(UUID);
    expect(again).toBe(first);
  });

  it.each([
    ['another key', OTHER_KEY, 'c-1', 'toolu_1'],
    ['another conversation', KEY, 'c-2', 'toolu_1'],
    ["another agent's call", KEY, 'c-1', 'toolu_2'],
  ])('differs for %s', async (_title, key, conversationId, ref) => {
    const base = await idInNewProcess(KEY, 'c-1', 'toolu_1');

    expect(await idInNewProcess(key, conversationId, ref)).not.toBe(base);
  });

  it("is a new UUID for each call that carries no id of the agent's", async () => {
    await busySession();
    await requestOf({ rpcId: 1 });
    await requestOf({ rpcId: 2 });

    const [first, second] = requests.map((each) => each.id);
    expect(first).toMatch(UUID);
    expect(second).toMatch(UUID);
    expect(first).not.toBe(second);
  });

  it('is never one held: a second call of the same ref while the first is pending, or once it is settled, gets its own', async () => {
    await busySession();
    await requestOf({ ref: 'toolu_1', rpcId: 1 });
    await requestOf({ ref: 'toolu_1', rpcId: 2 });
    const [first, second] = requests.map((each) => each.id);

    expect(second).not.toBe(first);
    expect(world.channels.snapshot().pending.map((each) => each.id)).toEqual([first, second]);
    await world.channels.respond(first ?? '', ANSWER);
    expect(settlements.map((each) => each.id)).toEqual([first]);
    expect(world.channels.snapshot().pending.map((each) => each.id)).toEqual([second]);

    await requestOf({ ref: 'toolu_1', rpcId: 3 });
    const third = requests[2]?.id;
    expect(third).toMatch(UUID);
    expect([first, second]).not.toContain(third);
    await expect(world.channels.respond(third ?? '', ANSWER)).resolves.toBeUndefined();
  });

  it('is never one settled lost at start: a live call whose ref makes it gets its own, pending and answerable', async () => {
    await busySession(KEY, 'c-1');
    const lost = requestIdOf(KEY, 'c-1', 'toolu_1');
    world.channels.lostAtStart(KEY, lost, 'awaitReview', T0.toISOString());

    await requestOf({ ref: 'toolu_1' });
    const live = requests[0]?.id;

    expect(live).toMatch(UUID);
    expect(live).not.toBe(lost);
    expect(world.channels.snapshot().pending.map((each) => each.id)).toEqual([live]);
    await expect(world.channels.respond(live ?? '', ANSWER)).resolves.toBeUndefined();
  });
});

describe('a request lost at start', () => {
  const LOST = '0b7e2c4a-5d1f-4c3e-9a8b-1f2e3d4c5b6a';
  const AT = '2026-11-29T10:00:05.000Z';

  it('is kept settled lost for the snapshot, told once to the followers of its message, never to an on handler', async () => {
    await busySession();
    const connection = world.sessions.channelLaunchOf(KEY)?.connection;

    world.channels.lostAtStart(KEY, LOST, 'awaitReview', AT);

    const lost = {
      id: LOST,
      message: 'awaitReview',
      by: 'lost',
      at: AT,
      connection,
      session: { key: KEY },
      target: { key: KEY },
    };
    const { pending, settled } = world.channels.snapshot();
    expect(connection).toMatch(UUID);
    expect(settled).toEqual([lost]);
    expect(pending.map((each) => each.id)).not.toContain(LOST);
    expect(settlements).toEqual([lost]);
    expect(calls).toEqual([]);
  });

  it('refuses an answer unknown-id before it is recorded, already-settled by lost after', async () => {
    await busySession();

    const before = await refusalOf(world.channels.respond(LOST, ANSWER));
    world.channels.lostAtStart(KEY, LOST, 'awaitReview', AT);
    const after = await refusalOf(world.channels.respond(LOST, ANSWER));

    expect(before).toBeInstanceOf(CockpitError);
    expect(before).toMatchObject({ code: 'unknown-id', id: LOST });
    expect(after).toBeInstanceOf(CockpitError);
    expect(after).toMatchObject({ code: 'already-settled', id: LOST, by: 'lost' });
  });

  it('is not one this process opened, open or settled: nothing held, told or recorded, and says so', async () => {
    await busySession(KEY, 'c-1');
    await requestOf({ ref: 'toolu_1' });
    const id = requests[0]?.id ?? '';
    const recordsBefore = world.records.length;

    const whileOpen = world.channels.lostAtStart(KEY, id, 'awaitReview', AT);
    await world.channels.respond(id, ANSWER);
    const toldBefore = settlements.length;
    const onceSettled = world.channels.lostAtStart(KEY, id, 'awaitReview', AT);

    expect(id).toBe(requestIdOf(KEY, 'c-1', 'toolu_1'));
    expect([whileOpen, onceSettled]).toEqual([false, false]);
    expect(settlements).toHaveLength(toldBefore);
    expect(world.channels.snapshot().settled.map(({ id, by }) => ({ id, by }))).toEqual([
      { id, by: 'app' },
    ]);
    expect(
      world.records.slice(recordsBefore).filter((record) => record.type === 'settled'),
    ).toHaveLength(1);
  });

  it("is written once as its key's settled record, by lost", async () => {
    await busySession();
    const connection = world.sessions.channelLaunchOf(KEY)?.connection;

    world.channels.lostAtStart(KEY, LOST, 'awaitReview', AT);

    expect(world.records.filter((record) => record.type === 'settled')).toEqual([
      {
        type: 'settled',
        key: KEY,
        id: LOST,
        connection,
        message: 'awaitReview',
        by: 'lost',
        at: AT,
      },
    ]);
  });
});
