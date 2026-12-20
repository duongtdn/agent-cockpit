/**
 * @module-tag agent
 * These rows run the pinned agent alone, no code of the cockpit's: its
 * behavior, checked when the pin moves and before a push, not by CI's gate.
 */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { readScreen } from '../../src/claude-code/screen-reading.ts';
import { cameTrue } from '../support/eventually.ts';
import { heldTurn, TEXT_WRITTEN, toolUse, turn } from '../support/fake-api/index.ts';
import { PATIENCE } from '../support/patience.ts';
import type { AgentSession } from '../support/real-agent/runner.ts';
import {
  type ContractAgent,
  conversationTexts,
  spinnerRow,
  startContractAgent,
  submitPrompt,
  userTexts,
} from './harness.ts';

/** A session the agent exits from by itself tells its end: the receiver would hear a SessionEnd. */
async function exitAndHearTheEnd(): Promise<void> {
  const agent = await startContractAgent();
  const session = await agent.startNew();
  await agent.hook('SessionStart');

  await agent.end(session, 'SIGTERM');

  expect(await session.isLive()).toBe(false);
  expect((await agent.hook('SessionEnd')).payload.session_id).toBe(session.id);
}

async function killAndHearNothing(): Promise<void> {
  const agent = await startContractAgent();
  const session = await agent.startNew();
  await agent.hook('SessionStart');

  await agent.end(session, 'SIGKILL');

  expect(await session.isLive()).toBe(false);
  // A killed process sends nothing more: what it sent has arrived.
  expect(agent.hooks.events()).toEqual(['SessionStart']);
}

it('8 — When Claude Code exits, the tmux session is gone', exitAndHearTheEnd);

it('8 — kill -9 sends no SessionEnd', killAndHearNothing);

function isRunning(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Sends SIGTERM to a session's agent, and states that it ends within
 * seconds: its tmux session goes, and its process has exited.
 */
async function terminateWithinSeconds(agent: ContractAgent, session: AgentSession): Promise<void> {
  const processId = await session.processId();
  const gone = agent.exits(session);
  const signalled = Date.now();
  process.kill(processId, 'SIGTERM');
  await gone;
  // tmux reaps the pane's process and removes the session within a moment of each other, in either order.
  await agent.eventually(() => expect(isRunning(processId)).toBe(false));
  expect(Date.now() - signalled).toBeLessThan(PATIENCE.exit);
}

/** Gives the texts of a request among the ones awaited, in the order the request carries them. */
function carried(texts: readonly string[], awaited: readonly string[]): string[] {
  return texts.filter((text) => awaited.includes(text));
}

/** Resumes a conversation, submits a prompt, and gives the texts the request of its turn carries. */
async function resumedConversation(
  agent: ContractAgent,
  ended: AgentSession,
  prompt: string,
): Promise<string[]> {
  const session = await agent.resume(ended.id);
  await agent.hook('SessionStart');
  await submitPrompt(agent, session, prompt);
  await agent.hook('Stop');
  return conversationTexts(await agent.api.conversationRequest(2));
}

const REMEMBER = 'Remember the word heron.';
const REMEMBERED = 'Noted: heron.';
const ASKED_AFTER = 'Which word was it?';

async function terminateIdle(): Promise<void> {
  const agent = await startContractAgent();
  agent.api.script(turn(REMEMBERED), turn('Heron.'));
  const session = await agent.startNew();
  await agent.hook('SessionStart');
  await submitPrompt(agent, session, REMEMBER);
  await agent.hook('Stop');
  // Idle on screen too: the spinner's row stays a moment past the Stop.
  await agent.eventually(async () =>
    expect(readScreen(await session.screen())).toEqual({ shows: 'input-box' }),
  );

  await terminateWithinSeconds(agent, session);
  const texts = await resumedConversation(agent, session, ASKED_AFTER);

  expect(carried(texts, [REMEMBER, REMEMBERED, ASKED_AFTER])).toEqual([
    REMEMBER,
    REMEMBERED,
    ASKED_AFTER,
  ]);
}

async function terminateWhileATurnIsHeld(): Promise<void> {
  const agent = await startContractAgent();
  const unanswered = 'Think it over.';
  agent.api.script(heldTurn(), turn('Answered.'));
  const session = await agent.startNew();
  await agent.hook('SessionStart');
  await submitPrompt(agent, session, unanswered);
  const held = await agent.waitFor('the request the API holds', agent.api.heldRequest());

  await terminateWithinSeconds(agent, session);
  const heldEnded = await agent.waitFor('the held request to end', held.ended);
  const texts = await resumedConversation(agent, session, ASKED_AFTER);

  expect(heldEnded).toBe('client-gone');
  expect(carried(texts, [unanswered, ASKED_AFTER])).toEqual([unanswered, ASKED_AFTER]);
}

it(
  '30 — SIGTERM ends Claude Code within seconds when idle: its tmux session goes and its process exits; --resume keeps the conversation',
  terminateIdle,
);

it(
  '30 — SIGTERM ends Claude Code within seconds with a turn held at the API: its tmux session goes and its process exits; --resume keeps the conversation',
  terminateWhileATurnIsHeld,
);

/**
 * Tells whether a process has exited: it is gone, or a zombie its parent
 * has yet to reap, which `process.kill(pid, 0)` still finds.
 */
function hasExited(processId: number): boolean {
  const stat = readFileSync(`/proc/${processId}/stat`, 'utf8');
  return stat.slice(stat.lastIndexOf(')') + 2).startsWith('Z');
}

/** Whether a process has exited, as {@link hasExited} tells, once its entry may be gone. */
function exited(processId: number): boolean {
  try {
    return hasExited(processId);
  } catch {
    return true;
  }
}

it("31 — The tmux session goes only once Claude Code's process has exited: stopped, the process keeps its session however long; killed, it has exited when its session is gone", async () => {
  const agent = await startContractAgent();
  const session = await agent.startNew();
  await agent.hook('SessionStart');
  const processId = await session.processId();

  process.kill(processId, 'SIGSTOP');
  const wentWhileStopped = await cameTrue(
    async () => exited(processId) || !(await session.isLive()),
    PATIENCE.keyWithoutEffect,
  );
  const gone = agent.exits(session);
  let exitedWhenGone: boolean | undefined;
  void gone.then(() => {
    exitedWhenGone = exited(processId);
  });
  process.kill(processId, 'SIGKILL');
  await gone;

  expect(wentWhileStopped).toBe(false);
  expect(exitedWhenGone).toBe(true);
});

const TASK_PROMPT = 'Write the inner file.';

it('33 — A background subagent stops with the process, with no SubagentStop; the resumed conversation is told it stopped', async () => {
  const agent = await startContractAgent();
  agent.api.script(
    turn(
      toolUse('Agent', {
        description: 'Inner file',
        prompt: TASK_PROMPT,
        subagent_type: 'general-purpose',
        run_in_background: true,
      }),
    ),
    turn('Started.'),
    turn('Heron.'),
  );
  agent.api.scriptConversation(TASK_PROMPT, heldTurn());
  const session = await agent.startNew();
  await agent.hook('SessionStart');
  await submitPrompt(agent, session, 'start a task');
  await agent.waitFor("the task's request the API holds", agent.api.heldRequest());
  await agent.hook('Stop');

  await agent.end(session, 'SIGTERM');
  const resumed = await agent.resume(session.id);
  await agent.hook('SessionStart');
  await submitPrompt(agent, resumed, ASKED_AFTER);
  await agent.hook('Stop');
  const asked = agent.api
    .requests()
    .filter((request) => conversationTexts(request).includes(ASKED_AFTER));

  expect(agent.hooks.events()).not.toContain('SubagentStop');
  expect(asked.flatMap(conversationTexts)).toContainEqual(
    expect.stringMatching(
      /<status>stopped<\/status>\s*<summary>Background agent "Inner file" didn't finish before the previous session ended<\/summary>/u,
    ),
  );
});

it('32 — SIGTERM mid-turn, the answer partly written: the transcript keeps the prompt, not the partial answer, and records no interruption marker', async () => {
  const agent = await startContractAgent();
  const prompt = 'Write an essay.';
  const partial = 'The essay begins here';
  // Held once its text is written: the agent is writing its answer.
  agent.api.script(heldTurn(turn(partial), { afterEvents: TEXT_WRITTEN }));
  const session = await agent.startNew();
  await agent.hook('SessionStart');
  await submitPrompt(agent, session, prompt);
  await agent.waitFor('the request the API holds', agent.api.heldRequest());
  // The agent draws no text of this model until the message ends: the text was sent before the
  // hold, and the spinner's row says the agent works on it.
  await agent.eventually(async () => expect(spinnerRow(await session.screen())).toBeDefined());

  await agent.end(session, 'SIGTERM');

  // A process that exited writes nothing more: its transcript is whole.
  expect(userTexts(session)).toEqual([prompt]);
  expect(JSON.stringify(session.transcript())).not.toContain(partial);
});

async function terminateAtTheTrustDialog(): Promise<void> {
  const agent = await startContractAgent({ runner: { leftOutOfRecipe: ['folder-trust'] } });
  const session = await agent.startNew();
  await agent.eventually(async () =>
    expect(readScreen(await session.screen())).toEqual({ shows: 'dialog', dialog: 'trust-folder' }),
  );

  await terminateWithinSeconds(agent, session);

  // A process that exited sends nothing more: what it sent has arrived.
  expect(agent.hooks.events()).toEqual([]);
}

async function terminateOnAPanel(command: string): Promise<void> {
  const agent = await startContractAgent();
  const session = await agent.startNew({ prompt: command });
  await agent.hook('SessionStart');
  await agent.eventually(async () =>
    expect(readScreen(await session.screen())).toMatchObject({ shows: 'panel' }),
  );

  await terminateWithinSeconds(agent, session);

  expect((await agent.hook('SessionEnd')).payload.reason).toBe('other');
}

it(
  '129 — SIGTERM while the trust dialog shows ends Claude Code: its tmux session goes, its process exits, and no SessionEnd fires (no hook does)',
  terminateAtTheTrustDialog,
);

it.each(['/config', '/help'])(
  '129 — SIGTERM while a launch command\'s panel shows (%s) ends Claude Code too, with SessionEnd of reason "other"',
  terminateOnAPanel,
);
