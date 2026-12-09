/**
 * @module-tag agent
 * These rows run the pinned agent alone, no code of the cockpit's: its
 * behavior, checked when the pin moves and before a push, not by CI's gate.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { AgentSession } from '../support/agent-session.ts';
import { cameTrue } from '../support/eventually.ts';
import { toolUse, turn } from '../support/fake-api/index.ts';
import type { ReceivedHook } from '../support/hooks/hook-receiver.ts';
import { PATIENCE } from '../support/patience.ts';
import {
  COLORS,
  FRUIT,
  ONE_QUESTION,
  PLAN,
  PLAN_DIALOG,
  planFileNamedIn,
  QUESTION_DIALOG,
  TWO_QUESTIONS,
} from '../support/questions-and-plans.ts';
import type { LaunchOptions } from '../support/real-agent/runner.ts';
import { toolResults } from './confinement-probes.ts';
import { pressOnDialog, selectOnDialog, typeOnDialog } from './dialog-keys.ts';
import {
  type ContractAgent,
  INTERRUPTED_FOR_TOOL_USE,
  startContractAgent,
  submitPrompt,
  userTexts,
} from './harness.ts';

/**
 * A question the agent asks (`AskUserQuestion`) and a plan it asks to have
 * approved (`ExitPlanMode`), met by the agent alone: what their hooks
 * carry and when, which reply of the hook answers them, what each answer
 * in the terminal fires, and what a question does in `auto` and in
 * `dontAsk`. The driver reads these payloads, and a recording run keeps
 * them for its unit tests.
 */

/** What the plan dialog asks when the model wrote no plan file. */
const EXIT_DIALOG = 'Exit plan mode?';

/** The hook's bare allow, as a permission's: no answer in it. */
const BARE_ALLOW = {
  hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
};

/** The hook's allow, with the input the call goes on with. */
function allowWith(updatedInput: object, more: object = {}) {
  return {
    hookSpecificOutput: {
      hookEventName: 'PermissionRequest',
      decision: { behavior: 'allow', updatedInput, ...more },
    },
  };
}

/** Starts the agent with no rule of the person's: every call that may ask, asks. */
function askingAgent(): Promise<ContractAgent> {
  return startContractAgent({ permissions: {} });
}

async function startedSession(
  agent: ContractAgent,
  options?: LaunchOptions,
): Promise<AgentSession> {
  const session = await agent.startNew(options);
  await agent.hook('SessionStart');
  return session;
}

/** Gives the hooks received so far of an event. */
function received(agent: ContractAgent, event: string): ReceivedHook[] {
  return agent.hooks.received.filter((hook) => hook.event === event);
}

/** Waits for the next hook of an event that matches, the ones before it passed over. */
async function nextWhere(
  agent: ContractAgent,
  event: string,
  matches: (payload: Record<string, unknown>) => boolean,
): Promise<ReceivedHook> {
  for (;;) {
    const hook = await agent.hook(event);
    if (matches(hook.payload)) return hook;
  }
}

/** Waits for the next hook of an event of a tool. */
function nextOf(agent: ContractAgent, event: string, tool: string): Promise<ReceivedHook> {
  return nextWhere(agent, event, (payload) => payload.tool_name === tool);
}

/** The hooks received of a call, by its id, that end it. */
function endsOf(agent: ContractAgent, toolUseId: unknown): ReceivedHook[] {
  return agent.hooks.received.filter(
    (hook) =>
      (hook.event === 'PostToolUse' || hook.event === 'PostToolUseFailure') &&
      hook.payload.tool_use_id === toolUseId,
  );
}

/** Waits until the session's terminal shows a text. */
function untilShown(agent: ContractAgent, session: AgentSession, text: string): Promise<void> {
  return agent.eventually(async () => expect(await session.screen()).toContain(text));
}

/** Waits for the agent to close a hook it held open. */
function closed(agent: ContractAgent, hook: ReceivedHook): Promise<void> {
  return agent.waitFor('the agent to close the hook', hook.closedBySender);
}

/**
 * The Notifications the agent sends from now on, until one comes or a
 * bound passed: an absence has no sign to wait for.
 */
async function notificationsWithin(agent: ContractAgent, ms: number): Promise<unknown[]> {
  const before = received(agent, 'Notification').length;
  await cameTrue(() => received(agent, 'Notification').length > before, ms);
  return received(agent, 'Notification')
    .slice(before)
    .map((hook) => hook.payload.notification_type);
}

/**
 * Learns the plan file the agent names to the model in plan mode: a first
 * turn's request says where the model should write its plan.
 */
async function planFileOf(agent: ContractAgent, session: AgentSession): Promise<string> {
  agent.api.script(turn('Hello.'));
  await submitPrompt(agent, session, 'hi');
  await agent.hook('Stop');
  const file = planFileNamedIn(
    agent.api
      .requests()
      .filter((request) => request.kind === 'conversation')
      .at(-1)?.body,
  );
  if (file === undefined) throw new Error('The agent named no plan file to the model.');
  return file;
}

/** Has the model write its plan to the plan file, then ask to leave plan mode. */
async function plannedExit(
  agent: ContractAgent,
  session: AgentSession,
  planFile: string,
  after?: string,
): Promise<{ pre: ReceivedHook; ask: ReceivedHook }> {
  agent.api.script(
    turn(toolUse('Write', { file_path: planFile, content: PLAN })),
    turn(toolUse('ExitPlanMode', {})),
    // A turn the plan's Esc interrupts asks nothing more.
    ...(after === undefined ? [] : [turn(after)]),
  );
  await submitPrompt(agent, session, 'plan it');
  const pre = await nextOf(agent, 'PreToolUse', 'ExitPlanMode');
  const ask = await nextOf(agent, 'PermissionRequest', 'ExitPlanMode');
  return { pre, ask };
}

/**
 * A plan-mode session whose model wrote its plan file and asks to leave
 * plan mode, then says `after` when the plan's call ends.
 */
async function plannedSession(agent: ContractAgent, after?: string) {
  const session = await startedSession(agent, { permissionMode: 'plan' });
  const planFile = await planFileOf(agent, session);
  return { session, planFile, ...(await plannedExit(agent, session, planFile, after)) };
}

/** The mode the session's next call is made in, as its `PreToolUse` says: a `Read` no mode asks. */
async function modeOfNextCall(agent: ContractAgent, session: AgentSession): Promise<unknown> {
  const file = join(agent.workFolder, 'mode.txt');
  writeFileSync(file, 'mode\n');
  agent.api.script(turn(toolUse('Read', { file_path: file })), turn('Read.'));
  await submitPrompt(agent, session, 'next');
  const pre = await nextOf(agent, 'PreToolUse', 'Read');
  await agent.hook('Stop');
  return pre.payload.permission_mode;
}

it(
  "46 — In default mode, a question's PermissionRequest follows its PreToolUse with the same tool_input, the turn's prompt_id, no tool_use_id; the hook's allow with updatedInput (the input and answers) answers it: PostToolUse with the answers and the call's tool_use_id, the model given them; a bare allow changes nothing (the dialog stays, Notification permission_prompt), and Esc then closes the hook",
  async () => {
    const agent = await askingAgent();
    agent.hooks.hold('PermissionRequest');
    const session = await startedSession(agent);
    agent.api.script(turn(toolUse('AskUserQuestion', TWO_QUESTIONS)), turn('Answered.'));
    await submitPrompt(agent, session, 'ask me');

    const pre = await nextOf(agent, 'PreToolUse', 'AskUserQuestion');
    const ask = await nextOf(agent, 'PermissionRequest', 'AskUserQuestion');
    const answers = {
      [FRUIT.question]: 'Durian, when ripe',
      [COLORS.question]: 'Red, Blue',
    };
    ask.answer(allowWith({ ...TWO_QUESTIONS, answers }));
    const ran = await nextOf(agent, 'PostToolUse', 'AskUserQuestion');
    await agent.hook('Stop');
    const results = toolResults(agent.api);

    agent.api.script(turn(toolUse('AskUserQuestion', ONE_QUESTION)));
    await submitPrompt(agent, session, 'ask again');
    const barePre = await nextOf(agent, 'PreToolUse', 'AskUserQuestion');
    const bare = await nextOf(agent, 'PermissionRequest', 'AskUserQuestion');
    await untilShown(agent, session, FRUIT.question);
    bare.answer(BARE_ALLOW);
    await nextWhere(agent, 'Notification', (p) => p.notification_type === 'permission_prompt');
    const shownAfterBareAllow = await session.screen();
    const endsAfterBareAllow = endsOf(agent, barePre.payload.tool_use_id);
    await pressOnDialog(session, 'Escape', (screen) => !screen?.includes(QUESTION_DIALOG));

    expect(pre.payload).toMatchObject({ tool_input: TWO_QUESTIONS, permission_mode: 'default' });
    expect(ask.payload).toMatchObject({
      tool_name: 'AskUserQuestion',
      tool_input: TWO_QUESTIONS,
      prompt_id: pre.payload.prompt_id,
    });
    expect(ask.payload).not.toHaveProperty('tool_use_id');
    expect(ran.payload).toMatchObject({
      tool_use_id: pre.payload.tool_use_id,
      tool_input: { ...TWO_QUESTIONS, answers },
    });
    expect(results).toEqual([
      {
        text: expect.stringMatching(/Durian, when ripe[\s\S]*Red, Blue/u),
        isError: false,
      },
    ]);
    expect(shownAfterBareAllow).toContain(FRUIT.question);
    expect(endsAfterBareAllow).toEqual([]);
  },
  PATIENCE.longContractTest,
);

it(
  '46 — In default mode, a question answered in the terminal while its hook is held: an option picked fires PostToolUse with the answers and the call\'s tool_use_id, the hook left open; "Chat about this" fires no hook for the call, leaves the hook open, the turn going on (PostToolBatch, Stop); Esc closes the hook and interrupts (the marker for tool use, no Stop)',
  async () => {
    const agent = await askingAgent();
    agent.hooks.hold('PermissionRequest');
    const session = await startedSession(agent);

    agent.api.script(turn(toolUse('AskUserQuestion', ONE_QUESTION)), turn('Picked.'));
    await submitPrompt(agent, session, 'ask me');
    const picked = await nextOf(agent, 'PreToolUse', 'AskUserQuestion');
    const pickedAsk = await nextOf(agent, 'PermissionRequest', 'AskUserQuestion');
    await untilShown(agent, session, FRUIT.question);
    await pressOnDialog(session, 'Enter', (screen) => !screen?.includes(QUESTION_DIALOG));
    const ran = await nextOf(agent, 'PostToolUse', 'AskUserQuestion');
    await agent.hook('Stop');
    const openAfterPick = pickedAsk.isOpen();
    pickedAsk.answer({});

    agent.api.script(turn(toolUse('AskUserQuestion', ONE_QUESTION)), turn('Chatting.'));
    await submitPrompt(agent, session, 'ask again');
    const chat = await nextOf(agent, 'PreToolUse', 'AskUserQuestion');
    const chatAsk = await nextOf(agent, 'PermissionRequest', 'AskUserQuestion');
    await untilShown(agent, session, 'Chat about this');
    await selectOnDialog(session, /❯ 4\. Chat about this/u, 'Down', 4);
    await pressOnDialog(session, 'Enter', (screen) => !screen?.includes(QUESTION_DIALOG));
    const batch = await nextWhere(agent, 'PostToolBatch', (payload) =>
      JSON.stringify(payload.tool_calls).includes(String(chat.payload.tool_use_id)),
    );
    await agent.hook('Stop');
    const openAfterChat = chatAsk.isOpen();
    chatAsk.answer({});

    agent.api.script(turn(toolUse('AskUserQuestion', ONE_QUESTION)));
    await submitPrompt(agent, session, 'ask once more');
    const escAsk = await nextOf(agent, 'PermissionRequest', 'AskUserQuestion');
    await untilShown(agent, session, QUESTION_DIALOG);
    await pressOnDialog(session, 'Escape', (screen) => !screen?.includes(QUESTION_DIALOG));
    await closed(agent, escAsk);
    await agent.eventually(() => expect(userTexts(session)).toContain(INTERRUPTED_FOR_TOOL_USE));

    expect(ran.payload).toMatchObject({
      tool_use_id: picked.payload.tool_use_id,
      tool_input: { ...ONE_QUESTION, answers: { [FRUIT.question]: 'Mango' } },
    });
    expect(openAfterPick).toBe(true);
    expect(endsOf(agent, chat.payload.tool_use_id)).toEqual([]);
    expect(batch.payload).toMatchObject({
      tool_calls: [expect.objectContaining({ tool_use_id: chat.payload.tool_use_id })],
    });
    expect(openAfterChat).toBe(true);
    expect(received(agent, 'Stop')).toHaveLength(2);
  },
  PATIENCE.longContractTest,
);

it("46 — In auto mode, a question asks as in default: PermissionRequest after its PreToolUse, no Notification agent_needs_input; the hook's allow with updatedInput answers it", async () => {
  const agent = await askingAgent();
  agent.hooks.hold('PermissionRequest');
  const session = await startedSession(agent, { permissionMode: 'auto' });
  agent.api.script(turn(toolUse('AskUserQuestion', ONE_QUESTION)), turn('Answered.'));
  await submitPrompt(agent, session, 'ask me');

  const pre = await nextOf(agent, 'PreToolUse', 'AskUserQuestion');
  const ask = await nextOf(agent, 'PermissionRequest', 'AskUserQuestion');
  ask.answer(allowWith({ ...ONE_QUESTION, answers: { [FRUIT.question]: 'Kiwi' } }));
  const ran = await nextOf(agent, 'PostToolUse', 'AskUserQuestion');
  await agent.hook('Stop');

  expect(pre.payload).toMatchObject({ permission_mode: 'auto' });
  expect(ask.payload).toMatchObject({ tool_input: ONE_QUESTION, permission_mode: 'auto' });
  expect(ran.payload.tool_use_id).toBe(pre.payload.tool_use_id);
  expect(
    received(agent, 'Notification').map((hook) => hook.payload.notification_type),
  ).not.toContain('agent_needs_input');
  expect(toolResults(agent.api)).toEqual([
    { text: expect.stringContaining('Kiwi'), isError: false },
  ]);
});

it('47 — In dontAsk mode, a question fires no PermissionRequest: its PreToolUse answered at once, the mode denies it, the turn going on to Stop', async () => {
  const agent = await askingAgent();
  const session = await startedSession(agent, { permissionMode: 'dontAsk' });
  agent.api.script(turn(toolUse('AskUserQuestion', ONE_QUESTION)), turn('Denied.'));
  await submitPrompt(agent, session, 'ask me');
  const pre = await nextOf(agent, 'PreToolUse', 'AskUserQuestion');
  await agent.hook('Stop');

  expect(pre.payload).toMatchObject({ permission_mode: 'dontAsk' });
  expect(received(agent, 'PermissionRequest')).toEqual([]);
  expect(endsOf(agent, pre.payload.tool_use_id)).toEqual([]);
  expect(toolResults(agent.api)).toEqual([{ text: expect.any(String), isError: true }]);
});

it.each([
  ['answered with no decision', (pre: ReceivedHook) => pre.answer({})],
  ['its connection dropped', (pre: ReceivedHook) => pre.drop()],
  ['its server gone', (_pre: ReceivedHook, agent: ContractAgent) => agent.hooks.close()],
])(
  '12 — In default mode, no question shows while its PreToolUse waits; with the hook %s, the question shows',
  async (how, letGo) => {
    const agent = await askingAgent();
    agent.hooks.hold('PreToolUse');
    agent.hooks.hold('PermissionRequest');
    const session = await startedSession(agent);
    agent.api.script(turn(toolUse('AskUserQuestion', ONE_QUESTION)));
    await submitPrompt(agent, session, 'ask me');

    const pre = await nextOf(agent, 'PreToolUse', 'AskUserQuestion');
    const shownWhileHeld =
      how === 'answered with no decision' &&
      (await cameTrue(
        async () => (await session.screen()).includes(QUESTION_DIALOG),
        PATIENCE.heldAskNotification,
      ));
    const asked = how === 'answered with no decision' && agent.hook('PermissionRequest');
    await letGo(pre, agent);
    await untilShown(agent, session, QUESTION_DIALOG);

    expect(shownWhileHeld).toBe(false);
    if (asked) expect((await asked).payload).toMatchObject({ tool_name: 'AskUserQuestion' });
  },
);

it("13 — In dontAsk mode, a question's PreToolUse allowed with updatedInput's answers answers it: PostToolUse and the model given the answer, and the terminal prints it", async () => {
  const agent = await askingAgent();
  agent.hooks.hold('PreToolUse');
  const session = await startedSession(agent, { permissionMode: 'dontAsk' });
  agent.api.script(turn(toolUse('AskUserQuestion', ONE_QUESTION)), turn('Answered.'));
  await submitPrompt(agent, session, 'ask me');

  const pre = await nextOf(agent, 'PreToolUse', 'AskUserQuestion');
  const answers = { [FRUIT.question]: 'Kiwi' };
  pre.answer({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'allow',
      updatedInput: { ...ONE_QUESTION, answers },
    },
  });
  const ran = await nextOf(agent, 'PostToolUse', 'AskUserQuestion');
  await agent.hook('Stop');
  const screen = await agent.eventually(async () => {
    const shown = await session.screen();
    expect(shown).toMatch(/→ \S+/u);
    return shown;
  });

  expect(ran.payload).toMatchObject({ tool_input: { answers } });
  expect(toolResults(agent.api)).toEqual([
    { text: expect.stringContaining('Kiwi'), isError: false },
  ]);
  expect(screen).toContain(`${FRUIT.question} → Kiwi`);
});

it("47 — In dontAsk mode, a question's PreToolUse held: the terminal shows the hook running and no question; held past the agent's notice no Notification comes; answered with permissionDecision allow and updatedInput (the input and answers), PostToolUse carries the answers", async () => {
  const agent = await askingAgent();
  agent.hooks.hold('PreToolUse');
  const session = await startedSession(agent, { permissionMode: 'dontAsk' });
  agent.api.script(turn(toolUse('AskUserQuestion', ONE_QUESTION)), turn('Answered.'));
  await submitPrompt(agent, session, 'ask me');

  const pre = await nextOf(agent, 'PreToolUse', 'AskUserQuestion');
  await untilShown(agent, session, 'running PreToolUse hook');
  const notified = await notificationsWithin(agent, PATIENCE.heldAskNotification);
  const shown = await session.screen();
  const answers = { [FRUIT.question]: 'Mango' };
  pre.answer({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'allow',
      updatedInput: { ...ONE_QUESTION, answers },
    },
  });
  const ran = await nextOf(agent, 'PostToolUse', 'AskUserQuestion');
  await agent.hook('Stop');

  expect(notified).toEqual([]);
  expect(shown).not.toContain(FRUIT.question);
  expect(received(agent, 'PermissionRequest')).toEqual([]);
  expect(ran.payload).toMatchObject({
    tool_use_id: pre.payload.tool_use_id,
    tool_input: { ...ONE_QUESTION, answers },
  });
});

it("47 — In dontAsk mode, Esc while a question's PreToolUse is held closes the hook and interrupts: the marker for tool use, no Stop", async () => {
  const agent = await askingAgent();
  agent.hooks.hold('PreToolUse');
  const session = await startedSession(agent, { permissionMode: 'dontAsk' });
  agent.api.script(turn(toolUse('AskUserQuestion', ONE_QUESTION)));
  await submitPrompt(agent, session, 'ask me');

  const pre = await nextOf(agent, 'PreToolUse', 'AskUserQuestion');
  await untilShown(agent, session, 'running PreToolUse hook');
  await session.press('Escape');
  await closed(agent, pre);
  await agent.eventually(() => expect(userTexts(session)).toContain(INTERRUPTED_FOR_TOOL_USE));

  expect(received(agent, 'Stop')).toEqual([]);
});

it(
  "149 — In plan mode, with the plan file written, ExitPlanMode's PreToolUse and PermissionRequest carry {plan, planFilePath}, plan the file's text, no tool_use_id; a bare allow changes nothing (the dialog stays, Notification permission_prompt); allow with updatedInput, the request's tool_input, approves it: PostToolUse with tool_input {}, the next call in default. 48 — ExitPlanMode is approved only by allow with updatedInput",
  async () => {
    const agent = await askingAgent();
    agent.hooks.hold('PermissionRequest');
    const { session, planFile, ask: bare } = await plannedSession(agent);
    await untilShown(agent, session, PLAN_DIALOG);
    bare.answer(BARE_ALLOW);
    await nextWhere(agent, 'Notification', (p) => p.notification_type === 'permission_prompt');
    const shownAfterBareAllow = await session.screen();
    await pressOnDialog(session, 'Escape', (screen) => !screen?.includes(PLAN_DIALOG));
    await agent.eventually(() => expect(userTexts(session)).toContain(INTERRUPTED_FOR_TOOL_USE));

    const { pre, ask } = await plannedExit(agent, session, planFile, 'Approved.');
    ask.answer(allowWith(ask.payload.tool_input as object));
    const ran = await nextOf(agent, 'PostToolUse', 'ExitPlanMode');
    await agent.hook('Stop');
    const mode = await modeOfNextCall(agent, session);

    const input = { plan: PLAN, planFilePath: planFile };
    expect(bare.payload).toMatchObject({ tool_input: input, permission_mode: 'plan' });
    expect(shownAfterBareAllow).toContain(PLAN_DIALOG);
    expect(pre.payload).toMatchObject({ tool_input: input });
    expect(ask.payload).toMatchObject({ tool_input: input, prompt_id: pre.payload.prompt_id });
    expect(ask.payload).not.toHaveProperty('tool_use_id');
    expect(ran.payload).toMatchObject({ tool_use_id: pre.payload.tool_use_id, tool_input: {} });
    expect(mode).toBe('default');
  },
  PATIENCE.longContractTest,
);

it(
  "149 — In plan mode, with no plan file, ExitPlanMode's PermissionRequest carries {} whatever the model gave, the terminal asking only to exit plan mode; the hook's deny with a message is the call's error, the turn going on, the next call still in plan. 48 — A deny with a message is the model's to act on",
  async () => {
    const agent = await askingAgent();
    agent.hooks.hold('PermissionRequest');
    const session = await startedSession(agent, { permissionMode: 'plan' });
    agent.api.script(turn(toolUse('ExitPlanMode', { plan: PLAN })), turn('Understood.'));
    await submitPrompt(agent, session, 'plan it');
    const pre = await nextOf(agent, 'PreToolUse', 'ExitPlanMode');
    const ask = await nextOf(agent, 'PermissionRequest', 'ExitPlanMode');
    await untilShown(agent, session, EXIT_DIALOG);
    ask.answer({
      hookSpecificOutput: {
        hookEventName: 'PermissionRequest',
        decision: { behavior: 'deny', message: 'Keep the old API.' },
      },
    });
    await agent.hook('Stop');
    const results = toolResults(agent.api);
    const mode = await modeOfNextCall(agent, session);

    expect(pre.payload).toMatchObject({ tool_input: {} });
    expect(ask.payload).toMatchObject({ tool_input: {}, permission_mode: 'plan' });
    expect(results).toEqual([{ text: 'Keep the old API.', isError: true }]);
    expect(endsOf(agent, pre.payload.tool_use_id)).toEqual([]);
    expect(mode).toBe('plan');
  },
  PATIENCE.longContractTest,
);

it.each([
  ['acceptEdits', 'acceptEdits'],
  ['auto', 'auto'],
  ['dontAsk', 'dontAsk'],
  ['bypassPermissions', 'default'],
  ['plan', 'default'],
])(
  "149 — A plan approved by the hook's allow with updatedInput and setMode %s for the session: the next call is in %s. 49 — The next PreToolUse carries the mode at the call",
  async (asked, went) => {
    const agent = await askingAgent();
    agent.hooks.hold('PermissionRequest');
    const session = await startedSession(agent, { permissionMode: 'plan' });
    agent.api.script(turn(toolUse('ExitPlanMode', {})), turn('Approved.'));
    await submitPrompt(agent, session, 'plan it');
    const ask = await nextOf(agent, 'PermissionRequest', 'ExitPlanMode');
    ask.answer(
      allowWith(ask.payload.tool_input as object, {
        updatedPermissions: [{ type: 'setMode', mode: asked, destination: 'session' }],
      }),
    );
    await nextOf(agent, 'PostToolUse', 'ExitPlanMode');
    await agent.hook('Stop');

    expect(await modeOfNextCall(agent, session)).toBe(went);
  },
  PATIENCE.longContractTest,
);

it.each([
  ['1', 'auto'],
  ['2', 'default'],
])(
  '149 — A plan approved in the terminal by %s while its hook is held: PostToolUse, the hook left open, the next call in %s',
  async (option, went) => {
    const agent = await askingAgent();
    agent.hooks.hold('PermissionRequest');
    const { session, pre, ask } = await plannedSession(agent, 'Approved.');
    await untilShown(agent, session, `${option}. Yes`);
    await typeOnDialog(session, option, (screen) => !screen?.includes(PLAN_DIALOG));
    const ran = await nextOf(agent, 'PostToolUse', 'ExitPlanMode');
    await agent.hook('Stop');
    const openAfter = ask.isOpen();
    ask.answer({});

    expect(ran.payload).toMatchObject({ tool_use_id: pre.payload.tool_use_id });
    expect(openAfter).toBe(true);
    expect(await modeOfNextCall(agent, session)).toBe(went);
  },
  PATIENCE.longContractTest,
);

it(
  '149 — A plan answered "Tell Claude what to change" with a text in the terminal while its hook is held: no hook for the call, the hook left open, the text the call\'s result, the turn going on (PostToolBatch, Stop)',
  async () => {
    const agent = await askingAgent();
    agent.hooks.hold('PermissionRequest');
    const { session, pre, ask } = await plannedSession(agent, 'Changing it.');
    await untilShown(agent, session, '3. Tell Claude what to change');
    await typeOnDialog(session, '3', (screen) => /❯ 3\./u.test(screen ?? ''));
    await session.type('Keep the old API.');
    await untilShown(agent, session, '3. Keep the old API.');
    await pressOnDialog(session, 'Enter', (screen) => !screen?.includes(PLAN_DIALOG));
    const batch = await nextWhere(agent, 'PostToolBatch', (payload) =>
      JSON.stringify(payload.tool_calls).includes('ExitPlanMode'),
    );
    await agent.hook('Stop');

    expect(endsOf(agent, pre.payload.tool_use_id)).toEqual([]);
    expect(ask.isOpen()).toBe(true);
    expect(batch.payload).toMatchObject({
      tool_calls: [expect.objectContaining({ tool_use_id: pre.payload.tool_use_id })],
    });
    expect(toolResults(agent.api).at(-1)).toEqual({
      text: expect.stringContaining('Keep the old API.'),
      isError: true,
    });
    ask.answer({});
  },
  PATIENCE.longContractTest,
);

it(
  '149 — Esc on a plan while its hook is held closes the hook and interrupts: the marker for tool use, no Stop of that turn',
  async () => {
    const agent = await askingAgent();
    agent.hooks.hold('PermissionRequest');
    const { session, ask } = await plannedSession(agent);
    await untilShown(agent, session, PLAN_DIALOG);
    const stops = received(agent, 'Stop').length;
    await pressOnDialog(session, 'Escape', (screen) => !screen?.includes(PLAN_DIALOG));
    await closed(agent, ask);
    await agent.eventually(() => expect(userTexts(session)).toContain(INTERRUPTED_FOR_TOOL_USE));

    expect(received(agent, 'Stop')).toHaveLength(stops);
  },
  PATIENCE.longContractTest,
);

it('149 — With no plan file, the exit dialog\'s "No" while its hook is held closes the hook and interrupts: the marker for tool use', async () => {
  const agent = await askingAgent();
  agent.hooks.hold('PermissionRequest');
  const session = await startedSession(agent, { permissionMode: 'plan' });
  agent.api.script(turn(toolUse('ExitPlanMode', {})));
  await submitPrompt(agent, session, 'plan it');
  const ask = await nextOf(agent, 'PermissionRequest', 'ExitPlanMode');
  await untilShown(agent, session, '2. No');
  await typeOnDialog(session, '2', (screen) => !screen?.includes(EXIT_DIALOG));
  await closed(agent, ask);
  await agent.eventually(() => expect(userTexts(session)).toContain(INTERRUPTED_FOR_TOOL_USE));

  expect(received(agent, 'Stop')).toEqual([]);
});
