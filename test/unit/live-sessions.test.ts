import { describe, expect, it } from 'vitest';
import { SessionHostError } from '../../src/server/session-host/session-host-error.ts';
import { findLiveSession, findLiveSessions } from '../../src/server/sessions/live-sessions.ts';
import type { LaunchFile } from '../../src/server/state/launch-files.ts';
import { UntrustedStateError } from '../../src/server/state/own-files.ts';
import type { UnitRecord } from '../../src/server/state/records.ts';
import {
  createFakeHost,
  createMemoryRecords,
  type FakeHost,
  type StubFolders,
  stubFolders,
} from '../support/sessions-doubles.ts';

const APP = '/apps/demo';
const KEY = 'explain-readme';
const LAUNCHED = 'c-launched';
const EARLIER = 'c-earlier';
const MOVED = 'c-moved';

const LAUNCH: LaunchFile = {
  address: { url: 'http://127.0.0.1:4000', token: 'a-token' },
  conversationId: LAUNCHED,
  directory: '/apps/demo/docs',
  prompt: 'none',
  launchedAt: '2026-12-07T10:00:00.000Z',
  launchSettings: {},
};

function recordOf(conversationId: string, earlier: string[] = [], directory = 'docs'): UnitRecord {
  return {
    key: KEY,
    conversationId,
    earlierConversations: earlier,
    history: [],
    directory,
    launchSettings: {},
    appTurns: [],
  };
}

interface World {
  readonly host: FakeHost;
  readonly folders: StubFolders;
  readonly reads: string[];
}

function world(): World {
  const host = createFakeHost();
  const folders = stubFolders();
  const reads: string[] = [];
  const read = folders.readLaunch;
  folders.readLaunch = (key) => {
    reads.push(key);
    return read(key);
  };
  return { host, folders, reads };
}

function find({ host, folders }: World, records: readonly UnitRecord[] = []) {
  return findLiveSessions({ host, folders, records: createMemoryRecords(records), appFolder: APP });
}

describe('the live sessions a starting cockpit finds', () => {
  it.each([
    [
      "a launch file and a record naming the launch's conversation",
      LAUNCH,
      [recordOf(LAUNCHED)],
      { conversationId: LAUNCHED, record: true, unrecorded: false },
    ],
    [
      'a launch file and a record the agent moved on from it (a /clear after the launch settled)',
      LAUNCH,
      [recordOf(MOVED, [EARLIER, LAUNCHED])],
      { conversationId: MOVED, record: true, unrecorded: false },
    ],
    [
      'a launch file and a record naming another conversation (a fresh start that never settled)',
      LAUNCH,
      [recordOf(EARLIER)],
      { conversationId: LAUNCHED, record: true, unrecorded: true },
    ],
    [
      'a launch file and no record (a first launch that never settled)',
      LAUNCH,
      [],
      { conversationId: LAUNCHED, unrecorded: true },
    ],
  ] as const)(
    'with %s, follows the conversation the session works in',
    async (_, launch, records, expected) => {
      const found = world();
      found.host.leave(KEY);
      await found.folders.writeLaunch(KEY, launch);

      await expect(find(found, records)).resolves.toEqual([
        { key: KEY, launch, directory: LAUNCH.directory, ...expected },
      ]);
    },
  );

  it("with a record and no launch file, follows the record's conversation, in its folder inside the app's", async () => {
    const found = world();
    found.host.leave(KEY);

    await expect(find(found, [recordOf(MOVED, [LAUNCHED], 'a/b')])).resolves.toEqual([
      {
        key: KEY,
        record: true,
        conversationId: MOVED,
        directory: '/apps/demo/a/b',
        unrecorded: false,
      },
    ]);
  });

  it("takes the record's `.` as the app's own folder", async () => {
    const found = world();
    found.host.leave(KEY);

    const [session] = await find(found, [recordOf(MOVED, [], '.')]);

    expect(session?.directory).toBe(APP);
  });

  it('with neither, finds the key and nothing it could follow', async () => {
    const found = world();
    found.host.leave(KEY);

    await expect(find(found)).resolves.toEqual([{ key: KEY, unrecorded: false }]);
  });

  it("leaves alone, unread, a tmux session whose name is no session key, and keeps the host's order", async () => {
    const found = world();
    for (const name of ['explain-a', 'Not_A_Key', 'b']) found.host.leave(name);

    const sessions = await find(found);

    expect(sessions.map(({ key }) => key)).toEqual(['explain-a', 'b']);
    expect(found.reads).toEqual(['explain-a', 'b']);
  });

  it('finds no session from a launch file whose key the host does not list', async () => {
    const found = world();
    await found.folders.writeLaunch(KEY, LAUNCH);

    await expect(find(found)).resolves.toEqual([]);
  });

  it('fails when a launch file cannot be trusted', async () => {
    const found = world();
    found.host.leave(KEY);
    found.folders.failReadLaunch(
      KEY,
      new UntrustedStateError('/state/sessions/k/launch.json', 'is a symbolic link.'),
    );

    await expect(find(found)).rejects.toBeInstanceOf(UntrustedStateError);
  });

  it('fails when the host cannot list its sessions: none is taken as no live session', async () => {
    const found = world();
    found.host.failLists(true);

    const finding = find(found);

    await expect(finding).rejects.toBeInstanceOf(SessionHostError);
    await expect(finding).rejects.toMatchObject({ reason: 'host-failed' });
  });
});

describe('the live session of one key', () => {
  it('is found with its launch file and its record; none for a key that does not live, or a name that is no key', async () => {
    const { host, folders } = world();
    host.leave(KEY);
    await folders.writeLaunch(KEY, LAUNCH);
    const options = {
      host,
      folders,
      records: createMemoryRecords([recordOf(LAUNCHED)]),
      appFolder: APP,
    };

    expect(await findLiveSession(KEY, options)).toMatchObject({
      key: KEY,
      conversationId: LAUNCHED,
      unrecorded: false,
    });
    expect(await findLiveSession('explain-other', options)).toBeUndefined();
    host.failIsLive(true);
    expect(await findLiveSession('no key', options)).toBeUndefined();
  });
});
