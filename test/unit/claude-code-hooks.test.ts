import { beforeEach, describe, expect, it } from 'vitest';
import { createHookReader, HTTP_HOOK_EVENTS } from '../../src/claude-code/hook-payloads.ts';
import { claudeCode } from '../../src/claude-code/index.ts';
import { HOOKS_PATH } from '../../src/server/driver.ts';
import { callOutcome } from '../support/hooks/payload-recording.ts';
import { recordedPayload, SAMPLE_VALUES, type ShapeChoice } from '../support/recorded-hooks.ts';

// Every payload is the pinned Claude Code's, as the contract suite recorded it; a test changes
// a field only to try the reader on a value of its own.
const session = SAMPLE_VALUES;

/** The recorded payload of an event, of the session's own (no subagent's) unless chosen otherwise. */
function payload(event: string, where?: ShapeChoice): Record<string, unknown> {
  return recordedPayload(event, where ?? ((each) => !('agent_id' in each)));
}

/** A background task's payload: its `agent_id` is what tells it from the session's. */
const ofATask: ShapeChoice = (each) => 'agent_id' in each;

/** A reader of one driver's hooks, anew for each test: it keeps what each session's hooks told of its tasks. */
let readHook: ReturnType<typeof createHookReader>;
beforeEach(() => {
  readHook = createHookReader();
});

function eventsOfPayload(body: unknown, path = HOOKS_PATH) {
  return readHook({ key: 'chapter-1', path, body }).events;
}

const subagentStart = () => payload('SubagentStart', ofATask);
/** The session's own `Agent` call, whose subagent runs in the background. */
const launchedInTheBackground = () =>
  payload('PostToolUse', (each) => each.tool_name === 'Agent' && !('agent_id' in each));
const subagentStop = () => payload('SubagentStop', (each) => each.agent_type !== '');
/** A Stop that lists tasks running in the background, of one kind. */
const stopListing = (kind: string) =>
  payload('Stop', (each) => JSON.stringify(each.background_tasks).includes(`"type":"${kind}"`));
/** Seen of Claude Code: a /compact that fails fires StopFailure with the agent_id of the
 * compaction's own agent, which no SubagentStart named. */
const compactionFailure = () => payload('StopFailure', ofATask);

describe("what Claude Code's hooks tell the core", () => {
  it.each([
    ['a new session', { source: 'startup' }],
    ['a resumed one', { source: 'resume' }],
  ])('SessionStart of %s: the agent is ready, in the conversation the hook names', (_, where) => {
    expect(eventsOfPayload(payload('SessionStart', where))).toEqual([
      { type: 'ready' },
      { type: 'conversation', conversationId: session.sessionId },
    ]);
  });

  it('SessionStart after a compaction is no start of the session: the conversation goes on', () => {
    expect(eventsOfPayload(payload('SessionStart', { source: 'compact' }))).toEqual([
      { type: 'conversation', conversationId: session.sessionId },
    ]);
  });

  it('SessionStart after a /clear names the new conversation, which the session goes on in', () => {
    const cleared = '779ad0f7-5a3c-4e0b-9d1f-2b6c8e4a7f10';
    const body = recordedPayload(
      'SessionStart',
      { source: 'clear' },
      { ...session, sessionId: cleared },
    );

    expect(eventsOfPayload(body)).toEqual([{ type: 'conversation', conversationId: cleared }]);
  });

  it('SessionStart that names no conversation tells only what its source does', () => {
    const body = { ...payload('SessionStart', { source: 'startup' }), session_id: '' };

    expect(eventsOfPayload(body)).toEqual([{ type: 'ready' }]);
  });

  it('UserPromptSubmit: a prompt was taken, as the agent took it', () => {
    const recorded = payload('UserPromptSubmit');
    const body = { ...recorded, prompt: 'Explain a.ts\nthen b.ts' };

    expect(eventsOfPayload(body)).toEqual([
      { type: 'prompt-taken', prompt: 'Explain a.ts\nthen b.ts', turn: recorded.prompt_id },
    ]);
  });

  it('UserPromptSubmit with no prompt of text: a prompt was taken, its text untold', () => {
    const { prompt: _, ...body } = payload('UserPromptSubmit');
    const turn = body.prompt_id;

    expect(eventsOfPayload(body)).toEqual([{ type: 'prompt-taken', turn }]);
    expect(eventsOfPayload({ ...body, prompt: 42 })).toEqual([{ type: 'prompt-taken', turn }]);
  });

  it('PreToolUse and PostToolUse of the session: it works on its turn, and PreToolUse tells the call started', () => {
    const pre = payload('PreToolUse', { tool_name: 'Bash' });
    expect(eventsOfPayload(pre)).toEqual([
      { type: 'working' },
      { type: 'call-started', ref: pre.tool_use_id, tool: 'Bash', summary: descriptionOf(pre) },
    ]);
    const post = payload('PostToolUse', { tool_name: 'Read' });
    expect(eventsOfPayload(post)).toEqual([
      { type: 'working' },
      { type: 'call-ended', ref: post.tool_use_id, outcome: 'done', durationMs: post.duration_ms },
    ]);
  });

  it("a background task's hooks change nothing: they carry its agent_id, its PreToolUse and PostToolUse telling only its call started and ended", () => {
    const pre = payload('PreToolUse', ofATask);
    const task = { id: pre.agent_id, type: pre.agent_type };
    expect(eventsOfPayload(pre)).toEqual([
      {
        type: 'call-started',
        ref: pre.tool_use_id,
        tool: 'Bash',
        summary: descriptionOf(pre),
        task,
      },
    ]);
    const post = payload('PostToolUse', ofATask);
    expect(eventsOfPayload(post)).toEqual([
      {
        type: 'call-ended',
        ref: post.tool_use_id,
        outcome: 'done',
        durationMs: post.duration_ms,
        task,
      },
    ]);
  });

  it('Stop: the turn ended, with its last message, and no task runs in the background', () => {
    const body = payload(
      'Stop',
      (each) => `${each.background_tasks}` === '' && !('agent_id' in each),
    );

    expect(eventsOfPayload(body)).toEqual([
      { type: 'turn-ended', lastMessage: body.last_assistant_message },
      { type: 'tasks', running: [] },
    ]);
  });

  it('Stop with no last message: the turn ended, with none', () => {
    const body = { ...payload('Stop'), last_assistant_message: undefined, background_tasks: [] };

    expect(eventsOfPayload(body)).toEqual([{ type: 'turn-ended' }, { type: 'tasks', running: [] }]);
  });

  it('Stop with tasks in the background: each listed, a subagent by its type', () => {
    const [subagent] = stopListing('subagent').background_tasks as Record<string, string>[];
    const [shell] = stopListing('shell').background_tasks as Record<string, string>[];
    const body = { ...stopListing('subagent'), background_tasks: [subagent, shell] };

    expect(eventsOfPayload(body)[1]).toEqual({
      type: 'tasks',
      running: [
        { id: subagent?.id, type: subagent?.agent_type, description: subagent?.description },
        { id: shell?.id, type: 'shell', description: shell?.description },
      ],
    });
  });

  it('Stop lists no task it cannot name, and no description that says nothing', () => {
    const unnamed = { type: 'subagent', status: 'running', description: 'x' };
    const silent = { id: 'c1', type: 'monitor', status: 'pending', description: '' };
    const body = { ...payload('Stop'), background_tasks: [unnamed, silent, 'task', null] };

    expect(eventsOfPayload(body)[1]).toEqual({
      type: 'tasks',
      running: [{ id: 'c1', type: 'monitor' }],
    });
  });

  it('Stop that lists no tasks at all tells only the end of the turn', () => {
    const stop = payload('Stop');

    expect(eventsOfPayload({ ...stop, background_tasks: undefined })).toEqual([
      { type: 'turn-ended', lastMessage: stop.last_assistant_message },
    ]);
  });

  it.each([
    ['server_error', 'server'],
    ['rate_limit', 'rate-limit'],
    ['authentication_failed', 'other'],
  ])(
    'StopFailure on %s, as recorded: the turn failed, its error of the kind %s, with its text',
    (error, kind) => {
      const body = payload('StopFailure', (each) => each.error === error && !('agent_id' in each));

      expect(eventsOfPayload(body)).toEqual([
        { type: 'turn-failed', error: { kind, message: body.last_assistant_message } },
      ]);
    },
  );

  it.each([
    ['overloaded', 'server'],
    ['unknown', 'other'],
    ['invalid_request', 'other'],
    ['billing_error', 'other'],
    ['constructor', 'other'],
    [undefined, 'other'],
  ])('StopFailure on %s: the turn failed, its error of the kind %s', (error, kind) => {
    const failure = payload('StopFailure');

    expect(eventsOfPayload({ ...failure, error })).toEqual([
      { type: 'turn-failed', error: { kind, message: failure.last_assistant_message } },
    ]);
  });

  it('StopFailure with no text: the error is named by its type', () => {
    const { last_assistant_message: _, ...body } = payload('StopFailure', {
      error: 'rate_limit',
    });

    expect(eventsOfPayload(body)).toEqual([
      { type: 'turn-failed', error: { kind: 'rate-limit', message: 'rate_limit' } },
    ]);
  });

  it('PreCompact and PostCompact of a /compact: a compaction begins and ends', () => {
    expect(eventsOfPayload(payload('PreCompact'))).toEqual([{ type: 'compaction-began' }]);
    expect(eventsOfPayload(payload('PostCompact'))).toEqual([
      { type: 'compaction-ended', done: { trigger: 'manual' } },
    ]);
  });

  it("an automatic PreCompact begins nothing: the agent may write the summary beside a turn, after it or while idle, and apply it at a later request; only that compaction's PostCompact tells it done", () => {
    // Seen live (the live suite's L2, 2.1.337): the same payload as a /compact's, trigger `auto`.
    expect(eventsOfPayload({ ...payload('PreCompact'), trigger: 'auto' })).toEqual([]);
    expect(eventsOfPayload({ ...payload('PostCompact'), trigger: 'auto' })).toEqual([
      { type: 'compaction-ended', done: { trigger: 'auto' } },
    ]);
  });

  it('a PreCompact of no trigger it knows begins a compaction, as a /compact does', () => {
    const { trigger: _, ...untold } = payload('PreCompact');
    expect(eventsOfPayload(untold)).toEqual([{ type: 'compaction-began' }]);
  });

  it("SubagentStop: a background task finished, named by its agent_id, though it is the task's hook", () => {
    const body = subagentStop();

    expect(eventsOfPayload(body)).toEqual([
      { type: 'task-finished', id: body.agent_id, lastMessage: body.last_assistant_message },
    ]);
  });

  it('PostToolUse of an Agent launched in the background: a background task started, as the end of a turn lists it', () => {
    const body = launchedInTheBackground();
    const [listed] = eventsOfPayload(stopListing('subagent')).filter(
      (event) => event.type === 'tasks',
    );

    expect(eventsOfPayload(body)).toEqual([
      { type: 'working' },
      {
        type: 'task-started',
        task: listed?.type === 'tasks' ? listed.running[0] : undefined,
        ref: body.tool_use_id,
      },
      { type: 'call-ended', ref: body.tool_use_id, outcome: 'done', durationMs: body.duration_ms },
    ]);
  });

  it('PostToolUse of an Agent that ran in the foreground: it works on its turn, no task', () => {
    const body = launchedInTheBackground();
    const ranInTheForeground = {
      ...body,
      tool_response: { ...(body.tool_response as object), isAsync: false },
    };

    expect(eventsOfPayload(ranInTheForeground)).toEqual([
      { type: 'working' },
      { type: 'call-ended', ref: body.tool_use_id, outcome: 'done', durationMs: body.duration_ms },
    ]);
  });

  it("SubagentStop tells only that the task finished, and its turn is forgotten: its asked call's end settles nothing after it", () => {
    const stop = subagentStop();
    const asked: Record<string, unknown> = {
      ...payload('PermissionRequest', ofATask),
      agent_id: stop.agent_id,
    };
    const { tool_name, tool_input, prompt_id } = asked;
    const call = {
      ...payload('PreToolUse', ofATask),
      tool_name,
      tool_input,
      prompt_id,
      agent_id: stop.agent_id,
      tool_use_id: 'toolu_t',
    };
    const ran = {
      ...payload('PostToolUse', ofATask),
      tool_name,
      tool_input,
      prompt_id,
      agent_id: stop.agent_id,
      tool_use_id: 'toolu_t',
    };
    eventsOfPayload(call);
    eventsOfPayload(asked);

    expect(eventsOfPayload(stop)).toEqual([
      { type: 'task-finished', id: stop.agent_id, lastMessage: stop.last_assistant_message },
    ]);
    expect(eventsOfPayload(ran).map((event) => event.type)).toEqual(['call-ended']);
  });

  it('SubagentStart, and a SubagentStop that names no task, tell nothing', () => {
    expect(eventsOfPayload(subagentStart())).toEqual([]);
    expect(eventsOfPayload({ ...subagentStop(), agent_id: 7 })).toEqual([]);
  });

  it("a background task's own hooks tell nothing of the session: its tool calls (their start and end alone told, as the task's), its StopFailure", () => {
    const task = subagentStart();
    eventsOfPayload(task);

    expect(eventsOfPayload({ ...compactionFailure(), agent_id: task.agent_id })).toEqual([]);
    const pre = { ...payload('PreToolUse', ofATask), agent_id: task.agent_id };
    expect(eventsOfPayload(pre).map((event) => event.type)).toEqual(['call-started']);
    const post = { ...payload('PostToolUse', ofATask), agent_id: task.agent_id };
    expect(eventsOfPayload(post).map((event) => event.type)).toEqual(['call-ended']);
  });

  it('StopFailure carrying an agent_id that no SubagentStart named: the compaction failed, and ended', () => {
    expect(eventsOfPayload(compactionFailure())).toEqual([{ type: 'compaction-ended' }]);
  });

  it("StopFailure of a background task the driver knows, by its SubagentStart, tells nothing, before and after the task's end", () => {
    const task = subagentStart();
    eventsOfPayload(task);
    const taskFailure = { ...compactionFailure(), agent_id: task.agent_id };

    expect(eventsOfPayload(taskFailure)).toEqual([]);
    eventsOfPayload({ ...subagentStop(), agent_id: task.agent_id });
    expect(eventsOfPayload(taskFailure)).toEqual([]);
  });

  it("knows a session's tasks by its own hooks: another session's task is none of its", () => {
    const task = subagentStart();
    readHook({ key: 'chapter-2', path: HOOKS_PATH, body: task });

    expect(eventsOfPayload({ ...compactionFailure(), agent_id: task.agent_id })).toEqual([
      { type: 'compaction-ended' },
    ]);
  });

  it('forgets the tasks of a process that ended once its session starts again', () => {
    const task = subagentStart();
    eventsOfPayload(task);
    eventsOfPayload(payload('SessionEnd', { reason: 'other' }));
    eventsOfPayload(payload('SessionStart', { source: 'startup' }));

    expect(eventsOfPayload({ ...compactionFailure(), agent_id: task.agent_id })).toEqual([
      { type: 'compaction-ended' },
    ]);
  });

  it('SessionEnd after /exit: the agent exits by itself', () => {
    expect(eventsOfPayload(payload('SessionEnd', { reason: 'prompt_input_exit' }))).toEqual([
      { type: 'ending', reason: 'agent-exit' },
    ]);
  });

  it('SessionEnd for any other reason: the session is lost', () => {
    expect(eventsOfPayload(payload('SessionEnd', { reason: 'other' }))).toEqual([
      { type: 'ending', reason: 'lost' },
    ]);
  });

  it('SessionEnd of a /clear tells nothing: the process goes on, with a new conversation', () => {
    expect(eventsOfPayload(payload('SessionEnd', { reason: 'clear' }))).toEqual([]);
  });

  it('configures as HTTP hooks every event the driver reads but SessionStart', () => {
    expect([...HTTP_HOOK_EVENTS].sort()).toEqual(
      [
        'UserPromptSubmit',
        'PreToolUse',
        'PostToolUse',
        'Stop',
        'StopFailure',
        'PreCompact',
        'PostCompact',
        'SubagentStart',
        'SubagentStop',
        'SessionEnd',
        'PermissionRequest',
        'PostToolUseFailure',
        'PostToolBatch',
        'Notification',
        'Elicitation',
        'ElicitationResult',
      ].sort(),
    );
  });

  it('the events the driver does not configure tell nothing', () => {
    expect(eventsOfPayload(payload('PostModelSwitch'))).toEqual([]);
  });

  it('a request on another path, or with a body that is no payload, tells nothing', () => {
    expect(eventsOfPayload(payload('UserPromptSubmit'), '/mcp')).toEqual([]);
    expect(eventsOfPayload('Stop')).toEqual([]);
    expect(eventsOfPayload(null)).toEqual([]);
  });
});

describe("the start of a call, which a channel request's task is read from", () => {
  const ofTheChannel = (each: Readonly<Record<string, unknown>>) =>
    each.tool_name === 'mcp__house__awaitReview';

  it("tells a call of the session's own started, with its tool_use_id, beside its turn working", () => {
    const body = payload('PreToolUse', (each) => ofTheChannel(each) && !('agent_id' in each));

    expect(eventsOfPayload(body)).toEqual([
      { type: 'working' },
      { type: 'call-started', ref: body.tool_use_id, tool: 'mcp__house__awaitReview', summary: '' },
    ]);
  });

  it("tells a background task's call started with its task, and nothing of the session's turn", () => {
    const body = payload('PreToolUse', (each) => ofTheChannel(each) && 'agent_id' in each);

    expect(eventsOfPayload(body)).toEqual([
      {
        type: 'call-started',
        ref: body.tool_use_id,
        tool: 'mcp__house__awaitReview',
        summary: '',
        task: { id: body.agent_id, type: body.agent_type },
      },
    ]);
  });

  it('tells any call started, a Bash one too: the event is the hook’s, not the channel’s', () => {
    const body = payload('PreToolUse', { tool_name: 'Bash' });

    expect(eventsOfPayload(body)).toContainEqual({
      type: 'call-started',
      ref: body.tool_use_id,
      tool: 'Bash',
      summary: descriptionOf(body),
    });
  });

  it("reads the agent's own id of a channel call from its _meta, a string only", () => {
    const { callRefOf } = claudeCode();

    expect(callRefOf({ 'claudecode/toolUseId': 'toolu_1' })).toBe('toolu_1');
    expect(callRefOf({})).toBeUndefined();
    expect(callRefOf({ 'claudecode/toolUseId': 7 })).toBeUndefined();
  });
});

describe('what the hooks tell of the activity', () => {
  it("UserPromptSubmit: the prompt taken carries the agent's id of its turn, the prompt_id", () => {
    const body = payload('UserPromptSubmit');

    expect(eventsOfPayload(body)).toEqual([
      { type: 'prompt-taken', prompt: body.prompt, turn: body.prompt_id },
    ]);
    expect(body.prompt_id).not.toBe(body.session_id);
  });

  it('a prompt that begins <task-notification> is the agent’s own; one that only holds it is not', () => {
    const body = payload('UserPromptSubmit');
    const own = '<task-notification>\n<task-id>a1</task-id>\n</task-notification>';
    const turn = body.prompt_id;

    // The task it names finished first: the record queues the notification before its prompt.
    expect(eventsOfPayload({ ...body, prompt: own })).toEqual([
      { type: 'task-finished', id: 'a1' },
      { type: 'prompt-taken', prompt: own, turn, byAgent: true },
    ]);
    for (const typed of [` ${own}`, `Explain ${own}`]) {
      expect(eventsOfPayload({ ...body, prompt: typed })).toEqual([
        { type: 'prompt-taken', prompt: typed, turn },
      ]);
    }
  });

  it.each([
    ['an attribute on the opening', '<task-notification status="completed">'],
    ['a bare opening', '<task-notification>'],
  ])('a prompt that opens <task-notification, with %s, is the agent’s own', (_, opening) => {
    const body = payload('UserPromptSubmit');
    const own = `${opening}\n<task-id>a1</task-id>\n</task-notification>`;

    expect(eventsOfPayload({ ...body, prompt: own })).toEqual([
      { type: 'task-finished', id: 'a1' },
      { type: 'prompt-taken', prompt: own, turn: body.prompt_id, byAgent: true },
    ]);
  });

  it.each([
    ['a blank before it', ' <task-notification status="x">\n<task-id>a1</task-id>'],
    ['a word before it', 'Explain <task-notification status="x">\n<task-id>a1</task-id>'],
  ])('a prompt that holds <task-notification later is not the agent’s own: %s', (_, prompt) => {
    const body = payload('UserPromptSubmit');

    expect(eventsOfPayload({ ...body, prompt })).toEqual([
      { type: 'prompt-taken', prompt, turn: body.prompt_id },
    ]);
  });

  it.each([
    ['with its line above', 'Another Claude session sent a message:\n'],
    ['bare', ''],
  ])('a subagent’s report handed to its session, %s, is the agent’s own', (_, above) => {
    const body = payload('UserPromptSubmit');
    const own = `${above}<agent-message from="a1">\nCounted.\n</agent-message>`;
    const turn = body.prompt_id;

    // It names no task: the task's own notification tells its end.
    expect(eventsOfPayload({ ...body, prompt: own })).toEqual([
      { type: 'prompt-taken', prompt: own, turn, byAgent: true },
    ]);
    for (const typed of [`Explain ${own}`, 'Another Claude session sent a message: what is it?']) {
      expect(eventsOfPayload({ ...body, prompt: typed })).toEqual([
        { type: 'prompt-taken', prompt: typed, turn },
      ]);
    }
  });

  it("PostToolUseFailure: the call ended, failed, with the agent's error and the time it took", () => {
    const body = payload('PostToolUseFailure', { error: 'Exit code 3' });

    expect(eventsOfPayload(body)).toEqual([
      {
        type: 'call-ended',
        ref: body.tool_use_id,
        outcome: 'failed',
        error: 'Exit code 3',
        durationMs: body.duration_ms,
      },
    ]);
  });

  it('a call whose end says no time ended with none', () => {
    const { duration_ms: _, ...body } = payload('PostToolUse', { tool_name: 'Bash' });

    const [ended] = eventsOfPayload(body).filter((event) => event.type === 'call-ended');
    expect(ended).toEqual({ type: 'call-ended', ref: body.tool_use_id, outcome: 'done' });
    expect(ended).not.toHaveProperty('durationMs');
  });

  it.each([
    ['denied by the hook', 'denied'],
    ['refused in the terminal', 'refused'],
    ['run', 'ran'],
  ])(
    "PostToolBatch of a call %s: the batch's calls, each with the agent's response",
    (_, outcome) => {
      const body = payload('PostToolBatch', batchOf(outcome));
      const [call] = body.tool_calls as Record<string, unknown>[];

      expect(eventsOfPayload(body)).toEqual([
        {
          type: 'batch-ended',
          calls: [{ ref: call?.tool_use_id, response: call?.tool_response }],
        },
      ]);
    },
  );

  it('MessageDisplay is no hook the driver configures: posted anyway, it tells nothing', () => {
    expect(HTTP_HOOK_EVENTS).not.toContain('MessageDisplay');
    expect(eventsOfPayload(payload('MessageDisplay'))).toEqual([]);
  });

  it('PostCompact of an automatic compaction (derived: the scripted API makes none): its trigger', () => {
    expect(eventsOfPayload({ ...payload('PostCompact'), trigger: 'auto' })).toEqual([
      { type: 'compaction-ended', done: { trigger: 'auto' } },
    ]);
  });

  it('the failed compaction ended, and was not done', () => {
    const [ended] = eventsOfPayload(compactionFailure());

    expect(ended).toEqual({ type: 'compaction-ended' });
    expect(ended).not.toHaveProperty('done');
  });

  it("SubagentStop of a task: its last message; with none, none; a compaction's helper's tells nothing", () => {
    const stop = subagentStop();
    const { last_assistant_message: _, ...silent } = stop;
    const helpers = payload('SubagentStop', { agent_type: '' });

    expect(eventsOfPayload(stop)).toEqual([
      { type: 'task-finished', id: stop.agent_id, lastMessage: stop.last_assistant_message },
    ]);
    expect(eventsOfPayload(silent)).toEqual([{ type: 'task-finished', id: stop.agent_id }]);
    expect(eventsOfPayload(helpers)).toEqual([]);
  });
});

/** The recorded `PostToolBatch` of the session's own call that ended one way. */
function batchOf(outcome: string): ShapeChoice {
  return (each) => !('agent_id' in each) && shapeIs(each, outcome);
}

function shapeIs(each: Readonly<Record<string, unknown>>, outcome: string): boolean {
  const [call] = each.tool_calls as { tool_response?: unknown }[];
  return callOutcome(call?.tool_response) === outcome;
}

/** The description a recorded call carries: the summary the driver gives it. */
function descriptionOf(payload: Readonly<Record<string, unknown>>): unknown {
  return (payload.tool_input as { description?: unknown }).description;
}

describe("a background shell's start and a task's finish, from the hooks", () => {
  /** The session's `Bash` run in the background: its response names the shell's task. */
  const shellStarted = () =>
    payload(
      'PostToolUse',
      (each) =>
        each.tool_name === 'Bash' &&
        !('agent_id' in each) &&
        'backgroundTaskId' in ((each.tool_response as object | undefined) ?? {}),
    );

  /** The shell's notification as the agent writes it (shell-task's transcript), and a subagent's. */
  const SHELL_NOTIFICATION =
    '<task-notification>\n<task-id>bdlu3bbn2</task-id>\n<tool-use-id>toolu_fake_2_1</tool-use-id>\n<status>completed</status>\n<summary>Background command "Wait then say" completed (exit code 0)</summary>\n</task-notification>';
  const AGENT_NOTIFICATION =
    '<task-notification>\n<task-id>ac1605e45f0155b86</task-id>\n<status>completed</status>\n<summary>Agent "Count files" finished</summary>\n<result>Counted.</result>\n</task-notification>';

  it("PostToolUse of a Bash run in the background: a shell task started, named by its id, with the command's description, then the call's end", () => {
    const body = shellStarted();
    const response = body.tool_response as { backgroundTaskId: string };
    const input = body.tool_input as { description?: string };

    expect(eventsOfPayload(body)).toEqual([
      { type: 'working' },
      {
        type: 'task-started',
        task: { id: response.backgroundTaskId, type: 'shell', description: input.description },
        ref: body.tool_use_id,
      },
      { type: 'call-ended', ref: body.tool_use_id, outcome: 'done', durationMs: body.duration_ms },
    ]);
  });

  it('a background Bash with no description: its task has none', () => {
    const body = shellStarted();
    const { description: _, ...input } = body.tool_input as Record<string, unknown>;

    const [, started] = eventsOfPayload({ ...body, tool_input: input });

    expect(started).toMatchObject({ type: 'task-started', task: { type: 'shell' } });
    expect(started?.type === 'task-started' && started.task).not.toHaveProperty('description');
  });

  it('PostToolUse of a Bash in the foreground: no task', () => {
    const body = payload(
      'PostToolUse',
      (each) =>
        each.tool_name === 'Bash' &&
        !('agent_id' in each) &&
        !('backgroundTaskId' in ((each.tool_response as object | undefined) ?? {})),
    );

    expect(eventsOfPayload(body).map((event) => event.type)).toEqual(['working', 'call-ended']);
  });

  it.each([
    ["the shell's, with no result", SHELL_NOTIFICATION, { type: 'task-finished', id: 'bdlu3bbn2' }],
    [
      "a subagent's, with its result",
      AGENT_NOTIFICATION,
      { type: 'task-finished', id: 'ac1605e45f0155b86', lastMessage: 'Counted.' },
    ],
  ])(
    'UserPromptSubmit of a task notification, %s: the task finished, then the prompt the agent’s',
    (_, prompt, finished) => {
      const body: Record<string, unknown> = { ...payload('UserPromptSubmit'), prompt };

      expect(eventsOfPayload(body)).toEqual([
        finished,
        { type: 'prompt-taken', prompt, turn: body.prompt_id, byAgent: true },
      ]);
    },
  );

  it('a notification that names no task: the prompt alone', () => {
    const prompt = '<task-notification>\n<status>completed</status>\n</task-notification>';
    const body: Record<string, unknown> = { ...payload('UserPromptSubmit'), prompt };

    expect(eventsOfPayload(body)).toEqual([
      { type: 'prompt-taken', prompt, turn: body.prompt_id, byAgent: true },
    ]);
  });
});
