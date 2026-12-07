import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LaunchFile } from '../../src/server/state/launch-files.ts';
import { UntrustedStateError } from '../../src/server/state/own-files.ts';
import { openStateFolder, type StateFolder } from '../../src/server/state/state-folder.ts';

const KEY = 'explain-readme';

const LAUNCH: LaunchFile = {
  address: { url: 'http://127.0.0.1:4000', token: 'a-token' },
  conversationId: '4b7d2f9e-1c3a-4e8b-9f0d-6a2c5e7b1d3f',
  directory: '/apps/demo',
  prompt: 'command-line',
  launchedAt: '2026-12-07T10:00:00.000Z',
  launchSettings: { model: 'opus' },
  channelDenied: [
    {
      source: 'user',
      file: '/home/someone/.claude/settings.json',
      rule: 'permissions.deny "mcp__app"',
      messages: 'all',
    },
  ],
};

let root: string;
let state: StateFolder;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'cockpit-launch-files-'));
  state = await openStateFolder(join(root, 'state'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const fileOf = (key: string) => join(state.path, 'sessions', key, 'launch.json');

/** Writes a launch file's content by hand, in the key's folder. */
async function plant(key: string, content: string): Promise<void> {
  await state.sessions.prepare(key);
  writeFileSync(fileOf(key), content, { mode: 0o600 });
}

describe("a session's launch file", () => {
  it("is read back as written, in the key's folder, readable by its user alone, nothing left aside", async () => {
    await state.sessions.prepare(KEY);

    await state.sessions.writeLaunch(KEY, LAUNCH);

    await expect(state.sessions.readLaunch(KEY)).resolves.toEqual(LAUNCH);
    expect(statSync(fileOf(KEY)).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(state.path, 'sessions', KEY))).toEqual(['launch.json']);
  });

  it('is read as none when the key has no file: a session found without one is not an error', async () => {
    await expect(state.sessions.readLaunch(KEY)).resolves.toBeUndefined();
    await state.sessions.prepare(KEY);
    await expect(state.sessions.readLaunch(KEY)).resolves.toBeUndefined();
  });

  it.each([
    ['not JSON', '{ "version": 1, '],
    ['of another version', JSON.stringify({ version: 2, launch: LAUNCH })],
    [
      'with an address that is no URL',
      JSON.stringify({ version: 1, launch: { ...LAUNCH, address: { url: 4000, token: 't' } } }),
    ],
    [
      'with a first prompt of no known kind',
      JSON.stringify({ version: 1, launch: { ...LAUNCH, prompt: 'later' } }),
    ],
    [
      'with no launch time',
      JSON.stringify({ version: 1, launch: { ...LAUNCH, launchedAt: undefined } }),
    ],
    [
      'with denials that are no list',
      JSON.stringify({ version: 1, launch: { ...LAUNCH, channelDenied: 'all' } }),
    ],
  ])(
    'is read as none when it is %s: its token and conversation are never read wrong',
    async (_, content) => {
      await plant(KEY, content);

      await expect(state.sessions.readLaunch(KEY)).resolves.toBeUndefined();
    },
  );

  it('is refused when it is a symbolic link, even to a file of the same content', async () => {
    const elsewhere = join(root, 'planted.json');
    writeFileSync(elsewhere, JSON.stringify({ version: 1, launch: LAUNCH }), { mode: 0o600 });
    await state.sessions.prepare(KEY);
    symlinkSync(elsewhere, fileOf(KEY));

    await expect(state.sessions.readLaunch(KEY)).rejects.toBeInstanceOf(UntrustedStateError);
  });

  it('is refused when it is no regular file', async () => {
    await state.sessions.prepare(KEY);
    mkdirSync(fileOf(KEY));

    await expect(state.sessions.readLaunch(KEY)).rejects.toBeInstanceOf(UntrustedStateError);
  });

  it('is neither written nor read for what is no session key', async () => {
    await expect(state.sessions.writeLaunch('Not A Key', LAUNCH)).rejects.toBeInstanceOf(TypeError);
    await expect(state.sessions.readLaunch('../x')).rejects.toBeInstanceOf(TypeError);
  });
});
