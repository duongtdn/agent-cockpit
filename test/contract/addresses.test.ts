/**
 * @module-tag agent
 * These rows run the pinned agent alone, no code of the cockpit's: its
 * behavior, checked when the pin moves and before a push, not by CI's gate.
 */
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import type { AgentSession } from '../support/agent-session.ts';
import { cameTrue } from '../support/eventually.ts';
import { toolUse, turn } from '../support/fake-api/index.ts';
import {
  type HookReceiver,
  RECEIVER_AUTHORIZATION,
  startHookReceiver,
} from '../support/hooks/hook-receiver.ts';
import { createMcpDouble } from '../support/mcp-double.ts';
import { PATIENCE } from '../support/patience.ts';
import {
  type ContractAgent,
  NO_ASK_FOR_SHELL_COMMANDS,
  sessionSettings,
  startContractAgent,
  submitPrompt,
} from './harness.ts';

/**
 * Where the agent sends its hooks and its MCP calls, as the cockpit's
 * listener goes and comes back: a session keeps the address and token it
 * was launched with; an address that does not answer leaves it working; a
 * stateless MCP server started again at its address is used again. A
 * restarted cockpit rests on each.
 */

/** Another receiver's token, which the first one's settings never carry. */
const ANOTHER_AUTHORIZATION = 'Bearer another-receiver-token';

/** Writes settings into a file of the run's, read-only, as the guard lets one pass. */
function settingsFile(agent: ContractAgent, name: string, settings: object): string {
  const folder = join(agent.root, 'state');
  mkdirSync(folder, { recursive: true });
  const file = join(folder, name);
  writeFileSync(file, JSON.stringify(settings));
  chmodSync(file, 0o400);
  return file;
}

/** Writes a settings file anew, its permissions given back after. */
function rewrite(file: string, settings: object): void {
  chmodSync(file, 0o600);
  writeFileSync(file, JSON.stringify(settings));
  chmodSync(file, 0o400);
}

/** A receiver's settings for the session, under another token than the receiver's own. */
function settingsWithAnotherToken(receiver: HookReceiver): object {
  const settings = JSON.stringify(sessionSettings(receiver, NO_ASK_FOR_SHELL_COMMANDS));
  return JSON.parse(settings.replaceAll(RECEIVER_AUTHORIZATION, ANOTHER_AUTHORIZATION));
}

/** Starts a receiver that the test closes when it finishes. */
async function anotherReceiver(port?: number): Promise<HookReceiver> {
  const receiver = await startHookReceiver(port);
  onTestFinished(() => receiver.close());
  return receiver;
}

/** The footer of the agent's idle, empty input box, in its default mode. */
const IDLE_FOOTER = '? for shortcuts';

/**
 * Waits until the session shows its idle, empty box, by the agent's own
 * footer: a session whose hooks go nowhere tells nothing else.
 */
function untilReady(agent: ContractAgent, session: AgentSession): Promise<void> {
  return agent.eventually(async () => expect(await session.screen()).toContain(IDLE_FOOTER));
}

/**
 * Submits what the box holds when no hook can confirm it: Enter, then a
 * while for the conversation request, Enter again while none came, as
 * `submitInputBox` does with its hook.
 */
async function submitWithNoHook(agent: ContractAgent, session: AgentSession): Promise<void> {
  let requested = false;
  void agent.api.conversationRequest(1).then(() => {
    requested = true;
  });
  for (let enters = 1; enters <= 3 && !requested; enters++) {
    await session.press('Enter');
    await cameTrue(() => requested, PATIENCE.submit);
  }
  await agent.waitFor('the conversation request', agent.api.conversationRequest(1));
}

it("39 — A live session never reads its --settings file again: rewritten to another receiver and token, the next prompt's hooks reach the first receiver with the first token", async () => {
  const agent = await startContractAgent();
  const second = await anotherReceiver();
  agent.api.script(turn('First.'), turn('Second.'));
  const file = settingsFile(
    agent,
    'settings.json',
    sessionSettings(agent.hooks, NO_ASK_FOR_SHELL_COMMANDS),
  );
  const session = await agent.startNew({ settingsFile: file });
  await agent.hook('SessionStart');
  await submitPrompt(agent, session, 'the first prompt');
  await agent.hook('Stop');

  rewrite(file, settingsWithAnotherToken(second));
  const submitted = await submitPrompt(agent, session, 'the second prompt');
  const stop = await agent.hook('Stop');

  for (const hook of [submitted.hook, stop]) {
    expect(hook.headers.authorization).toBe(RECEIVER_AUTHORIZATION);
  }
  expect(second.events()).toEqual([]);
});

it('40 — Hooks to an address that does not answer leave the session working: the prompt is answered, and the terminal shows a failed hook for UserPromptSubmit and for Stop', async () => {
  const agent = await startContractAgent();
  const gone = await anotherReceiver();
  const goneSettings = sessionSettings(gone, NO_ASK_FOR_SHELL_COMMANDS);
  await gone.close();
  agent.api.script(turn('Answered all the same.'));
  const session = await agent.startNew({
    settingsFile: settingsFile(agent, 'nowhere.json', goneSettings),
  });
  await untilReady(agent, session);

  await session.type('say something');
  await submitWithNoHook(agent, session);
  const screen = await agent.eventually(async () => {
    const shown = await session.screen();
    expect(shown).toContain('Answered all the same.');
    expect(shown).toMatch(/Stop hook.*fail|fail.*Stop hook/iu);
    return shown;
  });

  expect(screen).toMatch(/UserPromptSubmit hook.*fail|fail.*UserPromptSubmit hook/iu);
  expect(gone.events()).toEqual([]);
});

it('41 — A stateless MCP server stopped and started again at the same address is used again, with no new initialize', async () => {
  const agent = await startContractAgent({ permissions: { allow: ['mcp__probe'] } });
  const first = createMcpDouble({ tools: [{ name: 'ping' }] });
  agent.hooks.serveChannel(first.handle);
  const port = Number(new URL(agent.hooks.address).port);
  agent.api.script(
    turn(toolUse('mcp__probe__ping')),
    turn('Pinged once.'),
    turn(toolUse('mcp__probe__ping')),
    turn('Pinged twice.'),
  );
  const session = await agent.startNew({
    options: first.launchOptions(agent.root, agent.hooks.address),
  });
  await agent.hook('SessionStart');
  await submitPrompt(agent, session, 'ping it');
  (await agent.waitFor('the first call', first.nextCall())).answer('pong');
  await agent.hook('Stop');

  await agent.hooks.close();
  const again = await anotherReceiver(port);
  const restarted = createMcpDouble({ tools: [{ name: 'ping' }] });
  again.serveChannel(restarted.handle);
  // The hooks reach the receiver started again, which confirms the submit.
  await submitPrompt({ ...agent, hooks: again }, session, 'ping it again');
  (await agent.waitFor('the call to the restarted server', restarted.nextCall())).answer('pong');
  await agent.waitFor('the request after the call', agent.api.conversationRequest(4));

  expect(first.methods.filter((method) => method === 'initialize')).toHaveLength(1);
  expect(restarted.methods).not.toContain('initialize');
  expect(restarted.calls.map((call) => call.name)).toEqual(['ping']);
  expect(again.address).toBe(agent.hooks.address);
});
