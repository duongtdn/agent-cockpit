import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionsActivity } from '../../src/server/activity/activity.ts';
import type { Asks } from '../../src/server/asks/asks.ts';
import type { AgentStanding, Confinement, RecordStanding } from '../../src/server/driver.ts';
import { type FoundSession, findLiveSessions } from '../../src/server/sessions/live-sessions.ts';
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
import type { Session } from '../../src/shared/session.ts';
import {
  ASK_PATH,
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
    channel: {
      launch: { server: 'demo', url: `${URL}/channel`, messages: ['notice', 'awaitReview'] },
      closeConnection: () => {},
    },
    activity: spyActivity(),
  });
  sessions.follow((listed) => {
    for (const session of listed) if (session.key === KEY) told.push(session);
  });
});

afterEach(() => {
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
  it("reads the found conversation since its launch, with the app's channel", async () => {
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
          channel: { server: 'demo', messages: ['notice', 'awaitReview'] },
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
    ['none for a record at rest', resting, 'command-line', 0],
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

  it.each([
    ['waiting in the terminal on a dialog no hook holds', callOpen, stubScreen('dialog')],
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
