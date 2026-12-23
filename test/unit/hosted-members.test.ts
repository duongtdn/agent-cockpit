import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { notice } from '../../src/channel/index.ts';
import type { CockpitError } from '../../src/hosted/index.ts';
import { QUEST, UUID } from '../support/channel-client.ts';
import {
  consoleSaid,
  failing,
  HOSTED,
  hostedWorld,
  pass,
  useHostedWorlds,
} from '../support/hosted-world.ts';

// The channel's members over a user and a key, and what an app is told.

useHostedWorlds();

const now = () => new Date().toISOString();

/** What a promise, or a call that throws at once, was refused with. */
async function refusalOf(act: () => unknown): Promise<unknown> {
  try {
    await act();
    return undefined;
  } catch (error) {
    return error;
  }
}

describe('a target', () => {
  it.each<[string, unknown]>([
    ['nothing', undefined],
    ['a text', 'ann/k1'],
    ['no user', { key: 'k1' }],
    ['no key', { user: 'ann' }],
    ['a user that is no text', { user: 7, key: 'k1' }],
    ['a key that is no text', { user: 'ann', key: 7 }],
    ['an empty user', { user: '', key: 'k1' }],
    ['a user of 257 characters', { user: 'u'.repeat(HOSTED.idLength + 1), key: 'k1' }],
    ['a key of capitals', { user: 'ann', key: 'K1' }],
    ['a key of 101 characters', { user: 'ann', key: 'k'.repeat(101) }],
  ])('of another shape is a TypeError, whatever the message: %s', async (_name, target) => {
    const { channel } = hostedWorld().cockpit;

    for (const refusal of [
      await refusalOf(() =>
        channel.assign(target as never, 'no-such-message' as never, {} as never),
      ),
      await refusalOf(() => channel.presence(target as never)),
    ]) {
      expect(refusal).toBeInstanceOf(TypeError);
      expect((refusal as TypeError).message).toMatch(/target/i);
    }
  });
});

describe('a record of a hosted cockpit', () => {
  it('names its user and its key and no session, whatever it is of', async () => {
    const world = hostedWorld();
    const target = { user: 'ann', key: 'k1' };
    const agent = await world.connected('ann', 'k1');
    const id = expect.stringMatching(UUID);
    const last = () => world.told.at(-1)?.record;
    const since = now();

    await agent.say();
    const connection = (last() as { connection?: string } | undefined)?.connection;
    expect(connection).toMatch(UUID);
    const call = { id, since, connection, target };
    expect(last()).toStrictEqual({
      ...call,
      message: 'say',
      kind: 'notice',
      input: { text: 'Hello.' },
    });

    await agent.ask();
    const asked = { ...call, message: 'ask', kind: 'request', input: { question: 'Which?' } };
    expect(last()).toStrictEqual(asked);
    await pass(1000);
    await world.cockpit.channel.respond((last() as unknown as { id: string }).id, { answer: 'x' });
    expect(last()).toStrictEqual({ id, connection, target, message: 'ask', by: 'app', at: now() });

    await agent.wait();
    expect(last()).toStrictEqual({ state: 'waiting', since: now(), connection, target });

    const from = world.told.length;
    const handedAt = now();
    const { id: work } = await world.assign('ann', 'k1', 'x');
    const assigned = {
      id: work,
      message: 'check',
      input: { code: 'x', strict: false },
      since: handedAt,
      connection,
      target,
    };
    expect(world.told.slice(from).map(({ record }) => record)).toStrictEqual([
      { ...assigned, state: 'queued', place: 1 },
      { ...assigned, state: 'taken', takenAt: handedAt },
      { state: 'working', since: handedAt, silentSince: handedAt, connection, target },
    ]);

    await pass(1000);
    const settledFrom = world.told.length;
    await agent.returns(work);
    expect(world.told[settledFrom]?.record).toStrictEqual({
      ...assigned,
      state: 'done',
      takenAt: handedAt,
      settledAt: now(),
      output: { passed: true, notes: '' },
    });

    expect(world.cockpit.channel.presence({ user: 'ann', key: 'never-seen' })).toStrictEqual({
      state: 'absent',
      since: now(),
      target: { user: 'ann', key: 'never-seen' },
    });
  });
});

describe('an assignment nobody can take', () => {
  it('is refused with its whole target; no message holds the user’s id', async () => {
    const world = hostedWorld({ assignments: { lineLimit: 0 } });
    const user = 'the-users-own-id';
    const target = { user, key: 'k1' };
    const assign = () => world.cockpit.channel.assign(target, 'check', { code: 'x' });

    const absent = (await refusalOf(assign)) as CockpitError<'agent-absent'>;
    expect(absent).toMatchObject({ code: 'agent-absent', target });

    const agent = await world.connected(user, 'k1');
    await agent.wait();
    await world.assign(user, 'k1', 'taken');
    const full = (await refusalOf(assign)) as CockpitError<'line-full'>;
    expect(full).toMatchObject({ code: 'line-full', target, limit: 0 });

    expect([absent, full].filter(({ message }) => message.includes(user))).toEqual([]);
  });
});

describe('a follower', () => {
  it('hears every user’s records, each with its own target', async () => {
    const world = hostedWorld();
    for (const user of ['ann', 'bob']) await (await world.connected(user, 'k1')).say();

    expect(world.linesSince(0)).toEqual(['notice say ann/k1', 'notice say bob/k1']);
  });

  it('that throws is written to the console, and the next is told all the same', async () => {
    const world = hostedWorld();
    const thrown = new Error('A handler of the app’s.');
    world.cockpit.channel.on('say', () => {
      throw thrown;
    });
    const next: unknown[] = [];
    world.cockpit.channel.on('say', (call) => next.push(call.input));

    await (await world.connected('ann', 'k1')).say();

    expect(next).toEqual([{ text: 'Hello.' }]);
    expect(consoleSaid().flat()).toContain(thrown);
  });

  it('stopped hears no more', async () => {
    const world = hostedWorld();
    const heard: string[] = [];
    const stop = world.cockpit.channel.on('say', ({ target }) => heard.push(target.user));
    const agent = await world.connected('ann', 'k1');

    await agent.say();
    stop();
    await agent.say();

    expect(heard).toEqual(['ann']);
    expect(world.linesSince(0)).toHaveLength(2);
  });
});

describe('a failure', () => {
  const cause = new Error('It broke, and this is the cause.');
  /** The declaration with a notice whose own check throws. */
  const channel = {
    ...QUEST,
    say: notice({
      description: 'Say something to the person.',
      input: z.object({ text: z.string() }).refine(() => {
        throw cause;
      }),
    }),
  } as unknown as typeof QUEST;

  it('is told with where it happened and the very thing thrown', async () => {
    const world = hostedWorld({ channel });
    const agent = await world.connected('ann', 'k1');

    await agent.say();
    world.lookups(agent.token, failing(cause));
    await agent.say();

    expect(world.errors.map(({ code, where }) => [code, where])).toEqual([
      ['internal-failure', 'agent-endpoint'],
      ['internal-failure', 'authenticate'],
    ]);
    expect(world.errors.map((error) => error.cause === cause)).toEqual([true, true]);
    expect(consoleSaid()).toEqual([]);
  });

  it('that no handler hears is written to the console', async () => {
    const world = hostedWorld({ channel });
    world.stopHearingErrors();
    const agent = await world.connected('ann', 'k1');

    await agent.say();

    expect(world.errors).toEqual([]);
    const said = consoleSaid().flat() as CockpitError<'internal-failure'>[];
    expect(said.map(({ code, where }) => [code, where])).toEqual([
      ['internal-failure', 'agent-endpoint'],
    ]);
    expect(said[0]?.cause).toBe(cause);
  });
});
