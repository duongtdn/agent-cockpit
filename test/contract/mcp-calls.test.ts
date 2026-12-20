/**
 * @module-tag agent
 * These rows run the pinned agent alone, no code of the cockpit's: its
 * behavior, checked when the pin moves and before a push, not by CI's gate.
 */
import { expect, it, onTestFinished } from 'vitest';
import type { AgentSession } from '../support/agent-session.ts';
import { cameTrue } from '../support/eventually.ts';
import { toolUse, turn } from '../support/fake-api/index.ts';
import { createMcpDouble, type DoubleCall, type McpDouble } from '../support/mcp-double.ts';
import { PATIENCE } from '../support/patience.ts';
import {
  type ContractAgent,
  conversationTexts,
  type GivenToolResult,
  startContractAgent,
  submitPrompt,
  toolResultsGiven,
} from './harness.ts';

/**
 * How the agent's MCP client bounds a long call: a call that sends no
 * byte, or nothing after its headers, kept open; one kept as the channel's
 * runtime keeps its own (headers at once, progress every 15 s); the move of
 * a long call to the background, unless the driver's
 * `CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS=0`; a server that dies mid-call; and
 * the tool timeout, which the channel's server sets for itself. Most wait
 * on the agent's own clock, which no setting shortens: they are tagged `slow`.
 */

/** How often the channel's runtime sends a request's progress: 15 s. */
const CHANNEL_PROGRESS_MS = 15_000;

/** A pace of progress far quicker than any limit of the agent's: once a second. */
const EVERY_SECOND = 1_000;

/** Starts the agent with a server of the test's own, allowed, the variables given. */
async function withServer(
  tools: readonly string[],
  variables: Record<string, string>,
  timeout?: number | 'none',
): Promise<{ agent: ContractAgent; server: McpDouble; session: AgentSession }> {
  const agent = await startContractAgent({
    permissions: { allow: ['mcp__probe'] },
    runner: { variables },
  });
  const server = createMcpDouble({
    // Read-only, as the channel's: the agent runs such calls of one reply at once, not one after the other.
    tools: tools.map((name) => ({ name, annotations: { readOnlyHint: true } })),
    ...(timeout === undefined ? {} : { timeout }),
  });
  agent.hooks.serveChannel(server.handle);
  const session = await agent.startNew({
    options: server.launchOptions(agent.root, agent.hooks.address),
  });
  await agent.hook('SessionStart');
  await agent.eventually(() => expect(server.methods).toContain('tools/list'));
  return { agent, server, session };
}

/** The driver's variable: a call stays in its turn however long it runs. */
const IN_THE_TURN = { CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0' };

/** Has the model call the tools in one reply, and waits for each call to reach the server. */
async function calling(
  agent: ContractAgent,
  server: McpDouble,
  session: AgentSession,
  tools: readonly string[],
): Promise<Map<string, DoubleCall>> {
  agent.api.script(turn(...tools.map((tool) => toolUse(`mcp__probe__${tool}`))), turn('Done.'));
  await submitPrompt(agent, session, 'call the tools');
  const calls = new Map<string, DoubleCall>();
  while (calls.size < tools.length) {
    const call = await agent.waitFor('a call of the server', server.nextCall());
    calls.set(call.name, call);
  }
  return calls;
}

/** The result the model was given for the call of a tool, once its request came. */
async function resultOf(agent: ContractAgent, tool: string): Promise<GivenToolResult | undefined> {
  const request = await agent.waitFor(
    'the request after the calls',
    agent.api.conversationRequest(2),
  );
  const id = (request.body?.messages ?? [])
    .flatMap((message) => (typeof message.content === 'string' ? [] : message.content))
    .find((block) => block.type === 'tool_use' && block.name === `mcp__probe__${tool}`)?.id;
  return toolResultsGiven(agent.api).find((result) => result.toolUseId === id);
}

/** Sends a call's progress at an interval until its connection closes or the test ends. */
function progressEvery(call: DoubleCall, ms: number): void {
  const timer = setInterval(() => call.progress(), ms);
  onTestFinished(() => clearInterval(timer));
}

/** The call stays open until the bound, counted from the call's arrival. */
async function openThrough(call: DoubleCall, bound: number): Promise<boolean> {
  return !(await cameTrue(() => !call.isOpen(), call.at + bound - Date.now()));
}

/** A session's one call of its server's tool. */
interface OneCall {
  readonly agent: ContractAgent;
  readonly call: DoubleCall;
}

/**
 * Starts sessions at once, each with a server of its own and one call of
 * its tool: what the agent does to each call is seen apart from the
 * others', and the waits on its clock overlap.
 */
function callsAtOnce(count: number): Promise<OneCall[]> {
  const start = async (): Promise<OneCall> => {
    const { agent, server, session } = await withServer(['call'], IN_THE_TURN);
    const call = (await calling(agent, server, session, ['call'])).get('call') as DoubleCall;
    return { agent, call };
  };
  return Promise.all(Array.from({ length: count }, start));
}

it("34 — A remote MCP call that sends no byte is not cut, and one sent SSE headers at once and progress every 15 s, as the channel's runtime does, runs past the same bound and returns its answer. 35 — A call sent headers and no progress is not cut either (2.1.332: nothing within 7 minutes at either; earlier versions cut a silent call at 60 s and failed one sent headers at about 5 minutes)", {
  tags: ['slow'],
  timeout: PATIENCE.slowContractTest,
}, async () => {
  const [silent, quiet, kept] = (await callsAtOnce(3)) as [OneCall, OneCall, OneCall];
  quiet.call.openStream();
  kept.call.openStream();
  progressEvery(kept.call, CHANNEL_PROGRESS_MS);

  const watched = [silent, quiet, kept].map(({ call }) =>
    openThrough(call, PATIENCE.mcpCallWatched),
  );
  expect(await Promise.all(watched)).toEqual([true, true, true]);
  kept.call.answer('answered past the bound');

  expect(await resultOf(kept.agent, 'call')).toMatchObject({
    isError: false,
    text: expect.stringContaining('answered past the bound'),
  });
});

it('36 — A call running past the agent’s own limit is moved to the background (the turn ends; the answer returns as a <task-notification> turn; 2.1.332: 120 s), unless CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS=0 keeps it in the turn', {
  tags: ['slow'],
  timeout: PATIENCE.slowContractTest,
}, async () => {
  const kept = await withServer(['long'], IN_THE_TURN);
  const inTheTurn = (await calling(kept.agent, kept.server, kept.session, ['long'])).get(
    'long',
  ) as DoubleCall;
  inTheTurn.openStream();
  progressEvery(inTheTurn, CHANNEL_PROGRESS_MS);

  expect(
    await cameTrue(
      () => kept.agent.hooks.received.some((hook) => hook.event === 'Stop'),
      inTheTurn.at + PATIENCE.autoBackground - Date.now(),
    ),
  ).toBe(false);
  inTheTurn.answer('answered in the turn');
  await kept.agent.hook('PostToolUse');
  await kept.agent.hook('Stop');

  const moved = await withServer(['long'], { CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '3000' });
  const inTheBackground = (await calling(moved.agent, moved.server, moved.session, ['long'])).get(
    'long',
  ) as DoubleCall;
  moved.agent.api.script(turn('Noted.'));
  inTheBackground.openStream();
  progressEvery(inTheBackground, CHANNEL_PROGRESS_MS);
  await moved.agent.hook('Stop');
  inTheBackground.answer('answered in the background');

  const notified = await moved.agent.waitFor(
    'the turn of the answer',
    moved.agent.api.conversationRequest(3),
  );
  expect(conversationTexts(notified).join('\n')).toMatch(
    /<task-notification>[\s\S]*answered in the background/u,
  );
});

it('43 — When the MCP server dies mid-call, the agent notices within its idle timeout and gets a tool error (2.1.332: after about 1.5 to 2 minutes)', {
  tags: ['slow'],
  timeout: PATIENCE.slowContractTest,
}, async () => {
  const { agent, server, session } = await withServer(['dying'], IN_THE_TURN);
  const dying = (await calling(agent, server, session, ['dying'])).get('dying') as DoubleCall;

  dying.endWithoutAnswer();

  const answered = () =>
    agent.api.requests().filter((request) => request.kind === 'conversation').length > 1;
  expect(await cameTrue(answered, dying.at + PATIENCE.mcpDeadServerNoticed - Date.now())).toBe(
    true,
  );
  expect(await resultOf(agent, 'dying')).toMatchObject({ isError: true });
});

it('71 — MCP_TOOL_TIMEOUT cuts a call at its value whatever progress it sends, for a server whose configuration sets no timeout of its own', async () => {
  const { agent, server, session } = await withServer(
    ['progressing'],
    { ...IN_THE_TURN, MCP_TOOL_TIMEOUT: '3000' },
    'none',
  );
  const call = (await calling(agent, server, session, ['progressing'])).get(
    'progressing',
  ) as DoubleCall;
  call.openStream();
  progressEvery(call, EVERY_SECOND);

  expect(await resultOf(agent, 'progressing')).toMatchObject({ isError: true });
  expect(Date.now() - call.at).toBeLessThan(PATIENCE.agentStep);
});
