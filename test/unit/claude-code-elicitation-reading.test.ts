import { beforeEach, describe, expect, it } from 'vitest';
import { ELICITATION_CANCEL } from '../../src/claude-code/ask-replies.ts';
import { createHookReader } from '../../src/claude-code/hook-payloads.ts';
import { readInputForm } from '../../src/server/asks/input-form.ts';
import { type AskOfCall, type DriverEvent, HOOKS_PATH } from '../../src/server/driver.ts';
import { recordedPayload } from '../support/recorded-hooks.ts';

// Every payload is the pinned Claude Code's, as the contract suite recorded it (rows 60, 153,
// 154). A test changes a field only to make the hooks of one call or one server agree, as the
// agent's do, or to try a value of its own.

type Payload = Record<string, unknown>;

const KEY = 'chapter-1';
const ROOF_TOOL = 'mcp__elicit__choose_roof';

let readHook: ReturnType<typeof createHookReader>;
beforeEach(() => {
  readHook = createHookReader();
});

function read(body: Payload, key = KEY) {
  return readHook({ key, path: HOOKS_PATH, body });
}

/** The events of a hook, leaving out `working`, which a call's hook tells beside its asks, and the activity's `call-ended`. */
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

const formAsked = (fields: Payload = {}): Payload => ({
  ...recordedPayload('Elicitation', { mode: 'form' }),
  ...fields,
});
const urlAsked = (fields: Payload = {}): Payload => ({
  ...recordedPayload('Elicitation', { mode: 'url' }),
  ...fields,
});
const answered = (action: string, fields: Payload = {}): Payload => ({
  ...recordedPayload('ElicitationResult', { mode: 'form', action }),
  ...fields,
});

/** Picks a recorded call's hook of the session's own (no task's), of the tool. */
function ofTheSession(tool: string) {
  return (each: Readonly<Payload>) => each.tool_name === tool && !('agent_id' in each);
}

/** The `PreToolUse` of a call of a server's tool. */
function started(callId: string, server = 'elicit', tool = ROOF_TOOL): Payload {
  const pre = recordedPayload('PreToolUse', ofTheSession(ROOF_TOOL));
  return {
    ...pre,
    tool_name: tool,
    tool_use_id: callId,
    mcp_server: { ...(pre.mcp_server as Payload), name: server },
  };
}

/** The hook that tells a call ran (`PostToolUse`) or failed (`PostToolUseFailure`). */
function finished(call: Payload, event: 'PostToolUse' | 'PostToolUseFailure' = 'PostToolUse') {
  const { tool_name, tool_input, prompt_id, tool_use_id, mcp_server } = call;
  const post =
    event === 'PostToolUse'
      ? recordedPayload('PostToolUse', ofTheSession(ROOF_TOOL))
      : recordedPayload('PostToolUseFailure', (each) => !('agent_id' in each));
  return { ...post, tool_name, tool_input, prompt_id, tool_use_id, mcp_server };
}

const settled = (ref: string, by: 'terminal' | 'cancelled', answer?: unknown): DriverEvent =>
  ({
    type: 'ask-settled',
    ref,
    by,
    ...(answer === undefined ? {} : { answer }),
  }) as DriverEvent;

describe('which Elicitations open an ask', () => {
  it("opens an input request from a form's: its server, its message, its form as read", () => {
    read(started('toolu_1'));
    const asked = formAsked();

    expect(askOf(asked).content).toEqual({
      kind: 'input',
      server: 'elicit',
      message: 'Which roof should the house have?',
      form: readInputForm(asked.requested_schema),
    });
    expect(askOf(formAsked()).content).toMatchObject({
      form: {
        type: 'object',
        properties: { roof: { type: 'string', enum: ['flat', 'pitched'] } },
        required: ['roof'],
      },
    });
  });

  it('holds it for the keys, let go to the terminal for the form, closed by a cancel', () => {
    read(started('toolu_1'));
    const ask = askOf(formAsked());

    expect(ask.interrupt).toBe('keys');
    expect(ask.letGo).toEqual({ interrupt: 'close' });
    expect(ask.closingReply).toEqual({
      hookSpecificOutput: { hookEventName: 'Elicitation', action: 'cancel' },
    });
    expect(ask.held).toMatchObject({ hook: 'Elicitation' });
  });

  it("opens an input request from a URL's: its URL, no form", () => {
    expect(askOf(urlAsked()).content).toEqual({
      kind: 'input',
      server: 'elicit',
      message: 'Open the page to connect your account.',
      url: 'https://example.com/connect?state=abc',
    });
  });

  it.each([
    ['no server', { mcp_server_name: undefined }],
    ['a server no text', { mcp_server_name: 3 }],
    ['no message', { message: undefined }],
    ['a form with no schema', { requested_schema: undefined }],
    [
      'a form the cockpit cannot read',
      {
        requested_schema: {
          type: 'object',
          properties: { x: { type: 'string', pattern: 'a' } },
        },
      },
    ],
    ['another mode', { mode: 'other' }],
  ])('opens none for a form with %s', (_, fields) => {
    expect(read(formAsked(fields))).toEqual({ events: [] });
  });

  it.each(['javascript:alert(1)', '/relative', 'ftp://h/x', 'not a url', undefined])(
    'opens none for a URL that is no absolute http or https one: %j',
    (url) => {
      expect(read(urlAsked({ url }))).toEqual({ events: [] });
    },
  );

  it('opens its ask though no call of its server is open', () => {
    expect(askOf(formAsked()).content.kind).toBe('input');
  });

  it('reads the same content from the same payload in a fresh reader', () => {
    const first = askOf(formAsked()).content;
    readHook = createHookReader();
    expect(askOf(formAsked()).content).toEqual(first);
  });
});

describe('an elicitation tied to the call of its server', () => {
  it("is tied to the oldest unfinished call of its server: that call's end settles it cancelled, no other's", () => {
    const callA = started('toolu_a');
    const callB = started('toolu_b');
    const other = started('toolu_o', 'other', 'mcp__other__tool');
    read(callA);
    read(callB);
    read(other);
    const { ref } = askOf(formAsked());

    expect(askEvents(finished(other))).toEqual([]);
    expect(askEvents(finished(callB))).toEqual([]);
    expect(askEvents(finished(callA))).toEqual([settled(ref, 'cancelled')]);
  });

  it('ties a second elicitation of the server to the next call not tied yet', () => {
    const callA = started('toolu_a');
    const callB = started('toolu_b');
    read(callA);
    read(callB);
    askOf(formAsked());
    const second = askOf(formAsked());

    expect(askEvents(finished(callB))).toEqual([settled(second.ref, 'cancelled')]);
  });

  it.each(['PostToolUse', 'PostToolUseFailure'] as const)(
    "is settled cancelled by its call's %s",
    (event) => {
      const call = started('toolu_a');
      read(call);
      const { ref } = askOf(formAsked());

      expect(askEvents(finished(call, event))).toEqual([settled(ref, 'cancelled')]);
    },
  );

  it("is settled by no call's end when it was tied to none", () => {
    askOf(formAsked());
    const call = started('toolu_late');
    read(call);

    expect(askEvents(finished(call))).toEqual([]);
  });
});

describe("a person's answer in the terminal (ElicitationResult)", () => {
  it('settles the ask terminal with the accept and its values', () => {
    const { ref } = askOf(formAsked());

    expect(askEvents(answered('accept'))).toEqual([
      settled(ref, 'terminal', { action: 'accept', values: { roof: 'flat' } }),
    ]);
  });

  it('settles it with a decline, and with a cancel whose empty content is no values', () => {
    const first = askOf(formAsked());
    const second = askOf(formAsked());

    expect(askEvents(answered('decline'))).toEqual([
      settled(first.ref, 'terminal', { action: 'decline' }),
    ]);
    expect(askEvents(answered('cancel', { content: {} }))).toEqual([
      settled(second.ref, 'terminal', { action: 'cancel' }),
    ]);
  });

  it("settles a URL's with an accept of no values", () => {
    const { ref } = askOf(urlAsked());

    expect(
      askEvents(recordedPayload('ElicitationResult', { mode: 'url', action: 'accept' })),
    ).toEqual([settled(ref, 'terminal', { action: 'accept' })]);
  });

  it('gives no values for an accept whose content is no plain object', () => {
    const { ref } = askOf(formAsked());

    expect(askEvents(answered('accept', { content: ['flat'] }))).toEqual([
      settled(ref, 'terminal', { action: 'accept' }),
    ]);
  });

  it('settles it terminal with no answer for an action none of the three', () => {
    const { ref } = askOf(formAsked());

    expect(askEvents(answered('accept', { action: 'dismiss' }))).toEqual([
      settled(ref, 'terminal'),
    ]);
  });

  it('settles the oldest open elicitation of its server, none of another', () => {
    const other = askOf(formAsked({ mcp_server_name: 'other' }));
    const oldest = askOf(formAsked());
    askOf(formAsked());

    const events = askEvents(answered('decline'));

    expect(events).toEqual([settled(oldest.ref, 'terminal', { action: 'decline' })]);
    expect(events).not.toContainEqual(expect.objectContaining({ ref: other.ref }));
  });

  it("settles a URL's by its elicitation_id, not the oldest", () => {
    askOf(urlAsked({ elicitation_id: 'first' }));
    const second = askOf(urlAsked({ elicitation_id: 'second' }));

    expect(
      askEvents({
        ...recordedPayload('ElicitationResult', { mode: 'url', action: 'accept' }),
        elicitation_id: 'second',
      }),
    ).toEqual([settled(second.ref, 'terminal', { action: 'accept' })]);
  });

  it('settles nothing with no open elicitation of its server, nor once the turn forgot them', () => {
    expect(askEvents(answered('accept'))).toEqual([]);
    askOf(formAsked());
    read(recordedPayload('Stop'));

    expect(askEvents(answered('accept'))).toEqual([]);
  });

  it("settles it once: its call's end afterwards tells nothing", () => {
    const call = started('toolu_a');
    read(call);
    const { ref } = askOf(formAsked());

    expect(askEvents(answered('decline'))).toEqual([
      settled(ref, 'terminal', { action: 'decline' }),
    ]);
    expect(askEvents(finished(call))).toEqual([]);
  });

  it('opens nothing on the Notifications of a form shown or answered', () => {
    read(started('toolu_a'));
    askOf(formAsked());

    for (const type of ['elicitation_dialog', 'elicitation_response']) {
      expect(read(recordedPayload('Notification', { notification_type: type }))).toEqual({
        events: [],
      });
    }
  });
});

const TASK = 'a1b2c3';

/** The `PreToolUse` of a background task's call of a server's tool: it carries the task's `agent_id`. */
function tasksStarted(callId: string, task = TASK): Payload {
  const pre = recordedPayload(
    'PreToolUse',
    (each) => each.tool_name === ROOF_TOOL && 'agent_id' in each,
  );
  return { ...pre, tool_use_id: callId, agent_id: task, agent_type: 'general-purpose' };
}

/** The hook that tells a background task's call of a server's tool ran. */
function tasksFinished(call: Payload): Payload {
  const post = recordedPayload(
    'PostToolUse',
    (each) => each.tool_name === ROOF_TOOL && 'agent_id' in each,
  );
  const { tool_input, prompt_id, tool_use_id, mcp_server, agent_id, agent_type } = call;
  return { ...post, tool_input, prompt_id, tool_use_id, mcp_server, agent_id, agent_type };
}

/** A background task's `PostToolBatch`, of the task named. */
function tasksBatchEnded(task = TASK): Payload {
  const batch = recordedPayload('PostToolBatch', (each) => 'agent_id' in each);
  return { ...batch, agent_id: task };
}

describe("a background task's elicitation, told by its call", () => {
  it("an Elicitation of the server a task's unfinished call is of opens an input request naming the task: the Elicitation names none", () => {
    read(tasksStarted('toolu_t'));

    expect(askOf(formAsked()).content).toEqual({
      kind: 'input',
      server: 'elicit',
      message: formAsked().message,
      form: readInputForm(formAsked().requested_schema),
      task: { id: TASK, type: 'general-purpose' },
    });
  });

  it("keeps an elicitation's ways: held for the keys, let go for the form, closed by a cancel", () => {
    read(tasksStarted('toolu_t'));

    expect(askOf(formAsked())).toMatchObject({
      interrupt: 'keys',
      letGo: { interrupt: 'close' },
      closingReply: ELICITATION_CANCEL,
    });
  });

  it("is tied to the earliest-arrived untied call of its server across the session's and the tasks' turns: own first, then the task's", () => {
    read(started('toolu_own'));
    read(tasksStarted('toolu_t'));

    const first = askOf(formAsked()).content;
    const second = askOf(formAsked()).content;

    expect('task' in first).toBe(false);
    expect(second.task).toEqual({ id: TASK, type: 'general-purpose' });
  });

  it("the task's call first, the session's second: the first elicitation is the task's", () => {
    read(tasksStarted('toolu_t'));
    read(started('toolu_own'));

    expect(askOf(formAsked()).content.task).toEqual({ id: TASK, type: 'general-purpose' });
  });

  it("the task's call finished with its elicitation open settles it cancelled: its server gave up", () => {
    const call = tasksStarted('toolu_t');
    read(call);
    const { ref } = askOf(formAsked());

    expect(askEvents(tasksFinished(call))).toEqual([settled(ref, 'cancelled')]);
  });

  it('an ElicitationResult settles the earliest open elicitation of its server among every turn', () => {
    read(tasksStarted('toolu_t'));
    read(started('toolu_own'));
    const tasks = askOf(formAsked());
    askOf(formAsked());

    expect(askEvents(answered('accept'))).toEqual([
      settled(tasks.ref, 'terminal', { action: 'accept', values: answered('accept').content }),
    ]);
  });

  it("a task's form the cockpit cannot read opens no ask", () => {
    read(tasksStarted('toolu_t'));
    const unreadable = {
      type: 'object',
      properties: { roof: { type: 'string', pattern: '^f' } },
    };

    expect(read(formAsked({ requested_schema: unreadable }))).toEqual({ events: [] });
  });

  it("an elicitation with no untied call of its server is the session's own", () => {
    const call = tasksStarted('toolu_t');
    read(call);
    askOf(formAsked());

    expect('task' in askOf(formAsked()).content).toBe(false);
  });

  it("a task's PostToolBatch forgets the task's turn: its elicitation's answer settles nothing after it", () => {
    read(tasksStarted('toolu_t'));
    const first = askOf(formAsked()).content;

    read(tasksBatchEnded());

    expect(askEvents(answered('accept'))).toEqual([]);
    readHook = createHookReader();
    read(tasksStarted('toolu_t'));
    expect(askOf(formAsked()).content).toEqual(first);
  });
});
