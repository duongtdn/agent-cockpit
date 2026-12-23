import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { assignment, defineChannel } from '../../src/channel/index.ts';
import type { JobRuns } from '../../src/server/sessions/job-runs.ts';
import { noChannel } from '../../src/server/sessions/session-channels.ts';
import { LIVENESS_INTERVAL_MS, SCREEN_INTERVAL_MS } from '../../src/server/sessions/sessions.ts';
import { openUnitsOfWork, type UnitsOfWork } from '../../src/server/sessions/units-of-work.ts';
import type {
  ChannelAssignment,
  ChannelCall,
  ChannelPresence,
  ChannelSettled,
} from '../../src/shared/channel.ts';
import { CockpitError, isCockpitError } from '../../src/shared/cockpit-error.ts';
import type { Session } from '../../src/shared/session.ts';
import { type Gate, gate, HOUSE, QUEST, UUID } from '../support/channel-client.ts';
import { type InMemoryExchange, resultFrameOf } from '../support/channel-in-memory.ts';
import { assignmentIn, isDeeplyFrozen, LOOP_TEXT } from '../support/channel-loop.ts';
import { type ChannelWorld, channelWorld } from '../support/channel-sessions.ts';
import { DRIVER_DEFAULTS } from '../support/driver-defaults.ts';
import {
  ASK_PATH,
  createMemoryRecords,
  PROMPT_PATH,
  stubFolders,
  stubScreen,
  taskCallStartedPath,
} from '../support/sessions-doubles.ts';

// The assignment loop in a session, in the core: what `assign`, `cancel` and `presence` answer,
// what an app follows, and the session's state and pending entry through the loop, over
// interrupt, end and the idle timeout. The agent's calls go into the runtime in memory, on
// faked timers: the grace and the silence limit pass by the clock the test moves.

const T0 = new Date('2026-12-01T10:00:00.000Z');
const KEY = 'explain-readme';
const OTHER_KEY = 'explain-license';
const DIRECTORY = '/apps/demo';
const PROMPT = 'Work for this app.';
const CODE = { code: 'x' };
const WORK = { kind: 'next-assignment' } as const;
/** The limits most tests give the loop: short enough to pass by the faked clock in one step. */
const LIMITS = { graceMs: 1_000, silenceLimitMs: 60_000 };

/** What the app was told, in the one order it was told: its followers', and the sessions' listing of {@link KEY}. */
type Told =
  | readonly ['check' | 'grade', ChannelAssignment]
  | readonly ['presence', ChannelPresence]
  | readonly ['session', Session | undefined];

let world: ChannelWorld;
let exitOnSignal: boolean;
let told: Told[];
let rpcIds: number;

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  rpcIds = 0;
  questWorld();
});

afterEach(() => {
  world.close();
  vi.useRealTimers();
});

/** The test's world anew, on a declaration with assignments; the sessions' listing of {@link KEY} recorded. */
function questWorld(options: Parameters<typeof channelWorld>[0] = {}): void {
  world?.close();
  exitOnSignal = true;
  told = [];
  world = channelWorld({
    declaration: QUEST,
    assignments: LIMITS,
    ...options,
    signal: (pid) => {
      const key = [KEY, OTHER_KEY].find((each) => world.host.pidOf(each) === pid);
      if (exitOnSignal && key !== undefined) world.host.exit(key);
    },
  });
  let listed: Session | undefined;
  world.sessions.follow((list) => {
    const session = list.find((each) => each.key === KEY);
    if (session === listed) return;
    listed = session;
    told.push(['session', session]);
  });
}

/** Follows both assignments and the presence, as an app's server does. */
function followLoop(): void {
  for (const message of ['check', 'grade'] as const) {
    world.channels.followAssignments(message, (each) => void told.push([message, each]));
  }
  world.channels.followPresence((presence) => void told.push(['presence', presence]));
}

/** Lets every promise begun move on: a call's check takes several steps. */
async function settle(): Promise<void> {
  for (let step = 0; step < 5; step++) await vi.advanceTimersByTimeAsync(0);
}

/** Lets a second pass, so that a later `since` tells apart from an earlier one. */
const later = () => vi.advanceTimersByTimeAsync(1_000);

const now = () => new Date().toISOString();

function hook(path: string, key = KEY): void {
  world.sessions.receive({ key, path, body: {} }, world.holds.hold);
}

function sessionOf(key = KEY): Session | undefined {
  return world.sessions.session(key);
}

function pendingOf(key = KEY): unknown[] {
  const session = sessionOf(key);
  return session?.state === 'waiting' ? [...session.pending] : [];
}

function connectionOf(key = KEY): string {
  return world.sessions.channelLaunchOf(key)?.connection ?? '';
}

function keysWritten(key = KEY): string[] {
  return world.host.writes.filter((write) => write.startsWith(`${key} `));
}

function recordInterruption(): void {
  world.driver.follows.at(-1)?.report([{ type: 'interrupted' }]);
}

async function refusalOf(act: Promise<unknown> | (() => unknown)): Promise<unknown> {
  try {
    await (typeof act === 'function' ? act() : act);
    return undefined;
  } catch (thrown) {
    return thrown;
  }
}

/** Waits for an end the agent obeys: its going is seen at the liveness watch's next look. */
async function ending<T>(promise: Promise<T>): Promise<T> {
  await settle();
  await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS);
  return promise;
}

async function busySession(key = KEY): Promise<void> {
  const launched = world.sessions.launch({ key, directory: DIRECTORY, conversationId: `c-${key}` });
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

/** A call of the agent's, as made: its exchange, and the JSON-RPC id a cancellation names. */
interface AgentCall {
  readonly exchange: InMemoryExchange;
  readonly rpcId: number;
}

/** The agent calls a tool of the channel, its own call unless the ref was started by a task. */
async function agentCalls(
  tool: string,
  args: unknown = {},
  options: { key?: string; ref?: string } = {},
): Promise<AgentCall> {
  const { key = KEY, ref } = options;
  const rpcId = ++rpcIds;
  const exchange = world.call(key, {
    message: tool,
    arguments: args,
    rpcId,
    ...(ref === undefined ? {} : { meta: { 'claudecode/toolUseId': ref } }),
  });
  await settle();
  return { exchange, rpcId };
}

/** The agent calls `next_assignment`. */
const awaitsWork = (options: { key?: string; ref?: string } = {}) =>
  agentCalls('next_assignment', {}, options);

/** The agent returns a `check`. */
const returns = (id: string, result: unknown = { passed: true }) =>
  agentCalls('return_check', { assignment: id, result });

/** The text of a call's tool result, as the agent reads it. */
function textOf({ exchange }: AgentCall): string {
  const frame = resultFrameOf(exchange) as { result: { content: [{ text: string }] } };
  return frame.result.content[0].text;
}

/** Whether a call's tool result is marked an error. */
function isToolError({ exchange }: AgentCall): boolean {
  return (resultFrameOf(exchange) as { result: { isError?: boolean } }).result.isError === true;
}

/** Hands a `check` to the session of a key. */
function assign(input: unknown = CODE, key = KEY) {
  return world.channels.assign({ key }, 'check', input as never);
}

/** A session `busy` whose agent waits for work. */
async function inLoop(key = KEY): Promise<AgentCall> {
  await busySession(key);
  return awaitsWork({ key });
}

/** A session whose agent took a `check`: the assignment as handed, `taken`. */
async function holding(key = KEY): Promise<ChannelAssignment> {
  await inLoop(key);
  const handed = await assign(CODE, key);
  await settle();
  return handed;
}

/** The records a follower of a message was told, in order. */
function assignmentsTold(message: 'check' | 'grade' = 'check'): ChannelAssignment[] {
  return told.flatMap((each) => (each[0] === message ? [each[1] as ChannelAssignment] : []));
}

/** What the follower of `check` was told, as `<code> <state>`: the input tells the assignments apart. */
function courseTold(): string[] {
  return assignmentsTold().map((each) => `${(each.input as { code: string }).code} ${each.state}`);
}

function presencesTold(): ChannelPresence[] {
  return told.flatMap((each) => (each[0] === 'presence' ? [each[1]] : []));
}

/** The states the session of {@link KEY} was listed in, in order. */
function statesTold(from = 0): (string | undefined)[] {
  return told.slice(from).flatMap((each) => (each[0] === 'session' ? [each[1]?.state] : []));
}

/** Whether the session of {@link KEY} was listed waiting for work, from a place in what was told. */
function listedWaitingForWork(from = 0): boolean {
  return told.slice(from).some((each) => {
    if (each[0] !== 'session') return false;
    const session = each[1];
    return (
      session?.state === 'waiting' && session.pending.some((entry) => entry.kind === WORK.kind)
    );
  });
}

/** What the app was told that is no listing of a session: its followers' part. */
function followersTold(): Told[] {
  return told.filter((each) => each[0] !== 'session');
}

describe('assign', () => {
  beforeEach(followLoop);

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['a string', KEY],
    ['an object with no key', {}],
    ['a key that is no string', { key: 1 }],
  ])(
    'rejects TypeError for a target that is no { key }: %s, checked before the message',
    async (_title, target) => {
      await inLoop();

      for (const message of ['check', 'say']) {
        const refused = await refusalOf(() =>
          world.channels.assign(target as never, message as never, CODE as never),
        );

        expect(refused).toBeInstanceOf(TypeError);
        expect((refused as Error).message).toBe('The target of an assignment is { key }.');
      }
      expect(followersTold()).toEqual([
        ['presence', expect.objectContaining({ state: 'waiting' })],
      ]);
    },
  );

  it.each([
    ['a name the declaration lacks', 'nope', 'The channel declares no message "nope".'],
    ['a notice', 'say', 'The message "say" is a notice: only an assignment is handed.'],
    ['a request', 'ask', 'The message "ask" is a request: only an assignment is handed.'],
    ["a name of an object's own", 'toString', 'The channel declares no message "toString".'],
  ])(
    'rejects TypeError for a message that is no assignment: %s, also once the cockpit is closed',
    async (_title, message, text) => {
      await inLoop();

      const open = await refusalOf(() =>
        world.channels.assign({ key: KEY }, message as never, CODE as never),
      );
      world.close();
      const closed = await refusalOf(() =>
        world.channels.assign({ key: KEY }, message as never, CODE as never),
      );

      for (const refused of [open, closed]) {
        expect(refused).toBeInstanceOf(TypeError);
        expect((refused as Error).message).toBe(text);
      }
    },
  );

  it('rejects TypeError for any message on a cockpit with no channel', async () => {
    const refused = await refusalOf(() =>
      noChannel().assign({ key: KEY } as never, 'check' as never, CODE as never),
    );

    expect(refused).toBeInstanceOf(TypeError);
    expect((refused as Error).message).toBe('The cockpit has no channel: no message "check".');
  });

  it.each([
    ['an input that fits', CODE],
    ['an input that does not fit', { code: 3 }],
  ])(
    'rejects with no code once the cockpit is closed, naming what was attempted: %s',
    async (_title, input) => {
      await inLoop();
      world.close();

      const refused = await refusalOf(assign(input));

      expect(refused).toBeInstanceOf(Error);
      expect(refused instanceof CockpitError).toBe(false);
      expect((refused as Error).name).toBe('ChannelClosedError');
      expect((refused as Error).message).toBe(
        'The channel was closed before the assignment "check" was handed.',
      );
    },
  );

  it.each([
    ['a field of a wrong type', { code: 3 }, [expect.objectContaining({ path: ['code'] })]],
    ['a field missing', {}, [expect.objectContaining({ path: ['code'] })]],
  ])(
    'rejects invalid-input with each issue for an input that does not fit: %s; nothing told; the same for a key with no session',
    async (_title, input, issues) => {
      await inLoop();
      const toldBefore = [...told];

      const refused = await refusalOf(assign(input));
      const nobody = await refusalOf(assign(input, OTHER_KEY));

      for (const each of [refused, nobody]) {
        expect(each).toBeInstanceOf(CockpitError);
        expect(each).toMatchObject({ code: 'invalid-input', issues });
        expect((each as Error).message).toBe('The input does not fit the assignment "check".');
      }
      expect((refused as CockpitError<'invalid-input'>).issues).toHaveLength(1);
      expect(told).toEqual(toldBefore);
    },
  );

  it('rejects invalid-input, one issue at the root, for an input the schema takes and JSON cannot write', async () => {
    questWorld({
      declaration: defineChannel({
        count: assignment({
          description: 'Count.',
          input: z.object({ upTo: z.bigint() }),
          output: z.object({}),
        }),
      }),
    });
    await inLoop();

    const refused = await refusalOf(
      world.channels.assign({ key: KEY }, 'count' as never, { upTo: 3n } as never),
    );

    expect(refused).toBeInstanceOf(CockpitError);
    expect(refused).toMatchObject({
      code: 'invalid-input',
      issues: [{ path: [], message: 'Do not know how to serialize a BigInt' }],
    });
    expect((refused as Error).message).toBe('The input does not fit the assignment "count".');
  });

  it.each<[string, () => Promise<unknown>]>([
    ['a key never run', async () => {}],
    [
      'a session starting, before its channel',
      async () => {
        world.host.holdNextStart();
        void world.sessions
          .launch({ key: KEY, directory: DIRECTORY, conversationId: 'c-1' })
          .catch(() => undefined);
        await settle();
        expect(sessionOf()?.state).toBe('starting');
      },
    ],
    [
      'a session ended',
      async () => {
        await inLoop();
        await ending(world.sessions.end(KEY, 'app'));
        expect(sessionOf()?.state).toBe('ended');
      },
    ],
    [
      'a session whose end began and whose agent is not gone yet',
      async () => {
        exitOnSignal = false;
        await inLoop();
        void world.sessions.end(KEY, 'app').catch(() => undefined);
        await settle();
        expect(sessionOf()?.state).not.toBe('ended');
      },
    ],
    ['a busy session that never called next_assignment', () => busySession()],
    ['an idle session', () => idleSession()],
    [
      'a session waiting on a request, not in the loop',
      async () => {
        await busySession();
        await agentCalls('ask', { question: 'Which?' });
        expect(pendingOf()).toEqual([{ kind: 'request', id: expect.any(String) }]);
      },
    ],
    [
      'a session whose agent cancelled its waiting call',
      async () => {
        const { rpcId } = await inLoop();
        world.cancel(KEY, rpcId);
        await settle();
      },
    ],
  ])('rejects agent-absent when nobody is there: %s; nothing told', async (_title, arrange) => {
    await arrange();
    const assignmentsBefore = assignmentsTold().length;

    const refused = await refusalOf(assign());

    expect(refused).toBeInstanceOf(CockpitError);
    expect(refused).toMatchObject({ code: 'agent-absent', target: { key: KEY } });
    expect((refused as Error).message).toBe(
      `No agent is in the assignment loop for the key "${KEY}".`,
    );
    expect(assignmentsTold()).toHaveLength(assignmentsBefore);
    expect(assignmentsTold('grade')).toEqual([]);
  });

  it('rejects line-full with the limit once the line is full, nothing told, and queues again once the head is taken', async () => {
    questWorld({ assignments: { ...LIMITS, lineLimit: 1 } });
    followLoop();
    const first = await holding();
    await assign({ code: 'second' });
    const toldBefore = [...told];

    const refused = await refusalOf(assign({ code: 'third' }));

    expect(refused).toBeInstanceOf(CockpitError);
    expect(refused).toMatchObject({ code: 'line-full', target: { key: KEY }, limit: 1 });
    expect((refused as Error).message).toBe(
      `The line of the key "${KEY}" holds 1 assignments already.`,
    );
    expect(told).toEqual(toldBefore);

    await returns(first.id);
    await awaitsWork();
    await expect(assign({ code: 'third' })).resolves.toMatchObject({ state: 'queued', place: 1 });
  });

  it('resolves with the assignment taken when the agent waits: the very record its follower was told before, frozen, the one the waiting call carries', async () => {
    const waiting = await inLoop();
    await later();
    let toldAtResolution: ChannelAssignment[] = [];

    const handed = await assign().then((record) => {
      toldAtResolution = assignmentsTold();
      return record;
    });
    await settle();

    expect(handed).toEqual({
      id: expect.stringMatching(UUID),
      message: 'check',
      input: { code: 'x', strict: false },
      since: now(),
      connection: connectionOf(),
      session: { key: KEY },
      target: { key: KEY },
      state: 'taken',
      takenAt: now(),
    });
    expect(isDeeplyFrozen(handed)).toBe(true);
    expect(toldAtResolution).toHaveLength(1);
    expect(toldAtResolution[0]).toBe(handed);
    expect(assignmentIn((resultFrameOf(waiting.exchange) as { result: unknown }).result)).toEqual({
      id: handed.id,
      kind: 'check',
      input: { code: 'x', strict: false },
    });
  });

  it('resolves with the assignment queued, with its place, when the agent works: each told to its follower', async () => {
    await holding();

    const second = await assign({ code: 'second' });
    const third = await assign({ code: 'third' });

    expect(second).toEqual({
      id: expect.stringMatching(UUID),
      message: 'check',
      input: { code: 'second', strict: false },
      since: now(),
      connection: connectionOf(),
      session: { key: KEY },
      target: { key: KEY },
      state: 'queued',
      place: 1,
    });
    expect(third).toMatchObject({ state: 'queued', place: 2 });
    expect(assignmentsTold().slice(1)).toEqual([second, third]);
    expect(assignmentsTold()[1]).toBe(second);
  });

  it('rejects agent-absent for a session that ends while the input is checked: nothing told taken', async () => {
    const held: Gate = gate();
    questWorld({
      declaration: defineChannel({
        check: assignment({
          description: 'Check a piece of code.',
          input: z.object({ code: z.string() }).refine(async () => {
            await held.wait();
            return true;
          }),
          output: QUEST.check.output,
        }),
      }),
    });
    world.channels.followAssignments('check', (each) => void told.push(['check', each]));
    await inLoop();

    const assigning = refusalOf(assign());
    await held.entered;
    await ending(world.sessions.end(KEY, 'app'));
    held.release();

    expect(await assigning).toMatchObject({ code: 'agent-absent', target: { key: KEY } });
    expect(assignmentsTold()).toEqual([]);
  });
});

describe('cancel', () => {
  beforeEach(followLoop);

  it('of a queued assignment: cancelled, its follower told it with no place and no taking, then the one behind at its new place', async () => {
    await holding();
    const second = await assign({ code: 'second' });
    const third = await assign({ code: 'third' });
    await later();
    const before = assignmentsTold().length;

    const result = await world.channels.cancel(second.id);

    expect(result).toEqual({ action: 'cancelled', state: 'cancelled' });
    const { place: _place, ...handed } = second as ChannelAssignment & { place: number };
    expect(assignmentsTold().slice(before)).toEqual([
      { ...handed, state: 'cancelled', settledAt: now() },
      { ...third, place: 1 },
    ]);
  });

  it('of the assignment taken: cancelled, its follower told it with when it was taken', async () => {
    const taken = await holding();
    await later();

    const result = await world.channels.cancel(taken.id);

    expect(result).toEqual({ action: 'cancelled', state: 'cancelled' });
    expect(assignmentsTold().at(-1)).toEqual({ ...taken, state: 'cancelled', settledAt: now() });
    expect(assignmentsTold()).toHaveLength(2);
  });

  it.each<[string, (taken: ChannelAssignment) => Promise<unknown>]>([
    ['done', (taken) => returns(taken.id)],
    ['failed', (taken) => agentCalls('fail_assignment', { assignment: taken.id, reason: 'No.' })],
    ['cancelled', (taken) => world.channels.cancel(taken.id)],
    ['lost', () => ending(world.sessions.end(KEY, 'app'))],
  ])(
    'of an assignment settled %s before: nothing to cancel, with that state, nobody told',
    async (state, settleIt) => {
      const taken = await holding();
      await settleIt(taken);
      await settle();
      expect(assignmentsTold().at(-1)?.state).toBe(state);
      const toldBefore = [...told];

      const result = await world.channels.cancel(taken.id);

      expect(result).toEqual({ action: 'nothing-to-cancel', state });
      expect(told).toEqual(toldBefore);
    },
  );

  it('of an id never handed: rejects unknown-id, naming it', async () => {
    await holding();
    const id = '0b7e2c4a-5d1f-4c3e-9a8b-1f2e3d4c5b6a';

    const refused = await refusalOf(world.channels.cancel(id));

    expect(refused).toBeInstanceOf(CockpitError);
    expect(refused).toMatchObject({ code: 'unknown-id', id });
    expect((refused as Error).message).toBe(`No assignment has the id "${id}".`);
  });

  it('once the cockpit is closed: rejects with no code', async () => {
    const taken = await holding();
    world.close();

    const refused = await refusalOf(world.channels.cancel(taken.id));

    expect(refused).toBeInstanceOf(Error);
    expect(refused instanceof CockpitError).toBe(false);
    expect((refused as Error).name).toBe('ChannelClosedError');
  });

  it('names the assignment in the calls made within it, and ends a request made within it: settled cancelled, the session busy again, a late answer refused', async () => {
    const calls: ChannelCall[] = [];
    const settlements: ChannelSettled[] = [];
    world.channels.on('say', (call) => void calls.push(call));
    world.channels.on('ask', (call) => void calls.push(call));
    world.channels.follow(
      'ask',
      () => {},
      (settled) => void settlements.push(settled),
    );
    await busySession();
    await agentCalls('say', { text: 'Before any work.' });
    await awaitsWork();
    const taken = await assign();
    await settle();

    await agentCalls('say', { text: 'Half way.' });
    const asked = await agentCalls('ask', { question: 'Which?' });

    const [outside, notice, request] = calls;
    expect(outside).not.toHaveProperty('assignment');
    expect(notice).toMatchObject({ message: 'say', assignment: taken.id });
    expect(request).toMatchObject({ message: 'ask', kind: 'request', assignment: taken.id });
    expect(sessionOf()).toMatchObject({
      state: 'waiting',
      pending: [{ kind: 'request', id: request?.id }],
    });

    await expect(world.channels.cancel(taken.id)).resolves.toEqual({
      action: 'cancelled',
      state: 'cancelled',
    });
    await settle();

    expect(settlements).toEqual([expect.objectContaining({ id: request?.id, by: 'cancelled' })]);
    expect(textOf(asked)).toBe(LOOP_TEXT.cancelled(taken.id));
    expect(sessionOf()?.state).toBe('busy');
    expect(pendingOf()).toEqual([]);
    const late = await refusalOf(world.channels.respond(request?.id ?? '', { answer: 'This.' }));
    expect(isCockpitError(late, 'already-settled')).toBe(true);
    expect((late as CockpitError<'already-settled'>).by).toBe('cancelled');
  });
});

describe('presence', () => {
  it('of a key with no session is absent since now, with its key and no connection', () => {
    expect(world.channels.presence({ key: KEY })).toEqual({
      state: 'absent',
      since: now(),
      session: { key: KEY },
      target: { key: KEY },
    });
  });

  it('of a waiting agent is waiting since its call, with its connection and its key, and nothing of the call', async () => {
    await busySession();
    await later();
    await awaitsWork({ ref: 'toolu_1' });
    const since = now();
    await later();

    expect(world.channels.presence({ key: KEY })).toEqual({
      state: 'waiting',
      since,
      connection: connectionOf(),
      session: { key: KEY },
      target: { key: KEY },
    });
  });

  it('of a working agent is working since it took the assignment, silent since then', async () => {
    await inLoop();
    await later();
    await assign();
    const since = now();
    await later();

    expect(world.channels.presence({ key: KEY })).toEqual({
      state: 'working',
      since,
      silentSince: since,
      connection: connectionOf(),
      session: { key: KEY },
      target: { key: KEY },
    });
  });

  it.each([
    ['undefined', undefined],
    ['a string', KEY],
    ['an object with no key', {}],
  ])('throws TypeError for a target that is no { key }: %s', (_title, target) => {
    const act = () => world.channels.presence(target as never);

    expect(act).toThrow(TypeError);
    expect(act).toThrow('The target of an assignment is { key }.');
  });

  it("is followed through a session's life: waiting, working, waiting, then absent once as the session ends, each with its key", async () => {
    followLoop();
    await inLoop();
    const taken = await assign();
    await settle();
    await returns(taken.id);
    await awaitsWork();
    await ending(world.sessions.end(KEY, 'app'));

    const states = presencesTold().map(({ state }) => state);
    // A working agent is told again as its silence moves: the states, as they change.
    expect(states.filter((state, at) => state !== states[at - 1])).toEqual([
      'waiting',
      'working',
      'waiting',
      'absent',
    ]);
    expect(states.filter((state) => state === 'absent')).toHaveLength(1);
    for (const presence of presencesTold()) {
      expect(presence).toMatchObject({
        session: { key: KEY },
        target: { key: KEY },
        connection: presencesTold()[0]?.connection,
      });
      expect(presence).not.toHaveProperty('meta');
    }
  });
});

describe('a handler of followAssignments that cancels and assigns', () => {
  it('gives every follower and the wire one order, each record once: taken then cancelled for the first, then the next as the nested assign resolved it', async () => {
    const first: ChannelAssignment[] = [];
    const second: ChannelAssignment[] = [];
    const wire: ChannelAssignment[] = [];
    let cancelling: Promise<unknown> | undefined;
    let assigning: Promise<ChannelAssignment> | undefined;
    world.channels.followAssignments('check', (each) => {
      first.push(each);
      if (each.state === 'taken' && cancelling === undefined) {
        cancelling = world.channels.cancel(each.id);
      }
      if (each.state === 'cancelled' && assigning === undefined) {
        assigning = assign({ code: 'next' });
      }
    });
    world.channels.followAssignments('check', (each) => void second.push(each));
    world.channels.watch({
      call: () => {},
      settled: () => {},
      assignment: (each) => void wire.push(each),
      presence: () => {},
    });
    await inLoop();

    const taken = await assign({ code: 'first' });
    await settle();
    const next = await assigning;

    await expect(cancelling).resolves.toEqual({ action: 'cancelled', state: 'cancelled' });
    expect(next).toMatchObject({
      input: { code: 'next', strict: false },
      state: 'queued',
      place: 1,
    });
    for (const given of [first, second, wire]) {
      expect(given.map((each) => `${each.id} ${each.state}`)).toEqual([
        `${taken.id} taken`,
        `${taken.id} cancelled`,
        `${next?.id} queued`,
      ]);
      expect(given[0]).toBe(taken);
      expect(given[2]).toBe(next);
    }
  });
});

describe('a handler of the requests that cancels the assignment they were made within', () => {
  /** An agent on an assignment, two requests of its open within it. */
  async function askingTwice(): Promise<{ taken: ChannelAssignment; ids: string[] }> {
    const taken = await holding();
    await agentCalls('ask', { question: 'One?' });
    await agentCalls('ask', { question: 'Two?' });
    return { taken, ids: world.channels.snapshot().pending.map(({ id }) => id) };
  }

  /** Follows the requests, noting what is told; `act` runs once each request is noted. */
  function followAsks(act: () => void = () => {}): string[] {
    const given: string[] = [];
    world.channels.follow(
      'ask',
      ({ id }) => {
        given.push(`${id} opened`);
        act();
      },
      ({ id, by }) => void given.push(`${id} ${by}`),
    );
    return given;
  }

  it('as it is given the first of two that stood: given both, then told both settled, within the call', async () => {
    const { taken, ids } = await askingTwice();
    const other = followAsks();

    const given = followAsks(() => void world.channels.cancel(taken.id));

    const [one, two] = ids;
    expect(given).toEqual([
      `${one} opened`,
      `${two} opened`,
      `${one} cancelled`,
      `${two} cancelled`,
    ]);
    expect(other).toEqual(given);
  });

  it('as an `on` handler told one as it opens: every follower and the wire are told it opened, then settled, once', async () => {
    const taken = await holding();
    world.channels.on('ask', () => void world.channels.cancel(taken.id));
    const followed = followAsks();
    const wire: string[] = [];
    world.channels.watch({
      call: () => void wire.push('call'),
      settled: () => void wire.push('settled'),
      assignment: ({ state }) => void wire.push(state),
      presence: () => {},
    });

    await agentCalls('ask', { question: 'One?' });

    expect(followed.map((each) => each.split(' ')[1])).toEqual(['opened', 'cancelled']);
    expect(wire).toEqual(['call', 'cancelled', 'settled']);
  });
});

describe('with no assignment declared, or no channel', () => {
  it.each([
    ['a declaration with no assignment', () => world.channels],
    ['no channel', () => noChannel()],
  ])(
    'refuses every name TypeError, cancels nothing, and is absent: %s',
    async (_title, membersOf) => {
      questWorld({ declaration: HOUSE });
      const members = membersOf() as ChannelWorld['channels'];

      for (const name of ['check', 'awaitReview', 'publishModel']) {
        expect(
          await refusalOf(() => members.assign({ key: KEY }, name as never, {} as never)),
        ).toBeInstanceOf(TypeError);
        expect(
          await refusalOf(() => members.followAssignments(name as never, () => {})),
        ).toBeInstanceOf(TypeError);
      }
      const refused = await refusalOf(() => members.cancel('a-1'));
      expect(refused).toBeInstanceOf(CockpitError);
      expect(refused).toMatchObject({ code: 'unknown-id', id: 'a-1' });
      expect(members.presence({ key: KEY })).toEqual({
        state: 'absent',
        since: now(),
        session: { key: KEY },
        target: { key: KEY },
      });
    },
  );

  it.each([
    ['a declaration with no assignment', () => world.channels],
    ['no channel', () => noChannel()],
  ])(
    "tells a follower of the presence nothing over a session's whole life: %s",
    async (_title, membersOf) => {
      questWorld({ declaration: HOUSE });
      const presences: ChannelPresence[] = [];
      (membersOf() as ChannelWorld['channels']).followPresence(
        (presence) => void presences.push(presence),
      );

      await busySession();
      await agentCalls('awaitReview', { summary: 'Two floors.' });
      hook('/turn-ended');
      await ending(world.sessions.end(KEY, 'app'));

      expect(sessionOf()?.state).toBe('ended');
      expect(presences).toEqual([]);
    },
  );
});

describe('the session through the loop', () => {
  it('waits for work once its agent calls next_assignment: waiting since the call, the one entry, nothing more on it', async () => {
    await busySession();
    await later();

    await awaitsWork();

    expect(sessionOf()).toEqual({ key: KEY, state: 'waiting', since: now(), pending: [WORK] });
  });

  it('lists the wait for work after a pending ask, in the order they opened', async () => {
    await busySession();
    hook(`${ASK_PATH}call-1`);

    await awaitsWork();

    const [ask] = world.asks.pending(KEY);
    expect(pendingOf()).toEqual([{ kind: 'ask', id: ask?.id }, WORK]);
  });

  it('is busy since it was handed an assignment, waiting on a request it makes within it, busy again once answered', async () => {
    await inLoop();
    await later();

    await assign();
    await settle();

    expect(sessionOf()).toEqual({ key: KEY, state: 'busy', since: now() });
    await agentCalls('ask', { question: 'Which?' });
    const [request] = world.channels.snapshot().pending;
    expect(sessionOf()).toMatchObject({
      state: 'waiting',
      pending: [{ kind: 'request', id: request?.id }],
    });
    await world.channels.respond(request?.id ?? '', { answer: 'This.' });
    expect(sessionOf()?.state).toBe('busy');
  });

  it('stays busy after its result, and waits since its next call, not its first', async () => {
    const taken = await holding();
    await later();

    await returns(taken.id);

    expect(sessionOf()?.state).toBe('busy');
    await later();
    await awaitsWork();
    expect(sessionOf()).toEqual({ key: KEY, state: 'waiting', since: now(), pending: [WORK] });
  });

  it('never waits when its next call finds the line not empty: the head is its result at once', async () => {
    followLoop();
    const taken = await holding();
    await assign({ code: 'second' });
    await returns(taken.id);
    const from = told.length;

    const next = await awaitsWork();

    expect(
      assignmentIn((resultFrameOf(next.exchange) as { result: unknown }).result),
    ).toMatchObject({ input: { code: 'second', strict: false } });
    expect(courseTold()).toEqual(['x taken', 'second queued', 'x done', 'second taken']);
    expect(statesTold(from)).not.toContain('waiting');
    expect(listedWaitingForWork(from)).toBe(false);
    expect(sessionOf()?.state).toBe('busy');
  });

  it('is idle when its turn ends with no new call: working, then absent once the grace has passed, nothing listed', async () => {
    followLoop();
    const taken = await holding();
    await returns(taken.id);

    hook('/turn-ended');

    expect(sessionOf()?.state).toBe('idle');
    expect(world.channels.presence({ key: KEY }).state).toBe('working');
    await vi.advanceTimersByTimeAsync(LIMITS.graceMs);
    expect(world.channels.presence({ key: KEY }).state).toBe('absent');
    expect(presencesTold().at(-1)).toMatchObject({ state: 'absent', session: { key: KEY } });
    expect(sessionOf()?.state).toBe('idle');
    expect(pendingOf()).toEqual([]);
  });

  it('is idle when its turn ends while it holds an assignment, which stays taken until a later turn returns it', async () => {
    followLoop();
    const taken = await holding();
    const silentSince = now();
    await later();

    hook('/turn-ended');
    await vi.advanceTimersByTimeAsync(LIMITS.graceMs);

    expect(sessionOf()?.state).toBe('idle');
    expect(courseTold()).toEqual(['x taken']);
    expect(world.channels.presence({ key: KEY })).toMatchObject({ state: 'working', silentSince });

    hook(`${PROMPT_PATH}Go on.`);
    await returns(taken.id);
    expect(courseTold()).toEqual(['x taken', 'x done']);
  });

  it.each([
    ['an idle own turn', 'idle'],
    ['a busy own turn', 'busy'],
  ] as const)(
    "waits for work on a background task's call over %s, and is that again once the task is handed work",
    async (_title, beneath) => {
      if (beneath === 'idle') await idleSession();
      else await busySession();
      hook(taskCallStartedPath('a1', 'r1'));

      await awaitsWork({ ref: 'r1' });

      expect(sessionOf()).toMatchObject({ state: 'waiting', pending: [WORK] });
      expect(pendingOf()).toEqual([WORK]);
      await assign();
      await settle();
      expect(sessionOf()?.state).toBe(beneath);
    },
  );

  it("finds nothing to interrupt beside a task's wait for work over an idle own turn, and presses no key", async () => {
    await idleSession();
    hook(taskCallStartedPath('a1', 'r1'));
    await awaitsWork({ ref: 'r1' });

    await expect(world.sessions.interrupt(KEY)).resolves.toMatchObject({
      action: 'nothing-to-interrupt',
    });

    expect(keysWritten()).toEqual([]);
    expect(pendingOf()).toEqual([WORK]);
  });

  it.each([
    ['the cancellation, then the marker', 'cancellation-first'],
    ['the marker, then the cancellation', 'marker-first'],
  ])(
    'is interrupted while it waits for work with one press of the busy keys: %s, idle, absent, no assignment told',
    async (_title, how) => {
      followLoop();
      const { rpcId } = await inLoop();

      const interrupted = world.sessions.interrupt(KEY);
      await settle();
      expect(keysWritten()).toEqual([`${KEY} Escape`]);
      if (how === 'cancellation-first') {
        world.cancel(KEY, rpcId);
        await settle();
        recordInterruption();
      } else {
        recordInterruption();
        world.cancel(KEY, rpcId);
      }
      await settle();

      await expect(interrupted).resolves.toEqual({ action: 'interrupted', state: 'idle' });
      expect(sessionOf()?.state).toBe('idle');
      expect(pendingOf()).toEqual([]);
      expect(world.channels.presence({ key: KEY }).state).toBe('absent');
      expect(presencesTold().map(({ state }) => state)).toEqual(['waiting', 'absent']);
      expect(assignmentsTold()).toEqual([]);
      expect(keysWritten()).toEqual([`${KEY} Escape`]);
    },
  );

  it('lists one wait for work however often its agent calls: a second call, refused, lists nothing more, and the entry leaves when the first is answered', async () => {
    await inLoop();

    const second = await awaitsWork();

    expect(isToolError(second)).toBe(true);
    expect(textOf(second)).toBe(LOOP_TEXT.oneAtATime);
    expect(pendingOf()).toEqual([WORK]);
    await assign();
    await settle();
    expect(pendingOf()).toEqual([]);
    expect(sessionOf()?.state).toBe('busy');
  });

  it("keeps waiting for work, its since unchanged, once a task's request beside it is answered", async () => {
    await inLoop();
    const since = now();
    await later();
    hook(taskCallStartedPath('a1', 'r1'));
    await agentCalls('ask', { question: 'Which?' }, { ref: 'r1' });
    const [request] = world.channels.snapshot().pending;
    expect(pendingOf()).toEqual([WORK, { kind: 'request', id: request?.id }]);

    await world.channels.respond(request?.id ?? '', { answer: 'This.' });

    expect(sessionOf()).toEqual({ key: KEY, state: 'waiting', since, pending: [WORK] });
  });

  it("keeps waiting on a task's request, its since unchanged, once it is handed work", async () => {
    await inLoop();
    const since = now();
    await later();
    hook(taskCallStartedPath('a1', 'r1'));
    await agentCalls('ask', { question: 'Which?' }, { ref: 'r1' });
    const [request] = world.channels.snapshot().pending;

    await assign();
    await settle();

    expect(sessionOf()).toEqual({
      key: KEY,
      state: 'waiting',
      since,
      pending: [{ kind: 'request', id: request?.id }],
    });
  });

  it('lists nothing and tells no state for a wait for work that reaches a session whose end began, and closes its connection', async () => {
    exitOnSignal = false;
    await busySession();
    const connection = connectionOf();
    void world.sessions.end(KEY, 'app').catch(() => undefined);
    await settle();
    const closing = vi.spyOn(world.channels, 'closeConnection');
    const from = told.length;

    world.channels.sinks.presenceChanged({
      connection,
      state: 'waiting',
      since: now(),
      meta: {},
    });

    expect(pendingOf()).toEqual([]);
    expect(listedWaitingForWork(from)).toBe(false);
    expect(statesTold(from)).toEqual([]);
    expect(closing).toHaveBeenCalledWith(connection);
    expect(world.channels.presence({ key: KEY }).state).toBe('absent');
  });

  it('keeps a first prompt that waits for the input box from being typed once the wait for work opens', async () => {
    world.driver.promptFitsLaunch = () => false;
    const launched = world.sessions.launch({
      key: KEY,
      directory: DIRECTORY,
      conversationId: 'c-1',
      prompt: PROMPT,
    });
    // Still pending where the prompt is typed and never taken: the core's close rejects it then.
    launched.catch(() => undefined);
    await settle();
    hook('/ready');
    await awaitsWork();
    world.host.show(KEY, stubScreen('input-box'));
    await vi.advanceTimersByTimeAsync(4 * SCREEN_INTERVAL_MS);

    expect(keysWritten()).toEqual([]);
    expect(sessionOf()).toMatchObject({ state: 'waiting', pending: [WORK] });
  });

  it("lists a task's wait for work beside a wait in the terminal, and keeps the terminal's once the task is handed work", async () => {
    const launched = world.sessions.launch({
      key: KEY,
      directory: DIRECTORY,
      conversationId: 'c-1',
      prompt: '/config',
    });
    launched.catch(() => undefined);
    await settle();
    hook('/ready');
    world.host.show(KEY, stubScreen('panel'));
    await vi.advanceTimersByTimeAsync(2 * SCREEN_INTERVAL_MS);
    expect(pendingOf()).toEqual([{ kind: 'terminal' }]);
    hook(taskCallStartedPath('a1', 'r1'));

    await awaitsWork({ ref: 'r1' });

    expect(pendingOf()).toEqual([{ kind: 'terminal' }, WORK]);
    await assign();
    await settle();
    expect(pendingOf()).toEqual([{ kind: 'terminal' }]);
  });
});

describe('interrupt with an assignment taken', () => {
  beforeEach(followLoop);

  it('stops the turn with one press and settles nothing: the assignment stays taken, the line stays, and a later turn returns it and takes the next', async () => {
    const taken = await holding();
    const silentSince = now();
    await assign({ code: 'second' });
    await later();

    const interrupted = world.sessions.interrupt(KEY);
    await settle();
    recordInterruption();
    await settle();

    await expect(interrupted).resolves.toEqual({ action: 'interrupted', state: 'idle' });
    expect(keysWritten()).toEqual([`${KEY} Escape`]);
    expect(courseTold()).toEqual(['x taken', 'second queued']);
    expect(assignmentsTold().at(-1)).toMatchObject({ state: 'queued', place: 1 });
    expect(world.channels.presence({ key: KEY })).toMatchObject({ state: 'working', silentSince });

    hook(`${PROMPT_PATH}Go on.`);
    await returns(taken.id);
    await awaitsWork();
    expect(courseTold()).toEqual(['x taken', 'second queued', 'x done', 'second taken']);
  });

  it("settles a request open within it cancelled, by the agent's cancellation, and leaves the assignment taken", async () => {
    const settlements: ChannelSettled[] = [];
    world.channels.follow(
      'ask',
      () => {},
      (settled) => void settlements.push(settled),
    );
    await holding();
    const { rpcId } = await agentCalls('ask', { question: 'Which?' });

    const interrupted = world.sessions.interrupt(KEY);
    await settle();
    world.cancel(KEY, rpcId);
    await settle();
    recordInterruption();
    await settle();

    await expect(interrupted).resolves.toMatchObject({ action: 'interrupted', state: 'idle' });
    expect(settlements.map(({ by }) => by)).toEqual(['cancelled']);
    expect(courseTold()).toEqual(['x taken']);
  });
});

describe('a session that leaves the loop', () => {
  beforeEach(followLoop);

  /** A session whose agent holds one assignment with another queued behind it. */
  async function holdingWithOneQueued(): Promise<void> {
    await holding();
    await assign({ code: 'second' });
  }

  it.each<[string, () => Promise<unknown>]>([
    ['an end', () => ending(world.sessions.end(KEY, 'app'))],
    [
      "the agent's own exit, seen by the liveness watch",
      async () => {
        world.host.exit(KEY);
        await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS);
        await settle();
      },
    ],
  ])(
    'by %s: the assignment taken, then the one queued, told lost once each with its key, then absent; the session lists nothing',
    async (_title, leave) => {
      await holdingWithOneQueued();
      await later();
      const from = presencesTold().length;

      await leave();

      expect(courseTold()).toEqual(['x taken', 'second queued', 'x lost', 'second lost']);
      const [taken, queued, takenLost, queuedLost] = assignmentsTold();
      expect(takenLost).toEqual({ ...taken, state: 'lost', settledAt: expect.any(String) });
      expect(queuedLost).not.toHaveProperty('place');
      expect(queuedLost).toMatchObject({ id: queued?.id, session: { key: KEY } });
      expect(presencesTold().slice(from)).toEqual([
        expect.objectContaining({ state: 'absent', session: { key: KEY } }),
      ]);
      const lastLost = told.findLastIndex((each) => each[0] === 'check');
      expect(told.findLastIndex((each) => each[0] === 'presence')).toBeGreaterThan(lastLost);
      expect(sessionOf()?.state).toBe('ended');
      expect(pendingOf()).toEqual([]);
    },
  );

  it("tells nobody at the cockpit's close: no assignment lost, no presence", async () => {
    await holdingWithOneQueued();
    const toldBefore = followersTold();

    world.close();

    expect(followersTold()).toEqual(toldBefore);
  });

  it('ends while it waits for work with one press: the entry gone before ended is told, absent told once, no assignment told', async () => {
    const { rpcId } = await inLoop();
    const from = told.length;

    const ended = world.sessions.interruptAndEnd(KEY, 'app');
    await settle();
    world.cancel(KEY, rpcId);
    recordInterruption();
    await settle();

    await expect(ending(ended)).resolves.toMatchObject({ action: 'ended' });
    expect(keysWritten()).toEqual([`${KEY} Escape`]);
    const after = told.slice(from);
    const endedAt = after.findIndex((each) => each[0] === 'session' && each[1]?.state === 'ended');
    expect(endedAt).toBeGreaterThan(-1);
    expect(listedWaitingForWork(from + after.findIndex((each) => each[0] === 'presence'))).toBe(
      false,
    );
    expect(after.filter((each) => each[0] === 'presence')).toEqual([
      ['presence', expect.objectContaining({ state: 'absent' })],
    ]);
    expect(assignmentsTold()).toEqual([]);
  });
});

describe('a unit of work whose session is in the loop', () => {
  const PLAN = { permissionMode: 'plan' } as const;
  const run = (jobId: string, file: string) => ({
    jobId,
    key: `explain-${file}`,
    prompt: `Explain ${file}.`,
    args: { file },
    folder: { path: DIRECTORY, relative: '.' },
    fresh: false,
    ...(jobId === 'review' ? { part: PLAN } : {}),
  });
  const JOBS: JobRuns = {
    read(jobId, args) {
      const read = run(jobId, (args as { file: string }).file);
      return { key: read.key, prompt: read.prompt, checked: async () => read };
    },
    makeFolder: async (folder) => folder,
    recordedFolder: async (relative) => ({ path: DIRECTORY, relative }),
  };
  const IDLE_TIMEOUT_MS = 500;
  let units: UnitsOfWork | undefined;

  /** Opens the units of work over the world's sessions and runs the key's job: its session `busy`. */
  async function openUnits(limits: { idleTimeoutMs?: number } = {}): Promise<UnitsOfWork> {
    // The settings a launch is made with tell its part, as a driver's do: a run of another part restarts.
    world.driver.launchSettings = (part) => ({ part: (part ?? null) as never });
    const opened = await openUnitsOfWork({
      sessions: world.sessions,
      records: createMemoryRecords(),
      jobs: JOBS,
      driver: world.driver,
      environment: () => ({ PATH: '/usr/bin' }),
      folders: stubFolders(),
      ...limits,
    });
    units = opened;
    const ran = opened.run('explain', { file: 'readme' });
    await settle();
    hook('/start-and-take');
    await ran;
    world.host.show(KEY, 'the agent at work');
    return opened;
  }

  /** Lets an end the agent obeys be seen, and what follows it begin. */
  async function exits(): Promise<void> {
    await settle();
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS);
    await settle();
  }

  afterEach(() => {
    units?.close();
    units = undefined;
  });

  it('refuses a run and a send wrong-state, naming the wait for work, and writes no key; has nothing to open; takes the send once interrupted', async () => {
    const units = await openUnits();
    const { rpcId } = await awaitsWork();
    const refusal = { code: 'wrong-state', key: KEY, state: 'waiting', pending: [WORK] };

    await expect(units.run('explain', { file: 'readme' })).rejects.toMatchObject(refusal);
    await expect(units.send(KEY, 'And then?')).rejects.toMatchObject(refusal);
    await expect(units.open(KEY)).resolves.toEqual({ action: 'nothing-to-open', state: 'waiting' });
    expect(keysWritten()).toEqual([]);

    const interrupted = units.interrupt(KEY);
    await settle();
    world.cancel(KEY, rpcId);
    recordInterruption();
    await settle();
    await expect(interrupted).resolves.toMatchObject({ action: 'interrupted', state: 'idle' });
    world.host.show(KEY, stubScreen('input-box'));
    const sent = units.send(KEY, 'And then?');
    await settle();
    hook(`${PROMPT_PATH}And then?`);

    await expect(sent).resolves.toBeDefined();
    expect(sessionOf()?.state).toBe('busy');
  });

  it.each<[string, (units: UnitsOfWork) => Promise<unknown>, boolean]>([
    ['a fresh run', (units) => units.run('explain', { file: 'readme' }, { fresh: true }), true],
    ['a remove', (units) => units.remove(KEY), false],
    ['a run with other settings', (units) => units.run('review', { file: 'readme' }), true],
  ])(
    'carries nothing to the next session of its key over %s: the taken one, then the queued one, lost once each with the key, then absent; an assign after is refused',
    async (_title, act, launchesAnew) => {
      followLoop();
      const units = await openUnits();
      await awaitsWork();
      await assign();
      await assign({ code: 'second' });
      hook('/turn-ended');
      world.host.show(KEY, stubScreen('input-box'));
      const from = presencesTold().length;

      const done = act(units);
      done.catch(() => undefined);
      await exits();
      if (launchesAnew) hook('/start-and-take');
      await settle();
      await expect(done).resolves.not.toThrow();

      expect(courseTold()).toEqual(['x taken', 'second queued', 'x lost', 'second lost']);
      for (const lost of assignmentsTold().slice(2)) {
        expect(lost).toMatchObject({ session: { key: KEY } });
        expect(lost).not.toHaveProperty('place');
      }
      expect(
        presencesTold()
          .slice(from)
          .map(({ state }) => state),
      ).toEqual(['absent']);
      expect(world.channels.presence({ key: KEY }).state).toBe('absent');
      expect(await refusalOf(assign({ code: 'third' }))).toMatchObject({ code: 'agent-absent' });
      expect(courseTold()).toHaveLength(4);
    },
  );

  it.each<[string, (units: UnitsOfWork) => Promise<unknown>]>([
    ['a fresh run', (units) => units.run('explain', { file: 'readme' }, { fresh: true })],
    ['a run with other settings', (units) => units.run('review', { file: 'readme' })],
  ])(
    "tells the old agent absent before the next one's first presence over %s, to the app's follower and to the wire's: the key ends on its new agent",
    async (_title, act) => {
      followLoop();
      const wire: ChannelPresence[] = [];
      world.channels.watch({
        call: () => {},
        settled: () => {},
        assignment: () => {},
        presence: (presence) => void wire.push(presence),
      });
      const units = await openUnits();
      await awaitsWork();
      const before = connectionOf();
      await assign();
      hook('/turn-ended');
      world.host.show(KEY, stubScreen('input-box'));
      const from = presencesTold().length;

      const done = act(units);
      done.catch(() => undefined);
      await exits();
      hook('/start-and-take');
      await settle();
      await done;
      await awaitsWork();

      const session = { key: KEY };
      expect(connectionOf()).not.toBe(before);
      expect(presencesTold().slice(from)).toEqual([
        expect.objectContaining({ state: 'absent', connection: before, session }),
        expect.objectContaining({ state: 'waiting', connection: connectionOf(), session }),
      ]);
      expect(wire).toEqual(presencesTold());
    },
  );

  it('refuses an assign agent-absent for a key whose session a fresh run is replacing', async () => {
    followLoop();
    exitOnSignal = false;
    const units = await openUnits();
    // A task's call waits for work over an idle own turn: nothing to interrupt, the end begins at once
    // with the call still open. (A session's own waiting call is never open past its turn's end.)
    hook('/turn-ended-with-a-task');
    hook(taskCallStartedPath('a1', 'r1'));
    await awaitsWork({ ref: 'r1' });
    world.host.show(KEY, stubScreen('input-box'));

    const replaced = units.run('explain', { file: 'readme' }, { fresh: true });
    replaced.catch(() => undefined);
    await settle();
    const whileEnding = await refusalOf(assign());
    world.host.exit(KEY);
    await exits();
    const whileStarting = await refusalOf(assign());

    expect(whileEnding).toMatchObject({ code: 'agent-absent', target: { key: KEY } });
    expect(whileStarting).toMatchObject({ code: 'agent-absent', target: { key: KEY } });
    expect(assignmentsTold()).toEqual([]);
  });

  it.each([
    ['its own wait', undefined],
    ["a task's wait over an idle own turn", 'r1'],
  ])('is never ended for idleness while it waits for work: %s', async (_title, ref) => {
    await openUnits({ idleTimeoutMs: IDLE_TIMEOUT_MS });
    if (ref !== undefined) {
      hook('/turn-ended-with-a-task');
      hook(taskCallStartedPath('a1', ref));
    }
    await awaitsWork(ref === undefined ? {} : { ref });

    await vi.advanceTimersByTimeAsync(3 * IDLE_TIMEOUT_MS);

    expect(sessionOf()).toMatchObject({ state: 'waiting', pending: [WORK] });
    expect(world.signals).toEqual([]);
  });

  it('is ended for idleness when idle with an assignment taken, which is told lost', async () => {
    followLoop();
    await openUnits({ idleTimeoutMs: IDLE_TIMEOUT_MS });
    await awaitsWork();
    await assign();
    hook('/turn-ended');
    expect(sessionOf()?.state).toBe('idle');

    await vi.advanceTimersByTimeAsync(IDLE_TIMEOUT_MS);
    await exits();
    await vi.advanceTimersByTimeAsync(DRIVER_DEFAULTS.ending.boundMs);
    await exits();

    expect(sessionOf()).toMatchObject({ state: 'ended', reason: 'idle-timeout' });
    expect(courseTold()).toEqual(['x taken', 'x lost']);
    expect(assignmentsTold().at(-1)).toMatchObject({ session: { key: KEY } });
  });
});
