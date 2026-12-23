import { describe, expect, it } from 'vitest';
import type { LoggedRequest, RequestMessage, ScriptedAnswer } from '../support/fake-api/index.ts';
import { HOSTED_TEXT } from '../support/hosted-numbers.ts';
import { answerTextTo, studyDeskAnswer } from '../support/scripted-study-desk.ts';

/**
 * What the study desk's scripted model decides at each turn, from a
 * conversation as the pinned agent sends it. The agent's own texts are copied
 * from what 2.1.346 sent: a waiting call it moves to the background, the
 * notice that brings such a call's result, a call that was never answered.
 */

const TOOL = {
  next: 'mcp__study-desk__next_assignment',
  answer: 'mcp__study-desk__return_answer',
  check: 'mcp__study-desk__return_check',
  fail: 'mcp__study-desk__fail_assignment',
  clarify: 'mcp__study-desk__clarify',
} as const;
type Tool = keyof typeof TOOL;

const LOCAL_PROMPT =
  "Work for the study desk: call the channel's tool next_assignment and do each assignment it hands you, until I tell you to stop.";
const HOSTED_SENTENCE = 'Call next_assignment and keep the loop going.';

const NEVER_ANSWERED =
  'MCP server "study-desk" never answered tool "next_assignment". The outcome is unknown: the call may have finished, may still be running, or may never have started. Check what it did before you repeat it.';
const MOVED =
  'MCP tool "study-desk/next_assignment" is still running after 120s. It was moved to the background as task k1 and keeps running; you\'ll receive a notification with the result when it completes. You can keep working in the meantime. To stop it, use TaskStop with task_id "k1". Note: it does not survive exiting this session.';

const typed = (text: string): RequestMessage => ({
  role: 'user',
  content: [
    { type: 'text', text: '<system-reminder>\nToday is a day.\n</system-reminder>' },
    { type: 'text', text },
  ],
});

let calls = 0;
/** A call of the model's, and what it was given for it. */
function called(tool: Tool, text: string, isError = false): RequestMessage[] {
  calls += 1;
  const id = `toolu_${calls}`;
  return [
    { role: 'assistant', content: [{ type: 'tool_use', id, name: TOOL[tool], input: {} }] },
    {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: id,
          content: [{ type: 'text', text }],
          ...(isError ? { is_error: true } : {}),
        },
      ],
    },
  ];
}

/** The agent's own message as a call it moved to the background ends. */
function noticed(result: string, status: 'completed' | 'failed' = 'completed'): RequestMessage[] {
  const text = [
    '<system-reminder>',
    '[SYSTEM NOTIFICATION - NOT USER INPUT]',
    'This is an automated background-task event, NOT a message from the user.',
    '<task-notification>',
    '<task-id>k1</task-id>',
    `<status>${status}</status>`,
    `<summary>MCP task k1 (study-desk/next_assignment) ${status}.</summary>`,
    '<result>',
    status === 'failed' ? `Task failed: ${result}` : result,
    '</result>',
    '</task-notification>',
    '</system-reminder>',
  ].join('\n');
  return [
    { role: 'assistant', content: [{ type: 'text', text: 'I wait for work.' }] },
    { role: 'user', content: [{ type: 'text', text }] },
  ];
}

const question = (text: string, id = 'q-1') =>
  JSON.stringify({ id, kind: 'answer', input: { question: text } });
const attempt = (text: string, id = 'c-1') =>
  JSON.stringify({ id, kind: 'check', input: { task: 'Write a palindrome.', attempt: text } });

const WAYS: readonly [string, (assignment: string) => RequestMessage[]][] = [
  ['its waiting call’s result', (assignment) => called('next', assignment)],
  ['the notice of one moved', (assignment) => [...called('next', MOVED), ...noticed(assignment)]],
];

/** The model's next turn: what it says, what it calls, and how long it takes to write. */
function nextTurn(...messages: readonly RequestMessage[]) {
  const request: LoggedRequest = {
    number: 1,
    kind: 'conversation',
    method: 'POST',
    path: '/v1/messages',
    body: { messages },
  };
  const answer = studyDeskAnswer(request);
  if (answer === undefined) return undefined;
  const blocks = turnOf(answer).blocks;
  const said = blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n');
  const uses = blocks.flatMap((block) => (block.type === 'tool_use' ? [block] : []));
  return {
    said,
    calls: uses.map(({ name, input }) => ({ name, input })),
    writtenOverMs:
      answer.kind === 'paced' ? Math.ceil(said.length / answer.pieceLength) * answer.gapMs : 0,
  };
}

function turnOf(answer: ScriptedAnswer) {
  if (answer.kind === 'error') throw new Error('The scripted desk answers no API error.');
  return answer.kind === 'turn' ? answer : answer.turn;
}

const waits = { name: TOOL.next, input: {} };
const answers = (text: string, id = 'q-1') => ({
  name: TOOL.answer,
  input: { assignment: id, result: { answer: text } },
});

describe('the scripted desk of a hosted page', () => {
  it('waits for work at the sentence the page shows', () => {
    expect(nextTurn(typed(HOSTED_SENTENCE))?.calls).toEqual([waits]);
  });

  it('ends its turn, and calls nothing, when its waiting call was moved to the background', () => {
    const next = nextTurn(typed(HOSTED_SENTENCE), ...called('next', MOVED));

    expect(next?.calls).toEqual([]);
    expect(next?.said).toBe('I wait for work.');
  });

  it('goes on waiting, and calls nothing, when a call of its own waits already', () => {
    const next = nextTurn(
      typed(HOSTED_SENTENCE),
      ...called('next', MOVED),
      typed(HOSTED_SENTENCE),
      ...called('next', HOSTED_TEXT.alreadyOpen, true),
    );

    expect(next?.calls).toEqual([]);
    expect(next?.said).toBe('I wait for work.');
  });

  it.each([
    ['a question', question('What is a tide?'), answers(answerTextTo('What is a tide?'))],
    [
      'an attempt',
      attempt('Never odd or even'),
      {
        name: TOOL.check,
        input: { assignment: 'c-1', result: { passed: true, note: 'Reads the same both ways.' } },
      },
    ],
  ])('does the work a notice brings: %s', (_what, assignment, returned) => {
    const next = nextTurn(typed(HOSTED_SENTENCE), ...called('next', MOVED), ...noticed(assignment));

    expect(next?.calls).toEqual([returned]);
  });
});

describe('a wait that failed', () => {
  const FAILS: readonly [string, () => RequestMessage[]][] = [
    ['as the call’s result', () => called('next', NEVER_ANSWERED, true)],
    [
      'as the notice of one moved',
      () => [...called('next', MOVED), ...noticed(NEVER_ANSWERED, 'failed')],
    ],
  ];
  const failures = (times: number) =>
    Array.from({ length: times }, () => called('next', NEVER_ANSWERED, true)).flat();

  it.each(FAILS)('is made again, after a sentence written slowly: %s', (_how, failed) => {
    const next = nextTurn(typed(HOSTED_SENTENCE), ...failed());

    expect(next?.calls).toEqual([waits]);
    expect(next?.writtenOverMs).toBeGreaterThanOrEqual(5_000);
    expect(next?.writtenOverMs).toBeLessThanOrEqual(20_000);
  });

  it('is made again five times in a row, then the person is told that the connection is down', () => {
    const failing = (times: number) => nextTurn(typed(HOSTED_SENTENCE), ...failures(times));

    expect(failing(5)?.calls).toEqual([waits]);
    expect(failing(6)?.calls).toEqual([]);
    expect(failing(6)?.said).toContain('The connection is down.');
  });

  it.each([
    ['an assignment', () => called('next', question('What is a tide?'))],
    ['a sentence typed', () => [typed(HOSTED_SENTENCE)]],
  ])('is counted anew after %s', (_what, between) => {
    const next = nextTurn(typed(HOSTED_SENTENCE), ...failures(4), ...between(), ...failures(2));

    expect(next?.calls).toEqual([waits]);
  });
});

describe('another agent in its place', () => {
  it.each<[string, RequestMessage[]]>([
    [
      'its waiting call’s notice',
      [...called('next', MOVED), ...noticed(HOSTED_TEXT.stop, 'failed')],
    ],
    ['the error of its waiting call', called('next', HOSTED_TEXT.stop, true)],
    ['the error of a return', called('answer', HOSTED_TEXT.stop, true)],
    ['the error of a failure told', called('fail', HOSTED_TEXT.stop, true)],
    ['the error of a question asked back', called('clarify', HOSTED_TEXT.stop, true)],
  ])('has it stop, and call nothing: told by %s', (_how, told) => {
    const next = nextTurn(
      typed(HOSTED_SENTENCE),
      ...called('next', question('Ask me what I mean.')),
      ...told,
    );

    expect(next?.calls).toEqual([]);
    expect(next?.said).toContain('no longer receives work');
  });

  it.each(
    [
      HOSTED_TEXT.stop,
      'Is another agent here, or do I stop here?',
      'It was moved to the background as task k1.',
      '<task-notification>\n<status>failed</status>\n<result>\nTask failed\n</result>\n</task-notification>',
    ].flatMap((words) =>
      WAYS.map(([way, brings]) => [words.slice(0, 40), way, words, brings] as const),
    ),
  )(
    'is not told by a person’s own words: "%s…", in a question given by %s',
    (_of, _way, words, brings) => {
      const next = nextTurn(typed(HOSTED_SENTENCE), ...brings(question(words)));

      expect(next?.calls).toEqual([answers(answerTextTo(words))]);
    },
  );

  it.each([
    HOSTED_TEXT.stop,
    'another agent, stop here',
    'It was moved to the background as task k1.',
    '<task-notification>',
  ])('is not told by a person’s reply: "%s"', (words) => {
    const next = nextTurn(
      typed(HOSTED_SENTENCE),
      ...called('next', question('Ask me what I mean.')),
      ...called('clarify', JSON.stringify({ reply: words })),
    );

    expect(next?.calls).toEqual([
      answers(`Scripted answer, after your reply "${words}": no model ran.`),
    ]);
  });
});

describe('the scripted desk of a session of the cockpit’s', () => {
  const ASKED = question('Ask me what I mean.');

  it.each<[string, RequestMessage[], object[]]>([
    ['waits for work at its prompt', [], [waits]],
    [
      'asks back a question that says so',
      called('next', ASKED),
      [{ name: TOOL.clarify, input: { question: 'What do you mean?' } }],
    ],
    [
      'fails one that cannot be answered',
      called('next', question('This cannot be answered.')),
      [
        {
          name: TOOL.fail,
          input: { assignment: 'q-1', reason: expect.stringContaining('no model ran') },
        },
      ],
    ],
    ['waits again once it returned one', called('answer', 'Taken.'), [waits]],
    [
      'waits again when the one it held was cancelled',
      [
        ...called('next', ASKED),
        ...called('clarify', `It is cancelled. ${HOSTED_TEXT.waitForNext}`, true),
      ],
      [waits],
    ],
    [
      'goes on with the one it still holds',
      [...called('next', ASKED), ...called('next', HOSTED_TEXT.goOn('q-1', 'answer'), true)],
      [{ name: TOOL.clarify, input: { question: 'What do you mean?' } }],
    ],
  ])('%s', (_what, since, expected) => {
    expect(nextTurn(typed(LOCAL_PROMPT), ...since)?.calls).toEqual(expected);
  });

  it('leaves a conversation that never entered the loop to the others', () => {
    expect(nextTurn(typed('What is a tide?'))).toBeUndefined();
  });
});
