import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type DenialSources, readChannelDenials } from '../../src/claude-code/channel-denials.ts';

// What hides the channel from the agent, read from every settings source a launch loads: a
// permission deny of its server or a tool, `deniedMcpServers` by name or URL pattern, an
// `allowedMcpServers` list that leaves it out. Each denial names its source, file and entry.

const URL = 'http://127.0.0.1:4000/channel';

let root: string;
let config: string;
let directory: string;
let managed: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cockpit-channel-denials-'));
  config = join(root, 'config');
  directory = join(root, 'work');
  managed = join(root, 'managed');
  for (const folder of [config, join(directory, '.claude'), join(managed, 'managed-settings.d')]) {
    mkdirSync(folder, { recursive: true });
  }
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const USER = () => join(config, 'settings.json');
const PROJECT = () => join(directory, '.claude', 'settings.json');
const LOCAL = () => join(directory, '.claude', 'settings.local.json');
const MANAGED = () => join(managed, 'managed-settings.json');
const DROP_IN = () => join(managed, 'managed-settings.d', '10-x.json');

function write(file: string, settings: unknown): void {
  writeFileSync(file, typeof settings === 'string' ? settings : JSON.stringify(settings));
}

function denials(overrides: Partial<DenialSources> = {}) {
  return readChannelDenials({
    server: 'house',
    url: URL,
    messages: ['publishModel', 'awaitReview'],
    configFolder: config,
    directory,
    appPermissions: {},
    managedFolder: managed,
    ...overrides,
  });
}

describe("a permission deny of the channel's", () => {
  it.each(['mcp__house', 'mcp__house__*', 'mcp__*'])(
    'hides every message: %s, in the user file',
    async (entry) => {
      write(USER(), { permissions: { deny: [entry] } });

      expect(await denials()).toEqual([
        {
          source: 'user',
          file: USER(),
          rule: `permissions.deny ${JSON.stringify(entry)}`,
          messages: 'all',
        },
      ]);
    },
  );

  it('hides the one message a tool deny names', async () => {
    write(USER(), { permissions: { deny: ['mcp__house__awaitReview'] } });

    expect(await denials()).toEqual([expect.objectContaining({ messages: ['awaitReview'] })]);
  });

  it("names a tool of the assignment loop it hides, when the names given are the tools'", async () => {
    write(USER(), { permissions: { deny: ['mcp__house__next_assignment'] } });

    const found = await denials({
      messages: [
        'say',
        'ask',
        'next_assignment',
        'return_check',
        'return_grade',
        'fail_assignment',
      ],
    });

    expect(found).toEqual([
      {
        source: 'user',
        file: USER(),
        rule: 'permissions.deny "mcp__house__next_assignment"',
        messages: ['next_assignment'],
      },
    ]);
  });

  it.each([
    'mcp__houses',
    'mcp__hous',
    'mcp__house_x__awaitReview',
    'mcp__other',
    'mcp__house__unknownMessage',
    'Bash',
  ])('is no denial when it only looks like one: %s', async (entry) => {
    write(USER(), { permissions: { deny: [entry] } });

    expect(await denials()).toEqual([]);
  });
});

describe('deniedMcpServers', () => {
  it('hides the channel by its server name, compared exactly', async () => {
    write(USER(), { deniedMcpServers: [{ serverName: 'house' }] });
    expect(await denials()).toEqual([
      expect.objectContaining({
        rule: 'deniedMcpServers {"serverName":"house"}',
        messages: 'all',
      }),
    ]);

    write(USER(), { deniedMcpServers: [{ serverName: 'House' }] });
    expect(await denials()).toEqual([]);
  });

  it.each(['http://127.0.0.1:*', URL, `${URL}/`, '*', 'http://127.0.0.1:*/*'])(
    'hides the channel by a URL pattern that matches its URL: %s',
    async (serverUrl) => {
      write(USER(), { deniedMcpServers: [{ serverUrl }] });

      expect(await denials()).toEqual([
        expect.objectContaining({
          rule: `deniedMcpServers ${JSON.stringify({ serverUrl })}`,
          messages: 'all',
        }),
      ]);
    },
  );

  it.each([
    'http://localhost:*',
    'http://127.0.0.1:*/hooks',
    'https://127.0.0.1:*',
    'http://127x0x0x1:*',
    `${URL}?x=1`,
  ])('is no denial by a URL pattern that does not match: %s', async (serverUrl) => {
    write(USER(), { deniedMcpServers: [{ serverUrl }] });

    expect(await denials()).toEqual([]);
  });
});

describe('allowedMcpServers', () => {
  it.each([
    ['empty', []],
    ['naming another server', [{ serverName: 'other' }]],
  ])('hides the channel when the list leaves it out: %s', async (_title, list) => {
    write(USER(), { allowedMcpServers: list });

    expect(await denials()).toEqual([
      expect.objectContaining({
        source: 'user',
        rule: 'allowedMcpServers (does not name house)',
        messages: 'all',
      }),
    ]);
  });

  it.each([
    ['naming it', { allowedMcpServers: [{ serverName: 'house' }] }],
    ['by a URL pattern', { allowedMcpServers: [{ serverUrl: 'http://127.0.0.1:*' }] }],
    ['absent', {}],
  ])('is no denial %s', async (_title, settings) => {
    write(USER(), settings);

    expect(await denials()).toEqual([]);
  });

  it('is read from the managed files alone once one says allowManagedMcpServersOnly', async () => {
    write(USER(), { allowedMcpServers: [{ serverName: 'house' }] });
    write(MANAGED(), {
      allowManagedMcpServersOnly: true,
      allowedMcpServers: [{ serverName: 'other' }],
    });

    expect(await denials()).toEqual([
      {
        source: 'managed',
        file: MANAGED(),
        rule: 'allowedMcpServers (does not name house)',
        messages: 'all',
      },
    ]);

    write(USER(), { allowedMcpServers: [{ serverName: 'other' }] });
    write(MANAGED(), {
      allowManagedMcpServersOnly: true,
      allowedMcpServers: [{ serverName: 'house' }],
    });
    expect(await denials()).toEqual([]);
  });
});

describe('the sources read', () => {
  it('are the user, project, local, managed and drop-in files and the app’s own permissions, in that order', async () => {
    const deny = (entry: string) => ({ permissions: { deny: [entry] } });
    write(USER(), deny('mcp__house'));
    write(PROJECT(), deny('mcp__house__publishModel'));
    write(LOCAL(), deny('mcp__house__awaitReview'));
    write(MANAGED(), deny('mcp__*'));
    write(DROP_IN(), deny('mcp__house__*'));

    expect(await denials({ appPermissions: { deny: ['mcp__house'] } })).toEqual([
      { source: 'user', file: USER(), rule: 'permissions.deny "mcp__house"', messages: 'all' },
      {
        source: 'project',
        file: PROJECT(),
        rule: 'permissions.deny "mcp__house__publishModel"',
        messages: ['publishModel'],
      },
      {
        source: 'local',
        file: LOCAL(),
        rule: 'permissions.deny "mcp__house__awaitReview"',
        messages: ['awaitReview'],
      },
      { source: 'managed', file: MANAGED(), rule: 'permissions.deny "mcp__*"', messages: 'all' },
      {
        source: 'managed',
        file: DROP_IN(),
        rule: 'permissions.deny "mcp__house__*"',
        messages: 'all',
      },
      { source: 'app', rule: 'permissions.deny "mcp__house"', messages: 'all' },
    ]);
  });

  it('are only those the launch loads: the project and local files left out with the user source alone', async () => {
    const deny = { permissions: { deny: ['mcp__house'] } };
    write(USER(), deny);
    write(PROJECT(), deny);
    write(LOCAL(), deny);
    write(MANAGED(), deny);

    const found = await denials({
      settingSources: ['user'],
      appPermissions: { deny: ['mcp__house'] },
    });

    expect(found.map(({ source }) => source)).toEqual(['user', 'managed', 'app']);
  });

  it.each([
    ['missing', undefined],
    ['not JSON', '{ not json'],
    ['JSON that is no object', '[1, 2]'],
    ['a deny list that is no array', { permissions: { deny: 'mcp__house' } }],
    ['a deniedMcpServers entry that is no object', { deniedMcpServers: ['house'] }],
  ])('give nothing from a file %s, and never throw', async (_title, content) => {
    if (content !== undefined) write(USER(), content);

    expect(await denials()).toEqual([]);
  });

  it("give one denial per entry, in the order of the file's settings", async () => {
    write(USER(), {
      permissions: { deny: ['mcp__house__awaitReview'] },
      deniedMcpServers: [{ serverName: 'house' }],
    });

    expect((await denials()).map(({ rule }) => rule)).toEqual([
      'permissions.deny "mcp__house__awaitReview"',
      'deniedMcpServers {"serverName":"house"}',
    ]);
  });
});
