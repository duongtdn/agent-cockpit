import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  failing,
  HOSTED,
  HOSTED_TEXT,
  type HostedExchange,
  type HostedSend,
  type HostedWorld,
  hostedWorld,
  INITIALIZE,
  isHeld,
  type Lookup,
  pass,
  settle,
  UNJUDGED_STATUS,
  useHostedWorlds,
} from '../support/hosted-world.ts';

// The checks a request passes before it is served: their order, each answer, what is an address,
// and what the app's `authenticate` may give.

useHostedWorlds();

/** What fails each check alone, in the order the checks are made. */
const FAILS = {
  origin: { headers: { origin: 'https://quest.example' } },
  noToken: { token: null },
  noKey: { path: '/' },
  method: { method: 'GET' },
  session: { sessionId: randomUUID() },
  length: { declaredLength: HOSTED.bodyBytes + 1 },
} as const satisfies Record<string, HostedSend>;

/** Sends `initialize` with ann's token to her key, but for what is given. */
function sent(world: HostedWorld, given: HostedSend): Promise<HostedExchange> {
  return world.request(INITIALIZE, { path: '/k1', token: world.token('ann'), ...given });
}

describe('the checks of a request', () => {
  const LATER = { ...FAILS.noKey, ...FAILS.method, ...FAILS.session, ...FAILS.length };

  it.each<[string, number, HostedSend, asked: number]>([
    ['an Origin', 403, { ...LATER, ...FAILS.noToken, ...FAILS.origin }, 0],
    ['no token', 401, { ...LATER, ...FAILS.noToken }, 0],
    ['a token of nobody’s', 401, LATER, 1],
    ['no key', 400, LATER, 1],
    ['another method', 405, { ...FAILS.method, ...FAILS.session, ...FAILS.length }, 1],
    ['an unknown session', 404, { ...FAILS.session, ...FAILS.length }, 1],
    ['a length over the limit', 413, FAILS.length, 1],
  ])(
    'are made in one order: %s is answered, %i, whatever else is wrong',
    async (name, status, given, asked) => {
      const world = hostedWorld();
      const token = world.token(name === 'a token of nobody’s' ? undefined : 'ann');

      const answer = await sent(world, { token, ...given });

      expect(answer.status).toBe(status);
      expect(world.asked).toHaveLength(asked);
      expect(answer.pulled).toBe(0);
      expect(world.told).toEqual([]);
    },
  );

  it.each<{
    what: string;
    status: number;
    text?: string;
    given: (world: HostedWorld) => HostedSend;
    next?: (answer: HostedExchange) => unknown;
    headers?: Record<string, string>;
  }>([
    { what: 'an Origin', status: 403, given: () => FAILS.origin },
    { what: 'no token', status: 401, given: () => FAILS.noToken },
    { what: 'a token of nobody’s', status: 401, given: (world) => ({ token: world.token() }) },
    {
      what: 'a token that could not be judged',
      status: UNJUDGED_STATUS,
      text: HOSTED_TEXT.unjudged,
      given: (world) => {
        const token = world.token('ann');
        world.lookups(token, failing());
        return { token };
      },
    },
    { what: 'no key', status: 400, given: () => FAILS.noKey },
    {
      what: 'another method',
      status: 405,
      given: () => FAILS.method,
      headers: { allow: 'POST' },
    },
    { what: 'an unknown session', status: 404, given: () => FAILS.session },
    { what: 'a declared length over the limit', status: 413, given: () => FAILS.length },
    {
      what: 'a body that passes the limit',
      status: 413,
      given: () => ({ openBody: ' '.repeat(HOSTED.bodyBytes) }),
      next: (answer) => answer.push(' '),
    },
    {
      what: 'a body not whole in its time',
      status: 408,
      given: () => ({ openBody: '{' }),
      next: () => pass(HOSTED.bodyMs),
    },
  ])(
    'answer each alone with its status, its text or none, and the connection closed: $what',
    async ({ status, text, given, next, headers = {} }) => {
      const world = hostedWorld();

      const answer = await sent(world, given(world));
      await next?.(answer);
      await settle();

      expect(answer.status).toBe(status);
      expect(answer.body).toBe(text);
      expect(answer.headers).toMatchObject({ connection: 'close', ...headers });
      expect(answer.headers).not.toHaveProperty('mcp-session-id');
      expect(world.sessionIds).toEqual([]);
    },
  );
});

describe('a request whose body the app read before it reached the handler', () => {
  it('is answered 500 at once, its connection closed, and told to the app as what it is: a body parser mounted first', async () => {
    const world = hostedWorld();

    const answer = await sent(world, { parsed: true });

    expect(answer.status).toBe(500);
    expect(answer.body).toBeUndefined();
    expect(answer.headers.connection).toBe('close');
    expect(world.errors).toMatchObject([{ code: 'internal-failure', where: 'agent-endpoint' }]);
    expect(world.errors[0]?.message).toBe(
      "The body of a request was read before it reached the cockpit: mount the cockpit's handlers ahead of any body parser.",
    );
    expect(world.sessionIds).toEqual([]);
  });

  it('is answered 503 where its token could not be judged, and cancels nothing', async () => {
    const world = hostedWorld();
    const agent = await world.connected('ann', 'k1');
    const held = await agent.ask();
    world.lookups(agent.token, failing());

    const answer = await agent.cancel(held.rpcId, { parsed: true });

    expect(answer.status).toBe(UNJUDGED_STATUS);
    expect(answer.body).toBe(HOSTED_TEXT.unjudged);
    expect(answer.ended).toBe(true);
    expect(isHeld(held)).toBe(true);
  });
});

describe('an address', () => {
  it.each([
    ['/a', 200],
    ['/rust-3', 200],
    [`/${'k'.repeat(100)}`, 200],
    ['/a?x=1', 200],
    ['/', 400],
    ['', 400],
    [`/${'k'.repeat(101)}`, 400],
    ['/A', 400],
    ['/a_b', 400],
    ['/a/', 400],
    ['/a/b', 400],
    ['/%61', 400],
  ])('is one key and nothing else: %s is %i', async (path, status) => {
    expect((await sent(hostedWorld(), { path })).status).toBe(status);
  });
});

describe('what authenticate gives', () => {
  const never = () => new Promise<string>(() => {});
  const later = (ms: number, user: string) => () =>
    new Promise<string>((resolve) => setTimeout(() => resolve(user), ms));

  it.each<[string, Lookup, number]>([
    ['nothing', () => undefined, 401],
    ['null', () => null, 401],
    ['an empty text', () => '', UNJUDGED_STATUS],
    ['257 characters', () => 'u'.repeat(HOSTED.idLength + 1), UNJUDGED_STATUS],
    ['a number', () => 7, UNJUDGED_STATUS],
    ['a throw', failing(), UNJUDGED_STATUS],
    ['a rejection', () => Promise.reject(new Error('The database is away.')), UNJUDGED_STATUS],
    ['nothing in 10 s, then a user', later(HOSTED.lookupMs + 1, 'ann'), UNJUDGED_STATUS],
    ['a user at once', () => 'u'.repeat(HOSTED.idLength), 200],
    ['a user by a promise', async () => 'ann', 200],
    ['a user 1 ms before 10 s', later(HOSTED.lookupMs - 1, 'ann'), 200],
  ])('is a user, nobody, or a token not judged: %s', async (_name, lookup, status) => {
    const world = hostedWorld();
    const token = world.token();
    world.lookups(token, lookup);

    const answer = await sent(world, { token });
    await pass(HOSTED.lookupMs);

    expect(answer.status).toBe(status);
    const unjudged = status === UNJUDGED_STATUS;
    expect(answer.body).toEqual(
      unjudged ? HOSTED_TEXT.unjudged : status === 200 ? expect.anything() : undefined,
    );
    expect(world.errors.map(({ where }) => where)).toEqual(unjudged ? ['authenticate'] : []);
    expect(answer.headers).not.toHaveProperty('retry-after');
    const said = [answer.status, answer.body];
    await pass(HOSTED.lookupMs);
    expect([answer.status, answer.body]).toEqual(said);
    expect('mcp-session-id' in answer.headers).toBe(status === 200);
  });

  it('is waited for 10 s, no more', async () => {
    const world = hostedWorld();
    const token = world.token();
    world.lookups(token, never);

    const answer = await sent(world, { token });
    await pass(HOSTED.lookupMs - 1);
    expect(answer.status).toBeUndefined();
    await pass(1);
    expect(answer.status).toBe(UNJUDGED_STATUS);
  });
});
