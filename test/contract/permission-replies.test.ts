/**
 * The driver's own answer and hook timeout for a PermissionRequest, met by
 * the pinned agent: its interrupt reply and the timeout its settings give
 * the hook. These rows start the agent alone but run the cockpit's code, the
 * reply and the timeout as the driver writes them, so they carry no `agent`
 * tag: CI's gate runs them.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { INTERRUPT_REPLY } from '../../src/claude-code/ask-replies.ts';
import { HOOK_TIMEOUTS } from '../../src/claude-code/hook-payloads.ts';
import type { AgentSession } from '../support/agent-session.ts';
import { cameTrue } from '../support/eventually.ts';
import { toolUse, turn } from '../support/fake-api/index.ts';
import { closedWithin, staysOpen } from '../support/hooks/hook-receiver.ts';
import { PATIENCE } from '../support/patience.ts';
import {
  interruptionForToolUse,
  permission,
  shows,
  untilRecorded,
  untilShows,
} from './dialog-keys.ts';
import { type ContractAgent, startContractAgent, submitPrompt } from './harness.ts';

/**
 * Starts the agent with no rule of the person's, so that every call that may ask, asks.
 *
 * @param hookTimeouts - How long the hooks of an event wait, by event, in seconds.
 */
function askingAgent(hookTimeouts?: Readonly<Record<string, number>>): Promise<ContractAgent> {
  return startContractAgent({ permissions: {}, ...(hookTimeouts && { hookTimeouts }) });
}

/** A Bash call that makes a file, with its description. */
function touch(file: string) {
  return toolUse('Bash', { command: `touch ${file}`, description: `Create ${file}` });
}

/** The events of the hooks received since a count of them. */
function eventsSince(agent: ContractAgent, count: number): string[] {
  return agent.hooks.received.slice(count).map((hook) => hook.event);
}

/** Starts a session and waits for its SessionStart. */
async function startedSession(agent: ContractAgent): Promise<AgentSession> {
  const session = await agent.startNew();
  await agent.hook('SessionStart');
  return session;
}

it('26 — A PermissionRequest answered deny with interrupt: true interrupts the turn as Esc does: the marker for tool use, no Stop, the call not run', async () => {
  const agent = await askingAgent();
  agent.api.script(turn(touch('interrupted.txt')));
  agent.hooks.hold('PermissionRequest');
  const session = await startedSession(agent);
  await submitPrompt(agent, session, 'make the file');

  const ask = await agent.hook('PermissionRequest');
  const before = agent.hooks.received.length;
  ask.answer(INTERRUPT_REPLY);
  await untilRecorded(session, interruptionForToolUse, agent.eventually);
  const hooked = await cameTrue(
    () => eventsSince(agent, before).some((event) => ['Stop', 'PostToolUse'].includes(event)),
    PATIENCE.keyWithoutEffect,
  );

  expect(hooked, eventsSince(agent, before).join(', ')).toBe(false);
  expect(existsSync(join(agent.workFolder, 'interrupted.txt'))).toBe(false);
});

/** A hook timeout, in seconds, that runs out well within a step of the agent's. */
const SHORT_HOOK_TIMEOUT = 2;

it('45 — A PermissionRequest hook that times out is one with no decision: the agent closes its connection and the dialog stays; a 30-day timeout is accepted, the hook held open', async () => {
  const short = await askingAgent({ PermissionRequest: SHORT_HOOK_TIMEOUT });
  short.api.script(turn(touch('short.txt')));
  short.hooks.hold('PermissionRequest');
  const shortSession = await startedSession(short);
  await submitPrompt(short, shortSession, 'make the file');
  const shortAsk = await short.hook('PermissionRequest');
  await untilShows(shortSession, permission, undefined, short.eventually);
  const timedOut = await closedWithin(shortAsk, PATIENCE.agentStep);
  const stillShown = shows(await shortSession.screen(), permission);

  // The driver's own timeout for the hook: 30 days.
  const long = await askingAgent({ PermissionRequest: HOOK_TIMEOUTS.PermissionRequest as number });
  long.api.script(turn(touch('long.txt')));
  long.hooks.hold('PermissionRequest');
  const longSession = await startedSession(long);
  await submitPrompt(long, longSession, 'make the file');
  const longAsk = await long.hook('PermissionRequest');
  await untilShows(longSession, permission, undefined, long.eventually);
  const heldOpen = await staysOpen(longAsk, PATIENCE.agentStep);

  expect(timedOut).toBe(true);
  expect(stillShown).toBe(true);
  expect(heldOpen).toBe(true);
  expect(shows(await longSession.screen(), permission)).toBe(true);
});
