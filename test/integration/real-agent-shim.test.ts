import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { claudeCode } from '../../src/claude-code/index.ts';
import type { Driver, Launch, LaunchCommand } from '../../src/server/driver.ts';
import { DRIVER_DEFAULTS } from '../support/driver-defaults.ts';
import { filesHolding } from '../support/files-holding.ts';
import type { AgentApi } from '../support/real-agent/environment.ts';
import { type RealAgentShim, startRealAgentShim } from '../support/real-agent/shim.ts';

const run = promisify(execFile);

/** Where the API's double would listen: nothing does, and nothing calls it here. */
const LOOPBACK = 'http://127.0.0.1:9';
const SOME_SESSION = '0c9a3d4e-0000-4000-8000-000000000000';

const made: string[] = [];

afterEach(() => {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A shim whose program writes the variables it was given to a file, and that file. */
async function reportingShim(
  api: AgentApi = { kind: 'scripted', origin: LOOPBACK },
): Promise<{ shim: RealAgentShim; report: string }> {
  const folder = mkdtempSync(join(realpathSync(tmpdir()), 'cockpit-shim-test-'));
  made.push(folder);
  const report = join(folder, 'report.json');
  const program = join(folder, 'report');
  writeFileSync(
    program,
    `#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(report)}, JSON.stringify(process.env))\n`,
    { mode: 0o700 },
  );
  const shim = await startRealAgentShim(api, { program });
  made.push(shim.root);
  return { shim, report };
}

/** A launch with the app's channel, whose environment is the server's: the shim's variables and the given ones. */
function launchOf(shim: RealAgentShim, environment: Record<string, string>): Launch {
  return {
    key: 'k',
    conversationId: SOME_SESSION,
    directory: shim.workFolder,
    files: shim.root,
    hooks: { url: 'http://127.0.0.1:9/hooks', token: 't' },
    environment: { ...shim.serverVariables, ...environment },
    confinement: { stateRoots: [], appAddresses: [], listener: { host: '127.0.0.1', port: 9 } },
    channel: { server: 'house', url: 'http://127.0.0.1:9/channel', messages: ['awaitReview'] },
  };
}

/** A driver whose launch gives the launch's own environment with the variables given over it. */
function addingDriver(added: Record<string, string>): Driver {
  return {
    terminalKeys: [],
    silentStartCause: '',
    ...DRIVER_DEFAULTS,
    launch: async (launch) => ({
      command: 'claude',
      args: [],
      environment: { ...launch.environment, ...added },
    }),
    readHook: () => ({ events: [] }),
    canResume: async () => false,
  };
}

/**
 * Runs a launch's command as the session host would: the command looked up
 * on its own `PATH`, its arguments as they are, exactly its environment.
 *
 * @returns The variables its program was given.
 */
async function ranAsTheHostWould(
  command: LaunchCommand,
  workFolder: string,
  report: string,
): Promise<Record<string, string>> {
  await run(command.command, [...command.args], { env: command.environment, cwd: workFolder });
  return JSON.parse(readFileSync(report, 'utf8')) as Record<string, string>;
}

describe("the shim passes on what the driver's launch adds", () => {
  it("gives the agent the channel's variable the Claude Code driver adds, and nothing of the server's", async () => {
    const { shim, report } = await reportingShim();
    const launch = launchOf(shim, {
      SERVER_ONLY: '1',
      CLAUDE_CODE_ENTRYPOINT: 'cli',
      CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '5000',
    });
    const command = await shim.guarded(claudeCode()).launch(launch);

    const given = await ranAsTheHostWould(command, launch.directory, report);

    expect(given.CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS).toBe('0');
    expect(given).not.toHaveProperty('SERVER_ONLY');
    expect(given).not.toHaveProperty('CLAUDE_CODE_ENTRYPOINT');
    expect(given.ANTHROPIC_BASE_URL).toBe(LOOPBACK);
  });

  it('passes on any variable a driver adds, not one named, each checked by the guard', async () => {
    const { shim, report } = await reportingShim();
    const launch = launchOf(shim, {});
    const command = await shim
      .guarded(addingDriver({ CLAUDE_CODE_MAX_RETRIES: '1' }))
      .launch(launch);

    const given = await ranAsTheHostWould(command, launch.directory, report);

    expect(given.CLAUDE_CODE_MAX_RETRIES).toBe('1');
    await expect(shim.guarded(addingDriver({ ANOTHER_ADDED: '1' })).launch(launch)).rejects.toThrow(
      /ANOTHER_ADDED is no variable an agent is given/,
    );
  });

  it("keeps the recipe's variable where the launch sets one of its names", async () => {
    const { shim, report } = await reportingShim();
    const launch = launchOf(shim, {});
    const launching = shim
      .guarded(addingDriver({ ANTHROPIC_BASE_URL: 'https://example.com' }))
      .launch(launch);

    await expect(launching).resolves.toMatchObject({ command: 'claude' });
    const given = await ranAsTheHostWould(await launching, launch.directory, report);
    expect(given.ANTHROPIC_BASE_URL).toBe(LOOPBACK);
  });

  it('drops a variable the launch carries unchanged from the server', async () => {
    const { shim, report } = await reportingShim();
    const launch = launchOf(shim, { SERVER_ONLY: '1' });
    const command = await shim.guarded(addingDriver({})).launch(launch);

    const given = await ranAsTheHostWould(command, launch.directory, report);

    expect(given).not.toHaveProperty('SERVER_ONLY');
  });
});

describe("the live suite's token", () => {
  const token = 'sk-ant-oat01-given-for-the-run';
  const live: AgentApi = { kind: 'anthropic', token };

  it('reaches the agent as CLAUDE_CODE_OAUTH_TOKEN from the launch, written in no file of the run', async () => {
    const { shim, report } = await reportingShim(live);
    const launch = launchOf(shim, { COCKPIT_LIVE_TOKEN: token });
    const command = await shim.guarded(claudeCode()).launch(launch);
    const writtenBefore = filesHolding(shim.root, token);

    const given = await ranAsTheHostWould(command, launch.directory, report);

    expect(writtenBefore).toEqual([]);
    expect(filesHolding(shim.root, token)).toEqual([]);
    expect(given.CLAUDE_CODE_OAUTH_TOKEN).toBe(token);
    expect(given).not.toHaveProperty('COCKPIT_LIVE_TOKEN');
    expect(given).not.toHaveProperty('ANTHROPIC_BASE_URL');
    expect(given).not.toHaveProperty('ANTHROPIC_API_KEY');
  });

  it.each([
    ['carries no token', {}],
    ['carries another token', { COCKPIT_LIVE_TOKEN: 'sk-ant-oat01-another' }],
  ])('refuses a launch that %s, the value named nowhere', async (_title, environment) => {
    const { shim } = await reportingShim(live);

    const launching = shim.guarded(claudeCode()).launch(launchOf(shim, environment));

    await expect(launching).rejects.toThrow(
      /^The real agent is not started: the launch does not carry the run's token in COCKPIT_LIVE_TOKEN\.$/,
    );
  });
});
