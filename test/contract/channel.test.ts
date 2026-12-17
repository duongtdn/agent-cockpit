/**
 * @module-tag agent
 * These rows run the pinned agent alone, no code of the cockpit's: its
 * behavior, checked when the pin moves and before a push, not by CI's gate.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { AgentSession } from '../support/agent-session.ts';
import { type AgentChannel, channelOnReceiver } from '../support/channel-agent.ts';
import { cameTrue } from '../support/eventually.ts';
import { toolUse, turn } from '../support/fake-api/index.ts';
import type { ReceivedHook } from '../support/hooks/hook-receiver.ts';
import { createMcpDouble, type McpDouble } from '../support/mcp-double.ts';
import { PATIENCE } from '../support/patience.ts';
import type { LaunchOptions } from '../support/real-agent/runner.ts';
import { BYPASS_ACCEPTED } from './cockpit-harness.ts';
import { toolResults } from './confinement-probes.ts';
import {
  type ContractAgent,
  INTERRUPTED_FOR_TOOL_USE,
  startContractAgent,
  submitPrompt,
  toolResultsGiven,
  userTexts,
} from './harness.ts';

/**
 * The channel met by the agent alone: its own MCP server, configured as the
 * driver configures it (an `http` server named after the app, the launch's
 * bearer token, a timeout of 30 days, `--strict-mcp-config`), served on the
 * hooks' own address. What the agent does when it is signalled or
 * interrupted while a call blocks, what a person's ask rule shows, which
 * settings hide the channel and whether the agent contacts it then, and a
 * background task's call. The driver and the core rest on each; a
 * recording run keeps the payloads their unit tests read.
 */

const AWAIT_REVIEW = 'mcp__house__awaitReview';
const PUBLISH_MODEL = 'mcp__house__publishModel';
const SUMMARY = { summary: 'Two floors, four rooms.' };
const MODEL = { rooms: [{ name: 'Hall' }] };
const NO_SUCH_TOOL = 'No such tool available';

/** The person's settings sources, each a file the agent reads beside the session's. */
type Source = 'user' | 'project' | 'local';

/** Starts the agent with the channel allowed in the session's settings, as the driver allows it. */
async function channelAgent(): Promise<{ agent: ContractAgent; channel: AgentChannel }> {
  const agent = await startContractAgent({
    permissions: { allow: ['Bash', 'mcp__house'] },
    runner: { variables: { CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0' } },
  });
  return { agent, channel: channelOnReceiver(agent.hooks, agent.root) };
}

/** Writes the person's own settings in a source. */
function personsSettings(agent: ContractAgent, source: Source, settings: object): void {
  const file =
    source === 'user'
      ? join(agent.root, 'config', 'settings.json')
      : join(
          agent.workFolder,
          '.claude',
          source === 'project' ? 'settings.json' : 'settings.local.json',
        );
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, JSON.stringify(settings));
}

/** Launches a session with the channel; once `listed`, waits until the agent listed its tools. */
async function started(
  agent: ContractAgent,
  channel: AgentChannel,
  { listed = true, ...launch }: LaunchOptions & { listed?: boolean } = {},
): Promise<AgentSession> {
  const session = await agent.startNew({ ...launch, options: channel.launchOptions });
  await agent.hook('SessionStart');
  if (listed) {
    await agent.eventually(() =>
      expect(channel.log.some((entry) => entry.method === 'tools/list')).toBe(true),
    );
  }
  return session;
}

/** Has the model call `awaitReview`, and waits until the call reached the channel. */
async function blockingCall(agent: ContractAgent, channel: AgentChannel, session: AgentSession) {
  agent.api.script(turn(toolUse(AWAIT_REVIEW, SUMMARY)), turn('Reviewed.'));
  await submitPrompt(agent, session, 'ask for a review');
  await agent.eventually(() => expect(channel.calls()).toHaveLength(1));
  return channel.calls()[0] as (typeof channel.log)[number];
}

function refOf(entry: { params?: Record<string, unknown> } | undefined): unknown {
  return (entry?.params?._meta as Record<string, unknown> | undefined)?.['claudecode/toolUseId'];
}

/** The hooks received so far of an event. */
function received(agent: ContractAgent, event: string): ReceivedHook[] {
  return agent.hooks.received.filter((hook) => hook.event === event);
}

const allowOnce = {
  hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
};

/** The tool of the server of the test's own, as the agent names it. */
const PING = 'mcp__probe__ping';

/**
 * Starts the agent with a server of the test's own, its tools as given,
 * the session's permissions as given, the person's settings as given.
 */
async function probeAgent(
  permissions: object,
  tools: Parameters<typeof createMcpDouble>[0]['tools'],
  persons?: object,
): Promise<{ agent: ContractAgent; probe: McpDouble; launch: LaunchOptions }> {
  const agent = await startContractAgent({ permissions });
  if (persons !== undefined) personsSettings(agent, 'user', persons);
  const probe = createMcpDouble({ tools });
  agent.hooks.serveChannel(probe.handle);
  return {
    agent,
    probe,
    launch: { options: probe.launchOptions(agent.root, agent.hooks.address) },
  };
}

/** Launches a session in a mode, once the agent listed the server's tools. */
async function probing(
  agent: ContractAgent,
  probe: McpDouble,
  launch: LaunchOptions,
  permissionMode: string,
): Promise<AgentSession> {
  const session = await agent.startNew({ ...launch, permissionMode });
  await agent.hook('SessionStart');
  await agent.eventually(() => expect(probe.methods).toContain('tools/list'));
  return session;
}

/** How a call of the server's went: run with no ask, asked through its hook, or asked in the terminal alone. */
type CallOutcome = 'ran' | 'asked' | 'asked in the terminal alone';

/** Has the model call the server's tool, and tells how the call went. */
async function pingRuns(
  agent: ContractAgent,
  probe: McpDouble,
  session: AgentSession,
): Promise<CallOutcome> {
  agent.api.script(turn(toolUse(PING)), turn('Pinged.'));
  await submitPrompt(agent, session, 'ping it');
  const outcome = await agent.waitFor(
    'the call or its ask',
    Promise.race([
      probe.nextCall().then((call) => {
        call.answer('pong');
        return 'ran' as const;
      }),
      agent.hooks.next('PermissionRequest').then(() => 'asked' as const),
      agent.hooks.next('Notification').then(() => 'asked in the terminal alone' as const),
    ]),
  );
  if (outcome === 'ran') await agent.hook('Stop');
  return outcome;
}

it.each([
  ['default', 'ran'],
  ['acceptEdits', 'ran'],
  ['auto', 'ran'],
  ['dontAsk', 'ran'],
  ['bypassPermissions', 'ran'],
  ['plan', 'asked'],
] as const)(
  '56 — An allow rule mcp__<server> in --settings lets a tool with no annotations run with no ask in %s: %s',
  async (mode, expected) => {
    const { agent, probe, launch } = await probeAgent(
      { allow: ['mcp__probe'] },
      [{ name: 'ping' }],
      BYPASS_ACCEPTED,
    );
    const session = await probing(agent, probe, launch, mode);

    expect(await pingRuns(agent, probe, session)).toBe(expected);
  },
);

it.each([
  ['plan, with the allow rule', 'ran', { allow: ['mcp__probe'] }, 'plan'],
  ['plan, the annotation alone', 'asked in the terminal alone', {}, 'plan'],
  ['default, the annotation alone', 'asked', {}, 'default'],
] as const)(
  "57 — A tool annotated readOnlyHint: true, in %s: %s (in plan, the annotation alone sends the call to auto mode's server-side check, which the scripted API does not pass through, so the terminal asks with no PermissionRequest)",
  async (_title, expected, permissions, mode) => {
    const { agent, probe, launch } = await probeAgent(permissions, [
      { name: 'ping', annotations: { readOnlyHint: true } },
    ]);
    const session = await probing(agent, probe, launch, mode);

    expect(await pingRuns(agent, probe, session)).toBe(expected);
    if (expected === 'asked in the terminal alone') {
      expect(agent.hooks.received.map((hook) => hook.event)).not.toContain('PermissionRequest');
      await agent.eventually(async () =>
        expect(await session.screen()).toContain("Auto mode can't check actions in this session"),
      );
    }
  },
);

it.each([
  ['the server', 'mcp__probe', []],
  ['one of its tools', PING, ['pong']],
  ['every server', 'mcp__*', []],
] as const)(
  "58 — A person's deny rule on %s removes the tools it names from the agent's list, the --settings allow notwithstanding; a call of one fires no hook",
  async (_title, rule, listed) => {
    const { agent, probe, launch } = await probeAgent(
      { allow: ['mcp__probe'] },
      [{ name: 'ping' }, { name: 'pong' }],
      { permissions: { deny: [rule] } },
    );
    const session = await probing(agent, probe, launch, 'default');
    agent.api.script(turn('Hello.'));
    await submitPrompt(agent, session, 'hi');
    await agent.hook('Stop');
    agent.api.script(turn(toolUse(PING)), turn('Tried.'));
    await submitPrompt(agent, session, 'ping it');
    await agent.hook('Stop');

    // The agent tells the model its MCP tools by name, as deferred ones, in the turn after it listed them.
    const told = JSON.stringify(
      (await agent.waitFor("the ping prompt's request", agent.api.conversationRequest(2))).body,
    ).match(/mcp__probe__\w+/g);
    expect([...new Set(told)].sort()).toEqual(listed.map((tool) => `mcp__probe__${tool}`));
    expect(toolResults(agent.api)[0]?.text).toContain(NO_SUCH_TOOL);
    expect(
      agent.hooks.received.filter(
        (hook) =>
          ['PreToolUse', 'PermissionRequest'].includes(hook.event) &&
          hook.payload.tool_name === PING,
      ),
    ).toEqual([]);
    expect(probe.calls).toEqual([]);
  },
);

it(
  "167 — SIGTERM while a channel call blocks: the agent closes the call's connection with no notifications/cancelled, sends the same call once more on a new connection (the same claudecode/toolUseId), and exits within the bound; resumed, the model is given an is_error tool result for that call",
  async () => {
    const { agent, channel } = await channelAgent();
    const session = await started(agent, channel);
    const call = await blockingCall(agent, channel, session);
    const ref = refOf(call);

    const signalled = Date.now();
    await agent.end(session, 'SIGTERM');

    expect(Date.now() - signalled).toBeLessThan(PATIENCE.exit);
    expect(call.closedBy).toBe('agent');
    expect(channel.log.filter((entry) => entry.method === 'notifications/cancelled')).toEqual([]);
    expect(channel.calls().slice(1).map(refOf)).toEqual([ref]);

    agent.api.script(turn('Resumed.'));
    const resumed = await agent.resume(session.id, {
      prompt: 'go on',
      options: channel.launchOptions,
    });
    await agent.hook('Stop');
    expect(toolResultsGiven(agent.api).find(({ toolUseId }) => toolUseId === ref)).toMatchObject({
      isError: true,
    });
    await agent.end(resumed, 'SIGTERM');
  },
  PATIENCE.longContractTest,
);

it(
  "168 — Esc while a channel call blocks: notifications/cancelled names the call's id, the transcript records the interruption for tool use. 27 — Esc on a blocked MCP call sends notifications/cancelled",
  async () => {
    const { agent, channel } = await channelAgent();
    const session = await started(agent, channel);
    const call = await blockingCall(agent, channel, session);

    await session.press('Escape');

    await agent.eventually(() =>
      expect(
        channel.log.find((entry) => entry.method === 'notifications/cancelled')?.params,
      ).toMatchObject({
        requestId: call.id,
      }),
    );
    await agent.eventually(() => expect(userTexts(session)).toContain(INTERRUPTED_FOR_TOOL_USE));
    // Whether the agent then closes the call's connection is not the row's: 2.1.346 left it open,
    // 2.1.351 closes it, and the server settles the request `cancelled` either way.
  },
  PATIENCE.contractTest,
);

it(
  "169 — The person's ask rule on the channel: a PermissionRequest with its tool, input and mcp_server, the terminal's dialog naming the rule and its source, in default and in plan (readOnlyHint does not lift it); a session rule for the tool, remembered, spares no later ask",
  async () => {
    const { agent, channel } = await channelAgent();
    personsSettings(agent, 'user', { permissions: { ask: ['mcp__house'] } });
    agent.hooks.hold('PermissionRequest');
    const session = await started(agent, channel);
    agent.api.script(
      turn(toolUse(PUBLISH_MODEL, MODEL)),
      turn(toolUse(PUBLISH_MODEL, MODEL)),
      turn('Published twice.'),
    );
    await submitPrompt(agent, session, 'publish the model twice');

    const first = await agent.hook('PermissionRequest');
    expect(first.payload).toMatchObject({
      tool_name: PUBLISH_MODEL,
      tool_input: MODEL,
      mcp_server: { name: 'house' },
    });
    await agent.eventually(async () =>
      expect(await session.screen()).toContain('Rule mcp__house from user settings'),
    );
    first.answer({
      hookSpecificOutput: {
        hookEventName: 'PermissionRequest',
        decision: {
          behavior: 'allow',
          updatedPermissions: [
            {
              type: 'addRules',
              rules: [{ toolName: PUBLISH_MODEL }],
              behavior: 'allow',
              destination: 'session',
            },
          ],
        },
      },
    });
    const second = await agent.hook('PermissionRequest');
    expect(second.payload).toMatchObject({ tool_name: PUBLISH_MODEL });
    second.answer(allowOnce);
    await agent.hook('Stop');
    await agent.end(session, 'SIGTERM');

    const planned = await started(agent, channel, { permissionMode: 'plan' });
    agent.api.script(turn(toolUse(PUBLISH_MODEL, MODEL)), turn('Published.'));
    await submitPrompt(agent, planned, 'publish the model');
    const inPlan = await agent.hook('PermissionRequest');
    expect(inPlan.payload).toMatchObject({ tool_name: PUBLISH_MODEL, permission_mode: 'plan' });
    inPlan.answer(allowOnce);
    await agent.hook('Stop');
  },
  PATIENCE.longContractTest,
);

it.each([
  [
    'deniedMcpServers by name, in the user file',
    'user',
    { deniedMcpServers: [{ serverName: 'house' }] },
    'hidden',
  ],
  [
    'deniedMcpServers by name, in the project file',
    'project',
    { deniedMcpServers: [{ serverName: 'house' }] },
    'hidden',
  ],
  [
    'deniedMcpServers by name, in the local file',
    'local',
    { deniedMcpServers: [{ serverName: 'house' }] },
    'hidden',
  ],
  [
    'deniedMcpServers by a 127.0.0.1 URL pattern',
    'user',
    { deniedMcpServers: [{ serverUrl: 'http://127.0.0.1:*' }] },
    'hidden',
  ],
  [
    'an allowedMcpServers list naming another, in the user file',
    'user',
    { allowedMcpServers: [{ serverName: 'other' }] },
    'hidden',
  ],
  [
    'an allowedMcpServers list naming another, in the project file',
    'project',
    { allowedMcpServers: [{ serverName: 'other' }] },
    'hidden',
  ],
  [
    'deniedMcpServers by a localhost URL pattern, which does not match',
    'user',
    { deniedMcpServers: [{ serverUrl: 'http://localhost:*' }] },
    'served',
  ],
  [
    'a permission deny of the server',
    'user',
    { permissions: { deny: ['mcp__house'] } },
    'listed-then-left-out',
  ],
] as const)(
  '170 — What hides the channel: %s',
  async (_title, source, settings, outcome) => {
    const { agent, channel } = await channelAgent();
    personsSettings(agent, source, settings);
    const session = await started(agent, channel, { listed: outcome !== 'hidden' });
    agent.api.script(turn(toolUse(PUBLISH_MODEL, MODEL)), turn('Tried.'));

    await submitPrompt(agent, session, 'publish the model');
    await agent.hook('Stop');

    const [result] = toolResults(agent.api);
    if (outcome === 'served') {
      expect(result?.text).toContain('Delivered to the app.');
      return;
    }
    expect(result?.text).toContain(NO_SUCH_TOOL);
    expect(
      received(agent, 'PreToolUse').filter((hook) => hook.payload.tool_name === PUBLISH_MODEL),
    ).toEqual([]);
    if (outcome === 'hidden') expect(channel.log).toEqual([]);
    else
      expect(channel.log.map((entry) => entry.method)).toEqual(
        expect.arrayContaining(['initialize', 'tools/list']),
      );
  },
  PATIENCE.contractTest,
);

it(
  "171 — A background task's channel call: its PreToolUse carries agent_id, agent_type and tool_use_id, before the call, whose _meta claudecode/toolUseId is that id; one Esc on the idle box leaves the call; answered, the task's PostToolUse",
  async () => {
    const { agent, channel } = await channelAgent();
    const session = await started(agent, channel);
    const TASK = 'Ask the app for a review through its channel.';
    agent.api.scriptConversation(TASK, turn(toolUse(AWAIT_REVIEW, SUMMARY)), turn('Task done.'));
    agent.api.script(
      turn(
        toolUse('Agent', {
          description: 'Review',
          prompt: TASK,
          subagent_type: 'general-purpose',
          run_in_background: true,
        }),
      ),
      turn('Started a task.'),
      turn('Noted.'),
    );
    await submitPrompt(agent, session, 'start a task');
    await agent.eventually(() => expect(channel.calls()).toHaveLength(1));
    const call = channel.calls()[0];

    const pre = agent.hooks.received.findIndex(
      (hook) => hook.event === 'PreToolUse' && hook.payload.tool_name === AWAIT_REVIEW,
    );
    expect(pre).toBeGreaterThan(-1);
    expect(pre).toBeLessThan(call?.hooksBefore ?? -1);
    const payload = agent.hooks.received[pre]?.payload;
    expect(payload).toMatchObject({
      agent_id: expect.any(String),
      agent_type: 'general-purpose',
      tool_use_id: refOf(call),
    });
    await agent.eventually(() =>
      expect(received(agent, 'Stop').map((hook) => hook.payload.last_assistant_message)).toContain(
        'Started a task.',
      ),
    );

    await session.press('Escape');
    expect(
      await cameTrue(
        () =>
          channel.log.some((entry) => entry.method === 'notifications/cancelled') ||
          call?.closedBy === 'agent',
        PATIENCE.keyWithoutEffect,
      ),
    ).toBe(false);

    const [opened] = channel.told.filter(([sink]) => sink === 'requestOpened');
    const { id } = (opened?.[1] ?? { id: '' }) as { id: string };
    await channel.server.respond(id, { approved: true });
    await agent.eventually(() =>
      expect(
        received(agent, 'PostToolUse').find((hook) => hook.payload.tool_name === AWAIT_REVIEW)
          ?.payload.agent_id,
      ).toBe(payload?.agent_id),
    );
  },
  PATIENCE.longContractTest,
);
