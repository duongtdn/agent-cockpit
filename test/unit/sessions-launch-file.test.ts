import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Confinement } from '../../src/server/driver.ts';
import { createSessions, type Sessions } from '../../src/server/sessions/sessions.ts';
import { createTerminalHolds } from '../../src/server/terminal-hold.ts';
import {
  createFakeHost,
  createRecordingHookAccess,
  createStubDriver,
  createTestAsks,
  type FakeHost,
  holdNoHook,
  type RecordingHookAccess,
  type StubDriver,
  type StubFolders,
  stubFolders,
} from '../support/sessions-doubles.ts';

const T0 = new Date('2026-12-07T10:00:00.000Z');
const KEY = 'explain-readme';
const DIRECTORY = '/apps/demo';
const CONVERSATION = '4b7d2f9e-1c3a-4e8b-9f0d-6a2c5e7b1d3f';
const CONFINEMENT: Confinement = {
  stateRoots: ['/state'],
  appAddresses: [],
  listener: { host: '127.0.0.1', port: 4000 },
};

let host: FakeHost;
let driver: StubDriver;
let access: RecordingHookAccess;
let folders: StubFolders;
let sessions: Sessions;

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  host = createFakeHost();
  driver = createStubDriver();
  driver.launchSettings = (part) => ({ settingsOf: (part ?? null) as never });
  access = createRecordingHookAccess();
  folders = stubFolders();
  sessions = createSessions({
    host,
    driver,
    hooks: access,
    folders,
    environment: () => ({ PATH: '/usr/bin' }),
    admitAgent: async () => {},
    confinement: async () => CONFINEMENT,
    holds: createTerminalHolds(),
    asks: createTestAsks(),
  });
});

afterEach(() => {
  sessions.close();
  vi.useRealTimers();
});

const settle = () => vi.advanceTimersByTimeAsync(0);

function launch(prompt?: string) {
  const launching = sessions.launch({
    key: KEY,
    directory: DIRECTORY,
    conversationId: CONVERSATION,
    ...(prompt === undefined ? {} : { prompt }),
    part: { model: 'opus' },
  });
  launching.catch(() => {});
  return launching;
}

describe("a launch's file", () => {
  it('is written before the agent is put on the host: what the launch was, its address and token, its time', async () => {
    const start = host.holdNextStart();
    launch('Explain README.md');
    await settle();

    expect(host.starts).toHaveLength(1);
    expect(folders.launchFiles.get(KEY)).toEqual({
      address: { url: 'http://127.0.0.1:4000', token: `token-of-${KEY}-1` },
      conversationId: CONVERSATION,
      directory: DIRECTORY,
      prompt: 'command-line',
      launchedAt: T0.toISOString(),
      launchSettings: { settingsOf: { model: 'opus' } },
    });
    start.open();
  });

  it.each([
    ['a prompt the command line takes', true, 'Explain README.md', 'command-line'],
    [
      'a prompt too long for the command line, typed once the agent is ready',
      false,
      'Explain README.md',
      'typed',
    ],
    ['no prompt', true, undefined, 'none'],
  ] as const)('says how its first prompt was given: %s', async (_, fits, prompt, kind) => {
    driver.promptFitsLaunch = () => fits;

    launch(prompt);
    await settle();

    expect(folders.launchFiles.get(KEY)?.prompt).toBe(kind);
  });

  it('keeps the denials of the channel its command carries, and no key for none', async () => {
    const denial = {
      source: 'user',
      file: '/home/someone/.claude/settings.json',
      rule: 'permissions.deny "mcp__app"',
      messages: 'all',
    } as const;
    driver.channelDenied = [denial];

    launch('Hi');
    await settle();
    expect(folders.launchFiles.get(KEY)?.channelDenied).toEqual([denial]);

    sessions.receive({ key: KEY, path: '/agent-exit', body: {} }, holdNoHook);
    host.exit(KEY);
    await vi.advanceTimersByTimeAsync(2_000);
    driver.channelDenied = undefined;
    launch('Hi');
    await settle();
    expect(folders.launchFiles.get(KEY)).not.toHaveProperty('channelDenied');
  });

  it('that cannot be written fails the launch: its token revoked, nothing on the host, the key free', async () => {
    const failure = new Error('EIO: the disk failed');
    folders.failNextWriteLaunch(failure);

    await expect(launch('Hi')).rejects.toBe(failure);

    expect(access.revoked).toEqual([KEY]);
    expect(host.starts).toEqual([]);
    expect(sessions.list()).toEqual([]);
    launch('Hi');
    await settle();
    expect(host.starts).toHaveLength(1);
  });
});
