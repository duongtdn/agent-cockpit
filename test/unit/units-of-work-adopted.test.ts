import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentStanding } from '../../src/server/driver.ts';
import type { JobRun, JobRuns } from '../../src/server/sessions/job-runs.ts';
import {
  type FoundSession,
  findLiveSession,
  findLiveSessions,
} from '../../src/server/sessions/live-sessions.ts';
import {
  createSessions,
  LIVENESS_INTERVAL_MS,
  type Sessions,
} from '../../src/server/sessions/sessions.ts';
import { openUnitsOfWork, type UnitsOfWork } from '../../src/server/sessions/units-of-work.ts';
import type { LaunchFile } from '../../src/server/state/launch-files.ts';
import type { UnitRecord } from '../../src/server/state/records.ts';
import { createTerminalHolds } from '../../src/server/terminal-hold.ts';
import { CockpitError } from '../../src/shared/cockpit-error.ts';
import type { Session } from '../../src/shared/session.ts';
import { DRIVER_DEFAULTS } from '../support/driver-defaults.ts';
import {
  createFakeHost,
  createMemoryRecords,
  createRecordingHookAccess,
  createStubDriver,
  createTestAsks,
  type FakeHost,
  holdNoHook,
  type MemoryRecords,
  PROMPT_PATH,
  type StubDriver,
  type StubFolders,
  stubFolders,
  stubScreen,
} from '../support/sessions-doubles.ts';

/**
 * The units of work over sessions found live as the cockpit starts: a
 * launch that never settled recorded, the idle timeout counted from the
 * rebuilt state's time, and the app's operations on an adopted session.
 */

const T0 = new Date('2026-12-07T10:00:00.000Z');
const URL = 'http://127.0.0.1:4000';
const APP = '/apps/demo';
const KEY = 'explain-a';
const OTHER_KEY = 'explain-b';
const THIRD_KEY = 'explain-c';
const LAUNCHED_AT = '2026-12-07T09:58:00.000Z';
const ENTRY_AT = '2026-12-07T09:59:00.000Z';
const TIMEOUT_MS = 60_000;

type MadeRun = (file: string) => Omit<JobRun, 'jobId' | 'args'>;

const explain: MadeRun = (file) => ({
  key: `explain-${file}`,
  prompt: `Explain ${file}.`,
  ...at(APP, '.'),
});

const JOBS: Readonly<Record<string, MadeRun>> = {
  explain,
  review: (file) => ({
    key: `explain-${file}`,
    prompt: `Review ${file}.`,
    part: { permissionMode: 'plan' },
    ...at(APP, '.'),
  }),
};

function at(path: string, relative: string): Pick<JobRun, 'folder' | 'fresh'> {
  return { folder: { path, relative }, fresh: false };
}

const jobs: JobRuns = {
  read(jobId, args) {
    const { file } = args as { file: string };
    const made = JOBS[jobId] ?? explain;
    const run = { jobId, args, ...made(file) };
    return { key: run.key, prompt: run.prompt ?? '', checked: async () => run };
  },
  makeFolder: async (folder) => folder,
  recordedFolder: async (relative) => ({
    path: relative === '.' ? APP : `${APP}/${relative}`,
    relative,
  }),
};

let host: FakeHost;
let driver: StubDriver;
let folders: StubFolders;
let records: MemoryRecords;
let sessions: Sessions;
let units: UnitsOfWork | undefined;

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  host = createFakeHost();
  driver = createStubDriver();
  driver.launchSettings = (part) => ({ part: (part ?? null) as never });
  folders = stubFolders();
  records = createMemoryRecords();
  units = undefined;
  sessions = createSessions({
    host,
    driver,
    hooks: createRecordingHookAccess(URL),
    folders,
    environment: () => ({ PATH: '/usr/bin' }),
    admitAgent: async () => {},
    confinement: async () => ({
      stateRoots: ['/state'],
      appAddresses: [],
      listener: { host: '127.0.0.1', port: 4000 },
    }),
    holds: createTerminalHolds(),
    asks: createTestAsks(),
  });
});

afterEach(async () => {
  await units?.close();
  sessions.close();
  vi.useRealTimers();
});

const settle = () => vi.advanceTimersByTimeAsync(0);

const conversationOf = (key: string) => `c-${key}`;

function recordOf(key: string, given: Partial<UnitRecord> = {}): UnitRecord {
  return {
    key,
    conversationId: conversationOf(key),
    earlierConversations: [],
    history: [],
    directory: '.',
    launchSettings: { part: null },
    appTurns: [],
    ...given,
  };
}

/** Leaves a live session on the host, its launch file written, as an earlier process did. */
async function leftLive(key: string, given: Partial<LaunchFile> = {}, standing?: AgentStanding) {
  host.leave(key);
  await folders.writeLaunch(key, {
    address: { url: URL, token: `kept-${key}` },
    conversationId: conversationOf(key),
    directory: APP,
    prompt: 'command-line',
    launchedAt: LAUNCHED_AT,
    launchSettings: { part: null },
    ...given,
  });
  if (standing !== undefined) {
    driver.standings.set(conversationOf(key), { offset: 0, tasks: [], standing });
  }
}

const restingAt = (since: string): AgentStanding => ({
  kind: 'resting',
  at: since,
  lastMessage: 'Done.',
});
const resting = restingAt(ENTRY_AT);
const inTurn: AgentStanding = { kind: 'in-turn', at: ENTRY_AT, calls: [] };
/** A call open whose ask cannot be taken back from the record: an MCP tool's, its form unrecorded. */
const formCallOpen: AgentStanding = {
  kind: 'in-turn',
  at: ENTRY_AT,
  calls: [{ ref: 'toolu_1', tool: 'mcp__elicit__choose_roof', input: {}, at: ENTRY_AT }],
};

interface Start {
  readonly records?: readonly UnitRecord[];
  readonly maxSessions?: number;
  readonly idleTimeoutMs?: number;
}

/** Starts as `openCockpit` does: the live sessions found and adopted, then the units opened over them. */
async function start(options: Start = {}): Promise<UnitsOfWork> {
  const found = await find(options);
  const adopting = sessions.adopt(found, URL);
  await settle();
  await adopting;
  return openUnits(found, options);
}

async function find(options: Start): Promise<FoundSession[]> {
  records = createMemoryRecords(options.records);
  return findLiveSessions({ host, folders, records, appFolder: APP });
}

async function openUnits(found: readonly FoundSession[], options: Start): Promise<UnitsOfWork> {
  units = await openUnitsOfWork({
    sessions,
    records,
    jobs,
    driver,
    environment: () => ({ PATH: '/usr/bin' }),
    folders,
    found: {
      sessions: found,
      appFolder: APP,
      takeBack: async (key) => {
        const left = await findLiveSession(key, { host, folders, records, appFolder: APP });
        if (left !== undefined) await sessions.adopt([left], URL);
        return left;
      },
    },
    ...(options.maxSessions === undefined ? {} : { maxSessions: options.maxSessions }),
    ...(options.idleTimeoutMs === undefined ? {} : { idleTimeoutMs: options.idleTimeoutMs }),
  });
  return units;
}

function hook(path: string, key = KEY): void {
  sessions.receive({ key, path, body: {} }, holdNoHook);
}

const listed = (key = KEY): Session | undefined => units?.list().find((each) => each.key === key);

describe('a found session whose launch never settled', () => {
  it("is recorded as its launch was: the launch's conversation, the earlier one kept, its folder and settings; no history entry", async () => {
    const history = [
      {
        operation: 'run',
        jobId: 'explain',
        args: { file: 'a' },
        at: '2026-12-07T09:00:00.000Z',
        action: 'started',
        conversationId: 'c0',
      },
    ] as const;
    await leftLive(
      KEY,
      { directory: `${APP}/docs`, launchSettings: { part: { model: 'opus' } } },
      resting,
    );

    await start({
      records: [recordOf(KEY, { conversationId: 'c0', history: [...history], appTurns: ['t1'] })],
    });

    expect(records.get(KEY)).toEqual({
      key: KEY,
      conversationId: conversationOf(KEY),
      earlierConversations: ['c0'],
      history,
      directory: 'docs',
      launchSettings: { part: { model: 'opus' } },
      appTurns: ['t1'],
    });
  });

  it('is recorded with no earlier conversation and no history when it was the first launch of its key', async () => {
    await leftLive(KEY, {}, resting);

    await start();

    expect(records.get(KEY)).toEqual(recordOf(KEY));
  });

  it("is recorded with its folder as it lies from the app's, outside it too", async () => {
    await leftLive(KEY, { directory: '/apps/x' }, resting);

    await start();

    expect(records.get(KEY)?.directory).toBe('../x');
  });
});

describe('a found session whose launch was recorded', () => {
  it('is not recorded again', async () => {
    await leftLive(KEY, {}, resting);

    await start({ records: [recordOf(KEY)] });

    expect(records.puts).toBe(0);
  });
});

describe('a found session not live once the units open', () => {
  it('is recorded neither when it went while rebuilt nor when it had no launch file', async () => {
    await leftLive(KEY, {}, resting);
    host.leave(OTHER_KEY);
    driver.standings.set(conversationOf(OTHER_KEY), { offset: 0, tasks: [], standing: resting });

    const options = { records: [recordOf(OTHER_KEY, { conversationId: 'c-recorded' })] };
    const found = await find(options);
    const reading = driver.holdStanding(conversationOf(KEY));
    const adopting = sessions.adopt(found, URL);
    await settle();
    host.exit(KEY);
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS);
    reading.open();
    await adopting;

    await openUnits(found, options);

    expect(records.get(KEY)).toBeUndefined();
    expect(records.get(OTHER_KEY)?.conversationId).toBe('c-recorded');
  });
});

describe('the idle timeout of a found idle session', () => {
  it('counts from its rebuilt time: one past its timeout already is tried at once', async () => {
    await leftLive(KEY, {}, restingAt(new Date(T0.getTime() - 2 * TIMEOUT_MS).toISOString()));

    await start({ records: [recordOf(KEY)], idleTimeoutMs: TIMEOUT_MS });
    await vi.advanceTimersByTimeAsync(2_000);

    expect(listed()).toMatchObject({ state: 'ended', reason: 'idle-timeout' });
  });

  it('counts from its rebuilt time: one half through its timeout ends at the other half', async () => {
    await leftLive(KEY, {}, restingAt(new Date(T0.getTime() - TIMEOUT_MS / 2).toISOString()));

    await start({ records: [recordOf(KEY)], idleTimeoutMs: TIMEOUT_MS });
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS / 2 - 1);
    expect(listed()?.state).toBe('idle');

    await vi.advanceTimersByTimeAsync(1 + 2_000);
    expect(listed()).toMatchObject({ state: 'ended', reason: 'idle-timeout' });
  });

  it('holds off while a background task runs in it', async () => {
    host.leave(KEY);
    await leftLive(KEY);
    driver.standings.set(conversationOf(KEY), {
      offset: 0,
      tasks: [{ id: 'a1', type: 'general-purpose' }],
      standing: restingAt(new Date(T0.getTime() - 2 * TIMEOUT_MS).toISOString()),
    });

    await start({ records: [recordOf(KEY)], idleTimeoutMs: TIMEOUT_MS });
    await vi.advanceTimersByTimeAsync(2_000);

    expect(listed()?.state).toBe('idle');
  });
});

describe("the app's operations on a found session", () => {
  it('types a run with its recorded settings into it, and restarts it on other settings', async () => {
    await leftLive(KEY, {}, resting);
    await start({ records: [recordOf(KEY)] });
    host.show(KEY, stubScreen('input-box'));

    const sent = units?.run('explain', { file: 'a' });
    await settle();
    hook(`${PROMPT_PATH}Explain a.`);
    await expect(sent).resolves.toMatchObject({ action: 'sent' });

    hook('/turn-ended');
    const restarted = units?.run('review', { file: 'a' });
    restarted?.catch(() => {});
    await vi.advanceTimersByTimeAsync(2_000);
    hook('/start-and-take');
    await expect(restarted).resolves.toMatchObject({
      action: 'resumed',
      reason: 'settings-changed',
    });
  });

  it("compares a run with the launch file's settings for a launch that never settled", async () => {
    await leftLive(KEY, {}, resting);
    await start();
    host.show(KEY, stubScreen('input-box'));

    const sent = units?.run('explain', { file: 'a' });
    await settle();
    hook(`${PROMPT_PATH}Explain a.`);

    await expect(sent).resolves.toMatchObject({ action: 'sent' });
  });

  it('sends to one idle, and refuses one starting', async () => {
    await leftLive(KEY, {}, resting);
    await leftLive(OTHER_KEY, {}, { kind: 'nothing' });
    host.show(OTHER_KEY, 'the agent loading');
    await start({ records: [recordOf(KEY), recordOf(OTHER_KEY)] });
    host.show(KEY, stubScreen('input-box'));

    const sent = units?.send(KEY, 'Go on.');
    await settle();
    hook(`${PROMPT_PATH}Go on.`);
    await expect(sent).resolves.toMatchObject({ action: 'sent' });

    await expect(units?.send(OTHER_KEY, 'Go on.')).rejects.toMatchObject({ code: 'wrong-state' });
  });

  it('interrupts one busy with the busy keys, confirmed by the record', async () => {
    await leftLive(KEY, {}, inTurn);
    await start({ records: [recordOf(KEY)] });

    const interrupted = units?.interrupt(KEY);
    await settle();
    expect(host.writes).toEqual([`${KEY} Escape`]);
    driver.follows[0]?.report([{ type: 'interrupted' }]);

    await expect(interrupted).resolves.toMatchObject({ action: 'interrupted' });
  });

  it('ends one waiting in the terminal on no ask at once, no key pressed, and removes it with its files', async () => {
    await leftLive(KEY, {}, formCallOpen);
    host.show(KEY, stubScreen('dialog'));
    await start({ records: [recordOf(KEY)] });
    expect(listed()).toMatchObject({ state: 'waiting', pending: [{ kind: 'terminal' }] });

    const ended = units?.end(KEY);
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(ended).resolves.toMatchObject({ action: 'ended' });
    expect(host.writes).toEqual([]);

    await expect(units?.remove(KEY)).resolves.toMatchObject({ action: 'removed' });
    expect(folders.removed).toEqual([KEY]);
    expect(listed()).toBeUndefined();
  });
});

describe('the cap on live sessions over found ones', () => {
  it('counts them, ends none of them, and refuses a run past it', async () => {
    await leftLive(KEY, {}, inTurn);
    await leftLive(OTHER_KEY, {}, inTurn);

    await start({ records: [recordOf(KEY), recordOf(OTHER_KEY)], maxSessions: 1 });

    expect(listed(KEY)?.state).toBe('busy');
    expect(listed(OTHER_KEY)?.state).toBe('busy');
    await expect(units?.run('explain', { file: 'c' })).rejects.toBeInstanceOf(CockpitError);
    await expect(units?.run('explain', { file: 'c' })).rejects.toMatchObject({
      code: 'session-cap-reached',
    });
    expect(listed(THIRD_KEY)).toBeUndefined();
  });
});

describe('a recorded key with no live session', () => {
  it('is listed ended, lost, beside a found one listed live', async () => {
    await leftLive(KEY, {}, resting);

    await start({ records: [recordOf(KEY), recordOf(OTHER_KEY)] });

    expect(listed(KEY)?.state).toBe('idle');
    expect(listed(OTHER_KEY)).toMatchObject({ state: 'ended', reason: 'lost' });
  });
});

describe('a key held as ended whose agent runs on the host', () => {
  /** The key's record, with the run that launched its session. */
  const recorded = recordOf(KEY, {
    history: [
      {
        operation: 'run',
        jobId: 'explain',
        args: { file: 'a' },
        at: LAUNCHED_AT,
        action: 'started',
        conversationId: conversationOf(KEY),
      },
    ],
  });

  /** The cockpit started without finding the session, which lives all the same. */
  async function missedAtStart(standing: AgentStanding, launch: Partial<LaunchFile> = {}) {
    await leftLive(KEY, launch, standing);
    host.exit(KEY);
    await start({ records: [recorded] });
    host.leave(KEY);
    expect(listed()).toMatchObject({ state: 'ended', reason: 'lost' });
  }

  it('is taken back by a send, which types into it: nothing launched', async () => {
    await missedAtStart(resting);
    host.show(KEY, stubScreen('input-box'));

    const sent = units?.send(KEY, 'Go on.');
    await settle();
    hook(`${PROMPT_PATH}Go on.`);

    await expect(sent).resolves.toMatchObject({ action: 'sent' });
    expect(host.starts).toEqual([]);
    expect(host.kills).toEqual([]);
  });

  it('is taken back by a send refused for the turn under way, listed as it is from then on', async () => {
    await missedAtStart(inTurn);

    await expect(units?.send(KEY, 'Go on.')).rejects.toMatchObject({
      code: 'wrong-state',
      state: 'busy',
    });

    expect(listed()?.state).toBe('busy');
    hook('/turn-ended');
    expect(listed()?.state).toBe('idle');
  });

  it('is taken back by a run and by an open', async () => {
    await missedAtStart(inTurn);
    await expect(units?.open(KEY)).resolves.toEqual({ action: 'nothing-to-open', state: 'busy' });

    await expect(units?.run('explain', { file: 'a' })).rejects.toMatchObject({
      code: 'wrong-state',
    });
    expect(host.starts).toEqual([]);
  });

  it('is ended by a remove, before its files go', async () => {
    await missedAtStart(resting);

    const removed = units?.remove(KEY);
    await vi.advanceTimersByTimeAsync(DRIVER_DEFAULTS.ending.boundMs + LIVENESS_INTERVAL_MS);

    await expect(removed).resolves.toMatchObject({ action: 'removed' });
    expect(host.kills).toEqual([KEY]);
    expect(listed()).toBeUndefined();
  });

  it('is ended by a remove when its launch never settled, so that no record names it', async () => {
    await leftLive(KEY, {}, resting);
    host.exit(KEY);
    await start();
    host.leave(KEY);

    const removed = units?.remove(KEY);
    await vi.advanceTimersByTimeAsync(DRIVER_DEFAULTS.ending.boundMs + LIVENESS_INTERVAL_MS);

    await expect(removed).resolves.toMatchObject({ action: 'removed' });
    expect(host.kills).toEqual([KEY]);
    expect(records.get(KEY)).toBeUndefined();
  });

  it('stays listed ended until its state is rebuilt, when this process launched it and told it lost', async () => {
    await start({ records: [recorded] });
    const opened = units?.open(KEY);
    await settle();
    hook('/ready');
    await expect(opened).resolves.toMatchObject({ action: 'resumed' });
    host.exit(KEY);
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS);
    expect(listed()).toMatchObject({ state: 'ended', reason: 'lost' });
    host.leave(KEY);
    driver.standings.set(conversationOf(KEY), { offset: 0, tasks: [], standing: inTurn });
    const reading = driver.holdStanding(conversationOf(KEY));

    const again = units?.open(KEY);
    await settle();
    expect(listed()).toMatchObject({ state: 'ended', reason: 'lost' });
    reading.open();

    await expect(again).resolves.toEqual({ action: 'nothing-to-open', state: 'busy' });
    expect(host.starts).toHaveLength(1);
  });

  it('is resumed as any ended one when its agent goes while it is taken back', async () => {
    await missedAtStart(resting);
    const reading = driver.holdStanding(conversationOf(KEY));

    const sent = units?.send(KEY, 'Go on.');
    await settle();
    host.exit(KEY);
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS);
    reading.open();
    await settle();
    hook('/start-and-take');

    await expect(sent).resolves.toMatchObject({ action: 'resumed' });
    expect(host.starts).toHaveLength(1);
  });

  it('fails the operation when the host cannot tell, nothing launched', async () => {
    await missedAtStart(resting);
    host.failIsLive(true);

    await expect(units?.send(KEY, 'Go on.')).rejects.toMatchObject({ reason: 'host-failed' });
    expect(host.starts).toEqual([]);
  });
});
