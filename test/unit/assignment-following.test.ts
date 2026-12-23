import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type AssignmentFollowing,
  createAssignmentFollowing,
} from '../../src/channel-server/assignment-following.ts';
import type {
  ChannelAssignment as RuntimeAssignment,
  ChannelPresence as RuntimePresence,
} from '../../src/channel-server/index.ts';
import { createTellings } from '../../src/channel-server/tellings.ts';
import type { ChannelAssignment, ChannelPresence } from '../../src/shared/channel.ts';
import { HOSTED } from '../support/hosted-numbers.ts';

// What an app follows of the assignment loop, alone: given the runtime's records through its
// sinks, the session of a connection and the open assignments as the test sets them, and a clock
// the test sets. No session, no runtime, no socket.

const NOW = '2026-11-29T10:00:00.000Z';
const HANDED = '2026-11-29T09:00:00.000Z';
const TAKEN = '2026-11-29T09:00:01.000Z';
const SETTLED = '2026-11-29T09:30:00.000Z';

/** Freezes a value to its deepest field, as the runtime freezes what it tells. */
function frozen<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    for (const member of Object.values(value)) frozen(member);
    Object.freeze(value);
  }
  return value;
}

function isFrozenDeep(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return true;
  return Object.isFrozen(value) && Object.values(value).every(isFrozenDeep);
}

/** A record as the runtime tells one: `taken` unless the state given says otherwise. */
function runtime(id: string, overrides: Partial<RuntimeAssignment> = {}): RuntimeAssignment {
  return frozen({
    id,
    connection: 'c-1',
    message: 'check',
    input: { code: 'x', strict: false },
    state: 'taken',
    since: HANDED,
    takenAt: TAKEN,
    ...overrides,
  });
}

const queuedAt = (id: string, place: number, overrides: Partial<RuntimeAssignment> = {}) => {
  const { takenAt: _never, ...record } = runtime(id, { state: 'queued', ...overrides });
  return frozen({ ...record, place }) as RuntimeAssignment;
};

const doneOf = (id: string, output: unknown = { passed: true, notes: '' }) =>
  runtime(id, { state: 'done', settledAt: SETTLED, output });

const presenceOf = (
  connection: string,
  state: RuntimePresence['state'],
  rest: Partial<RuntimePresence> = {},
): RuntimePresence => frozen({ connection, state, since: TAKEN, ...rest });

/** The session of each connection, as the test sets it: read through `placeOf`, its target of the same key. */
let sessions: Map<string, { readonly key: string }>;
/** The open assignments in the runtime's order, as the test sets them before it tells a sink. */
let open: RuntimeAssignment[];
let following: AssignmentFollowing;

beforeEach(() => {
  sessions = new Map([
    ['c-1', { key: 'explain-a' }],
    ['c-2', { key: 'explain-b' }],
  ]);
  open = [];
  following = createAssignmentFollowing({
    placeOf: (connection) => {
      const session = sessions.get(connection);
      return session === undefined ? undefined : { session, target: session };
    },
    open: () => open,
    tellings: createTellings(),
    clock: () => new Date(NOW),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Tells a record taken, as the runtime does: the open ones changed first. */
function take(record: RuntimeAssignment): void {
  open = [...open.filter(({ id }) => id !== record.id), record];
  following.sinks.assignmentTaken(record);
}

function queue(record: RuntimeAssignment): void {
  open = [...open.filter(({ id }) => id !== record.id), record];
  following.sinks.assignmentQueued(record);
}

function settle(record: RuntimeAssignment): void {
  open = open.filter(({ id }) => id !== record.id);
  following.sinks.assignmentSettled(record);
}

describe('the public record of an assignment', () => {
  const session = { key: 'explain-a' };
  const base = {
    id: 'a-1',
    message: 'check',
    input: { code: 'x', strict: false },
    since: HANDED,
    connection: 'c-1',
    session,
    target: { key: 'explain-a' },
  };

  it.each<[string, RuntimeAssignment, ChannelAssignment]>([
    ['queued', queuedAt('a-1', 2), { ...base, state: 'queued', place: 2 }],
    ['taken', runtime('a-1'), { ...base, state: 'taken', takenAt: TAKEN }],
    [
      'done',
      doneOf('a-1'),
      {
        ...base,
        state: 'done',
        takenAt: TAKEN,
        settledAt: SETTLED,
        output: { passed: true, notes: '' },
      },
    ],
    [
      'failed',
      runtime('a-1', { state: 'failed', settledAt: SETTLED, reason: 'No such file.' }),
      { ...base, state: 'failed', takenAt: TAKEN, settledAt: SETTLED, reason: 'No such file.' },
    ],
    [
      'cancelled from the line',
      (() => {
        const { place: _gone, ...record } = queuedAt('a-1', 1) as RuntimeAssignment & {
          place: number;
        };
        return frozen({ ...record, state: 'cancelled' as const, settledAt: SETTLED });
      })(),
      { ...base, state: 'cancelled', settledAt: SETTLED },
    ],
    [
      'lost',
      runtime('a-1', { state: 'lost', settledAt: SETTLED }),
      { ...base, state: 'lost', takenAt: TAKEN, settledAt: SETTLED },
    ],
  ])('has the fields of its state and no other, frozen: %s', (_state, record, expected) => {
    const given = following.publicAssignment(record);

    // No member left `undefined`: a page that lists the record's members shows what is there.
    expect(given).toStrictEqual(expected);
    expect(isFrozenDeep(given)).toBe(true);
  });

  it('names no session and no target for a connection no session owns, and carries nothing the runtime keeps for itself', () => {
    const record = frozen({ ...runtime('a-2', { connection: 'c-9' }), meta: { progressToken: 7 } });

    const given = following.publicAssignment(record);

    expect(given).toStrictEqual({
      id: 'a-2',
      message: 'check',
      input: { code: 'x', strict: false },
      since: HANDED,
      connection: 'c-9',
      state: 'taken',
      takenAt: TAKEN,
    });
    expect(given).not.toHaveProperty('session');
    expect(given).not.toHaveProperty('target');
  });
});

describe('following the assignments of a message', () => {
  it('gives each open one as it stands, in the runtime’s order, then each record as told, never another message’s, nothing once stopped', () => {
    open = [
      runtime('a-1'),
      queuedAt('g-1', 1, { message: 'grade', input: { answer: '4' } }),
      queuedAt('a-2', 2),
    ];
    const given: ChannelAssignment[] = [];

    const stop = following.followAssignments('check', (assignment) => given.push(assignment));
    expect(given.map(({ id, state }) => [id, state])).toEqual([
      ['a-1', 'taken'],
      ['a-2', 'queued'],
    ]);
    expect(given[1]).toMatchObject({ place: 2, session: { key: 'explain-a' } });

    queue(queuedAt('a-3', 3));
    settle(doneOf('a-1'));
    take(runtime('g-1', { message: 'grade', input: { answer: '4' } }));
    queue(queuedAt('a-2', 1));
    queue(queuedAt('a-3', 2));
    settle(
      runtime('g-1', { message: 'grade', state: 'failed', settledAt: SETTLED, reason: 'No.' }),
    );
    take(runtime('a-2'));
    queue(queuedAt('a-3', 1));

    expect(
      given
        .slice(2)
        .map((assignment) => [
          assignment.id,
          assignment.state,
          ...(assignment.state === 'queued' ? [assignment.place] : []),
        ]),
    ).toEqual([
      ['a-3', 'queued', 3],
      ['a-1', 'done'],
      ['a-2', 'queued', 1],
      ['a-3', 'queued', 2],
      ['a-2', 'taken'],
      ['a-3', 'queued', 1],
    ]);
    expect(given[3]).toStrictEqual({
      id: 'a-1',
      message: 'check',
      input: { code: 'x', strict: false },
      since: HANDED,
      connection: 'c-1',
      session: { key: 'explain-a' },
      target: { key: 'explain-a' },
      state: 'done',
      takenAt: TAKEN,
      settledAt: SETTLED,
      output: { passed: true, notes: '' },
    });

    stop();
    settle(doneOf('a-2'));
    expect(given).toHaveLength(8);
  });

  it("keeps a connection's session from its first record until it is absent with nothing open: a settlement told as the session leaves still names it", () => {
    const given: ChannelAssignment[] = [];
    const presences: ChannelPresence[] = [];
    following.followAssignments('check', (assignment) => given.push(assignment));
    following.followPresence((presence) => presences.push(presence));

    // As the runtime does it: work is handed only to an agent told to be in the loop.
    following.sinks.presenceChanged(presenceOf('c-1', 'waiting'));
    take(runtime('a-1'));
    // The session leaves the core before its connection's line is settled.
    sessions.delete('c-1');
    settle(runtime('a-1', { state: 'lost', settledAt: SETTLED }));
    following.sinks.presenceChanged(presenceOf('c-1', 'absent', { since: SETTLED }));
    // The key's next launch could never be on this connection; what matters is that it is read again.
    sessions.set('c-1', { key: 'explain-z' });
    take(runtime('a-2'));

    expect(given.map(({ id, state, session }) => [id, state, session])).toEqual([
      ['a-1', 'taken', { key: 'explain-a' }],
      ['a-1', 'lost', { key: 'explain-a' }],
      ['a-2', 'taken', { key: 'explain-z' }],
    ]);
    expect(presences.map(({ state }) => state)).toEqual(['waiting', 'absent']);
    expect(presences[1]).toStrictEqual({
      state: 'absent',
      since: SETTLED,
      connection: 'c-1',
      session: { key: 'explain-a' },
      target: { key: 'explain-a' },
    });
  });

  it.each<[string, readonly string[], () => void]>([
    [
      'settled, then it was told absent',
      ['c-1'],
      () => {
        settle(doneOf('a-1'));
        following.sinks.presenceChanged(presenceOf('c-1', 'absent'));
      },
    ],
    [
      'settled after it was told absent',
      ['c-1'],
      () => {
        following.sinks.presenceChanged(presenceOf('c-1', 'absent'));
        settle(runtime('a-1', { state: 'cancelled', settledAt: SETTLED }));
      },
    ],
    [
      'passed to another after it was told absent',
      ['c-1'],
      () => {
        following.sinks.presenceChanged(presenceOf('c-1', 'absent'));
        take(runtime('a-1', { connection: 'c-2' }));
      },
    ],
    [
      'settled as another’s, to which it was never told passed',
      ['c-1', 'c-2'],
      () => {
        following.sinks.presenceChanged(presenceOf('c-1', 'absent'));
        settle(runtime('a-1', { connection: 'c-2', state: 'cancelled', settledAt: SETTLED }));
      },
    ],
  ])(
    'keeps no place of a connection with nothing open and out of the loop: its last assignment %s',
    (_name, left, leaves) => {
      following.sinks.presenceChanged(presenceOf('c-1', 'waiting'));
      take(runtime('a-1'));
      leaves();
      for (const connection of left) sessions.set(connection, { key: `${connection}-anew` });
      const given: ChannelAssignment[] = [];
      following.watch(
        (assignment) => given.push(assignment),
        () => {},
      );

      for (const connection of left) take(runtime(`next-of-${connection}`, { connection }));

      expect(given.map(({ session }) => session?.key)).toEqual(left.map((each) => `${each}-anew`));
    },
  );

  it('changes what it holds before anyone is told: a handler reads the fact back, and a follower it starts is given each open one once', () => {
    const seen: unknown[] = [];
    const inner: ChannelAssignment[] = [];
    let started = false;
    following.followAssignments('check', (assignment) => {
      const { assignments, assignmentsSettled } = following.snapshot();
      seen.push({ told: assignment, assignments, assignmentsSettled });
      if (started) return;
      started = true;
      following.followAssignments('check', (each) => inner.push(each));
    });

    take(runtime('a-1'));
    settle(doneOf('a-1'));

    const [taken, done] = seen as {
      told: ChannelAssignment;
      assignments: ChannelAssignment[];
      assignmentsSettled: ChannelAssignment[];
    }[];
    expect(taken?.told.state).toBe('taken');
    expect(taken?.assignments).toEqual([taken?.told]);
    expect(taken?.assignmentsSettled).toEqual([]);
    expect(done?.told.state).toBe('done');
    expect(done?.assignments).toEqual([]);
    expect(done?.assignmentsSettled).toEqual([done?.told]);
    // Its replay gave it the one taken; the telling under way did not give it again.
    expect(inner.map(({ id, state }) => [id, state])).toEqual([
      ['a-1', 'taken'],
      ['a-1', 'done'],
    ]);
  });

  it('tells the next handler and the watchers when one throws, what it threw to console.error', () => {
    const reported = vi.spyOn(console, 'error').mockImplementation(() => {});
    const thrown = new Error('a page’s handler');
    const next: string[] = [];
    const watched: string[] = [];
    following.followAssignments('check', () => {
      throw thrown;
    });
    following.followAssignments('check', ({ state }) => next.push(state));
    following.watch(
      ({ state }) => watched.push(state),
      () => {},
    );

    take(runtime('a-1'));
    settle(doneOf('a-1'));

    expect(next).toEqual(['taken', 'done']);
    expect(watched).toEqual(['taken', 'done']);
    expect(reported.mock.calls).toEqual([[thrown], [thrown]]);
  });
});

describe('a handler that makes a fact while it is given what stands', () => {
  /** Follows `check`, noting each record as `<id> <state><place>`; `act` runs once each is noted. */
  function follow(act: (assignment: ChannelAssignment) => void = () => {}) {
    const given: string[] = [];
    const stop = following.followAssignments('check', (assignment) => {
      const place = assignment.state === 'queued' ? assignment.place : '';
      given.push(`${assignment.id} ${assignment.state}${place}`);
      act(assignment);
    });
    return { given, stop };
  }

  /** Cancels one in line, as the runtime does within the call: settled, then the one behind it moved up. */
  function cancelB(): void {
    settle(runtime('b', { state: 'cancelled', settledAt: SETTLED }));
    queue(queuedAt('c', 1));
  }

  beforeEach(() => {
    take(runtime('a'));
    queue(queuedAt('b', 1));
    queue(queuedAt('c', 2));
  });

  const STANDING = ['a taken', 'b queued1', 'c queued2'];

  it('is told it after all that stood, within the call; the others are told it once', () => {
    const other = follow();

    const { given } = follow(({ id, state }) => {
      if (id === 'a' && state === 'taken') cancelB();
    });

    expect(given).toEqual([...STANDING, 'b cancelled', 'c queued1']);
    expect(other.given).toEqual(given);
  });

  it('is told it the same when it throws, what it threw to console.error', () => {
    const reported = vi.spyOn(console, 'error').mockImplementation(() => {});

    const { given } = follow(({ id }) => {
      if (id !== 'a') return;
      cancelB();
      throw new Error('the handler broke');
    });

    expect(given).toEqual([...STANDING, 'b cancelled', 'c queued1']);
    expect(reported).toHaveBeenCalledTimes(1);
  });

  it('added from inside a telling, is given what stands before its call returns, then each fact made since, once', () => {
    let inner: string[] = [];
    let atReturn: string[] = [];
    const outer = follow(({ state }) => {
      if (state !== 'done') return;
      inner = follow((each) => {
        if (each.id === 'b' && each.state === 'queued') cancelB();
      }).given;
      atReturn = [...inner];
    });

    settle(doneOf('a'));

    expect(atReturn).toEqual(['b queued1', 'c queued2']);
    expect(inner).toEqual(['b queued1', 'c queued2', 'b cancelled', 'c queued1']);
    expect(outer.given).toEqual([...STANDING, 'a done', 'b cancelled', 'c queued1']);
  });

  it('stops another midway, or itself once its call returned: neither is told what follows', () => {
    const other = follow();

    const self = follow((assignment) => {
      if (assignment.id === 'a' && assignment.state === 'taken') {
        cancelB();
        other.stop();
      }
      if (assignment.state === 'done') self.stop();
    });
    settle(doneOf('a'));
    take(runtime('c'));

    expect(other.given).toEqual(STANDING);
    expect(self.given).toEqual([...STANDING, 'b cancelled', 'c queued1', 'a done']);
  });

  it('holds for the presence: a change made meanwhile is told after each agent that stood', () => {
    following.sinks.presenceChanged(presenceOf('c-1', 'working', { silentSince: TAKEN }));
    following.sinks.presenceChanged(presenceOf('c-2', 'waiting'));
    const given: string[] = [];

    following.followPresence(({ connection, state }) => {
      given.push(`${connection} ${state}`);
      if (given.length === 1) following.sinks.presenceChanged(presenceOf('c-2', 'absent'));
    });

    expect(given).toEqual(['c-1 working', 'c-2 waiting', 'c-2 absent']);
  });
});

describe('following the presence', () => {
  it('gives each agent in the loop now, then each change, absent among them, with nothing of the waiting call’s own', () => {
    following.sinks.presenceChanged(
      presenceOf('c-1', 'waiting', { meta: { 'claudecode/toolUseId': 'toolu_1' } }),
    );
    following.sinks.presenceChanged(presenceOf('c-2', 'working', { silentSince: SETTLED }));
    const given: ChannelPresence[] = [];

    const stop = following.followPresence((presence) => given.push(presence));
    following.sinks.presenceChanged(
      presenceOf('c-1', 'working', { since: SETTLED, silentSince: SETTLED }),
    );
    following.sinks.presenceChanged(presenceOf('c-1', 'absent', { since: NOW }));

    expect(given).toStrictEqual([
      {
        state: 'waiting',
        since: TAKEN,
        connection: 'c-1',
        session: { key: 'explain-a' },
        target: { key: 'explain-a' },
      },
      {
        state: 'working',
        since: TAKEN,
        silentSince: SETTLED,
        connection: 'c-2',
        session: { key: 'explain-b' },
        target: { key: 'explain-b' },
      },
      {
        state: 'working',
        since: SETTLED,
        silentSince: SETTLED,
        connection: 'c-1',
        session: { key: 'explain-a' },
        target: { key: 'explain-a' },
      },
      {
        state: 'absent',
        since: NOW,
        connection: 'c-1',
        session: { key: 'explain-a' },
        target: { key: 'explain-a' },
      },
    ]);
    expect(given.every(isFrozenDeep)).toBe(true);
    // One gone from the loop is listed no longer: the first message does not grow with every agent that ever waited.
    expect(following.snapshot().presence).toStrictEqual([given[1]]);
    const late: ChannelPresence[] = [];
    following.followPresence((presence) => late.push(presence));
    expect(late).toStrictEqual([given[1]]);

    stop();
    following.sinks.presenceChanged(presenceOf('c-2', 'absent', { since: NOW }));
    expect(given).toHaveLength(4);
    expect(late).toHaveLength(2);
  });

  it('gives a record of exactly the public fields, the waiting call’s `_meta` dropped', () => {
    const given = following.publicPresence(
      presenceOf('c-9', 'waiting', { meta: { progressToken: 7 } }),
    );

    expect(given).toStrictEqual({ state: 'waiting', since: TAKEN, connection: 'c-9' });
    expect(isFrozenDeep(given)).toBe(true);
  });
});

describe('its part of the first message', () => {
  it('is an epoch of this following, the time, the open assignments in the runtime’s order, the settlements remembered oldest first, each agent in the loop', () => {
    const told: ChannelAssignment[] = [];
    following.followAssignments('check', (assignment) => told.push(assignment));
    take(runtime('a-0'));
    settle(doneOf('a-0'));
    take(runtime('a-1'));
    settle(runtime('a-1', { state: 'failed', settledAt: SETTLED, reason: 'No.' }));
    take(runtime('a-2'));
    queue(queuedAt('a-3', 1));
    following.sinks.presenceChanged(presenceOf('c-1', 'working', { silentSince: TAKEN }));
    // The runtime's order is the line's, whatever order the records were told in.
    open = [open[0], queuedAt('b-1', 1, { connection: 'c-2' }), open[1]] as RuntimeAssignment[];

    const first = following.snapshot();

    expect(first.epoch).toMatch(/^[0-9a-f]{12}$/);
    expect(following.snapshot().epoch).toBe(first.epoch);
    expect(first.at).toBe(NOW);
    expect(first.assignments.map(({ id, state }) => [id, state])).toEqual([
      ['a-2', 'taken'],
      ['b-1', 'queued'],
      ['a-3', 'queued'],
    ]);
    expect(first.assignments[1]).toMatchObject({ place: 1, session: { key: 'explain-b' } });
    expect(first.assignmentsSettled).toEqual([told[1], told[3]]);
    expect(first.presence).toStrictEqual([
      {
        state: 'working',
        since: TAKEN,
        silentSince: TAKEN,
        connection: 'c-1',
        session: { key: 'explain-a' },
        target: { key: 'explain-a' },
      },
    ]);
  });

  /** Takes and settles `done` one assignment with a result of some size. */
  function returned(id: string, output: unknown): void {
    take(runtime(id));
    settle(doneOf(id, output));
  }

  const KIB = 1024;
  const remembered = () => following.snapshot().assignmentsSettled.map(({ id }) => id);

  it('remembers the last 1,000 settlements: of 1,001 the oldest is dropped', () => {
    for (let index = 0; index <= 1000; index += 1) returned(`a-${index}`, index);

    expect(remembered()).toHaveLength(1000);
    expect(remembered().slice(0, 2)).toEqual(['a-1', 'a-2']);
    expect(remembered().at(-1)).toBe('a-1000');
  });

  it('remembers at most 1 MiB of results together: the oldest are dropped until the rest fits, the newest kept', () => {
    for (let index = 1; index <= 5; index += 1) returned(`a-${index}`, 'r'.repeat(300 * KIB));

    expect(remembered()).toEqual(['a-3', 'a-4', 'a-5']);
  });

  describe('given the owner of each connection', () => {
    beforeEach(() => {
      following = createAssignmentFollowing({
        placeOf: () => undefined,
        ownerOf: (connection) => connection.split('/')[0] as string,
        open: () => open,
        tellings: createTellings(),
        clock: () => new Date(NOW),
      });
    });

    /** Takes and settles one of a connection's, with a result of so many KiB. */
    function returnedBy(connection: string, id: string, kib = 0): void {
      take(runtime(id, { connection }));
      settle(
        runtime(id, {
          connection,
          state: 'done',
          settledAt: SETTLED,
          output: 'r'.repeat(kib * KIB),
        }),
      );
    }

    it('remembers 200 settlements of each, over all its connections: the 201st drops its own first', () => {
      returnedBy('u2/a', 'other');
      returnedBy('u1/a', 'first');
      const ids = Array.from({ length: HOSTED.perOwnerKept }, (_, index) => `a-${index}`);
      for (const id of ids.slice(0, -1)) returnedBy('u1/b', id);
      expect(remembered()).toEqual(['other', 'first', ...ids.slice(0, -1)]);

      returnedBy('u1/b', ids.at(-1) as string);
      expect(remembered()).toEqual(['other', ...ids]);
    });

    it('tells one owner’s alone, over all its connections, oldest first; for none, everybody’s', () => {
      returnedBy('u1/a', 'a-1');
      returnedBy('u2/a', 'b-1');
      returnedBy('u1/b', 'a-2');
      returnedBy('u2/a', 'b-2');
      returnedBy('u1/a', 'a-3');

      const of = (owner?: string) =>
        following.snapshot(owner).assignmentsSettled.map(({ id }) => id);
      expect(of('u1')).toEqual(['a-1', 'a-2', 'a-3']);
      expect(of('u2')).toEqual(['b-1', 'b-2']);
      expect(of('u3')).toEqual([]);
      expect(of()).toEqual(['a-1', 'b-1', 'a-2', 'b-2', 'a-3']);
    });

    it('remembers 1 MiB of results of each, and past 64 MiB in all drops the oldest of who holds most', () => {
      returnedBy('small/a', 'small', 100);
      for (const id of ['big-1', 'big-2', 'big-3']) returnedBy('big/a', id, 505);
      expect(remembered()).toEqual(['small', 'big-2', 'big-3']);

      // 64 owners of 1,000 KiB, beside the 1,110 of the two: a little under 64 MiB.
      const rest: string[] = [];
      for (let owner = 0; owner < 64; owner += 1) {
        for (const part of ['x', 'y']) {
          returnedBy(`o${owner}/a`, `${owner}${part}`, 500);
          rest.push(`${owner}${part}`);
        }
      }
      expect(remembered()).toEqual(['small', 'big-2', 'big-3', ...rest]);

      returnedBy('last/a', 'last', 500);
      expect(remembered()).toEqual(['small', 'big-3', ...rest, 'last']);
    });
  });

  it('does not keep a settlement that alone passes 1 MiB; the others stay, and its followers were told', () => {
    const told: string[] = [];
    following.followAssignments('check', ({ id, state }) => told.push(`${id} ${state}`));

    returned('a-1', 'small');
    returned('a-2', 'r'.repeat(1100 * KIB));
    returned('a-3', 'small');

    expect(remembered()).toEqual(['a-1', 'a-3']);
    expect(told).toContain('a-2 done');
  });
});

describe('a settlement that cannot be remembered', () => {
  it('is told all the same, and what failed is thrown to who told it; the next is remembered', () => {
    const told: string[] = [];
    following.followAssignments('check', ({ id, state }) => told.push(`${id} ${state}`));
    take(runtime('a-1'));

    expect(() => settle(doneOf('a-1', { lines: 1n }))).toThrow(TypeError);
    take(runtime('a-2'));
    settle(doneOf('a-2'));

    expect(told).toEqual(['a-1 taken', 'a-1 done', 'a-2 taken', 'a-2 done']);
    expect(following.snapshot().assignmentsSettled.map(({ id }) => id)).toEqual(['a-2']);
  });
});

describe('what the wire watches', () => {
  it('is each record and each presence the followers are told, in the same order, whatever the message, nothing once stopped', () => {
    const order: [who: string, record: unknown][] = [];
    following.followAssignments('check', (assignment) => order.push(['followed', assignment]));
    following.followAssignments('grade', (assignment) => order.push(['followed', assignment]));
    following.followPresence((presence) => order.push(['followed', presence]));
    const stop = following.watch(
      (assignment) => order.push(['watched', assignment]),
      (presence) => order.push(['watched', presence]),
    );
    const grade = { message: 'grade', input: { answer: '4' } };

    take(runtime('a-1'));
    following.sinks.presenceChanged(presenceOf('c-1', 'working', { silentSince: TAKEN }));
    queue(queuedAt('g-1', 1, grade));
    settle(doneOf('a-1'));
    take(runtime('g-1', grade));
    settle(runtime('g-1', { ...grade, state: 'done', settledAt: SETTLED, output: 7 }));
    following.sinks.presenceChanged(presenceOf('c-1', 'absent', { since: NOW }));

    const of = (who: string) => order.filter(([name]) => name === who).map(([, record]) => record);
    expect(of('watched')).toHaveLength(7);
    expect(of('watched')).toEqual(of('followed'));
    expect(of('watched').map((record) => (record as { state: string }).state)).toEqual([
      'taken',
      'working',
      'queued',
      'done',
      'taken',
      'done',
      'absent',
    ]);

    stop();
    take(runtime('a-2'));
    expect(of('watched')).toHaveLength(7);
    expect(of('followed')).toHaveLength(8);
  });
});
