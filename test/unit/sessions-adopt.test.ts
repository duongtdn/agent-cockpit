import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionsActivity } from '../../src/server/activity/activity.ts';
import type { Asks } from '../../src/server/asks/asks.ts';
import type {
  AgentStanding,
  Confinement,
  OpenCall,
  RecordStanding,
} from '../../src/server/driver.ts';
import { RECORD_LAG_BOUND_MS, RECORD_LAG_INTERVAL_MS } from '../../src/server/sessions/adoption.ts';
import { type FoundSession, findLiveSessions } from '../../src/server/sessions/live-sessions.ts';
import { requestIdOf } from '../../src/server/sessions/request-ids.ts';
import {
  createSessionChannels,
  type SessionChannels,
} from '../../src/server/sessions/session-channels.ts';
import {
  createSessions,
  LIVENESS_INTERVAL_MS,
  READY_BOUND_MS,
  SCREEN_INTERVAL_MS,
  type Sessions,
  SessionsClosedError,
  START_DEADLINE_MS,
} from '../../src/server/sessions/sessions.ts';
import type { LaunchFile } from '../../src/server/state/launch-files.ts';
import type { UnitRecord } from '../../src/server/state/records.ts';
import { createTerminalHolds } from '../../src/server/terminal-hold.ts';
import type { Ask, AskSettled } from '../../src/shared/ask.ts';
import type { ChannelSettled } from '../../src/shared/channel.ts';
import type { Session } from '../../src/shared/session.ts';
import { QUEST, toolError } from '../support/channel-client.ts';
import { callInMemory, resultFrameOf } from '../support/channel-in-memory.ts';
import { checkResult, LOOP_TEXT } from '../support/channel-loop.ts';
import {
  ASK_PATH,
  ASKED_IN_TERMINAL_PATH,
  CALL_ENDED_PATH,
  createFakeHolds,
  createFakeHost,
  createMemoryRecords,
  createRecordingHookAccess,
  createStubDriver,
  createTestAsks,
  type FakeHolds,
  type FakeHost,
  type MemoryRecords,
  PROMPT_PATH,
  type RecordingHookAccess,
  type StubDriver,
  type StubFolders,
  stubFolders,
  stubScreen,
  withdrawnScreen,
} from '../support/sessions-doubles.ts';

/**
 * A cockpit started under live sessions of the app: each found session
 * taken back, its token accepted again, its state rebuilt from its record
 * and its screen, what it heard meanwhile kept and taken in order, its
 * watches armed once it is live.
 */

const T0 = new Date('2026-12-07T10:00:00.000Z');
const LAUNCHED_AT = '2026-12-07T09:58:00.000Z';
const ENTRY_AT = '2026-12-07T09:59:00.000Z';
const URL = 'http://127.0.0.1:4000';
const APP = '/apps/demo';
const KEY = 'explain-readme';
const OTHER_KEY = 'explain-license';
const CONFINEMENT: Confinement = {
  stateRoots: ['/state'],
  appAddresses: [],
  listener: { host: '127.0.0.1', port: 4000 },
};

let host: FakeHost;
let driver: StubDriver;
let access: RecordingHookAccess;
let folders: StubFolders;
let records: MemoryRecords;
let holds: FakeHolds;
let asks: Asks;
let activityCalls: [string, ...unknown[]][];
let sessions: Sessions;
let told: Session[];
/** Each request the core settled lost at start, as the channel was told it. */
let lost: [key: string, id: string, message: string, at: string][];
/** Whether the channel settles a request lost at start: it does unless it holds its id. */
let channelLostAtStart: () => boolean;
/** Each launch connection whose channel the core closed. */
let channelsClosed: string[];

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  host = createFakeHost();
  driver = createStubDriver();
  access = createRecordingHookAccess(URL);
  folders = stubFolders();
  records = createMemoryRecords();
  holds = createFakeHolds();
  asks = createTestAsks();
  activityCalls = [];
  told = [];
  lost = [];
  channelLostAtStart = () => true;
  channelsClosed = [];
  sessions = createCore();
  sessions.follow((listed) => {
    for (const session of listed) if (session.key === KEY) told.push(session);
  });
});

/** A sessions core over the test's doubles, as a process of the app makes it. */
function createCore(): Sessions {
  return createSessions({
    host,
    driver,
    hooks: access,
    folders,
    environment: () => ({ PATH: '/usr/bin' }),
    admitAgent: async () => {},
    confinement: async () => CONFINEMENT,
    holds: createTerminalHolds(),
    asks,
    channel: {
      launch: { server: 'demo', url: `${URL}/channel`, messages: ['notice', 'awaitReview'] },
      closeConnection: (connection) => void channelsClosed.push(connection),
      lostAtStart: (...args) => {
        lost.push(args);
        return channelLostAtStart();
      },
      isLoopTool: () => false,
    },
    activity: spyActivity(),
  });
}

/**
 * Replaces the test's core by one wired to the real channel of a
 * declaration with assignments, as `createCockpit` wires them: what the
 * core gives the driver and the rebuild is then the channel's own.
 */
function coreWithAssignments(): SessionChannels {
  sessions.close();
  const channels = createSessionChannels({
    declaration: QUEST,
    serverInfo: { name: 'house', version: '0.0.0' },
    url: `${URL}/channel`,
    callRefOf: (meta) => driver.callRefOf(meta),
    reportFailure: (cause) => {
      throw cause;
    },
  });
  sessions = createSessions({
    host,
    driver,
    hooks: access,
    folders,
    environment: () => ({ PATH: '/usr/bin' }),
    admitAgent: async () => {},
    confinement: async () => CONFINEMENT,
    holds: createTerminalHolds(),
    asks,
    channel: channels,
    activity: spyActivity(),
  });
  channels.bind(sessions);
  sessions.follow((listed) => {
    for (const session of listed) if (session.key === KEY) told.push(session);
  });
  questChannels = channels;
  return channels;
}

/** The channel of {@link coreWithAssignments}, closed with the test. */
let questChannels: SessionChannels | undefined;

afterEach(() => {
  questChannels?.close();
  questChannels = undefined;
  sessions.close();
  vi.useRealTimers();
});

/** An activity that keeps every call the core makes to it. */
function spyActivity(): SessionsActivity {
  return new Proxy({} as SessionsActivity, {
    get:
      (_, name) =>
      (...args: unknown[]) => {
        activityCalls.push([String(name), ...args]);
        return undefined;
      },
  });
}

const settle = () => vi.advanceTimersByTimeAsync(0);

/** The conversation of a key's launch. */
const conversationOf = (key: string) => `c-${key}`;

function launchFile(key = KEY, given: Partial<LaunchFile> = {}): LaunchFile {
  return {
    address: { url: URL, token: `kept-token-of-${key}` },
    conversationId: conversationOf(key),
    directory: `${APP}/docs`,
    prompt: 'command-line',
    launchedAt: LAUNCHED_AT,
    launchSettings: {},
    ...given,
  };
}

/** Leaves a live session of the key on the host, its launch file written, as an earlier process did. */
async function leftLive(key = KEY, given: Partial<LaunchFile> = {}): Promise<LaunchFile> {
  host.leave(key);
  const launch = launchFile(key, given);
  await folders.writeLaunch(key, launch);
  return launch;
}

function recordOf(key: string, directory = 'a/b'): UnitRecord {
  return {
    key,
    conversationId: conversationOf(key),
    earlierConversations: [],
    history: [],
    directory,
    launchSettings: {},
    appTurns: [],
  };
}

function standing(given: AgentStanding, offset = 640): RecordStanding {
  return { offset, tasks: [], standing: given };
}

const resting: AgentStanding = { kind: 'resting', at: ENTRY_AT, lastMessage: 'Earlier.' };
const inTurn: AgentStanding = { kind: 'in-turn', at: ENTRY_AT, calls: [] };
const callOpen: AgentStanding = {
  kind: 'in-turn',
  at: ENTRY_AT,
  calls: [{ ref: 'toolu_1', tool: 'Bash', input: { command: 'ls' }, at: ENTRY_AT }],
};

async function found(): Promise<FoundSession[]> {
  return findLiveSessions({ host, folders, records, appFolder: APP });
}

/** Adopts what the host and the folders hold, the result kept for the test to look at. */
async function adopting(): Promise<{ readonly adopted: Promise<void> }> {
  const adopted = sessions.adopt(await found(), URL);
  adopted.catch(() => {});
  return { adopted };
}

/** Adopts and waits until every found session is live or gone. */
async function adopted(): Promise<void> {
  const { adopted: done } = await adopting();
  await settle();
  await done;
}

/**
 * Adopts and waits until every found session is live or gone, the record
 * of one at a screen it does not explain read again for its whole bound.
 */
async function adoptedPastTheRecordLag(): Promise<void> {
  const { adopted: done } = await adopting();
  await vi.advanceTimersByTimeAsync(RECORD_LAG_BOUND_MS + RECORD_LAG_INTERVAL_MS);
  await done;
}

function hook(path: string, key = KEY): void {
  sessions.receive({ key, path, body: {} }, holds.hold);
}

const sessionOf = (key = KEY) => sessions.list().find((session) => session.key === key);

describe('as the adoption begins, before it waits on anything', () => {
  it("accepts the session's token again, holds its key live, and lists nothing of it yet", async () => {
    const launch = await leftLive();
    const found_ = await found();

    const adoption = sessions.adopt(found_, URL);
    adoption.catch(() => {});

    expect(access.keyOf(launch.address.token)).toBe(KEY);
    expect(sessions.liveKeys()).toEqual([KEY]);
    expect(sessions.list()).toEqual([]);
    expect(told).toEqual([]);
  });

  it('accepts no token of a session whose agent reports to another address', async () => {
    await leftLive(KEY, { address: { url: 'http://127.0.0.1:9999', token: 'elsewhere' } });

    await adopting();

    expect(access.accepted).toEqual([]);
  });
});

describe("the reading of a found session's record", () => {
  it("reads the found conversation since its launch, with the names of the channel's tools", async () => {
    coreWithAssignments();
    await leftLive();

    await adopted();

    expect(driver.standingCalls).toEqual([
      {
        conversation: {
          conversationId: conversationOf(KEY),
          directory: `${APP}/docs`,
          environment: { PATH: '/usr/bin' },
        },
        options: {
          since: LAUNCHED_AT,
          // The tools the agent calls: an assignment's own name is none, the loop's three are.
          channel: {
            server: 'house',
            messages: [
              'say',
              'ask',
              'next_assignment',
              'return_check',
              'return_grade',
              'fail_assignment',
            ],
          },
        },
      },
    ]);
  });

  it('follows the record from where the reading stopped, and not before the session is live', async () => {
    await leftLive();
    driver.standings.set(conversationOf(KEY), standing(resting, 640));
    const reading = driver.holdStanding();

    await adopting();
    await settle();
    expect(driver.follows).toEqual([]);

    reading.open();
    await settle();

    expect(driver.follows.map(({ conversation }) => conversation)).toEqual([
      {
        conversationId: conversationOf(KEY),
        directory: `${APP}/docs`,
        environment: { PATH: '/usr/bin' },
        isNew: false,
        from: 640,
      },
    ]);
  });
});

describe('what a found session hears while it is rebuilt', () => {
  it('is kept, untold, then taken in order once its rebuilt course is set, the session told once', async () => {
    await leftLive();
    driver.standings.set(conversationOf(KEY), standing(inTurn));
    const reading = driver.holdStanding();
    await adopting();
    await settle();

    hook('/prompt-taken');
    hook('/turn-ended');
    await settle();
    expect(told).toEqual([]);
    expect(sessions.list()).toEqual([]);

    reading.open();
    await settle();

    expect(told).toEqual([sessionOf()]);
    expect(sessionOf()).toMatchObject({ state: 'idle', lastMessage: 'Done.' });
    expect(activityCalls.filter(([name]) => name === 'told')).toEqual([
      ['told', KEY, [{ type: 'prompt-taken' }]],
      ['told', KEY, [{ type: 'turn-ended', lastMessage: 'Done.' }]],
    ]);
  });

  it('is taken in the order it was heard', async () => {
    await leftLive();
    driver.standings.set(conversationOf(KEY), standing(resting));
    const reading = driver.holdStanding();
    await adopting();
    await settle();

    hook('/turn-ended');
    hook('/prompt-taken');
    reading.open();
    await settle();

    expect(sessionOf()?.state).toBe('busy');
  });

  it("holds an ask's request at once, and opens the ask only once the session is live", async () => {
    await leftLive();
    driver.standings.set(conversationOf(KEY), standing(callOpen));
    const reading = driver.holdStanding();
    await adopting();
    await settle();

    hook(`${ASK_PATH}toolu_1`);
    expect(holds.held).toHaveLength(1);
    expect(asks.pending(KEY)).toEqual([]);

    host.show(KEY, 'the tool at work');
    reading.open();
    await settle();

    const [ask] = asks.pending(KEY);
    expect(sessionOf()).toMatchObject({
      state: 'waiting',
      pending: [{ kind: 'ask', id: ask?.id }],
    });
    await asks.answer(ask?.id ?? '', { allow: true });
    expect(holds.held[0]?.end).toBe('replied');
  });

  it('opens no ask for a request the agent closed meanwhile, its other facts told in order', async () => {
    await leftLive();
    driver.standings.set(conversationOf(KEY), standing(resting));
    const reading = driver.holdStanding();
    await adopting();
    await settle();

    hook(`${ASK_PATH}toolu_1`);
    holds.held[0]?.closeByAgent();
    hook('/working');
    reading.open();
    await settle();

    expect(asks.pending(KEY)).toEqual([]);
    expect(sessionOf()?.state).toBe('busy');
  });

  it('keeps a channel request opened meanwhile, and drops one settled meanwhile', async () => {
    const launch = await leftLive();
    driver.standings.set(conversationOf(KEY), standing(callOpen));
    const reading = driver.holdStanding();
    await adopting();
    await settle();
    host.show(KEY, 'the tool at work');
    const connection = sessions.connectionOf(launch.address.token) ?? '';

    expect(sessions.requestOpened(connection, 'r-1', undefined)).toEqual({ key: KEY });
    sessions.requestOpened(connection, 'r-2', undefined);
    sessions.requestSettled(connection, 'r-2');
    reading.open();
    await settle();

    expect(sessionOf()).toMatchObject({
      state: 'waiting',
      pending: [{ kind: 'request', id: 'r-1' }],
    });
    expect(told).toEqual([sessionOf()]);
  });
});

describe('a call that waits for work, heard while a found session is rebuilt', () => {
  it('is kept, untold, then listed once the session is live, after its rebuilt course: told once', async () => {
    const launch = await leftLive();
    driver.standings.set(conversationOf(KEY), standing(callOpen));
    const reading = driver.holdStanding();
    await adopting();
    await settle();
    host.show(KEY, 'the tool at work');
    const connection = sessions.connectionOf(launch.address.token) ?? '';

    expect(sessions.workAwaited(connection, undefined)).toEqual({ key: KEY });
    expect(told).toEqual([]);
    expect(sessions.list()).toEqual([]);

    reading.open();
    await settle();

    expect(sessionOf()).toEqual({
      key: KEY,
      state: 'waiting',
      since: T0.toISOString(),
      pending: [{ kind: 'next-assignment' }],
    });
    expect(told).toEqual([sessionOf()]);
  });

  it('is never listed when the agent let it go meanwhile', async () => {
    const launch = await leftLive();
    driver.standings.set(conversationOf(KEY), standing(callOpen));
    const reading = driver.holdStanding();
    await adopting();
    await settle();
    host.show(KEY, 'the tool at work');
    const connection = sessions.connectionOf(launch.address.token) ?? '';

    sessions.workAwaited(connection, undefined);
    sessions.workNoLongerAwaited(connection);
    reading.open();
    await settle();

    expect(told).toEqual([{ key: KEY, state: 'busy', since: ENTRY_AT }]);
    expect(sessionOf()).toEqual({ key: KEY, state: 'busy', since: ENTRY_AT });
  });
});

describe('a found session gone while it is rebuilt', () => {
  it('ends, and its rebuild then tells nothing more', async () => {
    await leftLive();
    driver.standings.set(conversationOf(KEY), standing(inTurn));
    const reading = driver.holdStanding();
    const { adopted: done } = await adopting();
    await settle();

    host.exit(KEY);
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS);
    expect(sessionOf()).toMatchObject({ state: 'ended', reason: 'lost' });

    reading.open();
    await settle();
    await done;

    expect(told.map(({ state }) => state)).toEqual(['ended']);
  });
});

describe('the close of the core during an adoption', () => {
  it('rejects the adoption, tells nothing, and leaves the sessions in tmux, untouched', async () => {
    await leftLive();
    driver.holdStanding();
    const { adopted: done } = await adopting();
    await settle();

    sessions.close();

    await expect(done).rejects.toBeInstanceOf(SessionsClosedError);
    expect(told).toEqual([]);
    expect(host.writes).toEqual([]);
    expect(host.kills).toEqual([]);
  });

  it('refuses an adoption asked once the core is closed', async () => {
    await leftLive();
    const found_ = await found();
    sessions.close();

    await expect(sessions.adopt(found_, URL)).rejects.toBeInstanceOf(SessionsClosedError);
  });

  it('tells nothing of a found session gone once the core closed, a terminal attached then finding it so', async () => {
    await leftLive();
    driver.standings.set(conversationOf(KEY), standing(resting));
    await adopted();
    sessions.close();
    const before = told.length;
    host.exit(KEY);

    await expect(sessions.attach(KEY, { columns: 80, rows: 24 })).resolves.toBeUndefined();
    expect(told).toHaveLength(before);
  });
});

describe('the watches of a found session', () => {
  it('are armed only once it is live: no deadline ends it and no screen is read while it is rebuilt', async () => {
    await leftLive();
    driver.holdStanding();
    await adopting();

    await vi.advanceTimersByTimeAsync(START_DEADLINE_MS + READY_BOUND_MS);

    expect(host.kills).toEqual([]);
    expect(host.screenReads).toBe(0);
    expect(sessions.liveKeys()).toEqual([KEY]);
  });

  it.each([
    [
      'a named start-up dialog',
      stubScreen('trust-folder'),
      { kind: 'terminal', dialog: 'trust-folder' },
    ],
    ["the launch prompt's panel", stubScreen('panel'), { kind: 'terminal' }],
  ] as const)(
    'is listed at once at %s, which is never an ask: its record read once',
    async (_, screen, pending) => {
      await leftLive();
      host.show(KEY, screen);
      const { adopted: done } = await adopting();

      await settle();

      expect(sessionOf()).toMatchObject({ state: 'waiting', pending: [pending] });
      await done;
      expect(driver.standingCalls).toHaveLength(1);
    },
  );

  it('waits at a start-up dialog, then ends declined when the person declines it', async () => {
    await leftLive();
    host.show(KEY, stubScreen('trust-folder'));
    await adopted();
    expect(sessionOf()).toMatchObject({
      state: 'waiting',
      pending: [{ kind: 'terminal', dialog: 'trust-folder' }],
    });

    await vi.advanceTimersByTimeAsync(SCREEN_INTERVAL_MS);
    host.exit(KEY);
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS);

    expect(sessionOf()).toMatchObject({
      state: 'ended',
      reason: 'declined',
      dialog: 'trust-folder',
    });
  });

  it('ends declined at the start-up dialog its rebuild read, left before the watch read it again', async () => {
    await leftLive();
    host.show(KEY, stubScreen('trust-folder'));
    await adopted();

    host.exit(KEY);
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS);

    expect(sessionOf()).toMatchObject({
      state: 'ended',
      reason: 'declined',
      dialog: 'trust-folder',
    });
  });

  it('waits at its start-up dialog still when the following of its record begins', async () => {
    await leftLive();
    host.show(KEY, stubScreen('trust-folder'));
    await adopted();

    driver.follows[0]?.report([
      { type: 'record-begun', conversation: conversationOf(KEY), from: 0 },
    ]);

    expect(sessionOf()).toMatchObject({
      state: 'waiting',
      pending: [{ kind: 'terminal', dialog: 'trust-folder' }],
    });
  });

  it('arms no start-up deadline for one starting whose hooks came while it was rebuilt: busy, never killed', async () => {
    await leftLive();
    host.show(KEY, 'the agent loading');
    const reading = driver.holdStanding();
    await adopting();
    hook('/ready');
    hook('/prompt-taken');

    reading.open();
    await settle();
    expect(sessionOf()?.state).toBe('busy');

    await vi.advanceTimersByTimeAsync(START_DEADLINE_MS + READY_BOUND_MS + LIVENESS_INTERVAL_MS);

    expect(host.kills).toEqual([]);
    expect(sessionOf()?.state).toBe('busy');
  });

  it('keeps idle from its kept first hook one launched with no prompt: its free box later moves nothing', async () => {
    await leftLive(KEY, { prompt: 'none' });
    host.show(KEY, 'the agent loading');
    const reading = driver.holdStanding();
    await adopting();
    hook('/ready');

    reading.open();
    await settle();
    const idle = sessionOf();
    expect(idle?.state).toBe('idle');

    host.show(KEY, stubScreen('input-box'));
    await vi.advanceTimersByTimeAsync(START_DEADLINE_MS + LIVENESS_INTERVAL_MS);

    expect(sessionOf()).toEqual(idle);
    expect(host.kills).toEqual([]);
  });

  it("waits on the launch prompt's panel, then is idle at its close", async () => {
    await leftLive();
    host.show(KEY, stubScreen('panel'));
    await adopted();
    expect(sessionOf()).toMatchObject({ state: 'waiting', pending: [{ kind: 'terminal' }] });

    host.show(KEY, stubScreen('input-box'));
    await vi.advanceTimersByTimeAsync(2 * SCREEN_INTERVAL_MS);

    expect(sessionOf()?.state).toBe('idle');
  });

  it('ends one starting that never reports by the start deadline, as a launch', async () => {
    await leftLive();
    host.show(KEY, 'the agent loading');
    await adopted();
    expect(sessionOf()?.state).toBe('starting');

    await vi.advanceTimersByTimeAsync(START_DEADLINE_MS + LIVENESS_INTERVAL_MS);

    expect(sessionOf()).toMatchObject({ state: 'ended', reason: 'unobservable' });
  });

  it('makes one launched with no prompt idle once its free box shows with no hook', async () => {
    await leftLive(KEY, { prompt: 'none' });
    host.show(KEY, 'the agent loading');
    await adopted();
    expect(sessionOf()?.state).toBe('starting');

    host.show(KEY, stubScreen('input-box'));
    await vi.advanceTimersByTimeAsync(3 * SCREEN_INTERVAL_MS);

    expect(sessionOf()).toEqual({ key: KEY, state: 'idle', since: expect.any(String) });
  });

  it('reads a prompt withdrawn by an early Esc once the session is live, not before', async () => {
    await leftLive();
    driver.standings.set(
      conversationOf(KEY),
      standing({ kind: 'in-turn', at: ENTRY_AT, withdrawable: 'Explain a.', calls: [] }),
    );
    const reading = driver.holdStanding();
    await adopting();
    host.show(KEY, withdrawnScreen('Explain a.'));
    await vi.advanceTimersByTimeAsync(4 * SCREEN_INTERVAL_MS);
    expect(told).toEqual([]);

    reading.open();
    await settle();
    expect(sessionOf()?.state).toBe('busy');
    await vi.advanceTimersByTimeAsync(2 * SCREEN_INTERVAL_MS);

    expect(sessionOf()?.state).toBe('idle');
    expect(activityCalls.filter(([name]) => name === 'withdrawn')).toEqual([['withdrawn', KEY]]);
  });
});

describe('the screen a rebuild reads', () => {
  it.each([
    ['once for a record at rest', resting, 'command-line', 1],
    ['once for a call open', callOpen, 'command-line', 1],
    ['twice for nothing recorded after a launch with no prompt', { kind: 'nothing' }, 'none', 2],
  ] as const)('is read %s', async (_, given, prompt, reads) => {
    await leftLive(KEY, { prompt });
    driver.standings.set(conversationOf(KEY), standing(given));

    await adopted();

    expect(host.screenReads).toBe(reads);
  });

  it('makes the session idle only when its free box is read twice alike', async () => {
    await leftLive(KEY, { prompt: 'none' });
    await leftLive(OTHER_KEY, { prompt: 'none' });
    host.showInTurn(KEY, [stubScreen('input-box'), stubScreen('input-box')]);
    host.showInTurn(OTHER_KEY, [stubScreen('input-box'), 'the agent drawing']);

    await adopted();

    expect(sessionOf(KEY)?.state).toBe('idle');
    expect(sessionOf(OTHER_KEY)?.state).toBe('starting');
  });

  it('takes a screen scrolled back by a person for no reading: a call open is busy', async () => {
    await leftLive();
    driver.standings.set(conversationOf(KEY), standing(callOpen));
    host.show(KEY, stubScreen('dialog'));
    host.scrollBack(KEY, true);

    await adopted();

    expect(sessionOf()).toEqual({ key: KEY, state: 'busy', since: ENTRY_AT });
  });
});

describe('a found session whose record cannot be read', () => {
  it('is rebuilt by its screen alone, then ended at the deadline when it never reports', async () => {
    await leftLive();
    driver.standings.set(
      conversationOf(KEY),
      Object.assign(new Error('EACCES'), { code: 'EACCES' }),
    );
    host.show(KEY, 'the agent at work');

    await adopted();
    expect(sessionOf()?.state).toBe('starting');

    await vi.advanceTimersByTimeAsync(START_DEADLINE_MS + LIVENESS_INTERVAL_MS);
    expect(sessionOf()).toMatchObject({ state: 'ended', reason: 'unobservable' });
  });
});

describe('a rebuilt session', () => {
  it("lists the channel's denials its launch found", async () => {
    const denial = {
      source: 'user',
      rule: 'permissions.deny "mcp__demo"',
      messages: 'all',
    } as const;
    await leftLive(KEY, { channelDenied: [denial] });
    await leftLive(OTHER_KEY, { channelDenied: [denial] });
    driver.standings.set(conversationOf(KEY), standing(resting));
    driver.standings.set(conversationOf(OTHER_KEY), standing(inTurn));

    await adopted();

    expect(sessionOf(KEY)).toMatchObject({ state: 'idle', channelDenied: [denial] });
    expect(sessionOf(OTHER_KEY)).toMatchObject({ state: 'busy', channelDenied: [denial] });
  });

  it('has nothing typed into it: a first prompt the stopped server was to type is not typed again', async () => {
    await leftLive(KEY, { prompt: 'typed' });
    host.show(KEY, stubScreen('input-box'));

    await adopted();
    await vi.advanceTimersByTimeAsync(READY_BOUND_MS);

    expect(sessionOf()?.state).toBe('idle');
    expect(host.writes).toEqual([]);
  });
});

describe('a found session whose agent reports to another address', () => {
  it('is interrupted where a turn runs, then ended unobservable', async () => {
    await leftLive(KEY, { address: { url: 'http://127.0.0.1:9999', token: 'elsewhere' } });
    driver.standings.set(conversationOf(KEY), standing(inTurn));
    await adopted();

    await settle();
    expect(host.writes).toEqual([`${KEY} Escape`]);
    driver.follows[0]?.report([{ type: 'interrupted' }]);
    await vi.advanceTimersByTimeAsync(2_000);

    expect(host.kills).toEqual([KEY]);
    expect(sessionOf()).toMatchObject({ state: 'ended', reason: 'unobservable' });
  });

  it('is ended unobservable though its record tells a turn while it is being ended', async () => {
    await leftLive(KEY, { address: { url: 'http://127.0.0.1:9999', token: 'elsewhere' } });
    host.show(KEY, 'the agent loading');
    await adopted();
    await settle();

    driver.follows[0]?.report([{ type: 'prompt-taken' }]);
    await vi.advanceTimersByTimeAsync(2_000);

    expect(host.kills).toEqual([KEY]);
    expect(sessionOf()).toMatchObject({ state: 'ended', reason: 'unobservable' });
  });

  it("is interrupted once though an app's end comes while its interrupt runs: the app's joins it", async () => {
    await leftLive(KEY, { address: { url: 'http://127.0.0.1:9999', token: 'elsewhere' } });
    driver.standings.set(conversationOf(KEY), standing(inTurn));
    await adopted();
    await settle();

    const appsEnd = sessions.interruptAndEnd(KEY, 'app');
    await settle();
    driver.follows[0]?.report([{ type: 'interrupted' }]);
    await vi.advanceTimersByTimeAsync(2_000);

    await expect(appsEnd).resolves.toMatchObject({ action: 'nothing-to-end' });
    expect(host.writes).toEqual([`${KEY} Escape`]);
    expect(sessionOf()).toMatchObject({ state: 'ended', reason: 'unobservable' });
  });

  it('is interrupted at the ask it had pending, taken back, by its keys, then ended unobservable', async () => {
    await leftLive(KEY, { address: { url: 'http://127.0.0.1:9999', token: 'elsewhere' } });
    driver.standings.set(conversationOf(KEY), standing(callOpen));
    host.show(KEY, stubScreen('dialog'));
    await adopted();

    await settle();
    expect(host.writes).toEqual([`${KEY} Escape`]);
    driver.follows[0]?.report([{ type: 'interrupted' }]);
    await vi.advanceTimersByTimeAsync(2_000);

    expect(host.kills).toEqual([KEY]);
    expect(asks.pending(KEY)).toEqual([]);
    expect(sessionOf()).toMatchObject({ state: 'ended', reason: 'unobservable' });
  });

  it('is ended unobservable when its agent goes during the interrupt and the core closes before its end is told', async () => {
    await leftLive(KEY, { address: { url: 'http://127.0.0.1:9999', token: 'elsewhere' } });
    driver.standings.set(conversationOf(KEY), standing(callOpen));
    host.show(KEY, stubScreen('dialog'));
    await adopted();
    await settle();
    expect(host.writes).toEqual([`${KEY} Escape`]);
    const resume = driver.holdNextResume();

    host.exit(KEY);
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS);
    sessions.close();
    await settle();
    resume.open();
    await settle();

    expect(told.at(-1)).toMatchObject({ state: 'ended', reason: 'unobservable' });
  });

  it.each([
    [
      'waiting in the terminal on a dialog no ask is taken back for',
      {
        kind: 'in-turn',
        at: ENTRY_AT,
        calls: [{ ref: 'toolu_1', tool: 'mcp__elicit__choose_roof', input: {}, at: ENTRY_AT }],
      } as AgentStanding,
      stubScreen('dialog'),
    ],
    [
      'starting, its prompt not taken yet',
      { kind: 'nothing' } as AgentStanding,
      'the agent loading',
    ],
  ])('is ended unobservable with no key pressed when %s', async (_, given, screen) => {
    await leftLive(KEY, { address: { url: 'http://127.0.0.1:9999', token: 'elsewhere' } });
    driver.standings.set(conversationOf(KEY), standing(given));
    host.show(KEY, screen);
    await adopted();

    await vi.advanceTimersByTimeAsync(2_000);

    expect(host.writes).toEqual([]);
    expect(host.kills).toEqual([KEY]);
    expect(sessionOf()).toMatchObject({ state: 'ended', reason: 'unobservable' });
  });
});

describe('a found session with no launch file and a record', () => {
  it("is rebuilt from its record's whole conversation in its recorded folder, its token unknown, then ended unobservable", async () => {
    host.leave(KEY);
    records = createMemoryRecords([recordOf(KEY)]);
    driver.standings.set(conversationOf(KEY), standing(resting));

    await adopted();

    expect(driver.standingCalls[0]?.conversation.directory).toBe(`${APP}/a/b`);
    expect(driver.standingCalls[0]?.options).not.toHaveProperty('since');
    expect(access.accepted).toEqual([]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(host.kills).toEqual([KEY]);
    expect(sessionOf()).toMatchObject({ state: 'ended', reason: 'unobservable' });
  });
});

describe('a found session with neither a launch file nor a record', () => {
  it('is killed before the adoption settles, and never listed', async () => {
    host.leave(KEY);

    await adopted();

    expect(host.kills).toEqual([KEY]);
    expect(sessions.list()).toEqual([]);
    expect(sessions.liveKeys()).toEqual([]);
  });

  it("fails the adoption when it cannot be killed, with the host's error", async () => {
    host.leave(KEY);
    const failure = new Error('tmux failed');
    host.failNextKill(failure);

    const { adopted: done } = await adopting();

    await expect(done).rejects.toBe(failure);
  });
});

describe('the adoption', () => {
  it('settles only once every found session is live or gone', async () => {
    await leftLive(KEY);
    await leftLive(OTHER_KEY);
    driver.standings.set(conversationOf(KEY), standing(resting));
    const reading = driver.holdStanding(conversationOf(OTHER_KEY));
    let settled = false;
    const { adopted: done } = await adopting();
    void done.then(() => {
      settled = true;
    });

    await settle();
    expect(settled).toBe(false);

    reading.open();
    await settle();
    expect(settled).toBe(true);
  });

  it('lets a prompt be taken by a session found idle, as by any', async () => {
    await leftLive();
    driver.standings.set(conversationOf(KEY), standing(resting));
    await adopted();

    hook(`${PROMPT_PATH}Go on.`);

    expect(sessionOf()?.state).toBe('busy');
  });
});

/** When the agent recorded the calls open. */
const CALL_AT = '2026-12-07T09:59:10.000Z';
const LATER_CALL_AT = '2026-12-07T09:59:20.000Z';

function openCall(ref: string, at = CALL_AT, tool = 'Bash', channel?: string): OpenCall {
  return {
    ref,
    tool,
    input: tool === 'Bash' ? { command: `touch ${ref}` } : {},
    at,
    ...(channel === undefined ? {} : { channel }),
  };
}

const turnWith = (...calls: OpenCall[]): AgentStanding => ({
  kind: 'in-turn',
  at: ENTRY_AT,
  calls,
});

/** The channel's call the agent recorded open. */
const channelCall = openCall('toolu_c', CALL_AT, 'mcp__demo__awaitReview', 'awaitReview');
/** The id the app was given for the request of that call. */
const REQUEST_ID = requestIdOf(KEY, conversationOf(KEY), 'toolu_c');

/** Every ask opened and every settlement told by the asks, in order. */
function asksTold(): (['opened', Ask] | ['settled', AskSettled])[] {
  const seen: (['opened', Ask] | ['settled', AskSettled])[] = [];
  asks.follow('*', (ask) => void seen.push(['opened', ask]));
  asks.on('settled', (settled) => void seen.push(['settled', settled]));
  return seen;
}

/** Every settlement told by the asks from now on, in order. */
function settlementsTold(): AskSettled[] {
  const seen: AskSettled[] = [];
  asks.on('settled', (settled) => void seen.push(settled));
  return seen;
}

/** Leaves a live session in a turn with the calls open, its screen as given. */
async function leftAt(screen: string, ...calls: OpenCall[]): Promise<void> {
  await leftLive();
  driver.standings.set(conversationOf(KEY), standing(turnWith(...calls)));
  host.show(KEY, screen);
}

describe('an ask pending when the earlier process stopped: one call of its own open behind a dialog', () => {
  it('is taken back as the session goes live, in the same step: an ask of the call answerable in the terminal only, since the call', async () => {
    await leftAt(stubScreen('dialog'), openCall('toolu_stub'));
    const seen = asksTold();

    await adopted();

    const [ask] = asks.pending(KEY);
    expect(asks.pending(KEY)).toEqual([
      {
        id: expect.any(String),
        key: KEY,
        kind: 'permission',
        tool: 'Bash',
        input: { command: 'touch toolu_stub' },
        answerable: 'terminal',
        since: CALL_AT,
      },
    ]);
    expect(told).toEqual([
      { key: KEY, state: 'waiting', since: CALL_AT, pending: [{ kind: 'terminal', id: ask?.id }] },
    ]);
    expect(seen).toEqual([['opened', ask]]);
  });

  it("refuses the app's answer terminal-only, and presses no key", async () => {
    await leftAt(stubScreen('dialog'), openCall('toolu_stub'));
    await adopted();
    const [ask] = asks.pending(KEY);

    await expect(asks.answer(ask?.id ?? '', { allow: true })).rejects.toMatchObject({
      code: 'terminal-only',
    });
    expect(host.writes).toEqual([]);
    expect(sessionOf()?.state).toBe('waiting');
  });

  it("is settled terminal by its call's end, heard once the session is live; no other call's end settles it", async () => {
    await leftAt(stubScreen('dialog'), openCall('toolu_stub'));
    await adopted();
    const [ask] = asks.pending(KEY);
    const seen = settlementsTold();

    hook(`${CALL_ENDED_PATH}toolu_other`);
    expect(seen).toEqual([]);
    expect(sessionOf()?.state).toBe('waiting');

    hook(`${CALL_ENDED_PATH}toolu_stub`);
    expect(seen).toEqual([{ id: ask?.id, key: KEY, by: 'terminal' }]);
    expect(sessionOf()).toEqual({ key: KEY, state: 'busy', since: expect.any(String) });

    hook('/turn-ended');
    expect(sessionOf()?.state).toBe('idle');
  });

  it("is settled at once when its call's end was heard while the session was rebuilt: never left open on a call over", async () => {
    await leftAt(stubScreen('dialog'), openCall('toolu_stub'));
    const reading = driver.holdStanding();
    const seen = asksTold();
    await adopting();
    await settle();

    hook(`${CALL_ENDED_PATH}toolu_stub`);
    reading.open();
    await settle();

    expect(asks.pending(KEY)).toEqual([]);
    const openedAsk = seen[0]?.[1] as Ask | undefined;
    expect(seen).toEqual([
      ['opened', openedAsk],
      ['settled', { id: openedAsk?.id, key: KEY, by: 'terminal' }],
    ]);
    expect(told.map(({ state }) => state)).toEqual(['busy']);
  });

  it.each([
    ['shown in the terminal', ASKED_IN_TERMINAL_PATH, 'terminal'],
    ['held for the app', ASK_PATH, 'app'],
  ] as const)(
    'is the ask its hook heard while the session was rebuilt opens, %s: one ask of the call, listed once',
    async (_, path, answerable) => {
      await leftAt(stubScreen('dialog'), openCall('toolu_stub'));
      const reading = driver.holdStanding();
      await adopting();
      await settle();

      hook(`${path}toolu_stub`);
      reading.open();
      await settle();

      const [ask, ...others] = asks.pending(KEY);
      expect(others).toEqual([]);
      expect(ask).toMatchObject({ input: { command: 'touch toolu_stub' }, answerable });
      expect(sessionOf()).toMatchObject({
        state: 'waiting',
        since: CALL_AT,
        pending: [{ kind: answerable === 'app' ? 'ask' : 'terminal', id: ask?.id }],
      });
      expect(told.map((each) => each.state)).toEqual(['waiting']);
      expect(driver.askOfCalls).toEqual([]);
    },
  );

  it("is settled once though its call's end is heard twice, by the hook and by the record", async () => {
    await leftAt(stubScreen('dialog'), openCall('toolu_stub'));
    await adopted();
    const seen = settlementsTold();

    hook(`${CALL_ENDED_PATH}toolu_stub`);
    driver.follows[0]?.report([{ type: 'call-ended', ref: 'toolu_stub', outcome: 'done' }]);

    expect(seen).toHaveLength(1);
  });

  it.each([
    ['the batch’s end', (_: string) => hook('/batch-ended'), 'terminal', 'busy'],
    [
      'an interruption the record tells',
      (_: string) => driver.follows[0]?.report([{ type: 'interrupted' }]),
      'cancelled',
      'idle',
    ],
    ['the turn’s end', (_: string) => hook('/turn-ended'), 'terminal', 'idle'],
  ] as const)('is settled by %s as a terminal ask is: %s, then %s', async (_, end, by, state) => {
    await leftAt(stubScreen('dialog'), openCall('toolu_stub'));
    await adopted();
    const [ask] = asks.pending(KEY);
    const seen = settlementsTold();

    end(KEY);

    expect(seen).toEqual([{ id: ask?.id, key: KEY, by }]);
    expect(sessionOf()?.state).toBe(state);
  });

  it("is settled cancelled by the app's end of the session, which ends app", async () => {
    await leftAt(stubScreen('dialog'), openCall('toolu_stub'));
    await adopted();
    const [ask] = asks.pending(KEY);
    const seen = settlementsTold();

    const ending = sessions.end(KEY, 'app');
    await settle();
    host.exit(KEY);
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS);
    await ending;

    expect(seen).toEqual([{ id: ask?.id, key: KEY, by: 'cancelled' }]);
    expect(sessionOf()).toMatchObject({ state: 'ended', reason: 'app' });
  });

  it('is no ask when the driver cannot describe the call (an MCP tool’s): a wait in the terminal, moved by the next hook', async () => {
    await leftAt(stubScreen('dialog'), openCall('toolu_m', CALL_AT, 'mcp__elicit__choose_roof'));

    await adopted();

    expect(asks.pending(KEY)).toEqual([]);
    expect(sessionOf()).toMatchObject({ state: 'waiting', pending: [{ kind: 'terminal' }] });
    expect(sessionOf()?.state === 'waiting' && sessionOf()).toMatchObject({
      pending: [{ kind: 'terminal' }],
    });
    hook('/working');
    expect(sessionOf()?.state).toBe('busy');
  });

  it('is no ask when several calls of its own are open: the driver is asked to describe none', async () => {
    await leftAt(stubScreen('dialog'), openCall('toolu_1'), openCall('toolu_2', LATER_CALL_AT));

    await adopted();

    expect(driver.askOfCalls).toEqual([]);
    expect(sessionOf()).toEqual({
      key: KEY,
      state: 'waiting',
      since: CALL_AT,
      pending: [{ kind: 'terminal' }],
    });
  });
});

describe('a channel request pending when the earlier process stopped: the channel’s call open', () => {
  it('lists the session waiting on it, by the id made from the call, settled lost at once, told once', async () => {
    await leftAt('the tool at work', channelCall);

    await adopted();

    expect(told).toEqual([
      {
        key: KEY,
        state: 'waiting',
        since: CALL_AT,
        pending: [{ kind: 'request', id: REQUEST_ID }],
      },
    ]);
    expect(lost).toEqual([[KEY, REQUEST_ID, 'awaitReview', expect.any(String)]]);
  });

  it.each([
    ["its call's end", () => hook(`${CALL_ENDED_PATH}toolu_c`), { state: 'busy' }],
    [
      'an interruption',
      () => driver.follows[0]?.report([{ type: 'interrupted' }]),
      { state: 'idle' },
    ],
    ['the turn’s end', () => hook('/turn-ended'), { state: 'idle' }],
  ] as const)('stops waiting on it at %s, settling it no more', async (_, end, expected) => {
    await leftAt('the tool at work', channelCall);
    await adopted();

    end();

    expect(sessionOf()).toMatchObject(expected);
    expect(sessionOf()).not.toHaveProperty('pending');
    expect(lost).toHaveLength(1);
  });

  it('settles every channel call open lost, each by the id made from its call, and waits on each until its call ends', async () => {
    const later = openCall('toolu_d', LATER_CALL_AT, 'mcp__demo__awaitAnswer', 'awaitAnswer');
    const laterId = requestIdOf(KEY, conversationOf(KEY), 'toolu_d');
    await leftAt('the tool at work', later, channelCall);

    await adopted();

    expect(sessionOf()).toMatchObject({
      state: 'waiting',
      since: CALL_AT,
      pending: [
        { kind: 'request', id: REQUEST_ID },
        { kind: 'request', id: laterId },
      ],
    });
    expect(lost).toEqual([
      [KEY, REQUEST_ID, 'awaitReview', expect.any(String)],
      [KEY, laterId, 'awaitAnswer', expect.any(String)],
    ]);

    hook(`${CALL_ENDED_PATH}toolu_c`);

    expect(sessionOf()).toMatchObject({
      state: 'waiting',
      pending: [{ kind: 'request', id: laterId }],
    });
  });

  it("ends with the session's end, settled no more", async () => {
    await leftAt('the tool at work', channelCall);
    await adopted();

    const ending = sessions.end(KEY, 'app');
    await settle();
    host.exit(KEY);
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS);
    await ending;

    expect(sessionOf()).toMatchObject({ state: 'ended', reason: 'app' });
    expect(lost).toHaveLength(1);
  });
});

describe('a channel request the new cockpit opened while the session was rebuilt, its call open in the record read', () => {
  it('is the live request it opened: listed once, never settled lost', async () => {
    await leftAt('the tool at work', channelCall);
    const reading = driver.holdStanding();
    await adopting();
    await settle();
    const connection = sessions.connectionOf(launchFile().address.token) ?? '';

    sessions.requestOpened(connection, REQUEST_ID, 'toolu_c');
    reading.open();
    await settle();

    expect(sessionOf()).toEqual({
      key: KEY,
      state: 'waiting',
      since: CALL_AT,
      pending: [{ kind: 'request', id: REQUEST_ID }],
    });
    expect(lost).toEqual([]);
  });

  it('is not listed again once settled meanwhile: the channel holds its id, not lost', async () => {
    await leftAt('the tool at work', channelCall);
    const reading = driver.holdStanding();
    await adopting();
    await settle();
    const connection = sessions.connectionOf(launchFile().address.token) ?? '';
    sessions.requestOpened(connection, REQUEST_ID, 'toolu_c');
    sessions.requestSettled(connection, REQUEST_ID);
    // The channel holds the settled request of that id: it settles it lost no more.
    channelLostAtStart = () => false;

    reading.open();
    await settle();

    expect(sessionOf()).toEqual({ key: KEY, state: 'busy', since: ENTRY_AT });
  });
});

describe('a channel call the agent recorded once the new cockpit began, on its way to it', () => {
  it('is not settled lost: the session is busy until it arrives, then waits on it', async () => {
    const at = new Date(Date.now() + 1).toISOString();
    await leftAt(
      'the tool at work',
      openCall('toolu_c', at, 'mcp__demo__awaitReview', 'awaitReview'),
    );

    await adopted();

    expect(lost).toEqual([]);
    expect(sessionOf()).toEqual({ key: KEY, state: 'busy', since: ENTRY_AT });

    const connection = sessions.connectionOf(launchFile().address.token) ?? '';
    sessions.requestOpened(connection, REQUEST_ID, 'toolu_c');

    expect(sessionOf()).toMatchObject({
      state: 'waiting',
      pending: [{ kind: 'request', id: REQUEST_ID }],
    });
  });
});

describe('a found session whose record holds the call that waits for work open', () => {
  const waitingCall = openCall(
    'toolu_w',
    CALL_AT,
    'mcp__house__next_assignment',
    'next_assignment',
  );

  it('is busy, with no request lost; a waiting call that then reaches the new core puts it back in the loop', async () => {
    const channels = coreWithAssignments();
    const settled: ChannelSettled[] = [];
    channels.follow(
      'ask',
      () => {},
      (settlement) => void settled.push(settlement),
    );
    await leftAt('the tool at work', waitingCall);

    await adopted();

    expect(told).toEqual([{ key: KEY, state: 'busy', since: ENTRY_AT }]);
    expect(settled).toEqual([]);
    expect(channels.snapshot().settled).toEqual([]);

    callInMemory(channels.handle, {
      token: launchFile().address.token,
      message: 'next_assignment',
    });
    await settle();

    expect(sessionOf()).toEqual({
      key: KEY,
      state: 'waiting',
      since: T0.toISOString(),
      pending: [{ kind: 'next-assignment' }],
    });
    await expect(channels.assign({ key: KEY }, 'check', { code: 'x' })).resolves.toMatchObject({
      state: 'taken',
      message: 'check',
      session: { key: KEY },
    });
  });
});

describe('a found session whose record ends at the turn before the one its agent was handed an assignment in', () => {
  /** An assignment the earlier process handed: the new one knows nothing of it. */
  const EARLIER = '0b0e6f0c-5a50-4c63-9d3b-3d3f0a4f7c11';

  // The agent writes its record a moment behind its hooks: a process started in that moment reads
  // the turn before, over, while the agent works in a turn on an assignment nobody holds any more.
  it('is idle and its agent absent, an assign refused; the result it then returns is refused as no longer its own, nobody told; its next waiting call lists it waiting for work, and what is handed then is taken', async () => {
    const channels = coreWithAssignments();
    const followed: unknown[] = [];
    channels.followAssignments('check', (each) => void followed.push(each.state));
    channels.followPresence((each) => void followed.push(each.state));
    const { token } = launchFile().address;
    await leftLive();
    driver.standings.set(conversationOf(KEY), standing(resting));

    await adopted();

    const idle = { key: KEY, state: 'idle', since: ENTRY_AT, lastMessage: 'Earlier.' };
    expect(told).toEqual([idle]);
    expect(channels.presence({ key: KEY })).toMatchObject({ state: 'absent' });
    await expect(channels.assign({ key: KEY }, 'check', { code: 'x' })).rejects.toMatchObject({
      code: 'agent-absent',
    });

    const returned = callInMemory(channels.handle, {
      token,
      message: 'return_check',
      arguments: checkResult(EARLIER),
    });
    await settle();

    expect(resultFrameOf(returned)).toMatchObject({
      result: toolError(LOOP_TEXT.notYoursHoldingNone(EARLIER)),
    });
    expect(returned.ended).toBe(true);
    expect(followed).toEqual([]);
    expect(sessionOf()).toEqual(idle);
    await expect(channels.cancel(EARLIER)).rejects.toMatchObject({ code: 'unknown-id' });

    const waiting = callInMemory(channels.handle, { token, message: 'next_assignment', rpcId: 2 });
    await settle();

    expect(sessionOf()).toEqual({
      key: KEY,
      state: 'waiting',
      since: T0.toISOString(),
      pending: [{ kind: 'next-assignment' }],
    });
    await expect(channels.assign({ key: KEY }, 'check', { code: 'x' })).resolves.toMatchObject({
      state: 'taken',
      session: { key: KEY },
    });
    expect(waiting.ended).toBe(true);
    expect(sessionOf()).toEqual({ key: KEY, state: 'busy', since: T0.toISOString() });
    expect(followed).toEqual(['waiting', 'taken', 'working']);
  });
});

describe('an ask and a channel request both pending when the earlier process stopped', () => {
  it('lists both, waiting since the older call, each settled by its own call’s end', async () => {
    await leftAt(stubScreen('unknown'), openCall('toolu_stub', LATER_CALL_AT), channelCall);
    await adopted();
    const [ask] = asks.pending(KEY);
    const listed = sessionOf();
    expect(listed).toMatchObject({ state: 'waiting', since: CALL_AT });
    expect(listed?.state === 'waiting' ? listed.pending : []).toHaveLength(2);
    expect(listed).toMatchObject({
      pending: expect.arrayContaining([
        { kind: 'terminal', id: ask?.id },
        { kind: 'request', id: REQUEST_ID },
      ]),
    });

    hook(`${CALL_ENDED_PATH}toolu_stub`);
    expect(asks.settled(KEY)).toEqual([{ id: ask?.id, key: KEY, by: 'terminal' }]);
    expect(sessionOf()).toMatchObject({
      state: 'waiting',
      pending: [{ kind: 'request', id: REQUEST_ID }],
    });

    driver.follows[0]?.report([{ type: 'interrupted' }]);
    expect(sessionOf()?.state).toBe('idle');
  });

  it('waits on the ask still once the channel’s call ended first', async () => {
    await leftAt(stubScreen('unknown'), openCall('toolu_stub', LATER_CALL_AT), channelCall);
    await adopted();
    const [ask] = asks.pending(KEY);

    hook(`${CALL_ENDED_PATH}toolu_c`);

    expect(sessionOf()).toMatchObject({
      state: 'waiting',
      pending: [{ kind: 'terminal', id: ask?.id }],
    });
  });

  it('lists the request alone when the screen shows the input box: the call of its own runs', async () => {
    await leftAt(stubScreen('input-box'), openCall('toolu_stub', LATER_CALL_AT), channelCall);

    await adopted();

    expect(sessionOf()).toMatchObject({
      state: 'waiting',
      pending: [{ kind: 'request', id: REQUEST_ID }],
    });
    expect(driver.askOfCalls).toEqual([]);
  });
});

describe('a record that lags what the screen shows', () => {
  it('is read again each interval until it holds the call, the ask then taken back; nothing told before', async () => {
    await leftLive();
    const noCall = standing(turnWith());
    const withCall = standing(turnWith(openCall('toolu_stub')));
    driver.standings.set(conversationOf(KEY), [noCall, noCall, withCall]);
    host.show(KEY, stubScreen('dialog'));
    const { adopted: done } = await adopting();

    await settle();
    expect(told).toEqual([]);
    await vi.advanceTimersByTimeAsync(RECORD_LAG_INTERVAL_MS);
    expect(told).toEqual([]);
    await vi.advanceTimersByTimeAsync(RECORD_LAG_INTERVAL_MS);
    await done;

    const [ask] = asks.pending(KEY);
    expect(ask).toMatchObject({ answerable: 'terminal', since: CALL_AT });
    expect(told).toEqual([
      { key: KEY, state: 'waiting', since: CALL_AT, pending: [{ kind: 'terminal', id: ask?.id }] },
    ]);
    expect(driver.standingCalls).toHaveLength(3);
    expect(new Set(driver.standingCalls.map(({ options }) => options.since))).toEqual(
      new Set([LAUNCHED_AT]),
    );
    await vi.advanceTimersByTimeAsync(2 * RECORD_LAG_INTERVAL_MS);
    expect(driver.standingCalls).toHaveLength(3);
  });

  it('stops being read once the screen shows the input box', async () => {
    await leftLive();
    driver.standings.set(conversationOf(KEY), standing(resting));
    host.showInTurn(KEY, [stubScreen('dialog'), stubScreen('dialog'), stubScreen('input-box')]);
    const { adopted: done } = await adopting();

    await vi.advanceTimersByTimeAsync(2 * RECORD_LAG_INTERVAL_MS);
    await done;

    expect(sessionOf()).toEqual({
      key: KEY,
      state: 'idle',
      since: ENTRY_AT,
      lastMessage: 'Earlier.',
    });
    const readings = driver.standingCalls.length;
    await vi.advanceTimersByTimeAsync(2 * RECORD_LAG_INTERVAL_MS);
    expect(driver.standingCalls).toHaveLength(readings);
  });

  it('waits in the terminal once its bound passed with the record still unexplaining, read no more, moved by the next hook', async () => {
    await leftLive();
    driver.standings.set(conversationOf(KEY), standing(inTurn));
    host.show(KEY, stubScreen('dialog'));
    let settled = false;
    const { adopted: done } = await adopting();
    void done.then(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(RECORD_LAG_BOUND_MS - RECORD_LAG_INTERVAL_MS);
    expect(settled).toBe(false);
    expect(told).toEqual([]);
    await vi.advanceTimersByTimeAsync(RECORD_LAG_INTERVAL_MS);
    await done;

    expect(told).toEqual([
      { key: KEY, state: 'waiting', since: ENTRY_AT, pending: [{ kind: 'terminal' }] },
    ]);
    const readings = driver.standingCalls.length;
    await vi.advanceTimersByTimeAsync(RECORD_LAG_INTERVAL_MS);
    expect(driver.standingCalls).toHaveLength(readings);
    hook('/working');
    expect(sessionOf()?.state).toBe('busy');
  });

  it('waits in the terminal from the launch, never starting, when nothing is recorded by its bound', async () => {
    await leftLive();
    host.show(KEY, stubScreen('unknown'));

    await adoptedPastTheRecordLag();

    expect(sessionOf()).toEqual({
      key: KEY,
      state: 'waiting',
      since: LAUNCHED_AT,
      pending: [{ kind: 'terminal' }],
    });
    hook('/working');
    expect(sessionOf()?.state).toBe('busy');
  });

  it('is read no more once the session is gone meanwhile: ended lost, nothing told after', async () => {
    await leftLive();
    driver.standings.set(conversationOf(KEY), standing(inTurn));
    host.show(KEY, stubScreen('dialog'));
    const { adopted: done } = await adopting();
    await settle();

    host.exit(KEY);
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS);
    expect(sessionOf()).toMatchObject({ state: 'ended', reason: 'lost' });
    const readings = driver.standingCalls.length;
    await vi.advanceTimersByTimeAsync(RECORD_LAG_BOUND_MS);
    await done;

    expect(driver.standingCalls).toHaveLength(readings);
    expect(told.map(({ state }) => state)).toEqual(['ended']);
  });

  it('is read no more once the core closes: the adoption rejects', async () => {
    await leftLive();
    driver.standings.set(conversationOf(KEY), standing(inTurn));
    host.show(KEY, stubScreen('dialog'));
    const { adopted: done } = await adopting();
    await settle();

    sessions.close();
    const readings = driver.standingCalls.length;
    await vi.advanceTimersByTimeAsync(RECORD_LAG_BOUND_MS);

    await expect(done).rejects.toBeInstanceOf(SessionsClosedError);
    expect(driver.standingCalls).toHaveLength(readings);
  });

  it('is rebuilt from the last reading that succeeded when a reading again fails', async () => {
    await leftLive();
    driver.standings.set(conversationOf(KEY), [
      standing(inTurn),
      Object.assign(new Error('EACCES'), { code: 'EACCES' }),
    ]);
    host.show(KEY, stubScreen('dialog'));
    const { adopted: done } = await adopting();

    await vi.advanceTimersByTimeAsync(RECORD_LAG_INTERVAL_MS);
    await done;

    expect(sessionOf()).toEqual({
      key: KEY,
      state: 'waiting',
      since: ENTRY_AT,
      pending: [{ kind: 'terminal' }],
    });
    expect(driver.standingCalls).toHaveLength(2);
  });

  it('delays no other session adopted beside it', async () => {
    await leftLive(KEY);
    await leftLive(OTHER_KEY);
    driver.standings.set(conversationOf(KEY), standing(inTurn));
    driver.standings.set(conversationOf(OTHER_KEY), standing(resting));
    host.show(KEY, stubScreen('dialog'));
    host.show(OTHER_KEY, stubScreen('input-box'));
    const order: string[] = [];
    sessions.follow((listed) => {
      for (const session of listed) {
        if (!order.includes(session.key)) order.push(session.key);
      }
    });
    const { adopted: done } = await adopting();

    await settle();
    expect(order).toEqual([OTHER_KEY]);
    await vi.advanceTimersByTimeAsync(RECORD_LAG_BOUND_MS);
    await done;
    expect(order).toEqual([OTHER_KEY, KEY]);
  });
});

describe('a second restart, the agent on the same calls still', () => {
  it('takes the ask back by a new id, and settles the request lost again by the same id, once', async () => {
    await leftAt(stubScreen('unknown'), openCall('toolu_stub', LATER_CALL_AT), channelCall);
    await adopted();
    const [first] = asks.pending(KEY);
    sessions.close();
    lost = [];

    asks = createTestAsks();
    sessions = createCore();
    await adopted();

    const [again] = asks.pending(KEY);
    expect(again?.id).toEqual(expect.any(String));
    expect(again?.id).not.toBe(first?.id);
    expect(lost).toEqual([[KEY, REQUEST_ID, 'awaitReview', expect.any(String)]]);
    expect(sessionOf()).toMatchObject({
      pending: expect.arrayContaining([
        { kind: 'terminal', id: again?.id },
        { kind: 'request', id: REQUEST_ID },
      ]),
    });
  });
});
