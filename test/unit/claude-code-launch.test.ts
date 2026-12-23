import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agentConfigFolder } from '../../src/claude-code/conversations.ts';
import { claudeCode } from '../../src/claude-code/index.ts';
import { shellWord } from '../../src/claude-code/shell-word.ts';
import type { Launch } from '../../src/server/driver.ts';
import { isCockpitError } from '../../src/shared/cockpit-error.ts';

const TOKEN = 'k3Xq9-token-of-the-launch_0123456789abcdefABCDEF';
const CONVERSATION = '6f1c2f0e-3b1a-4c66-9d57-0a4b8a3e5c11';

let files: string;

beforeEach(() => {
  files = mkdtempSync(join(tmpdir(), 'cockpit-claude-code-'));
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(files, { recursive: true, force: true });
});

function launchOf(overrides: Partial<Launch> = {}): Launch {
  return {
    key: 'chapter-1',
    conversationId: CONVERSATION,
    directory: '/work/app',
    files,
    hooks: { url: 'http://127.0.0.1:4100', token: TOKEN },
    prompt: 'Explain a.ts',
    environment: {
      PATH: '/usr/bin:/bin',
      HOME: '/home/someone',
      LANG: 'C.UTF-8',
      CLAUDE_CONFIG_DIR: '/home/someone/.config/claude',
    },
    confinement: {
      stateRoots: ['/home/someone/.local/state/agent-cockpit'],
      appAddresses: [{ host: '127.0.0.1', port: 8765 }],
      listener: { host: '127.0.0.1', port: 4100 },
    },
    ...overrides,
  };
}

interface Settings {
  hooks: Record<string, { matcher?: string; hooks: Record<string, unknown>[] }[]>;
  permissions?: { allow?: string[]; ask?: string[]; deny: string[] };
  sandbox?: Record<string, unknown>;
}

function settingsOf(args: readonly string[]): Settings {
  const file = args[args.indexOf('--settings') + 1] as string;
  return JSON.parse(readFileSync(file, 'utf8'));
}

describe('a launch of Claude Code', () => {
  it('runs claude with the conversation, the settings and the mode, then the prompt after --', async () => {
    const command = await claudeCode({ permissionMode: 'acceptEdits' }).launch(launchOf());

    expect(command.command).toBe('claude');
    expect(command.args).toEqual([
      '--session-id',
      CONVERSATION,
      '--settings',
      join(files, 'settings.json'),
      '--permission-mode',
      'acceptEdits',
      '--',
      'Explain a.ts',
    ]);
  });

  it('resumes the conversation by its id, rather than start one, when the launch resumes', async () => {
    const { args } = await claudeCode().launch(launchOf({ resume: true }));

    expect(args.slice(0, 2)).toEqual(['--resume', CONVERSATION]);
    expect(args).not.toContain('--session-id');
  });

  it('passes the default mode when the app names none', async () => {
    const { args } = await claudeCode().launch(launchOf());

    expect(args.slice(4, 6)).toEqual(['--permission-mode', 'default']);
  });

  it('keeps a prompt that looks like options as the one word after --', async () => {
    const prompt = '--model opus -- /exit\nand more';
    const { args } = await claudeCode().launch(launchOf({ prompt }));

    expect(args.slice(-2)).toEqual(['--', prompt]);
  });

  it('gives no -- and no prompt to a session that waits for one', async () => {
    const { prompt: _, ...withoutPrompt } = launchOf();
    const { args } = await claudeCode().launch(withoutPrompt);

    expect(args).not.toContain('--');
    expect(args).toHaveLength(6);
  });

  it('names the model when the app does', async () => {
    const { args } = await claudeCode({ model: 'claude-sonnet-4-5' }).launch(launchOf());

    expect(args.slice(6, 8)).toEqual(['--model', 'claude-sonnet-4-5']);
  });

  it("loads the app's plugin from its folder, made absolute", async () => {
    const { args } = await claudeCode({ pluginDir: files }).launch(launchOf());

    expect(args.slice(6, 8)).toEqual(['--plugin-dir', files]);
  });

  it.each([
    [['user', 'project'], 'user,project'],
    [['local'], 'local'],
    [[], ''],
  ] as const)('reads only the sources of settings %j, as %j', async (settingSources, value) => {
    const { args } = await claudeCode({ settingSources }).launch(launchOf());

    expect(args.slice(6, 8)).toEqual(['--setting-sources', value]);
  });

  it("keeps MCP servers other than the cockpit's out when the app says so", async () => {
    const { args } = await claudeCode({ otherMcpServers: false }).launch(launchOf());

    expect(args.slice(6, 7)).toEqual(['--strict-mcp-config']);
  });

  it('writes every option before the prompt, in one order', async () => {
    const { args } = await claudeCode({
      model: 'opus',
      pluginDir: files,
      settingSources: ['user'],
      otherMcpServers: false,
    }).launch(launchOf());

    expect(args.slice(6)).toEqual([
      '--model',
      'opus',
      '--plugin-dir',
      files,
      '--setting-sources',
      'user',
      '--strict-mcp-config',
      '--',
      'Explain a.ts',
    ]);
  });

  it('writes no model, plugin, sources or strictness when the app names none', async () => {
    const { args } = await claudeCode({ otherMcpServers: true }).launch(launchOf());

    for (const option of ['--model', '--plugin-dir', '--setting-sources', '--strict-mcp-config']) {
      expect(args).not.toContain(option);
    }
  });

  it('gives no MCP servers of its own yet: no --mcp-config without a channel', async () => {
    const { args } = await claudeCode().launch(launchOf());

    expect(args).not.toContain('--mcp-config');
  });

  it("removes Claude Code's own variables from the environment, and keeps the rest", async () => {
    const environment = {
      PATH: '/usr/bin',
      CLAUDE_CONFIG_DIR: '/config',
      CLAUDECODE: '1',
      CLAUDE_CODE_ENTRYPOINT: 'cli',
      CLAUDE_CODE_SSE_PORT: '4242',
      ANTHROPIC_MODEL: 'sonnet',
      MY_CLAUDECODE_NOTE: 'kept',
    };

    const command = await claudeCode().launch(launchOf({ environment }));

    expect(command.environment).toEqual({
      PATH: '/usr/bin',
      CLAUDE_CONFIG_DIR: '/config',
      ANTHROPIC_MODEL: 'sonnet',
      MY_CLAUDECODE_NOTE: 'kept',
    });
  });

  it('puts the token on no command line and in no variable', async () => {
    const command = await claudeCode().launch(launchOf());

    expect(JSON.stringify([command.command, command.args, command.environment])).not.toContain(
      TOKEN,
    );
    expect(settingsOf(command.args).hooks.SessionStart?.[0]?.hooks[0]?.command).not.toContain(
      TOKEN,
    );
  });

  it('writes its files in the session folder, readable by the app user alone', async () => {
    await claudeCode().launch(launchOf());

    expect(readdirSync(files).sort()).toEqual(['hook-address.json', 'settings.json']);
    for (const file of readdirSync(files)) {
      expect(statSync(join(files, file)).mode & 0o777).toBe(0o600);
    }
  });

  it('writes the files anew at every launch, with the new token', async () => {
    const driver = claudeCode();
    await driver.launch(launchOf());
    const { args } = await driver.launch(
      launchOf({ hooks: { url: 'http://127.0.0.1:4100', token: 'second' } }),
    );

    expect(readdirSync(files).sort()).toEqual(['hook-address.json', 'settings.json']);
    expect(JSON.stringify(settingsOf(args))).toContain('Bearer second');
    expect(JSON.stringify(settingsOf(args))).not.toContain(TOKEN);
  });
});

describe('a launch with a channel', () => {
  const CHANNEL = {
    server: 'house',
    url: 'http://127.0.0.1:4000/channel',
    messages: ['publishModel', 'awaitReview'],
  } as const;

  /** The MCP configuration a launch names with --mcp-config. */
  function mcpConfigOf(args: readonly string[]): unknown {
    return JSON.parse(readFileSync(args[args.indexOf('--mcp-config') + 1] as string, 'utf8'));
  }

  it("writes the channel's server in mcp.json: http, its URL, the launch's token, a timeout of 30 days", async () => {
    const { args } = await claudeCode().launch(launchOf({ channel: CHANNEL }));

    expect(args[args.indexOf('--mcp-config') + 1]).toBe(join(files, 'mcp.json'));
    expect(mcpConfigOf(args)).toEqual({
      mcpServers: {
        house: {
          type: 'http',
          url: 'http://127.0.0.1:4000/channel',
          headers: { Authorization: `Bearer ${TOKEN}` },
          timeout: 2_592_000_000,
        },
      },
    });
  });

  it('writes mcp.json readable by the app user alone, as its settings', async () => {
    await claudeCode().launch(launchOf({ channel: CHANNEL }));

    expect(statSync(join(files, 'mcp.json')).mode & 0o777).toBe(0o600);
  });

  it.each([false, true])(
    'names mcp.json before the prompt, and before --strict-mcp-config, other MCP servers %s',
    async (otherMcpServers) => {
      const { args } = await claudeCode({ otherMcpServers }).launch(launchOf({ channel: CHANNEL }));

      const at = args.indexOf('--mcp-config');
      expect(at).toBeGreaterThan(-1);
      expect(at).toBeLessThan(args.indexOf('--'));
      if (!otherMcpServers) expect(at).toBeLessThan(args.indexOf('--strict-mcp-config'));
    },
  );

  it('keeps a long channel call from going to the background, whatever the app’s environment said', async () => {
    const environment = { ...launchOf().environment, CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '5000' };

    const command = await claudeCode().launch(launchOf({ channel: CHANNEL, environment }));

    expect(command.environment.CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS).toBe('0');
  });

  it("allows the channel's server in the settings", async () => {
    const { args } = await claudeCode().launch(launchOf({ channel: CHANNEL }));

    expect(settingsOf(args).permissions?.allow).toContain('mcp__house');
  });

  it('launches as before without a channel: no mcp.json, no --mcp-config, no variable, no allow of it', async () => {
    const command = await claudeCode().launch(launchOf());

    expect(readdirSync(files)).not.toContain('mcp.json');
    expect(command.args).not.toContain('--mcp-config');
    expect(command.environment).not.toHaveProperty('CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS');
    expect(JSON.stringify(settingsOf(command.args).permissions)).not.toContain('mcp__');
    expect('channelDenied' in command).toBe(false);
  });

  it('keeps the channel out of the launch settings a restart compares: the channel is every launch’s', async () => {
    const driver = claudeCode({ permissionMode: 'acceptEdits' });
    const before = driver.launchSettings();
    await driver.launch(launchOf({ channel: CHANNEL }));

    expect(driver.launchSettings()).toEqual(before);
    expect(JSON.stringify(before)).not.toMatch(/house|mcp__|channel/);
  });

  describe('the denials it reports', () => {
    let config: string;

    beforeEach(() => {
      config = mkdtempSync(join(tmpdir(), 'cockpit-channel-config-'));
    });

    afterEach(() => rmSync(config, { recursive: true, force: true }));

    const withConfig = () => ({ ...launchOf().environment, CLAUDE_CONFIG_DIR: config });

    it("carries the person's denial of the channel, from their settings file", async () => {
      writeFileSync(
        join(config, 'settings.json'),
        JSON.stringify({ deniedMcpServers: [{ serverName: 'house' }] }),
      );

      const command = await claudeCode().launch(
        launchOf({ channel: CHANNEL, environment: withConfig() }),
      );

      expect(command.channelDenied).toEqual([
        {
          source: 'user',
          file: join(config, 'settings.json'),
          rule: 'deniedMcpServers {"serverName":"house"}',
          messages: 'all',
        },
      ]);
    });

    it('carries none when nothing denies it', async () => {
      const command = await claudeCode().launch(
        launchOf({ channel: CHANNEL, environment: withConfig() }),
      );

      expect('channelDenied' in command).toBe(false);
    });

    it("carries a job's own deny of the channel as the app's, with no file", async () => {
      const command = await claudeCode().launch(
        launchOf({
          channel: CHANNEL,
          environment: withConfig(),
          part: { permissions: { deny: ['mcp__house'] } },
        }),
      );

      expect(command.channelDenied).toEqual([
        { source: 'app', rule: 'permissions.deny "mcp__house"', messages: 'all' },
      ]);
      expect('file' in (command.channelDenied?.[0] ?? {})).toBe(false);
    });
  });
});

describe('the settings of a launch', () => {
  it('post every hook the driver reads but SessionStart to the hooks path, with the token', async () => {
    const { args } = await claudeCode().launch(launchOf());
    const { hooks } = settingsOf(args);
    const httpHook = {
      type: 'http',
      url: 'http://127.0.0.1:4100/hooks',
      headers: { Authorization: `Bearer ${TOKEN}` },
    };

    const httpEvents = [
      'UserPromptSubmit',
      'PostToolUse',
      'Stop',
      'StopFailure',
      'PreCompact',
      'PostCompact',
      'SubagentStart',
      'SubagentStop',
      'SessionEnd',
      'PostToolUseFailure',
      'PostToolBatch',
      'Notification',
      'ElicitationResult',
    ];

    expect(Object.keys(hooks).sort()).toEqual(
      ['SessionStart', 'PermissionRequest', 'PreToolUse', 'Elicitation', ...httpEvents].sort(),
    );
    for (const event of httpEvents) {
      expect(hooks[event]).toEqual([{ hooks: [httpHook] }]);
    }
    // A permission's hook is held until a person answers it: 30 days, the only bound the agent keeps.
    expect(hooks.PermissionRequest).toEqual([{ hooks: [{ ...httpHook, timeout: 2_592_000 }] }]);
    // A question in dontAsk is held on its PreToolUse until the app answers it: the same bound.
    expect(hooks.PreToolUse).toEqual([{ hooks: [{ ...httpHook, timeout: 2_592_000 }] }]);
    // An MCP server's input request is held for the app's answer: the same bound.
    expect(hooks.Elicitation).toEqual([{ hooks: [{ ...httpHook, timeout: 2_592_000 }] }]);
  });

  it('post under a hook address given with a trailing slash too', async () => {
    const { args } = await claudeCode().launch(
      launchOf({ hooks: { url: 'http://127.0.0.1:4100/agent/', token: TOKEN } }),
    );

    expect(settingsOf(args).hooks.Stop?.[0]?.hooks[0]?.url).toBe(
      'http://127.0.0.1:4100/agent/hooks',
    );
  });

  it('run SessionStart as a command: this Node, the hook program, the address file', async () => {
    const { args } = await claudeCode().launch(launchOf());
    const [group] = settingsOf(args).hooks.SessionStart ?? [];
    const command = group?.hooks[0]?.command as string;
    const words = execFileSync('/bin/sh', ['-c', `printf '%s\\n' ${command}`], { encoding: 'utf8' })
      .trimEnd()
      .split('\n');

    expect(group?.hooks).toEqual([{ type: 'command', command }]);
    expect(words).toEqual([
      process.execPath,
      expect.stringMatching(/claude-code\/session-start-hook\.ts$/),
      join(files, 'hook-address.json'),
    ]);
    expect(JSON.parse(readFileSync(words[2] as string, 'utf8'))).toEqual({
      url: 'http://127.0.0.1:4100/hooks',
      token: TOKEN,
    });
  });

  it("carry the app's permission rules, the confinement's denies after them", async () => {
    const permissions = { allow: ['Read'], deny: ['WebFetch'] };

    expect(
      settingsOf((await claudeCode({ permissions }).launch(launchOf())).args).permissions,
    ).toEqual({
      allow: ['Read'],
      deny: [
        'WebFetch',
        'Read(//home/someone/.local/state/agent-cockpit/**)',
        'Edit(//home/someone/.local/state/agent-cockpit/**)',
        'Edit(//**/.claude/settings.json)',
        'Edit(//**/.claude/settings.local.json)',
        'Edit(//**/.mcp.json)',
        'Edit(//**/.claude/hooks/**)',
        'Edit(//**/.claude/agents/**)',
        'Edit(//**/.claude/skills/**)',
        'Edit(//home/someone/.config/claude/settings.json)',
        'Edit(//home/someone/.config/claude/.config.json)',
        'Edit(//home/someone/.config/claude/.claude*.json)',
        'Edit(//home/someone/.claude*.json)',
        'Edit(//home/someone/.config/claude/plugins/**)',
        'Edit(//home/someone/.config/claude/agents/**)',
        'Edit(//home/someone/.config/claude/skills/**)',
      ],
    });
  });
});

describe("a launch of a job's driver part", () => {
  const app = {
    permissionMode: 'acceptEdits',
    permissions: { allow: ['Read'], deny: ['WebFetch'] },
    model: 'claude-sonnet-4-5',
  } as const;

  it("runs in the part's mode, with the part's model, over the app's", async () => {
    const { args } = await claudeCode(app).launch(
      launchOf({ part: claudeCode.job({ permissionMode: 'dontAsk', model: 'claude-haiku-4-5' }) }),
    );

    expect(args.slice(4, 8)).toEqual([
      '--permission-mode',
      'dontAsk',
      '--model',
      'claude-haiku-4-5',
    ]);
  });

  it("keeps the app's mode and model where the part sets none", async () => {
    const { args } = await claudeCode(app).launch(launchOf({ part: claudeCode.job({}) }));

    expect(args.slice(4, 8)).toEqual([
      '--permission-mode',
      'acceptEdits',
      '--model',
      'claude-sonnet-4-5',
    ]);
  });

  it("names the part's model where the app names none", async () => {
    const { args } = await claudeCode().launch(
      launchOf({ part: claudeCode.job({ model: 'claude-haiku-4-5' }) }),
    );

    expect(args.slice(6, 8)).toEqual(['--model', 'claude-haiku-4-5']);
  });

  it("adds the part's rules to the app's, the confinement's denies after both", async () => {
    const { args } = await claudeCode(app).launch(
      launchOf({
        part: claudeCode.job({ permissions: { ask: ['Bash'], deny: ['Edit(/src/**)'] } }),
      }),
    );
    const permissions = settingsOf(args).permissions;

    expect(permissions?.allow).toEqual(['Read']);
    expect(permissions?.ask).toEqual(['Bash']);
    expect(permissions?.deny.slice(0, 3)).toEqual([
      'WebFetch',
      'Edit(/src/**)',
      'Read(//home/someone/.local/state/agent-cockpit/**)',
    ]);
  });
});

describe('what a launch never writes', () => {
  it.each(['default', 'bypassPermissions'] as const)(
    "no answer to a start-up dialog and no environment, in %s: the person answers, and their settings' env applies",
    async (permissionMode) => {
      const { args } = await claudeCode({ permissionMode, acceptOpenNetwork: true }).launch(
        launchOf(),
      );
      const settings = settingsOf(args);

      expect(Object.keys(settings).sort()).toEqual([
        'editorMode',
        'hooks',
        'permissions',
        'sandbox',
      ]);
      expect(JSON.stringify(settings)).not.toMatch(
        /skipDangerousModePermissionPrompt|hasTrustDialogAccepted|hasCompletedOnboarding|"env"/,
      );
    },
  );
});

describe('shell words', () => {
  it.each(['/plain/path', "/it's here/a b", "''", '$HOME `x` "y" \\z'])(
    'keep %j as it is',
    (word) => {
      const printed = execFileSync('/bin/sh', ['-c', `printf '%s' ${shellWord(word)}`], {
        encoding: 'utf8',
      });

      expect(printed).toBe(word);
    },
  );
});

describe("the driver's other parts", () => {
  it('refuses options that do not fit, as invalid-options', () => {
    let refusal: unknown;
    try {
      claudeCode({ model: '' });
    } catch (error) {
      refusal = error;
    }

    expect(isCockpitError(refusal, 'invalid-options')).toBe(true);
  });

  it('sends ESC CR for Shift+Enter, its one terminal key', () => {
    expect(claudeCode().terminalKeys).toEqual([
      { key: 'Enter', modifiers: ['shift'], send: '\x1b\r' },
    ]);
  });

  it('says why a silent start cannot be observed in terms of its hooks', () => {
    expect(claudeCode().silentStartCause).toMatch(/SessionStart hook/);
  });

  it.each(['default', 'dontAsk'] as const)(
    'counts a session in %s as confined: its commands ask or are refused beyond the allow-list (contract 80, 81), its file tools ask or refuse before a write',
    (permissionMode) => {
      expect(claudeCode({ permissionMode }).networkOf()).toEqual({ reach: 'confined' });
      expect(claudeCode({ permissionMode, acceptOpenNetwork: true }).networkOf()).toEqual({
        reach: 'confined',
      });
    },
  );

  it('keeps the network of a session in the default mode to the allow-list', () => {
    expect(claudeCode().networkOf()).toEqual({ reach: 'confined' });
  });

  it.each(['acceptEdits', 'plan', 'auto', 'bypassPermissions'] as const)(
    'counts a session in %s as open, naming the mode, accepted only when the app says so',
    (permissionMode) => {
      const refused = claudeCode({ permissionMode }).networkOf();
      const accepted = claudeCode({ permissionMode, acceptOpenNetwork: true }).networkOf();

      expect(refused).toEqual({
        reach: 'open',
        accepted: false,
        reason: expect.stringContaining(permissionMode),
      });
      expect(refused).toMatchObject({ reason: expect.stringContaining('acceptOpenNetwork') });
      expect(accepted).toEqual({ ...refused, accepted: true });
    },
  );

  it('counts a session in acceptEdits as open for its writes alone: its file tools write in the work folder unasked, its network asks (contract 80)', () => {
    const { reason } = claudeCode({ permissionMode: 'acceptEdits' }).networkOf() as {
      reason: string;
    };

    expect(reason).toMatch(/without asking the person/);
    expect(reason).toMatch(/work folder/);
    expect(reason).toMatch(/outside the sandbox/);
    expect(reason).not.toMatch(/allowed_domains|reaches the network/);
  });

  it('counts a session in plan as open for its network alone: its file tools write nothing', () => {
    const { reason } = claudeCode({ permissionMode: 'plan' }).networkOf() as { reason: string };

    expect(reason).toMatch(/allowed_domains/);
    expect(reason).not.toMatch(/file tools/);
  });

  it.each(['auto', 'bypassPermissions'] as const)(
    'counts a session in %s as open for both its network and its writes, saying each',
    (permissionMode) => {
      const { reason } = claudeCode({ permissionMode }).networkOf() as { reason: string };

      expect(reason).toMatch(/network/);
      expect(reason).toMatch(/file tools/);
      expect(reason).toMatch(/outside the sandbox/);
      expect(reason.match(/acceptOpenNetwork/g)).toHaveLength(1);
    },
  );

  it.each(['plan', 'auto'] as const)(
    'says what was measured of a session in %s: a command that names a host in allowed_domains reaches it once approved, with no ask of the network (contract 82)',
    (permissionMode) => {
      const { reason } = claudeCode({ permissionMode }).networkOf() as { reason: string };

      expect(reason).toMatch(/allowed_domains/);
      expect(reason).toMatch(/measured|seen/);
      expect(reason).not.toMatch(/not known/);
    },
  );
});

describe('the modes a session goes on in after a plan approved into them', () => {
  it.each(['default', 'acceptEdits', 'auto', 'dontAsk'] as const)(
    "are the agent's own, %s among them, each with the reach of a session launched in it",
    (permissionMode) => {
      for (const acceptOpenNetwork of [false, true]) {
        expect(claudeCode({ acceptOpenNetwork }).modeAfterPlan(permissionMode)).toEqual(
          claudeCode({ permissionMode, acceptOpenNetwork }).networkOf(),
        );
      }
    },
  );

  it.each(['plan', 'bypassPermissions', 'turbo'])(
    'leave out %s, which the agent ignores after a plan (contract 149)',
    (mode) => {
      expect(claudeCode().modeAfterPlan(mode)).toBeUndefined();
    },
  );
});

describe("the network of a session that runs a job's driver part", () => {
  it("is the part's mode's, which replaces the app's", () => {
    const confined = claudeCode({ permissionMode: 'bypassPermissions' });
    const open = claudeCode();

    expect(confined.networkOf({ permissionMode: 'default' })).toEqual({ reach: 'confined' });
    expect(open.networkOf({ permissionMode: 'bypassPermissions' })).toEqual(
      claudeCode({ permissionMode: 'bypassPermissions' }).networkOf(),
    );
  });

  it("is the app's mode's when the part sets none, the app's acceptance holding", () => {
    const accepted = claudeCode({ permissionMode: 'auto', acceptOpenNetwork: true });

    expect(accepted.networkOf({ model: 'sonnet' })).toEqual(accepted.networkOf());
    expect(accepted.networkOf({ permissionMode: 'plan' })).toMatchObject({
      reach: 'open',
      accepted: true,
    });
  });
});

describe('whether a conversation can resume', () => {
  /** The conversation of a session launched with this configuration folder, in `/work/app`. */
  function launchedWith(configFolder: string, directory = '/work/app') {
    return {
      conversationId: CONVERSATION,
      directory,
      environment: { HOME: '/home/someone', CLAUDE_CONFIG_DIR: configFolder },
    };
  }

  beforeEach(() => {
    // The server's own, which the app may hide from its sessions: never where the agent looked.
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(files, 'the-servers-own'));
  });

  it('is whether its transcript exists, in any project folder of the configuration folder it was launched with', async () => {
    const project = join(files, 'projects', '-elsewhere-app');
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, 'not-a-folder.jsonl'), '');
    const driver = claudeCode();

    expect(await driver.canResume(launchedWith(files))).toBe(false);
    writeFileSync(join(project, `${CONVERSATION}.jsonl`), '{}\n');
    expect(await driver.canResume(launchedWith(files))).toBe(true);
  });

  it('is whether its transcript exists in the project folder Claude Code names after the work folder', async () => {
    const project = join(files, 'projects', '-work-my-app-v2');
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, `${CONVERSATION}.jsonl`), '{}\n');

    expect(await claudeCode().canResume(launchedWith(files, '/work/my_app.v2'))).toBe(true);
  });

  it('is false when the agent keeps no conversation at all', async () => {
    expect(await claudeCode().canResume(launchedWith(join(files, 'never-ran')))).toBe(false);
  });

  it('fails when the configuration folder cannot be read', async () => {
    writeFileSync(join(files, 'projects'), '');

    await expect(claudeCode().canResume(launchedWith(files))).rejects.toThrow(/ENOTDIR/);
  });

  it("is looked up in CLAUDE_CONFIG_DIR, else in .claude of the agent's home", () => {
    expect(agentConfigFolder({ CLAUDE_CONFIG_DIR: '/config' })).toBe('/config');
    expect(agentConfigFolder({ CLAUDE_CONFIG_DIR: '', HOME: '/home/someone' })).toBe(
      '/home/someone/.claude',
    );
    expect(agentConfigFolder({})).toBe(join(homedir(), '.claude'));
  });
});
