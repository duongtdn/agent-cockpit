import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { notice } from '../../src/channel/index.ts';
import { claudeCode } from '../../src/claude-code/index.ts';
import { checkCockpitOptions, unitsOfWorkLimits } from '../../src/server/cockpit-options.ts';
import {
  checkNode,
  checkPlatform,
  createCockpit,
  linkTo,
} from '../../src/server/create-cockpit.ts';
import type { Job } from '../../src/server/jobs.ts';
import { type Issue, isCockpitError } from '../../src/shared/cockpit-error.ts';
import { HOUSE, QUEST } from '../support/channel-client.ts';
import { pretend, refusalOfStart as refusal, restorePretended } from '../support/start-refusal.ts';

const folder = mkdtempSync(join(tmpdir(), 'cockpit-options-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const explain = {
  id: 'explain',
  title: 'Explain a file',
  args: z.object({ file: z.string().min(1) }),
  key: ({ file }: { file: string }) => `explain-${file.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
  prompt: ({ file }: { file: string }) => `Explain ${file}`,
} satisfies Job<z.ZodObject<{ file: z.ZodString }>>;

const valid = () => ({ name: 'my-app', directory: folder, driver: claudeCode(), jobs: [explain] });

async function optionIssues(options: unknown) {
  const error = await checkCockpitOptions(options).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(isCockpitError(error, 'invalid-options')).toBe(true);
  return (error as { issues: { path: unknown[]; message: string }[] }).issues;
}

describe("createCockpit's options", () => {
  it('pass as given, the app’s folder made absolute', async () => {
    const checked = await checkCockpitOptions({
      ...valid(),
      directory: '.',
      stateDirectory: join(folder, 'state'),
      agentPort: 4567,
    });

    expect(checked).toMatchObject({ name: 'my-app', directory: resolve('.'), agentPort: 4567 });
  });

  it.each([undefined, null, 'my-app', 3])('refuse %j as no options', async (given) => {
    expect(await optionIssues(given)).toEqual([
      { path: [], message: 'Expected the options, an object.' },
    ]);
  });

  it('refuse every missing or ill-typed option, each with its path', async () => {
    const issues = await optionIssues({
      name: '',
      directory: 3,
      driver: {},
      jobs: 'none',
      stateDirectory: '',
      agentPort: 70000,
      terminal: 'no',
      origins: 'https://app.example',
      authorize: 'yes',
      port: -1,
      hiddenEnv: 'SECRET',
      elicitations: 'both',
    });

    expect(issues.map(({ path }) => path).sort()).toEqual(
      [
        ['agentPort'],
        ['authorize'],
        ['directory'],
        ['driver'],
        ['elicitations'],
        ['hiddenEnv'],
        ['jobs'],
        ['name'],
        ['origins'],
        ['port'],
        ['stateDirectory'],
        ['terminal'],
      ].sort(),
    );
  });

  it.each(['typo'])(
    'refuse %s, an option this version does not take, rather than ignore it',
    async (name) => {
      expect(await optionIssues({ ...valid(), [name]: undefined })).toEqual([
        { path: [name], message: 'Not an option of this version of the cockpit.' },
      ]);
    },
  );

  it("leave an MCP server's input requests to the terminal when elicitations is left out", async () => {
    expect((await checkCockpitOptions(valid())).elicitations).toBe('terminal');
  });

  it.each(['terminal', 'app'])('take elicitations %s as given', async (elicitations) => {
    expect((await checkCockpitOptions({ ...valid(), elicitations })).elicitations).toBe(
      elicitations,
    );
  });

  it.each(['App', 'both', true, 1, null, {}])(
    'refuse elicitations %j, naming the two it takes',
    async (elicitations) => {
      expect(await optionIssues({ ...valid(), elicitations })).toEqual([
        { path: ['elicitations'], message: expect.stringMatching(/'terminal' or 'app'/) },
      ]);
    },
  );

  it('keep the terminal on and the cockpit on loopback when the access options are left out', async () => {
    const checked = await checkCockpitOptions(valid());

    expect(checked).toMatchObject({ terminal: 'on', origins: [], ports: [] });
    expect(checked.authorize).toBeUndefined();
  });

  it('take the names of the variables hidden from the sessions; none when left out', async () => {
    expect((await checkCockpitOptions(valid())).hiddenEnv).toEqual([]);
    expect(
      (await checkCockpitOptions({ ...valid(), hiddenEnv: ['ADMIN_TOKEN', 'db.password'] }))
        .hiddenEnv,
    ).toEqual(['ADMIN_TOKEN', 'db.password']);
  });

  it.each(['', 'A=B', 'A\0B'])('refuse %j as the name of a hidden variable', async (name) => {
    expect(
      (await optionIssues({ ...valid(), hiddenEnv: ['OK', name] })).map(({ path }) => path),
    ).toEqual([['hiddenEnv', 1]]);
  });

  it('take the access options: authorize, sync or async, origins, the terminal switch', async () => {
    const authorize = async () => true;
    const checked = await checkCockpitOptions({
      ...valid(),
      authorize,
      origins: ['https://app.example', 'http://10.0.0.5:8765'],
      terminal: 'loopback',
    });

    expect(checked).toMatchObject({
      authorize,
      origins: ['https://app.example', 'http://10.0.0.5:8765'],
      terminal: 'loopback',
    });
  });

  it.each([
    [8765, [8765]],
    [
      [8765, 8443],
      [8765, 8443],
    ],
  ])('take the app’s port %j, as the list of its ports', async (port, ports) => {
    expect((await checkCockpitOptions({ ...valid(), port })).ports).toEqual(ports);
  });

  it.each([0, 65536, 1.5, '8765', [], [8765, 0]])('refuse the port %j', async (port) => {
    const issues = await optionIssues({ ...valid(), port });

    expect(issues.length).toBeGreaterThan(0);
    expect(issues.every(({ path }) => path[0] === 'port')).toBe(true);
  });

  it.each(['always', true, 'loopback-only'])('refuse the terminal switch %j', async (terminal) => {
    expect((await optionIssues({ ...valid(), terminal })).map(({ path }) => path)).toEqual([
      ['terminal'],
    ]);
  });

  it('refuse an authorize that is no function', async () => {
    expect((await optionIssues({ ...valid(), authorize: true })).map(({ path }) => path)).toEqual([
      ['authorize'],
    ]);
  });

  it.each([
    'https://app.example/',
    'https://app.example/page',
    'https://App.example',
    'app.example',
    'ftp://app.example',
    'https://app.example?x=1',
    'https://user@app.example',
  ])('refuse the origin %j: an origin as a browser sends it, nothing else', async (origin) => {
    expect(
      (await optionIssues({ ...valid(), origins: ['https://ok.example', origin] })).map(
        ({ path }) => path,
      ),
    ).toEqual([['origins', 1]]);
  });

  it('refuse a driver whose sessions reach an open network, with authorize, unless the app accepted it', async () => {
    const open = claudeCode({ permissionMode: 'bypassPermissions' });
    const accepted = claudeCode({ permissionMode: 'bypassPermissions', acceptOpenNetwork: true });
    const authorize = () => true;

    expect(await optionIssues({ ...valid(), driver: open, authorize })).toEqual([
      { path: ['driver'], message: expect.stringContaining('acceptOpenNetwork') },
    ]);
    await expect(
      checkCockpitOptions({ ...valid(), driver: accepted, authorize }),
    ).resolves.toBeDefined();
    await expect(checkCockpitOptions({ ...valid(), driver: open })).resolves.toBeDefined();
  });

  it.each(['default', 'dontAsk'] as const)(
    'take a driver in %s with authorize: its sessions are confined',
    async (permissionMode) => {
      await expect(
        checkCockpitOptions({
          ...valid(),
          driver: claudeCode({ permissionMode }),
          authorize: () => true,
        }),
      ).resolves.toBeDefined();
    },
  );

  it('refuse a driver in acceptEdits with authorize, saying its file tools write unasked, unless the app accepted it', async () => {
    const authorize = () => true;

    expect(
      await optionIssues({
        ...valid(),
        driver: claudeCode({ permissionMode: 'acceptEdits' }),
        authorize,
      }),
    ).toEqual([{ path: ['driver'], message: expect.stringMatching(/write.*without asking/) }]);
    await expect(
      checkCockpitOptions({
        ...valid(),
        driver: claudeCode({ permissionMode: 'acceptEdits', acceptOpenNetwork: true }),
        authorize,
      }),
    ).resolves.toBeDefined();
  });

  it('refuse a driver that does not say how far its sessions reach the network', async () => {
    const { networkOf: _left, ...withoutNetwork } = claudeCode();

    expect(
      (await optionIssues({ ...valid(), driver: withoutNetwork })).map(({ path }) => path),
    ).toEqual([['driver']]);
  });

  it('refuse a driver that does not say which modes its agent goes on in after a plan', async () => {
    const { modeAfterPlan: _left, ...withoutModes } = claudeCode();

    expect(
      (await optionIssues({ ...valid(), driver: withoutModes })).map(({ path }) => path),
    ).toEqual([['driver']]);
  });

  it("refuse a driver that cannot read its agent's record: history would have none", async () => {
    const { readRecord: _left, ...withoutRecord } = claudeCode();

    expect(
      (await optionIssues({ ...valid(), driver: withoutRecord })).map(({ path }) => path),
    ).toEqual([['driver']]);
  });

  it('refuse a driver that cannot run a one-shot call, or read how one ended', async () => {
    const { oneShotCommand: _command, ...withoutCommand } = claudeCode();
    const { readOneShot: _reading, ...withoutReading } = claudeCode();

    for (const driver of [withoutCommand, withoutReading]) {
      expect((await optionIssues({ ...valid(), driver })).map(({ path }) => path)).toEqual([
        ['driver'],
      ]);
    }
  });

  it('refuse a job that does not fit, each issue with its path', async () => {
    const issues = await optionIssues({
      ...valid(),
      jobs: [{ id: '', title: 3, args: {}, key: 'k', prompt: 'p', description: 2 }],
    });

    expect(issues.map(({ path }) => path.join('.')).sort()).toEqual(
      [
        'jobs.0.args',
        'jobs.0.description',
        'jobs.0.id',
        'jobs.0.key',
        'jobs.0.prompt',
        'jobs.0.title',
      ].sort(),
    );
  });

  it("take a job's driver part that fits the driver", async () => {
    const part = claudeCode.job({ permissionMode: 'acceptEdits', model: 'haiku' });

    const checked = await checkCockpitOptions({ ...valid(), jobs: [{ ...explain, driver: part }] });

    expect(checked.jobs[0]?.driver).toBe(part);
  });

  it("refuse a job's driver part that does not fit the driver, each issue with its path from the options", async () => {
    const issues = await optionIssues({
      ...valid(),
      jobs: [
        explain,
        { ...explain, id: 'other', driver: { permissionMode: 'loose', pluginDir: '.' } },
      ],
    });

    expect(issues.map(({ path }) => path).sort()).toEqual(
      [
        ['jobs', 1, 'driver', 'permissionMode'],
        ['jobs', 1, 'driver', 'pluginDir'],
      ].sort(),
    );
  });

  it.each(['acceptEdits', 'plan', 'auto', 'bypassPermissions'] as const)(
    "refuse a job in %s with authorize, naming the job, unless the app's driver accepted the open network",
    async (permissionMode) => {
      const job = { ...explain, id: 'free', driver: claudeCode.job({ permissionMode }) };
      const authorize = () => true;

      expect(await optionIssues({ ...valid(), jobs: [explain, job], authorize })).toEqual([
        { path: ['jobs', 1, 'driver'], message: expect.stringContaining('"free"') },
      ]);
      await expect(
        checkCockpitOptions({
          ...valid(),
          driver: claudeCode({ acceptOpenNetwork: true }),
          jobs: [job],
          authorize,
        }),
      ).resolves.toBeDefined();
      await expect(checkCockpitOptions({ ...valid(), jobs: [job] })).resolves.toBeDefined();
    },
  );

  it("refuse the driver's own open mode with authorize, even when every job sets a confined one", async () => {
    const job = { ...explain, driver: claudeCode.job({ permissionMode: 'default' }) };

    expect(
      await optionIssues({
        ...valid(),
        driver: claudeCode({ permissionMode: 'auto' }),
        jobs: [job],
        authorize: () => true,
      }),
    ).toEqual([{ path: ['driver'], message: expect.stringContaining('acceptOpenNetwork') }]);
  });

  it('take a job’s option sources, folder and fresh', async () => {
    const job = {
      ...explain,
      options: { file: () => [{ value: 'a.md' }] },
      directory: () => 'docs',
      fresh: true as const,
    };

    const checked = await checkCockpitOptions({ ...valid(), jobs: [job] });

    expect(checked.jobs[0]).toBe(job);
  });

  it('refuse a job’s option sources, folder and fresh that do not fit, each issue with its path from the options', async () => {
    const issues = await optionIssues({
      ...valid(),
      jobs: [
        explain,
        { ...explain, id: 'other', options: { nothing: () => [] }, directory: 'docs', fresh: 1 },
      ],
    });

    expect(issues.map(({ path }) => path)).toEqual([
      ['jobs', 1, 'options', 'nothing'],
      ['jobs', 1, 'directory'],
      ['jobs', 1, 'fresh'],
    ]);
  });

  it('refuse a job whose arguments JSON Schema cannot describe, or are no object', async () => {
    const issues = await optionIssues({
      ...valid(),
      jobs: [
        { ...explain, args: z.object({ when: z.date() }) },
        { ...explain, id: 'other', args: z.string() },
      ],
    });

    expect(issues).toEqual([
      { path: ['jobs', 0, 'args'], message: expect.stringContaining('JSON Schema') },
      { path: ['jobs', 1, 'args'], message: expect.stringContaining('object schema') },
    ]);
  });

  it('take a cap on live sessions, a whole number from 1', async () => {
    expect(await checkCockpitOptions({ ...valid(), maxSessions: 2 })).toMatchObject({
      maxSessions: 2,
    });
    for (const maxSessions of [0, 1.5, '2']) {
      expect(await optionIssues({ ...valid(), maxSessions })).toEqual([
        { path: ['maxSessions'], message: expect.any(String) },
      ]);
    }
  });

  describe('the idle timeout', () => {
    it('is 30 minutes when left out', async () => {
      expect((await checkCockpitOptions(valid())).idleTimeoutMs).toBe(30 * 60_000);
    });

    it.each([
      ['1ms', 1],
      ['250ms', 250],
      ['90s', 90_000],
      ['30m', 1_800_000],
      ['2h', 7_200_000],
      ['2147483647ms', 2_147_483_647],
      ['596h', 2_145_600_000],
    ])('takes %j as %d ms', async (idleTimeout, ms) => {
      expect((await checkCockpitOptions({ ...valid(), idleTimeout })).idleTimeoutMs).toBe(ms);
    });

    it('is off with false: no session is ended for idleness', async () => {
      const checked = await checkCockpitOptions({ ...valid(), idleTimeout: false });

      expect(checked.idleTimeoutMs).toBeUndefined();
    });

    it.each([
      '0ms',
      '0m',
      '030m',
      '-5m',
      '1.5m',
      '1e3ms',
      '30',
      'm',
      '30 m',
      ' 30m',
      '30M',
      '30min',
      '1d',
      '',
      30,
      1_800_000,
      true,
      null,
      {},
    ])('refuses %j, which is no duration', async (idleTimeout) => {
      expect(await optionIssues({ ...valid(), idleTimeout })).toEqual([
        { path: ['idleTimeout'], message: expect.stringContaining("'<n>ms'") },
      ]);
    });

    it.each(['2147483648ms', '2147484s', '35792m', '597h', '99999999999999999999999h'])(
      'refuses %j, over 2,147,483,647 ms, which no timer of Node waits',
      async (idleTimeout) => {
        expect(await optionIssues({ ...valid(), idleTimeout })).toEqual([
          { path: ['idleTimeout'], message: expect.stringContaining('2,147,483,647 ms') },
        ]);
      },
    );

    it('is refused alongside every other issue of the options', async () => {
      const issues = await optionIssues({ ...valid(), idleTimeout: '1d', maxSessions: 0 });

      expect(issues.map(({ path }) => path).sort()).toEqual([['idleTimeout'], ['maxSessions']]);
    });
  });

  describe("the assignment loop's limits", () => {
    it.each([
      [undefined, {}],
      [{}, {}],
      [{ lineLimit: 0 }, { lineLimit: 0 }],
      [
        { lineLimit: 3, grace: '45s', silenceLimit: '2h' },
        { lineLimit: 3, graceMs: 45_000, silenceLimitMs: 7_200_000 },
      ],
      [{ grace: '500ms' }, { graceMs: 500 }],
    ])('take %j, a limit not given left to its default', async (assignments, limits) => {
      const given = assignments === undefined ? valid() : { ...valid(), assignments };

      expect((await checkCockpitOptions(given)).assignmentLimits).toEqual(limits);
    });

    it('are an option of this version of the cockpit', async () => {
      const checked = checkCockpitOptions({ ...valid(), assignments: { lineLimit: 3 } });

      await expect(checked).resolves.toMatchObject({ name: 'my-app' });
    });

    it.each([
      [{ lineLimit: -1 }, ['assignments', 'lineLimit']],
      [{ lineLimit: 1.5 }, ['assignments', 'lineLimit']],
      [{ lineLimit: '3' }, ['assignments', 'lineLimit']],
      [{ lineLimit: Number.NaN }, ['assignments', 'lineLimit']],
      [{ lineLimit: Number.POSITIVE_INFINITY }, ['assignments', 'lineLimit']],
      [{ grace: 'soon' }, ['assignments', 'grace']],
      [{ grace: 30 }, ['assignments', 'grace']],
      [{ grace: '' }, ['assignments', 'grace']],
      [{ grace: '0s' }, ['assignments', 'grace']],
      // Nothing turns the grace off, where `false` turns the idle timeout off.
      [{ grace: false }, ['assignments', 'grace']],
      [{ silenceLimit: '1d' }, ['assignments', 'silenceLimit']],
      [{ silenceLimit: '597h' }, ['assignments', 'silenceLimit']],
      ['on', ['assignments']],
      [{ line: 3 }, ['assignments', 'line']],
    ])('refuse %j, the issue at its path', async (assignments, path) => {
      expect(await optionIssues({ ...valid(), assignments })).toEqual([
        { path, message: expect.not.stringContaining('Not an option') },
      ]);
    });

    it('refuse false for the silence limit: nothing turns it off', async () => {
      expect(await optionIssues({ ...valid(), assignments: { silenceLimit: false } })).toEqual([
        {
          path: ['assignments', 'silenceLimit'],
          message: expect.not.stringContaining('Not an option'),
        },
      ]);
    });

    it.each([
      ['no channel', {}],
      ['a declaration with no assignment', { channel: HOUSE }],
      ['a declaration with assignments', { channel: QUEST }],
    ])('are refused alongside every other issue of the options, with %s', async (_, channel) => {
      const issues = await optionIssues({
        ...valid(),
        ...channel,
        idleTimeout: '1d',
        assignments: { grace: 'soon', lineLimit: -1 },
      });

      expect(issues.map(({ path }) => path).sort()).toEqual(
        [['idleTimeout'], ['assignments', 'grace'], ['assignments', 'lineLimit']].sort(),
      );
    });
  });

  describe('the limits the units of work are opened with', () => {
    it('carry the idle timeout and the cap the app gave', async () => {
      const checked = await checkCockpitOptions({ ...valid(), idleTimeout: '90s', maxSessions: 2 });

      expect(unitsOfWorkLimits(checked)).toEqual({ idleTimeoutMs: 90_000, maxSessions: 2 });
    });

    it('carry the 30 minutes of an idle timeout left out, and no cap', async () => {
      expect(unitsOfWorkLimits(await checkCockpitOptions(valid()))).toEqual({
        idleTimeoutMs: 30 * 60_000,
      });
    });

    it('carry no idle timeout once the app turned it off', async () => {
      const checked = await checkCockpitOptions({ ...valid(), idleTimeout: false });

      expect(unitsOfWorkLimits(checked)).toEqual({});
    });
  });

  it('refuse two jobs of one id', async () => {
    expect(await optionIssues({ ...valid(), jobs: [explain, { ...explain }] })).toEqual([
      { path: ['jobs', 1, 'id'], message: 'Another job has the id "explain".' },
    ]);
  });

  it('refuse an app’s folder that is no folder', async () => {
    const file = join(folder, 'a-file');
    writeFileSync(file, '');

    for (const directory of [file, join(folder, 'none')]) {
      expect(await optionIssues({ ...valid(), directory })).toEqual([
        { path: ['directory'], message: `No folder at ${directory}.` },
      ]);
    }
  });
});

describe('the link', () => {
  it('puts the token in the page’s fragment, replacing one it had', () => {
    expect(linkTo('http://127.0.0.1:8765/', 'abc')).toBe('http://127.0.0.1:8765/#cockpit=abc');
    expect(linkTo('https://localhost/app?x=1#old', 'abc')).toBe(
      'https://localhost/app?x=1#cockpit=abc',
    );
  });

  it.each(['/relative', 'not a url', 'file:///etc/passwd', 'javascript:alert(1)'])(
    'refuses %j: invalid-options',
    (pageUrl) => {
      expect(() => linkTo(pageUrl, 'abc')).toThrow(
        expect.objectContaining({ code: 'invalid-options' }),
      );
    },
  );
});

describe('the machine', () => {
  it('runs on Linux', () => {
    expect(() => checkPlatform('linux')).not.toThrow();
  });

  it.each(['darwin', 'win32'] as const)('refuses %s: unsupported-machine', (platform) => {
    expect(() => checkPlatform(platform)).toThrow(
      expect.objectContaining({
        code: 'unsupported-machine',
        what: 'platform',
        found: platform,
        required: 'linux',
      }),
    );
  });

  it.each(['22.0.0', '24.11.0', '23.0.0-nightly20261201abcdef'])('runs on Node %s', (version) => {
    expect(() => checkNode(version)).not.toThrow();
  });

  it.each(['20.18.0', '21.99.99', '18.12.1', '', 'node', '22abc.0.0'])(
    'refuses Node %j: unsupported-machine, what node',
    (version) => {
      expect(() => checkNode(version)).toThrow(
        expect.objectContaining({
          code: 'unsupported-machine',
          what: 'node',
          found: version,
          required: '22 or later',
        }),
      );
    },
  );

  it('says what the machine lacks, as it says of tmux', () => {
    expect(() => checkNode('20.18.0')).toThrow(
      'The cockpit needs Node 22 or later; this machine has 20.18.0.',
    );
  });
});

describe("the machine's checks in createCockpit", () => {
  afterEach(() => {
    restorePretended();
    vi.unstubAllEnvs();
  });

  it("refuses a Node older than the package's, before any tmux or state folder", async () => {
    const stateDirectory = join(folder, 'state-of-an-old-node');
    pretend(process.versions, 'node', '20.18.0');

    expect(await refusal({ ...valid(), stateDirectory })).toMatchObject({
      code: 'unsupported-machine',
      what: 'node',
      found: '20.18.0',
      required: '22 or later',
    });
    expect(existsSync(stateDirectory)).toBe(false);
  });

  it('checks the options, then the platform, then Node, then tmux', async () => {
    pretend(process.versions, 'node', '20.18.0');
    expect(await refusal({ ...valid(), name: '' })).toMatchObject({ code: 'invalid-options' });

    const noTmux = mkdtempSync(join(folder, 'no-tmux-'));
    vi.stubEnv('PATH', noTmux);
    expect(await refusal(valid())).toMatchObject({ code: 'unsupported-machine', what: 'node' });

    pretend(process, 'platform', 'darwin');
    expect(await refusal(valid())).toMatchObject({
      code: 'unsupported-machine',
      what: 'platform',
    });
  });
});

describe('the channel option', () => {
  /** A Claude Code driver whose channel checks give the issues given, and count their calls. */
  function drivenWith(issues: Issue[] = []) {
    const driver = claudeCode();
    const channelIssues = vi.fn((_server: string, _messages: readonly string[]) => issues);
    return { driver: { ...driver, channelIssues }, channelIssues };
  }

  const misdeclared = {
    publishModel: { kind: 'request', input: z.object({}) },
  };

  it('takes a declaration, checked, as given', async () => {
    const checked = await checkCockpitOptions({ ...valid(), channel: HOUSE });

    expect(checked.channel).toBe(HOUSE);
  });

  it("gives every issue in one error: the options' shape and the declaration's, its paths under channel", async () => {
    const issues = await optionIssues({ ...valid(), jobs: 'none', channel: misdeclared });

    expect(issues.map(({ path }) => path).sort()).toEqual(
      [
        ['jobs'],
        ['channel', 'publishModel', 'description'],
        ['channel', 'publishModel', 'output'],
      ].sort(),
    );
  });

  it("adds the driver's issues of the app's name with a channel, given the name and the message names", async () => {
    const { driver, channelIssues } = drivenWith([{ path: ['name'], message: 'Not a tool name.' }]);

    const issues = await optionIssues({ ...valid(), name: 'my app', driver, channel: HOUSE });

    expect(issues).toContainEqual({ path: ['name'], message: 'Not a tool name.' });
    expect(channelIssues).toHaveBeenCalledWith('my app', ['publishModel', 'awaitReview']);
  });

  it("asks the driver about the channel's tools, not the declaration's names: an assignment is served as the loop's tools", async () => {
    const { driver, channelIssues } = drivenWith();

    await checkCockpitOptions({ ...valid(), driver, channel: QUEST });

    expect(channelIssues).toHaveBeenCalledWith('my-app', [
      'say',
      'ask',
      'next_assignment',
      'return_check',
      'return_grade',
      'fail_assignment',
    ]);
  });

  it('asks the driver nothing of the name without a channel: any name passes', async () => {
    const { driver, channelIssues } = drivenWith([{ path: ['name'], message: 'Not a tool name.' }]);

    const checked = await checkCockpitOptions({ ...valid(), name: 'my app', driver });

    expect(checked.name).toBe('my app');
    expect(channelIssues).not.toHaveBeenCalled();
  });

  it("adds the driver's issues of a message's full name", async () => {
    const { driver } = drivenWith([{ path: ['channel', 'awaitReview'], message: 'Too long.' }]);

    const issues = await optionIssues({ ...valid(), driver, channel: HOUSE });

    expect(issues).toContainEqual({ path: ['channel', 'awaitReview'], message: 'Too long.' });
  });

  it('asks the driver nothing of a declaration with issues: its own come alone', async () => {
    const { driver, channelIssues } = drivenWith([{ path: ['name'], message: 'Not a tool name.' }]);

    const issues = await optionIssues({ ...valid(), driver, channel: misdeclared });

    expect(channelIssues).not.toHaveBeenCalled();
    expect(issues.every(({ path }) => path[0] === 'channel')).toBe(true);
  });

  it('is refused by createCockpit before the machine is checked and the lock taken: no state folder made', async () => {
    const stateDirectory = join(folder, 'channel-state');

    const error = await createCockpit({
      ...valid(),
      stateDirectory,
      channel: { awaitReview: notice({ description: '', input: z.object({}) }) },
    } as never).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );

    expect(isCockpitError(error, 'invalid-options')).toBe(true);
    expect((error as { issues: Issue[] }).issues).toEqual([
      expect.objectContaining({ path: ['channel', 'awaitReview', 'description'] }),
    ]);
    expect(existsSync(stateDirectory)).toBe(false);
  });
});
