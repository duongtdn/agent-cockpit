import { beforeEach, describe, expect, it } from 'vitest';
import { createHookReader } from '../../src/claude-code/hook-payloads.ts';
import { type AskOfCall, type DriverEvent, HOOKS_PATH } from '../../src/server/driver.ts';
import { recordedPayload } from '../support/recorded-hooks.ts';

// Every payload is the pinned Claude Code's, as the contract suite recorded it. A test changes a
// field only to make the hooks of one call agree, as the agent's do (the contract suite's rows
// 137, 142, 144, 146 and 147 show which fields a call's hooks share), or to try a value of its own.

type Payload = Record<string, unknown>;

const KEY = 'chapter-1';

let readHook: ReturnType<typeof createHookReader>;
beforeEach(() => {
  readHook = createHookReader();
});

function read(body: Payload, key = KEY) {
  return readHook({ key, path: HOOKS_PATH, body });
}

/**
 * The events of a hook, leaving out `working`, which every call's hook told before asks, and
 * `call-ended`, which a call's end tells for the activity alone (its own tests are the hooks').
 */
function askEvents(body: Payload, key = KEY): DriverEvent[] {
  return read(body, key).events.filter(
    (event) => event.type !== 'working' && event.type !== 'call-ended',
  );
}

/** The ask a hook opens, failing the test when it opens none. */
function askOf(body: Payload, key = KEY): AskOfCall {
  const { ask } = read(body, key);
  if (ask === undefined) throw new Error(`${String(body.hook_event_name)} opened no ask`);
  return ask;
}

const ofTheSession = (each: Readonly<Payload>) => !('agent_id' in each);

const bashAsked = () =>
  recordedPayload('PermissionRequest', (each) => each.tool_name === 'Bash' && ofTheSession(each));
const writeAsked = () => recordedPayload('PermissionRequest', { tool_name: 'Write' });
const readAsked = () => recordedPayload('PermissionRequest', { tool_name: 'Read' });
/** The description a recorded call's input carries, whichever call was recorded. */
function descriptionOf(call: Payload): string {
  const { description } = call.tool_input as { readonly description?: unknown };
  if (typeof description !== 'string') throw new Error('The recorded call has no description.');
  return description;
}
const tasksAsk = () => recordedPayload('PermissionRequest', (each) => 'agent_id' in each);

/** A permission of a `Read` of another file, of the same turn. */
function readOf(file: string): Payload {
  const asked = readAsked();
  return { ...asked, tool_input: { file_path: `/run/outside/${file}` } };
}

/** The `PreToolUse` of the call a permission is about: its tool, input and turn. */
function started(asked: Payload, callId: string): Payload {
  const { tool_name, tool_input, prompt_id } = asked;
  const pre = recordedPayload('PreToolUse', { tool_name: 'Read' });
  return { ...pre, tool_name, tool_input, prompt_id, tool_use_id: callId };
}

/**
 * A call's hook in `auto`, where the agent asks some permissions in its terminal alone (row 147);
 * the recorded calls are of `default`, where every permission comes through `PermissionRequest`.
 */
function inAuto(call: Payload): Payload {
  return { ...call, permission_mode: 'auto' };
}

/** The hook that tells a call ran (`PostToolUse`) or failed (`PostToolUseFailure`). */
function finished(call: Payload, event: 'PostToolUse' | 'PostToolUseFailure' = 'PostToolUse') {
  const { tool_name, tool_input, prompt_id, tool_use_id } = call;
  const post = recordedPayload(event, (each) => ofTheSession(each) && each.tool_name !== 'Agent');
  return { ...post, tool_name, tool_input, prompt_id, tool_use_id };
}

const notification = (type: string) => recordedPayload('Notification', { notification_type: type });
const batchEnded = () => recordedPayload('PostToolBatch', (each) => ofTheSession(each));

describe('which PermissionRequests open an ask', () => {
  it("one of the session's own opens a permission ask: its tool, its input and its description", () => {
    const asked = bashAsked();
    read(started(asked, 'toolu_1'));

    const outcome = read(asked);

    expect(outcome.events).toEqual([]);
    expect(outcome.ask).toEqual({
      ref: expect.any(String),
      content: {
        kind: 'permission',
        tool: 'Bash',
        input: asked.tool_input,
        description: descriptionOf(asked),
      },
      interrupt: 'reply',
      held: { hook: 'PermissionRequest', input: asked.tool_input },
    });
  });

  it('a call whose input carries no description opens an ask with none', () => {
    const asked = writeAsked();
    read(started(asked, 'toolu_1'));

    expect(askOf(asked).content).toEqual({
      kind: 'permission',
      tool: 'Write',
      input: asked.tool_input,
    });
  });

  it('one that came with no PreToolUse the driver read opens an ask still', () => {
    expect(read(bashAsked()).ask).toMatchObject({ content: { tool: 'Bash' } });
  });

  it('each ask has a reference of its own', () => {
    const refs = ['r1.txt', 'r2.txt', 'r3.txt'].map((file) => askOf(readOf(file)).ref);

    expect(new Set(refs).size).toBe(3);
  });
});

describe('an ask settled by its call', () => {
  it('PostToolUse of the call an ask is about: the call finished, by its reference', () => {
    const asked = bashAsked();
    const call = started(asked, 'toolu_1');
    read(call);
    const { ref } = askOf(asked);

    expect(read(finished(call)).events).toEqual([
      { type: 'working' },
      { type: 'call-ended', ref: 'toolu_1', outcome: 'done', durationMs: expect.any(Number) },
      { type: 'call-finished', ref },
    ]);
  });

  it('PostToolUseFailure of the call an ask is about: the call finished, by its reference', () => {
    const asked = bashAsked();
    const call = started(asked, 'toolu_1');
    read(call);
    const { ref } = askOf(asked);

    expect(read(finished(call, 'PostToolUseFailure')).events).toEqual([
      {
        type: 'call-ended',
        ref: 'toolu_1',
        outcome: 'failed',
        error: expect.any(String),
        durationMs: expect.any(Number),
      },
      { type: 'call-finished', ref },
    ]);
  });

  it('three concurrent Reads, asked out of their order: each one finished settles its own ask', () => {
    const asks = ['r1.txt', 'r2.txt', 'r3.txt'].map(readOf);
    const calls = asks.map((asked, index) => started(asked, `toolu_${index}`));
    for (const call of calls) read(call);
    const [ref1, ref2, ref3] = [asks[1], asks[2], asks[0]].map(
      (asked) => askOf(asked as Payload).ref,
    );

    expect(askEvents(finished(calls[0] as Payload))).toEqual([
      { type: 'call-finished', ref: ref3 },
    ]);
    expect(askEvents(finished(calls[2] as Payload))).toEqual([
      { type: 'call-finished', ref: ref2 },
    ]);
    expect(askEvents(finished(calls[1] as Payload))).toEqual([
      { type: 'call-finished', ref: ref1 },
    ]);
  });

  it.each(['PostToolUse', 'PostToolUseFailure'] as const)(
    "identical calls are twins: %s settles the ask of its own call, by the call's id, whichever opened first",
    (event) => {
      const asked = readAsked();
      const calls = ['toolu_1', 'toolu_2'].map((id) => started(asked, id));
      for (const call of calls) read(call);
      const [, second] = calls.map(() => askOf(asked).ref);

      expect(askEvents(finished(calls[1] as Payload, event))).toEqual([
        { type: 'call-finished', ref: second },
      ]);
    },
  );

  it('a call finished whose PreToolUse the driver never read settles the oldest open ask of its tool and input', () => {
    const asked = bashAsked();
    const { ref } = askOf(asked);

    expect(askEvents(finished(started(asked, 'toolu_1')))).toEqual([
      { type: 'call-finished', ref },
    ]);
  });

  it('a call finished of another input, another tool, or with no ask settles nothing', () => {
    const asked = readOf('r1.txt');
    read(started(asked, 'toolu_1'));
    read(asked);

    expect(askEvents(finished(started(readOf('r2.txt'), 'toolu_2')))).toEqual([]);
    expect(askEvents(finished(started({ ...asked, tool_name: 'Edit' }, 'toolu_3')))).toEqual([]);
  });

  it("a background task's call finished settles no ask of the session's, whatever its input", () => {
    const asked = bashAsked();
    read(started(asked, 'toolu_1'));
    askOf(asked);
    const tasksCall = { ...finished(started(asked, 'toolu_2')), agent_id: tasksAsk().agent_id };

    // Its end is told for the activity, the task's: nothing that settles.
    expect(read(tasksCall).events.map((event) => event.type)).toEqual(['call-ended']);
  });

  it("an ask is matched to its call's PreToolUse of the same turn only (prompt_id)", () => {
    const asked = bashAsked();
    read(inAuto(started({ ...asked, prompt_id: 'another-prompt' }, 'toolu_1')));
    askOf(asked);

    // The call has no ask: the agent asking in its terminal is about it.
    expect(askEvents(notification('permission_prompt'))).toEqual([
      { type: 'asked-in-terminal', ask: expect.anything() },
    ]);
  });

  it("asks and calls are each session's own", () => {
    const asked = bashAsked();
    const call = started(asked, 'toolu_1');
    read(call);
    askOf(asked);

    expect(askEvents(finished(call), 'chapter-2')).toEqual([]);
  });
});

describe('the end of a batch', () => {
  it("PostToolBatch of the session's own: the batch ended", () => {
    expect(read(batchEnded()).events).toEqual([
      { type: 'batch-ended', calls: [{ ref: expect.any(String), response: expect.any(String) }] },
    ]);
  });

  it("a batch's asks end with it: a twin of the next batch settles its own ask", () => {
    const asked = bashAsked();
    read(started(asked, 'toolu_1'));
    askOf(asked);
    read(batchEnded());
    const next = started(asked, 'toolu_2');
    read(next);
    const { ref } = askOf(asked);

    expect(askEvents(finished(next))).toEqual([{ type: 'call-finished', ref }]);
  });
});

describe('a permission asked in the terminal only', () => {
  it.each(['permission_prompt', 'agent_needs_input'])(
    'Notification %s while a call has no ask: an ask of that call, from its PreToolUse',
    (type) => {
      const call = inAuto(started(bashAsked(), 'toolu_1'));
      read(call);

      expect(read(notification(type)).events).toEqual([
        {
          type: 'asked-in-terminal',
          ask: {
            ref: expect.any(String),
            content: {
              kind: 'permission',
              tool: 'Bash',
              input: call.tool_input,
              description: descriptionOf(call),
            },
            interrupt: 'keys',
          },
        },
      ]);
    },
  );

  it('the panel then the dialog: one ask, opened by the first Notification', () => {
    read(inAuto(started(bashAsked(), 'toolu_1')));
    read(notification('agent_needs_input'));

    expect(read(notification('permission_prompt')).events).toEqual([]);
  });

  it('the oldest call with no ask is the one asked about', () => {
    const held = readOf('r1.txt');
    read(inAuto(started(held, 'toolu_1')));
    read(inAuto(started(readOf('r2.txt'), 'toolu_2')));
    read(inAuto(started(readOf('r3.txt'), 'toolu_3')));
    askOf(held);

    expect(read(notification('permission_prompt')).events).toEqual([
      {
        type: 'asked-in-terminal',
        ask: expect.objectContaining({
          content: expect.objectContaining({ input: readOf('r2.txt').tool_input }),
        }),
      },
    ]);
  });

  it('settled by its call finished, by its reference', () => {
    const call = inAuto(started(bashAsked(), 'toolu_1'));
    read(call);
    const [asked] = read(notification('permission_prompt')).events;
    const ref = asked?.type === 'asked-in-terminal' ? asked.ask.ref : 'none';

    expect(askEvents(finished(call))).toEqual([{ type: 'call-finished', ref }]);
  });

  it('a Notification that follows a held PermissionRequest opens nothing', () => {
    const asked = bashAsked();
    read(inAuto(started(asked, 'toolu_1')));
    askOf(asked);

    expect(read(notification('permission_prompt')).events).toEqual([]);
  });

  it("a call of default mode is never asked about in the terminal alone: a held ask's Notification while a call allowed by a rule still runs opens nothing", () => {
    const asked = bashAsked();
    read(started(readOf('r1.txt'), 'toolu_1'));
    read(started(asked, 'toolu_2'));
    askOf(asked);

    expect(read(notification('permission_prompt')).events).toEqual([]);
  });

  it("in auto, a held ask's Notification while a call allowed by a rule still runs opens an ask of that call: nothing tells it from one asked in the terminal", () => {
    const asked = bashAsked();
    read(inAuto(started(readOf('r1.txt'), 'toolu_1')));
    read(inAuto(started(asked, 'toolu_2')));
    askOf(asked);

    expect(read(notification('permission_prompt')).events).toEqual([
      { type: 'asked-in-terminal', ask: expect.objectContaining({ ref: expect.any(String) }) },
    ]);
  });

  it('a Notification with no call unfinished opens nothing', () => {
    const call = inAuto(started(bashAsked(), 'toolu_1'));
    expect(read(notification('permission_prompt')).events).toEqual([]);

    read(call);
    read(finished(call));
    expect(read(notification('permission_prompt')).events).toEqual([]);
  });

  it("a background task's Notification, or one of another type, opens nothing", () => {
    read(inAuto(started(bashAsked(), 'toolu_1')));
    const tasks = { ...notification('permission_prompt'), agent_id: tasksAsk().agent_id };
    const idle = { ...notification('permission_prompt'), notification_type: 'idle_prompt' };

    expect(read(tasks).events).toEqual([]);
    expect(read(idle).events).toEqual([]);
  });
});

describe('a turn, or a process, drops its calls and asks', () => {
  it.each([
    ['the next prompt (a plain "No" or Esc ends the turn with no PostToolUse)', 'UserPromptSubmit'],
    ['the session starting', 'SessionStart'],
    ['the session ending', 'SessionEnd'],
    ['the turn ending', 'Stop'],
    ['the turn failing', 'StopFailure'],
  ])('at %s', (_, event) => {
    const asked = bashAsked();
    const call = started(asked, 'toolu_1');
    read(call);
    askOf(asked);
    read(inAuto(started(readOf('r1.txt'), 'toolu_2')));

    read(recordedPayload(event, ofTheSession));

    expect(askEvents(finished(call))).toEqual([]);
    expect(read(notification('permission_prompt')).events).toEqual([]);
  });

  it.each(['Stop', 'StopFailure'])(
    'at %s, with no UserPromptSubmit after it: an identical call of the next turn settles its own ask',
    (event) => {
      const asked = bashAsked();
      read(started(asked, 'toolu_1'));
      askOf(asked);
      read(recordedPayload(event, ofTheSession));
      const next = started({ ...asked, prompt_id: 'next-turn' }, 'toolu_2');
      read(next);
      const { ref } = askOf({ ...asked, prompt_id: 'next-turn' });

      expect(askEvents(finished(next))).toEqual([{ type: 'call-finished', ref }]);
    },
  );
});

const questionAsked = () => recordedPayload('PermissionRequest', { tool_name: 'AskUserQuestion' });
const planAsked = () => recordedPayload('PermissionRequest', { tool_name: 'ExitPlanMode' });

/** A question's `PreToolUse`, of the recorded call, in a mode. */
function questionStarted(mode: string, callId = 'toolu_q'): Payload {
  const pre = recordedPayload('PreToolUse', { tool_name: 'AskUserQuestion' });
  return { ...pre, permission_mode: mode, tool_use_id: callId };
}

/** A call's input of two questions: one with a header, descriptions and several choices; one with neither. */
const TWO_QUESTIONS = {
  questions: [
    {
      question: 'Which colors should it show?',
      header: 'Colors',
      options: [
        { label: 'Red', description: 'Warm' },
        { label: 'Blue', description: 'Cool' },
      ],
      multiSelect: true,
    },
    { question: 'Which fruit?', options: [{ label: 'Mango' }, { label: 'Kiwi' }] },
  ],
};

describe("a question's and a plan's PermissionRequest", () => {
  it('a question opens a question ask: each question, its header, its options with their descriptions, whether several may be chosen, in order', () => {
    const asked = { ...questionAsked(), tool_input: TWO_QUESTIONS };
    read(started(asked, 'toolu_1'));

    expect(askOf(asked).content).toEqual({
      kind: 'question',
      questions: [
        {
          text: 'Which colors should it show?',
          header: 'Colors',
          options: [
            { label: 'Red', description: 'Warm' },
            { label: 'Blue', description: 'Cool' },
          ],
          multiple: true,
        },
        { text: 'Which fruit?', options: [{ label: 'Mango' }, { label: 'Kiwi' }], multiple: false },
      ],
    });
  });

  it('an empty header or description is left out', () => {
    const asked = {
      ...questionAsked(),
      tool_input: {
        questions: [
          {
            question: 'Which?',
            header: '',
            options: [{ label: 'A', description: '' }, { label: 'B' }],
          },
        ],
      },
    };

    expect(askOf(asked).content).toEqual({
      kind: 'question',
      questions: [{ text: 'Which?', options: [{ label: 'A' }, { label: 'B' }], multiple: false }],
    });
  });

  it.each([
    [
      "the plan file's text, as it is",
      { plan: '# Plan\n\n1. Add it.\n', planFilePath: '/p.md' },
      '# Plan\n\n1. Add it.\n',
    ],
    ['none, with no plan file', {}, ''],
    ['none, when the plan is no string', { plan: 3 }, ''],
  ])('a plan opens a plan ask: %s', (_case, input, plan) => {
    const asked = { ...planAsked(), tool_input: input };
    read(started(asked, 'toolu_1'));

    expect(askOf(asked).content).toEqual({ kind: 'plan', plan });
  });

  it.each([
    ['no questions', {}],
    ['an empty list', { questions: [] }],
    ['no list', { questions: 'Which?' }],
    ['a question with no text', { questions: [{ options: [{ label: 'A' }] }] }],
    ['a question with no options', { questions: [{ question: 'Which?', options: [] }] }],
    [
      'an option with no label',
      { questions: [{ question: 'Which?', options: [{ description: 'A' }] }] },
    ],
  ])('a question it cannot read opens no ask: %s', (_case, input) => {
    const asked = { ...questionAsked(), tool_input: input };
    read(started(asked, 'toolu_1'));

    expect(read(asked)).toEqual({ events: [] });
  });

  it("a question it cannot read stays its call's: the Notification that follows opens no ask in the terminal", () => {
    const asked = { ...questionAsked(), tool_input: { questions: [] }, permission_mode: 'auto' };
    read(inAuto(started(asked, 'toolu_1')));
    read(asked);

    expect(read(notification('permission_prompt')).events).toEqual([]);
  });

  it('a question it cannot read, asked in the terminal alone, opens no ask there either: the Notification tells nothing', () => {
    const asked = { ...questionAsked(), tool_input: { questions: [] } };
    read(inAuto(started(asked, 'toolu_1')));

    expect(read(notification('permission_prompt'))).toEqual({ events: [] });
  });

  it.each([questionAsked, planAsked])(
    'one that came with no PreToolUse the driver read opens its ask still: %#',
    (asked) => {
      expect(askOf(asked()).content.kind).toBe(
        asked().tool_name === 'ExitPlanMode' ? 'plan' : 'question',
      );
    },
  );

  it.each([questionAsked, planAsked])(
    "its ask is stopped by the interrupt reply, the hook's request noted for the answer: %#",
    (asked) => {
      const payload = asked();
      expect(askOf(payload)).toMatchObject({
        interrupt: 'reply',
        held: { hook: 'PermissionRequest', input: payload.tool_input },
      });
    },
  );

  it('a Notification that follows a held question opens nothing', () => {
    const asked = { ...questionAsked(), permission_mode: 'auto' };
    read(inAuto(started(asked, 'toolu_1')));
    askOf(asked);

    expect(read(notification('permission_prompt')).events).toEqual([]);
  });
});

describe("a question's or a plan's call finished, by its id", () => {
  it("a question answered in the terminal: PostToolUse with its call's id and another input (the answers added) finishes the ask's call", () => {
    const asked = questionAsked();
    const call = started(asked, 'toolu_1');
    read(call);
    const { ref } = askOf(asked);
    const post = recordedPayload('PostToolUse', { tool_name: 'AskUserQuestion' });

    expect(askEvents({ ...post, prompt_id: call.prompt_id, tool_use_id: 'toolu_1' })).toEqual([
      { type: 'call-finished', ref },
    ]);
  });

  it("a plan approved in the terminal: PostToolUse with its call's id and the input {} finishes the ask's call", () => {
    const asked = planAsked();
    const call = started(asked, 'toolu_1');
    read(call);
    const { ref } = askOf(asked);
    const post = recordedPayload('PostToolUse', { tool_name: 'ExitPlanMode' });

    expect(askEvents({ ...post, prompt_id: call.prompt_id, tool_use_id: 'toolu_1' })).toEqual([
      { type: 'call-finished', ref },
    ]);
  });
});

describe('a question in dontAsk, held on its PreToolUse', () => {
  it("one of the session's own opens a question ask held on it, beside its working event, stopped by keys", () => {
    const pre = questionStarted('dontAsk');
    const outcome = read(pre);

    expect(outcome.events).toEqual([
      { type: 'working' },
      { type: 'call-started', ref: pre.tool_use_id, tool: 'AskUserQuestion', summary: '' },
    ]);
    expect(outcome.ask).toEqual({
      ref: expect.any(String),
      content: expect.objectContaining({ kind: 'question' }),
      interrupt: 'keys',
      held: { hook: 'PreToolUse', input: pre.tool_input },
    });
  });

  it.each([
    ['another tool in dontAsk', { ...started(bashAsked(), 'toolu_1'), permission_mode: 'dontAsk' }],
    ['a question in default', questionStarted('default')],
    ['a question in auto', questionStarted('auto')],
  ])('%s opens no ask: its PreToolUse is answered at once', (_case, pre) => {
    expect(read(pre).ask).toBeUndefined();
  });

  it("a background task's opens nothing", () => {
    const pre = { ...questionStarted('dontAsk'), agent_id: tasksAsk().agent_id };
    expect(read(pre).ask).toBeUndefined();
  });

  it('the asking Notification that follows opens nothing: the call is asked', () => {
    read(questionStarted('dontAsk'));

    expect(read(notification('permission_prompt')).events).toEqual([]);
  });

  it('a question it cannot read opens no ask', () => {
    const pre = { ...questionStarted('dontAsk'), tool_input: { questions: [] } };
    expect(read(pre).ask).toBeUndefined();
  });
});

/** The background task's call a task's permission is about: its `PreToolUse`, of the task's own. */
function tasksCallStarted(asked: Payload, callId: string): Payload {
  const { tool_name, tool_input, prompt_id, agent_id, agent_type } = asked;
  const pre = recordedPayload(
    'PreToolUse',
    (each) => each.tool_name === 'Bash' && 'agent_id' in each,
  );
  return { ...pre, tool_name, tool_input, prompt_id, tool_use_id: callId, agent_id, agent_type };
}

/** The hook that tells a background task's call ran (`PostToolUse`) or failed (`PostToolUseFailure`). */
function tasksCallFinished(
  call: Payload,
  event: 'PostToolUse' | 'PostToolUseFailure' = 'PostToolUse',
): Payload {
  const { agent_id, agent_type } = call;
  return { ...finished(call, event), agent_id, agent_type };
}

/** A background task's permission, of the task named. */
function asTask(asked: Payload, agentId: string): Payload {
  return { ...asked, agent_id: agentId };
}

const tasksBatchRan = () =>
  recordedPayload('PostToolBatch', (each) => 'agent_id' in each && !denied(each));
const tasksBatchDenied = () =>
  recordedPayload('PostToolBatch', (each) => 'agent_id' in each && denied(each));

/** The calls a recorded `PostToolBatch` lists, as the driver tells them: a response that is no text (an MCP tool's) left out. */
function callsListed(batch: Readonly<Payload>): { ref: string; response?: string }[] {
  const calls = batch.tool_calls as { tool_use_id: string; tool_response: unknown }[];
  return calls.map(({ tool_use_id: ref, tool_response: response }) =>
    typeof response === 'string' ? { ref, response } : { ref },
  );
}

/** Whether a `PostToolBatch` lists a call the person or the hook denied. */
function denied(batch: Readonly<Payload>): boolean {
  return JSON.stringify(batch.tool_calls).includes('denied');
}

/** The session's own `Stop`, listing these background subagents as running. */
function stopListing(...ids: string[]): Payload {
  const stop = recordedPayload('Stop', (each) => Array.isArray(each.background_tasks));
  const running = ids.map((id) => ({
    id,
    type: 'subagent',
    status: 'running',
    agent_type: 'general-purpose',
  }));
  return { ...stop, background_tasks: running };
}

describe("a background task's asks", () => {
  it("a task's PermissionRequest after its PreToolUse opens a permission ask naming the task, shown in the terminal only once let go", () => {
    const asked = tasksAsk();
    read(tasksCallStarted(asked, 'toolu_t1'));

    expect(askOf(asked)).toEqual({
      ref: expect.any(String),
      content: {
        kind: 'permission',
        tool: 'Bash',
        input: asked.tool_input,
        description: (asked.tool_input as { description: string }).description,
        task: { id: asked.agent_id, type: asked.agent_type },
      },
      interrupt: 'reply',
      letGo: { interrupt: 'keys' },
      held: { hook: 'PermissionRequest', input: asked.tool_input },
    });
  });

  it("the task's type is empty when the payload names none", () => {
    const { agent_type: _left, ...asked } = tasksAsk();

    expect(askOf(asked).content.task).toEqual({ id: asked.agent_id, type: '' });
  });

  it("an ask of the session's own carries no task at all", () => {
    expect('task' in askOf(bashAsked()).content).toBe(false);
  });

  it("matched in the task's turn: the task's call finished settles the task's ask, the session's own the session's", () => {
    const own = bashAsked();
    const tasks = { ...tasksAsk(), tool_input: own.tool_input, prompt_id: own.prompt_id };
    const ownCall = started(own, 'toolu_1');
    const tasksCall = tasksCallStarted(tasks, 'toolu_t1');
    read(ownCall);
    read(tasksCall);
    const ownRef = askOf(own).ref;
    const tasksRef = askOf(tasks).ref;

    expect(askEvents(tasksCallFinished(tasksCall))).toEqual([
      { type: 'call-finished', ref: tasksRef },
    ]);
    expect(askEvents(finished(ownCall))).toEqual([{ type: 'call-finished', ref: ownRef }]);
  });

  it.each(['PostToolUse', 'PostToolUseFailure'] as const)(
    "a task's %s settles its ask: the call finished",
    (event) => {
      const asked = tasksAsk();
      const call = tasksCallStarted(asked, 'toolu_t1');
      read(call);
      const { ref } = askOf(asked);

      expect(read(tasksCallFinished(call, event)).events).toEqual([
        expect.objectContaining({
          type: 'call-ended',
          ref: 'toolu_t1',
          task: { id: asked.agent_id, type: 'general-purpose' },
        }),
        { type: 'call-finished', ref },
      ]);
    },
  );

  it.each([
    ['its calls ran', tasksBatchRan],
    ['a call denied', tasksBatchDenied],
  ])(
    "a task's PostToolBatch (%s) tells the task's batch ended, and nothing of the session's",
    (_case, batch) => {
      const payload = batch();

      expect(read(payload).events).toEqual([
        {
          type: 'batch-ended',
          calls: callsListed(payload),
          task: payload.agent_id,
        },
      ]);
    },
  );

  it.each([questionAsked, planAsked])(
    "a task's question or plan, if one came, opens its kind's ask naming the task: %#",
    (asked) => {
      const payload = { ...asked(), agent_id: tasksAsk().agent_id, agent_type: 'general-purpose' };
      const { content } = askOf(payload);

      expect(content.kind).toBe(asked().tool_name === 'ExitPlanMode' ? 'plan' : 'question');
      expect(content.task).toEqual({ id: payload.agent_id, type: 'general-purpose' });
    },
  );

  it("a permission_prompt Notification after only a task's unasked call opens nothing: no Notification names a task", () => {
    read(inAuto(tasksCallStarted(tasksAsk(), 'toolu_t1')));

    expect(askEvents(notification('permission_prompt'))).toEqual([]);
  });

  it('two tasks asking about the same call: two asks, each naming its task, each settled by its own call', () => {
    const first = asTask(tasksAsk(), 'a1');
    const second = asTask(tasksAsk(), 'b2');
    const firstCall = tasksCallStarted(first, 'toolu_a1');
    const secondCall = tasksCallStarted(second, 'toolu_b2');
    read(firstCall);
    read(secondCall);
    const firstAsk = askOf(first);
    const secondAsk = askOf(second);

    expect([firstAsk.content.task?.id, secondAsk.content.task?.id]).toEqual(['a1', 'b2']);
    expect(askEvents(tasksCallFinished(secondCall))).toEqual([
      { type: 'call-finished', ref: secondAsk.ref },
    ]);
    expect(askEvents(tasksCallFinished(firstCall))).toEqual([
      { type: 'call-finished', ref: firstAsk.ref },
    ]);
  });

  it("SubagentStop forgets the task's turn: its asked call's end settles nothing after it", () => {
    const asked = tasksAsk();
    const call = tasksCallStarted(asked, 'toolu_t1');
    read(call);
    askOf(asked);

    read({ ...recordedPayload('SubagentStop'), agent_id: asked.agent_id });

    expect(askEvents(tasksCallFinished(call))).toEqual([]);
  });

  it("the session's own Stop forgets its own turn only: a task's ask is still settled by its call", () => {
    const asked = tasksAsk();
    const call = tasksCallStarted(asked, 'toolu_t1');
    read(call);
    const { ref } = askOf(asked);

    read(stopListing(asked.agent_id as string));

    expect(askEvents(tasksCallFinished(call))).toEqual([{ type: 'call-finished', ref }]);
  });

  it("the session's own Stop no longer listing a task forgets that task's turn; one still listed is kept", () => {
    const gone = asTask(tasksAsk(), 'a1');
    const kept = asTask(tasksAsk(), 'b2');
    const goneCall = tasksCallStarted(gone, 'toolu_a1');
    const keptCall = tasksCallStarted(kept, 'toolu_b2');
    read(goneCall);
    read(keptCall);
    askOf(gone);
    const { ref } = askOf(kept);

    read(stopListing('b2'));

    expect(askEvents(tasksCallFinished(goneCall))).toEqual([]);
    expect(askEvents(tasksCallFinished(keptCall))).toEqual([{ type: 'call-finished', ref }]);
  });

  it.each([
    ['the session starting', () => recordedPayload('SessionStart', { source: 'startup' })],
    ['the session ending', () => recordedPayload('SessionEnd', { reason: 'other' })],
  ])("%s forgets every task's turn", (_case, hook) => {
    const asked = tasksAsk();
    const call = tasksCallStarted(asked, 'toolu_t1');
    read(call);
    askOf(asked);

    read(hook());

    expect(askEvents(tasksCallFinished(call))).toEqual([]);
  });

  it("a /clear's SessionEnd keeps a task's turn: the same process goes on", () => {
    const asked = tasksAsk();
    const call = tasksCallStarted(asked, 'toolu_t1');
    read(call);
    const { ref } = askOf(asked);

    read(recordedPayload('SessionEnd', { reason: 'clear' }));

    expect(askEvents(tasksCallFinished(call))).toEqual([{ type: 'call-finished', ref }]);
  });

  it("a task's hooks tell the session nothing but its call started, which moves no state, and what settles its asks", () => {
    const asked = tasksAsk();
    const call = tasksCallStarted(asked, 'toolu_t1');

    const told = [call, asked, tasksCallFinished(call)].flatMap((hook) => read(hook).events);

    // `call-ended` is the activity's alone, which no state follows.
    expect(told.map((event) => event.type)).toEqual([
      'call-started',
      'call-ended',
      'call-finished',
    ]);
  });

  it("a task's turns are each session's own", () => {
    const asked = tasksAsk();
    const call = tasksCallStarted(asked, 'toolu_t1');
    read(call);
    askOf(asked);

    expect(askEvents(tasksCallFinished(call), 'chapter-2')).toEqual([]);
  });
});
