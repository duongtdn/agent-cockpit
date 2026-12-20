/**
 * @module-tag agent
 * These rows run the pinned agent alone, no code of the cockpit's: its
 * behavior, checked when the pin moves and before a push, not by CI's gate.
 */
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { AgentSession } from '../support/agent-session.ts';
import {
  callsCancelled,
  ELICIT_SERVER,
  elicitAnswers,
  elicitationReply,
  elicitServerOf,
  giveUp,
  PLUGIN_ROOT,
  serverListed,
} from '../support/elicitations.ts';
import { cameTrue } from '../support/eventually.ts';
import { pacedTurn, type ScriptedAnswer, toolUse, turn } from '../support/fake-api/index.ts';
import type { ReceivedHook } from '../support/hooks/hook-receiver.ts';
import { PATIENCE } from '../support/patience.ts';
import type { LaunchOptions } from '../support/real-agent/runner.ts';
import { toolResults } from './confinement-probes.ts';
import {
  anyInterruption,
  form,
  goneOf,
  hookRunning,
  interruptionForToolUse,
  pressOnDialog,
  recordedIn,
  rewindMenu,
  type ScreenSignal,
  type SignalArgs,
  shows,
  untilRecorded,
  untilShows,
  url,
} from './dialog-keys.ts';
import { acceptFlat, cancelByEsc, decline } from './form-keys.ts';
import { type ContractAgent, startContractAgent, submitPrompt } from './harness.ts';

/**
 * An MCP server's input request (an elicitation), met by the agent alone:
 * what its hooks carry and when, which reply of the `Elicitation` hook
 * answers it, what the terminal shows while the hook holds and once it
 * lets go, what each answer and key in the terminal fires, and the edges —
 * a server that gives up, a schema outside MCP's forms, a plugin's server.
 * The driver reads these payloads, and a recording run keeps them for its
 * unit tests.
 */

/** The server's form tool, which asks for a roof. */
const ROOF_TOOL = 'mcp__elicit__choose_roof';

/** Starts the agent with the person's MCP server that elicits, its tools allowed. */
function elicitingAgent(): Promise<ContractAgent> {
  return startContractAgent({
    permissions: { allow: ['mcp__elicit'] },
    runner: { mcpServers: elicitServerOf },
  });
}

/** Launches a session and waits until the agent listed the server's tools. */
async function startedSession(
  agent: ContractAgent,
  options?: LaunchOptions,
): Promise<AgentSession> {
  const session = await agent.startNew(options);
  await agent.hook('SessionStart');
  await agent.eventually(() => expect(serverListed(agent.root)).toBe(true));
  return session;
}

/**
 * Has the model call one of the server's tools, then answer with `after`
 * (none for a turn an Esc stops); gives the `Elicitation` hook.
 */
async function called(
  agent: ContractAgent,
  session: AgentSession,
  tool: string,
  after: readonly ScriptedAnswer[] = [turn('After the form.')],
): Promise<ReceivedHook> {
  agent.api.script(turn(toolUse(tool, {})), ...after);
  await submitPrompt(agent, session, `call ${tool}`);
  return agent.hook('Elicitation');
}

/** Gives the hooks received so far of an event. */
function received(agent: ContractAgent, event: string): ReceivedHook[] {
  return agent.hooks.received.filter((hook) => hook.event === event);
}

/** Waits until the session's terminal shows a text of the test's own (the address its server scripted). */
function untilShown(agent: ContractAgent, session: AgentSession, text: string): Promise<void> {
  return agent.eventually(async () => expect(await session.screen()).toContain(text));
}

/** Waits until the session's terminal shows a signal, the agent's own step bounding it. */
function untilSignal(
  agent: ContractAgent,
  session: AgentSession,
  signal: ScreenSignal,
  args?: SignalArgs,
): Promise<string> {
  return untilShows(session, signal, args, agent.eventually);
}

/** Waits until the session's terminal no longer shows a signal. */
function untilGone(
  agent: ContractAgent,
  session: AgentSession,
  signal: ScreenSignal,
): Promise<void> {
  return agent.eventually(async () => expect(shows(await session.screen(), signal)).toBe(false));
}

/** Whether a signal shows on the session's terminal at some point within a bound: an absence has no sign to wait for. */
function shownWithin(
  session: AgentSession,
  signal: ScreenSignal,
  ms: number,
  args?: SignalArgs,
): Promise<boolean> {
  return cameTrue(async () => shows(await session.screen(), signal, args), ms);
}

/** The Notifications' types the agent sent from a point on. */
function notificationsSince(agent: ContractAgent, from: number): unknown[] {
  return received(agent, 'Notification')
    .slice(from)
    .map((hook) => hook.payload.notification_type);
}

it(
  "60 — Held: the Elicitation hook carries prompt_id, mcp_server_name, message, mode form and requested_schema, no tool_use_id; the terminal shows the hook running and no form, and no Notification while held; the reply accept with content, decline, cancel each reach the server (cancel with content {}), and no ElicitationResult follows the hook's answer",
  async () => {
    const agent = await elicitingAgent();
    agent.hooks.hold('Elicitation');
    const session = await startedSession(agent);
    const notificationsBefore = received(agent, 'Notification').length;

    const asked = await called(agent, session, ROOF_TOOL);
    const pre = received(agent, 'PreToolUse').at(-1);
    expect(pre?.payload).toMatchObject({
      tool_name: ROOF_TOOL,
      mcp_server: { name: 'elicit', source: 'user' },
    });
    expect(asked.payload).toMatchObject({
      mcp_server_name: 'elicit',
      message: 'Which roof should the house have?',
      mode: 'form',
      requested_schema: {
        type: 'object',
        properties: {
          roof: {
            type: 'string',
            title: 'Roof',
            description: 'The roof',
            enum: ['flat', 'pitched'],
          },
        },
        required: ['roof'],
      },
    });
    expect(asked.payload.prompt_id).toEqual(expect.any(String));
    expect(asked.payload).not.toHaveProperty('tool_use_id');
    await untilSignal(agent, session, hookRunning, { event: 'Elicitation' });
    expect(await shownWithin(session, form, PATIENCE.heldAskNotification)).toBe(false);
    expect(notificationsSince(agent, notificationsBefore)).toEqual([]);

    asked.answer(elicitationReply('accept', { roof: 'pitched' }));
    await agent.hook('Stop');
    expect(elicitAnswers(agent.root)).toEqual([{ action: 'accept', content: { roof: 'pitched' } }]);
    expect(toolResults(agent.api).at(-1)?.text).toContain('pitched');

    (await called(agent, session, ROOF_TOOL)).answer(elicitationReply('decline'));
    await agent.hook('Stop');
    (await called(agent, session, ROOF_TOOL)).answer(elicitationReply('cancel'));
    await agent.hook('Stop');
    expect(elicitAnswers(agent.root).slice(1)).toEqual([
      { action: 'decline' },
      { action: 'cancel', content: {} },
    ]);
    expect(received(agent, 'ElicitationResult')).toEqual([]);
  },
  PATIENCE.longContractTest,
);

it(
  "60 — Held: a URL request carries url and elicitation_id, no requested_schema, and an accept with no content reaches the server; a form's accept with a value not offered and a field not in the form reaches the server unchanged",
  async () => {
    const agent = await elicitingAgent();
    agent.hooks.hold('Elicitation');
    const session = await startedSession(agent);

    const link = await called(agent, session, 'mcp__elicit__open_link');
    expect(link.payload).toMatchObject({
      mcp_server_name: 'elicit',
      mode: 'url',
      message: 'Open the page to connect your account.',
      url: 'https://example.com/connect?state=abc',
      elicitation_id: 'elic-url-1',
    });
    expect(link.payload).not.toHaveProperty('requested_schema');
    link.answer(elicitationReply('accept'));
    await agent.hook('Stop');

    (await called(agent, session, ROOF_TOOL)).answer(
      elicitationReply('accept', { roof: 'round', extra: 1 }),
    );
    await agent.hook('Stop');
    expect(elicitAnswers(agent.root)).toEqual([
      { action: 'accept' },
      { action: 'accept', content: { roof: 'round', extra: 1 } },
    ]);
  },
  PATIENCE.longContractTest,
);

it(
  '60 — Held: no reply stops the turn: continue false alone is no decision (the form shows), and cancel with continue false cancels the form while the turn goes on to Stop',
  async () => {
    const agent = await elicitingAgent();
    agent.hooks.hold('Elicitation');
    const session = await startedSession(agent);

    (await called(agent, session, ROOF_TOOL)).answer({
      continue: false,
      stopReason: 'Stopped by the app.',
    });
    await untilSignal(agent, session, form);
    await cancelByEsc(session);
    await agent.hook('Stop');

    (await called(agent, session, ROOF_TOOL)).answer({
      ...elicitationReply('cancel'),
      continue: false,
      stopReason: 'Stopped by the app.',
    });
    await agent.hook('Stop');
    expect(elicitAnswers(agent.root).at(-1)).toEqual({ action: 'cancel', content: {} });
    expect(toolResults(agent.api).at(-1)?.text).toContain('cancel');
  },
  PATIENCE.longContractTest,
);

it(
  '60 — Held: Esc stops the turn (the marker for tool use, no Stop) and closes the hook, the server told its call is cancelled; no form shows after',
  async () => {
    const agent = await elicitingAgent();
    agent.hooks.hold('Elicitation');
    const session = await startedSession(agent);

    const held = await called(agent, session, ROOF_TOOL, []);
    await untilSignal(agent, session, hookRunning, { event: 'Elicitation' });
    await session.press('Escape');
    await untilRecorded(session, interruptionForToolUse, agent.eventually);
    await agent.eventually(() => expect(callsCancelled(agent.root)).toBe(1));
    await agent.eventually(() => expect(held.isOpen()).toBe(false));

    expect(await shownWithin(session, form, PATIENCE.keyWithoutEffect)).toBe(false);
    expect(received(agent, 'Stop')).toEqual([]);
  },
  PATIENCE.longContractTest,
);

it(
  "153 — Let go: the form shows in the terminal, then Notification elicitation_dialog (no permission_prompt); the person's Accept with a value, Decline and Esc each fire ElicitationResult (action, content on accept), the server given the same, and the turn goes on",
  async () => {
    const agent = await elicitingAgent();
    const session = await startedSession(agent);
    const notificationsBefore = received(agent, 'Notification').length;

    await called(agent, session, ROOF_TOOL);
    await untilSignal(agent, session, form);
    for (;;) {
      const told = await agent.hook('Notification');
      if (told.payload.notification_type === 'elicitation_dialog') break;
    }
    expect(notificationsSince(agent, notificationsBefore)).not.toContain('permission_prompt');
    await acceptFlat(session);
    const accepted = await agent.hook('ElicitationResult');
    expect(accepted.payload).toMatchObject({
      mcp_server_name: 'elicit',
      mode: 'form',
      action: 'accept',
      content: { roof: 'flat' },
    });
    expect(accepted.payload.prompt_id).toEqual(expect.any(String));
    await agent.hook('Stop');

    await called(agent, session, ROOF_TOOL);
    await untilSignal(agent, session, form);
    await decline(session);
    expect((await agent.hook('ElicitationResult')).payload).toMatchObject({ action: 'decline' });
    await agent.hook('Stop');

    await called(agent, session, ROOF_TOOL);
    await untilSignal(agent, session, form);
    await cancelByEsc(session);
    expect((await agent.hook('ElicitationResult')).payload).toMatchObject({ action: 'cancel' });
    await agent.hook('Stop');
    expect(elicitAnswers(agent.root)).toEqual([
      { action: 'accept', content: { roof: 'flat' } },
      { action: 'decline' },
      { action: 'cancel' },
    ]);
  },
  PATIENCE.longContractTest,
);

it(
  '153 — Let go: Ctrl+C on the form changes nothing; Esc on the form, then Esc once ElicitationResult came, stops the turn: one interruption marker, of tool use or plain, as the Esc meets the call still open or its result taken',
  async () => {
    const agent = await elicitingAgent();
    const session = await startedSession(agent);

    // The reply after the form keeps the turn going should the Esc come once it is asked for; an
    // Esc that comes before stops the turn without it: nothing is scripted after it in this session.
    const slow = pacedTurn(
      turn('A slow answer after the form, written a few words at a time. '.repeat(8)),
      { pieceLength: 6, gapMs: 200 },
    );
    await called(agent, session, ROOF_TOOL, [slow]);
    await untilSignal(agent, session, form);
    await session.press('C-c');
    expect(
      await cameTrue(async () => !shows(await session.screen(), form), PATIENCE.keyWithoutEffect),
    ).toBe(false);
    await cancelByEsc(session);
    await agent.hook('ElicitationResult');
    await session.press('Escape');
    await untilRecorded(session, anyInterruption, agent.eventually);

    expect(recordedIn(session, anyInterruption)).toHaveLength(1);
    expect(received(agent, 'Stop')).toEqual([]);
  },
  PATIENCE.longContractTest,
);

it(
  '153 — Let go: after a turn with a form cancelled by Esc that ended, one Esc on the idle, empty box changes nothing',
  async () => {
    const agent = await elicitingAgent();
    const session = await startedSession(agent);

    await called(agent, session, ROOF_TOOL);
    await untilSignal(agent, session, form);
    await cancelByEsc(session);
    await agent.hook('ElicitationResult');
    await agent.hook('Stop');
    await session.press('Escape');

    expect(await shownWithin(session, rewindMenu, PATIENCE.keyWithoutEffect)).toBe(false);
    expect(recordedIn(session, anyInterruption)).toEqual([]);
    // What the menu looks like is the signal's: two quick Escs open it in this very session.
    await session.press('Escape');
    await session.press('Escape');
    await untilSignal(agent, session, rewindMenu);
  },
  PATIENCE.longContractTest,
);

it(
  '153 — Let go: a URL request shows its URL in the terminal; Accept fires ElicitationResult with mode url and its elicitation_id, no content',
  async () => {
    const agent = await elicitingAgent();
    const session = await startedSession(agent);

    await called(agent, session, 'mcp__elicit__open_link');
    await untilSignal(agent, session, url);
    await untilShown(agent, session, 'https://example.com/connect?state=abc');
    await pressOnDialog(session, 'Enter', goneOf(url));
    const result = await agent.hook('ElicitationResult');
    expect(result.payload).toMatchObject({
      mcp_server_name: 'elicit',
      mode: 'url',
      action: 'accept',
      elicitation_id: 'elic-url-1',
    });
    expect(result.payload).not.toHaveProperty('content');
    await agent.hook('Stop');
  },
  PATIENCE.longContractTest,
);

it(
  "154 — A server that gives up on its elicitation: held, the agent closes the hook; shown, the form goes with no ElicitationResult, and the call's PostToolUse carries the server's result",
  async () => {
    const agent = await elicitingAgent();
    agent.hooks.hold('Elicitation');
    const session = await startedSession(agent);

    const held = await called(agent, session, 'mcp__elicit__choose_roof_given_up');
    giveUp(agent.root);
    await agent.waitFor('the agent to close the held hook', held.closedBySender);
    await agent.hook('Stop');
    expect(toolResults(agent.api).at(-1)?.text).toContain('the form timed out');
  },
  PATIENCE.longContractTest,
);

it(
  "154 — A server that gives up while its form shows in the terminal: the form goes, no ElicitationResult, the call's PostToolUse",
  async () => {
    const agent = await elicitingAgent();
    const session = await startedSession(agent);

    await called(agent, session, 'mcp__elicit__choose_roof_given_up');
    await untilSignal(agent, session, form);
    giveUp(agent.root);
    await untilGone(agent, session, form);
    const ran = await agent.hook('PostToolUse');
    expect(ran.payload.tool_name).toBe('mcp__elicit__choose_roof_given_up');
    await agent.hook('Stop');
    expect(received(agent, 'ElicitationResult')).toEqual([]);
  },
  PATIENCE.longContractTest,
);

it(
  "154 — A schema outside MCP's flat forms is refused before any hook, the server given an error; a field's unknown keywords are dropped from the hook's requested_schema, the top level's kept",
  async () => {
    const agent = await elicitingAgent();
    agent.hooks.hold('Elicitation');
    const session = await startedSession(agent);

    agent.api.script(turn(toolUse('mcp__elicit__nested', {})), turn('After the form.'));
    await submitPrompt(agent, session, 'call nested');
    await agent.hook('Stop');
    expect(received(agent, 'Elicitation')).toEqual([]);
    expect(elicitAnswers(agent.root)).toEqual([
      expect.objectContaining({ code: -32602, message: expect.stringContaining('Invalid') }),
    ]);

    const odd = await called(agent, session, 'mcp__elicit__odd');
    expect(odd.payload.requested_schema).toEqual({
      type: 'object',
      properties: { code: { type: 'string', title: 'Code' } },
      required: ['code'],
      additionalProperties: false,
    });
    odd.answer(elicitationReply('cancel'));
    await agent.hook('Stop');
  },
  PATIENCE.longContractTest,
);

/** Writes, in the run's root, a plugin named `forms` whose `.mcp.json` gives the server that elicits. */
function formsPlugin(root: string): string {
  const folder = join(root, 'plugin');
  mkdirSync(join(folder, '.claude-plugin'), { recursive: true });
  writeFileSync(
    join(folder, '.claude-plugin', 'plugin.json'),
    JSON.stringify({ name: 'forms', description: 'Forms.', version: '0.0.0' }),
  );
  copyFileSync(ELICIT_SERVER, join(folder, 'elicit-server.mjs'));
  writeFileSync(
    join(folder, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        elicit: { command: 'node', args: [`${PLUGIN_ROOT}/elicit-server.mjs`] },
      },
    }),
  );
  return folder;
}

it(
  "154 — A plugin's MCP server elicits as the person's, named plugin:<plugin>:<server>, its tool mcp__plugin_<plugin>_<server>__<tool>; under --strict-mcp-config it never starts",
  async () => {
    const agent = await startContractAgent({
      permissions: { allow: ['mcp__plugin_forms_elicit'] },
    });
    agent.hooks.hold('Elicitation');
    const plugin = formsPlugin(agent.root);
    const session = await startedSession(agent, { options: ['--plugin-dir', plugin] });

    const asked = await called(agent, session, 'mcp__plugin_forms_elicit__choose_roof');
    expect(asked.payload.mcp_server_name).toBe('plugin:forms:elicit');
    expect(received(agent, 'PreToolUse').at(-1)?.payload).toMatchObject({
      tool_name: 'mcp__plugin_forms_elicit__choose_roof',
      mcp_server: { name: 'plugin:forms:elicit', source: 'plugin' },
    });
    asked.answer(elicitationReply('accept', { roof: 'flat' }));
    await agent.hook('Stop');
    await agent.end(session, 'SIGTERM');

    const strictAgent = await startContractAgent({
      permissions: { allow: ['mcp__plugin_forms_elicit'] },
    });
    const strictPlugin = formsPlugin(strictAgent.root);
    await strictAgent.startNew({ options: ['--plugin-dir', strictPlugin, '--strict-mcp-config'] });
    await strictAgent.hook('SessionStart');
    expect(await cameTrue(() => serverListed(strictAgent.root), PATIENCE.agentStep)).toBe(false);
  },
  PATIENCE.longContractTest,
);
