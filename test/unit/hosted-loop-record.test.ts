import { describe, expect, it } from 'vitest';
import type { Reached } from '../live/hosted-loop-judges.ts';
import { type Course, reachedOf, recordedCall, unheardOf } from '../live/hosted-loop-record.ts';
import type { TranscriptEntry } from '../support/agent-session.ts';
import { HOSTED_TEXT } from '../support/hosted-numbers.ts';
import { LOOP_TOOL } from '../support/hosted-tls-site.ts';
import type { SiteRequest } from '../support/site-requests.ts';

/**
 * What of a session's course counts as seen: each moment of a good course,
 * written by hand, is found; and none is when something else stands in its
 * place, since a judgement would then pass for what never happened.
 */

const FROM = 1_000_000;
/** The ids of the four assignments, as long and as alike as the site's. */
const [R1, R2, R3, R4] = ['1', '2', '3', '4'].map(
  (digit) => `0000000${digit}-0000-4000-8000-000000000000`,
) as [string, string, string, string];

/** The text an assignment is handed over in. */
const handed = (id: string, note?: string): string =>
  JSON.stringify({ id, kind: 'check', input: { claim: 'made up' }, note });

/** The calls of a course and what the model was told of them, by a name each. */
type Calls = Record<string, SiteRequest>;
type Entries = Record<string, TranscriptEntry>;

let number = 0;
const call = (use: string, at: number, more: Partial<SiteRequest>): SiteRequest => ({
  number: ++number,
  at: FROM + at,
  by: "the user's agent",
  method: 'POST',
  path: '/agent/rust',
  bearer: 'first',
  session: 'made-up',
  asks: 'tools/call',
  tool: 'next_assignment',
  use,
  arguments: {},
  pings: [],
  ...more,
});
const answered = (at: number, answer: string): Partial<SiteRequest> => ({
  answer,
  answeredAt: FROM + at,
  endedAt: FROM + at + 2,
});
const returning = (id: string): Partial<SiteRequest> => ({
  tool: 'return_check',
  arguments: { assignment: id, result: { holds: true } },
});

const entry = (at: number, more: TranscriptEntry): TranscriptEntry => ({
  type: 'user',
  timestamp: new Date(FROM + at).toISOString(),
  ...more,
});
const toolResult = (use: string, at: number, text: string, more = {}): TranscriptEntry =>
  entry(at, {
    message: { content: [{ type: 'tool_result', tool_use_id: use, content: text, ...more }] },
  });
const notice = (at: number, text: string): TranscriptEntry =>
  entry(at, {
    origin: { kind: 'task-notification' },
    message: { content: `<task-notification><result>\n${text}\n</result></task-notification>` },
  });

/** A course in which all came as it should. */
const goodCalls = (): Calls => ({
  first: call('t1', 1_000, answered(150_000, handed(R1))),
  returned: call('t2', 152_000, { ...returning(R1), ...answered(152_001, 'Returned.') }),
  second: call('t3', 153_000, answered(160_000, handed(R2))),
  idle: call('t4', 161_000, { cut: true, endedAt: FROM + 170_000 }),
  lost: call('t5', 171_000, { ...answered(180_000, handed(R3)), cut: true }),
  again: call('t6', 182_000, answered(184_000, handed(R3, HOSTED_TEXT.note))),
  unheard: call('t7', 190_000, { ...returning(R4), ...answered(190_001, 'Returned.'), cut: true }),
  resent: call('t8', 192_000, { ...returning(R4), ...answered(192_001, 'Had.') }),
  last: call('t9', 193_000, { ...answered(400_000, HOSTED_TEXT.stop), refused: true }),
  newer: call('x1', 399_990, { by: 'another agent' }),
});
const goodEntries = (): Entries => ({
  moved: toolResult('t1', 121_000, 'It goes on in the background.'),
  brought: notice(150_010, handed(R1)),
  movedAgain: toolResult('t9', 313_000, 'It goes on in the background.'),
  told: notice(400_010, `Task failed: ${HOSTED_TEXT.stop}`),
});
const STATES: Readonly<Record<string, { at: number; state: string }[]>> = {
  [R1]: [
    { at: FROM + 149_000, state: 'queued' },
    { at: FROM + 149_999, state: 'taken' },
  ],
};

function reached(change: (calls: Calls, entries: Entries) => void = () => {}): Reached {
  const calls = goodCalls();
  const entries = goodEntries();
  change(calls, entries);
  const course: Course = {
    site: {
      requests: () => Object.values(calls).sort((one, other) => one.at - other.at),
      statesOf: (id) => STATES[id] ?? [],
    },
    entries: Object.values(entries),
    assignments: [R1, R2, R3, R4],
    idleCut: calls.idle,
    from: FROM,
  };
  return reachedOf(course);
}
const GOOD: Reached = {
  moved: 121_000,
  taken: 149_999,
  cut: 170_000,
  givenAgain: 184_002,
  answerCut: 190_003,
  takenOver: 400_002,
};
/** Changes one call of a course. */
const changed =
  (name: string, more: Partial<SiteRequest>) =>
  (calls: Calls): void => {
    calls[name] = { ...(calls[name] as SiteRequest), ...more };
  };
const uncut =
  (name: string) =>
  (calls: Calls): void => {
    const { cut: _cut, ...call } = calls[name] as SiteRequest;
    calls[name] = call;
  };
const without =
  (name: string) =>
  (calls: Calls, entries: Entries): void => {
    delete calls[name];
    delete entries[name];
  };

describe('what of a session is reached', () => {
  it('is each moment of a course in which all came', () => {
    expect(reached()).toEqual(GOOD);
  });

  type Change = (calls: Calls, entries: Entries) => void;
  it.each<[string, Change, readonly (keyof Reached)[]]>([
    [
      'a first call refused before the site saw it, its result another call’s',
      (_, entries) => {
        entries.moved = toolResult('t0', 500, 'No such tool available.', { is_error: true });
      },
      ['moved', 'taken'],
    ],
    [
      'a second call refused beside the first, while that one is open',
      (_, entries) => {
        entries.moved = toolResult('t0', 121_000, 'One call at a time.');
      },
      ['moved', 'taken'],
    ],
    [
      'a first call answered in its turn, its result written as its connection ends',
      (_, entries) => {
        entries.moved = toolResult('t1', 150_001, handed(R1));
      },
      ['moved', 'taken'],
    ],
    [
      'a first call the agent gave up',
      (_, entries) => {
        entries.moved = toolResult('t1', 121_000, 'Interrupted.', { is_error: true });
      },
      ['moved', 'taken'],
    ],
    ['a first call never told to the model', without('moved'), ['moved', 'taken']],
    [
      'the first assignment brought by a call that never moved',
      (calls) => {
        calls.first = { ...(calls.first as SiteRequest), answer: 'none', cut: true };
        calls.between = call('t1b', 149_000, answered(150_000, handed(R1)));
      },
      ['taken'],
    ],
    ['the first assignment told by no notice', without('brought'), ['taken']],
    [
      'the first assignment read in another tool’s result',
      (_, entries) => {
        entries.brought = toolResult('t1c', 150_010, handed(R1));
      },
      ['taken'],
    ],
    [
      'an idle call that was answered as it was cut',
      changed('idle', answered(169_999, handed(R2))),
      ['cut'],
    ],
    ['an idle call that ended uncut', uncut('idle'), ['cut']],
    ['a delivery that was not cut', uncut('lost'), ['givenAgain']],
    ['a delivery given once, with no other cut before', without('lost'), ['givenAgain']],
    [
      'a delivery given again with no note',
      changed('again', { answer: handed(R3) }),
      ['givenAgain'],
    ],
    [
      'another assignment, with a note, after the cut',
      changed('again', { answer: handed(R4, HOSTED_TEXT.note) }),
      ['givenAgain'],
    ],
    ['a delivery given again and cut again', changed('again', { cut: true }), ['givenAgain']],
    ['a return whose answer was sent', uncut('unheard'), ['answerCut']],
    ['a refused return whose answer was cut', changed('unheard', { refused: true }), ['answerCut']],
    [
      'the return of another assignment, its answer cut',
      changed('unheard', returning(R2)),
      ['answerCut'],
    ],
    [
      'a return sent again, cut, the first one heard',
      (calls) => {
        uncut('unheard')(calls);
        changed('resent', { cut: true })(calls);
      },
      ['answerCut'],
    ],
    ['no other agent', without('newer'), ['takenOver']],
    [
      'a call given work as the other agent came',
      changed('last', { answer: handed(R4) }),
      ['takenOver'],
    ],
    [
      'a call that began after the other agent’s',
      changed('newer', { at: FROM + 1 }),
      ['takenOver'],
    ],
    ['a call cut as the other agent came', changed('last', { cut: true }), ['takenOver']],
    [
      'a last call that never moved',
      (_, entries) => {
        entries.movedAgain = toolResult('t9', 400_005, HOSTED_TEXT.stop, { is_error: true });
      },
      ['takenOver'],
    ],
    ['the place taken, the model not told', without('told'), ['takenOver']],
  ])('is not what another thing stands for: %s', (_what, change, missing) => {
    const expected = Object.fromEntries(
      Object.entries(GOOD).filter(([name]) => !missing.includes(name as keyof Reached)),
    );

    expect(reached(change)).toEqual(expected);
  });

  it('is nothing before anything came', () => {
    const site = { requests: () => [], statesOf: () => [] };
    const course = { site, entries: [], assignments: [], idleCut: undefined, from: FROM };

    expect(reachedOf(course)).toEqual({});
  });
});

describe('a call as it is judged', () => {
  it('tells which assignment it returns, whether the site refused it, and the model’s use of the tool', () => {
    const refused = call('t1', 10, {
      ...returning(R1),
      ...answered(20, 'It does not fit.'),
      refused: true,
    });

    expect(recordedCall(refused, FROM)).toEqual({
      tool: 'return_check',
      by: "the user's agent",
      use: 't1',
      arguments: { id: R1, result: { holds: true } },
      at: 10,
      endedAt: 22,
      refused: true,
    });
  });

  it('waited, and was not refused, when another agent’s call ended it', () => {
    const over = { ...answered(400_000, HOSTED_TEXT.stop), refused: true } as const;

    expect(recordedCall(call('t9', 1, over), FROM)).not.toHaveProperty('refused');
    expect(
      recordedCall(call('t9', 1, { ...over, answer: HOSTED_TEXT.alreadyOpen }), FROM),
    ).toHaveProperty('refused', true);
  });

  it('is abandoned when it ended with no answer and uncut', () => {
    const over = { endedAt: FROM + 5 };

    expect(recordedCall(call('t1', 1, over), FROM)).toMatchObject({ abandoned: true });
    expect(recordedCall(call('t1', 1, { ...over, cut: true }), FROM)).not.toHaveProperty(
      'abandoned',
    );
    expect(recordedCall(call('t1', 1, {}), FROM)).not.toHaveProperty('abandoned');
  });
});

describe('the calls a site never heard', () => {
  it('are those of the loop’s tools the model made alone in the transcript', () => {
    const uses = (...blocks: object[]) =>
      entry(30, { type: 'assistant', message: { content: blocks } });
    const use = (id: string, name: string) => ({ type: 'tool_use', id, name, input: {} });

    const unheard = unheardOf(
      [call('t1', 10, {})],
      [uses(use('t1', LOOP_TOOL.next), use('t2', LOOP_TOOL.next), use('t3', 'Bash'))],
      FROM,
    );

    expect(unheard).toEqual([{ tool: 'next_assignment', at: 30 }]);
  });
});
