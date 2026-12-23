import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { HostedTarget } from '../../src/hosted/index.ts';
import { toolError, UUID } from '../support/channel-client.ts';
import { assignmentIn, LOOP_TEXT } from '../support/channel-loop.ts';
import {
  answerTo,
  connectionAt,
  type HostedExchange,
  hostedWorld,
  INITIALIZE,
  isHeld,
  useHostedWorlds,
} from '../support/hosted-world.ts';

// Who is who: a user and a key never read as another's, a session id good for its own user and key
// alone, and an address that says nothing to who has no token.

useHostedWorlds();

/** What an answer says, to the last byte. */
const saidBy = ({ status, headers, body }: HostedExchange) => ({ status, headers, body });

describe('two places', () => {
  it.each<[string, HostedTarget, HostedTarget]>([
    ['two users, one key', { user: 'ann', key: 'k1' }, { user: 'bob', key: 'k1' }],
    ['one user, two keys', { user: 'ann', key: 'k1' }, { user: 'ann', key: 'k2' }],
    ['names that join alike', { user: 'a', key: 'b-c' }, { user: 'a-b', key: 'c' }],
    ['a user named __proto__', { user: '__proto__', key: 'k1' }, { user: 'ann', key: 'k1' }],
    ['a user named constructor', { user: 'constructor', key: 'k1' }, { user: 'ann', key: 'k1' }],
    ['a user with a slash', { user: 'a/b', key: 'c' }, { user: 'a', key: 'b' }],
    ['a user named as another’s key', { user: 'k1', key: 'k2' }, { user: 'k2', key: 'k1' }],
    ['users that differ in case', { user: 'Ann', key: 'k1' }, { user: 'ann', key: 'k1' }],
  ])('never touch each other’s work, calls or presence: %s', async (_name, one, other) => {
    const world = hostedWorld();
    const first = await world.connected(one.user, one.key);
    const second = await world.connected(other.user, other.key);
    const firstWaits = await first.wait('mark-1', { rpcId: 1 });
    const secondWaits = await second.wait('mark-2', { rpcId: 1 });

    const { id: firsts } = await world.assign(one.user, one.key, 'a');
    expect(assignmentIn(answerTo(firstWaits)).id).toBe(firsts);
    expect(isHeld(secondWaits)).toBe(true);
    expect(world.cockpit.channel.presence(other)).toMatchObject({
      state: 'waiting',
      target: other,
    });

    const { id: seconds } = await world.assign(other.user, other.key, 'b');
    expect(assignmentIn(answerTo(secondWaits)).id).toBe(seconds);
    const from = world.told.length;
    expect(answerTo(await first.returns(seconds))).toEqual(
      toolError(LOOP_TEXT.notYours(seconds, firsts, 'check')),
    );
    expect(world.linesSince(from)).toEqual([]);

    const firstAsks = await first.ask({ rpcId: 5 });
    const secondAsks = await second.ask({ rpcId: 5 });
    await first.cancel(5);
    expect([isHeld(firstAsks), isHeld(secondAsks)]).toEqual([false, true]);

    await first.returns(firsts);
    expect(world.told.at(-1)?.record.target).toEqual(one);
    expect(world.cockpit.channel.presence(one).target).toEqual(one);
    expect(world.cockpit.channel.presence(other)).toMatchObject({
      state: 'working',
      target: other,
    });
  });
});

describe('a session id', () => {
  it('that is not of this user and this key is unknown, whosever it is, and nothing of its own changes', async () => {
    const world = hostedWorld();
    const ann = await world.connected('ann', 'k1');
    const others = [
      await world.connected('bob', 'k1'),
      await world.connected('ann', 'k2'),
    ] as const;
    const waiting = [await others[0].wait(), await others[1].wait()];
    const from = world.told.length;

    const given = [
      others[0].session,
      others[1].session,
      randomUUID(),
      '',
      `${ann.session}, ${ann.session}`,
    ].map(String);
    const answers: HostedExchange[] = [];
    for (const sessionId of given) {
      answers.push(await ann.wait(undefined, { sessionId }));
      answers.push(await ann.cancel(waiting[0]?.rpcId ?? 0, { sessionId }));
    }

    expect(answers.map(({ status }) => status)).toEqual(answers.map(() => 404));
    const [first] = answers.map(saidBy);
    for (const answer of answers) expect(saidBy(answer)).toEqual(first);
    expect(first?.body).toBeUndefined();
    expect(waiting.map(isHeld)).toEqual([true, true]);
    expect(world.linesSince(from)).toEqual([]);
  });

  it('is a UUID, new at each beginning, and no record’s connection, which stays the same over its requests', async () => {
    const world = hostedWorld();
    const agent = await world.connected('ann', 'k1');
    await agent.say();
    await agent.ask();
    await agent.wait();
    const again = await world.connected('ann', 'k1');
    await again.say();

    expect(world.sessionIds).toHaveLength(2);
    for (const id of world.sessionIds) expect(id).toMatch(UUID);
    expect(new Set(world.sessionIds).size).toBe(2);
    const connections = world.told.map(
      ({ record }) => (record as unknown as { connection: string }).connection,
    );
    expect(connections).toHaveLength(4);
    expect(new Set(connections.slice(0, 3)).size).toBe(1);
    expect(connections[3]).not.toBe(connections[0]);
    for (const connection of connections) {
      expect(connection).toMatch(UUID);
      expect(world.sessionIds).not.toContain(connection);
    }

    // Each request asked the app, with the token and nothing else.
    expect(world.asked.length).toBeGreaterThanOrEqual(6);
    expect(new Set(world.asked.map(({ args }) => args.length))).toEqual(new Set([1]));
    expect(new Set(world.asked.map(({ args }) => args[0]))).toEqual(new Set([agent.token]));
  });
});

describe('an address', () => {
  it('says nothing to who has no token of a user’s: one answer for all, with no body', async () => {
    const world = hostedWorld();
    const agent = await world.connected('ann', 'k1');
    await agent.wait();
    const requests = [
      { path: '/k1' },
      { path: '/nobody-here' },
      { path: '/' },
      { path: '/k1/deeper' },
      { path: '/k1', method: 'GET' },
      { path: '/k1', sessionId: String(agent.session) },
    ];

    const answers: HostedExchange[] = [];
    for (const token of [null, world.token()]) {
      for (const request of requests) {
        answers.push(await world.request(INITIALIZE, { ...request, token }));
      }
    }

    const [first] = answers.map(saidBy);
    expect(first).toMatchObject({ status: 401, body: undefined });
    for (const answer of answers) expect(saidBy(answer)).toEqual(first);
  });

  it('with no agent answers its user as one with', async () => {
    const world = hostedWorld();
    await (await world.connected('ann', 'k1')).wait();
    const answers = [];
    for (const key of ['k1', 'nobody-here']) {
      const agent = world.agent('ann', key);
      const begun = await agent.initialize();
      const listed = await agent.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
      const { 'mcp-session-id': id, ...headers } = begun.headers;
      expect(id).toMatch(UUID);
      answers.push([{ ...saidBy(begun), headers }, saidBy(listed)]);
    }

    expect(answers[0]?.map(({ status }) => status)).toEqual([200, 200]);
    expect(answers[1]).toEqual(answers[0]);
    expect(connectionAt(world, 'ann', 'nobody-here')).toBeUndefined();
  });
});
