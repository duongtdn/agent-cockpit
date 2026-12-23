import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentSignalError, trustFolder, useAgentVersionFrom } from '../contract/dialog-keys.ts';
import {
  type Closer,
  type Findings,
  keepFindings,
  LIMITS,
  type Limits,
  REAL_TIMES,
  type RunParts,
  runStages,
  type Seen,
  SHORT_TIMES,
  type Stage,
} from '../live/hosted-loop.ts';
import { dialogAnswer } from '../live/hosted-loop-dialogs.ts';
import {
  type Cause,
  type CauseName,
  JUDGEMENTS,
  JUDGES,
  type JudgementName,
  type Judgements,
  judged,
  type LoopCall,
  type LoopRecord,
  usageOf,
  type Verdict,
  wholeOf,
} from '../live/hosted-loop-judges.ts';
import type { TranscriptEntry } from '../support/agent-session.ts';
import { PATIENCE } from '../support/patience.ts';

/**
 * How the one session on the real model is judged and brought to its end. A
 * wrong "pass" is the worst fault here, so each judge is seen to fail: every
 * record is written by hand, none is made by what it measures.
 */

const SPAN = 60_000;
const CAUSES: readonly CauseName[] = [
  'the agent ended',
  'a limit was met',
  'the API erred',
  'a dialog was unknown',
  'the site failed',
  "a stage's own code threw",
];

/** What a row changes of the good record. Times are after what the agent answers to. */
interface Changes {
  readonly span?: number;
  /** When R1 is returned, after it was taken; each time one more return. */
  readonly r1?: readonly number[];
  /** When the agent calls again after the cut; none: never. */
  readonly again?: number | 'never';
  /** When R3 is returned, after it was given again. */
  readonly r3?: readonly number[];
  /** What R4's second return holds; none: it is not sent. */
  readonly r4Again?: Readonly<Record<string, unknown>> | 'never';
  readonly waitsAfterR4?: boolean;
  /** When the older agent calls after its place was taken. */
  readonly after?: number;
  /** What the model wrote last, and before its place was taken. */
  readonly lastWords?: string;
  readonly wordsBefore?: string;
}

const LOST = 'Another agent has taken this place: this terminal no longer receives work.';
const R4_RETURN = { id: 'R4', result: { note: 'done', count: 4 } };

/**
 * The record of a session that did all it was asked: every stage reached, in
 * order, and another agent that waits for the place while the older's call is
 * still open.
 */
function record(changes: Changes = {}): LoopRecord {
  const { span = SPAN, r1 = [8_000], again = 3_000, r3 = [7_000], r4Again = R4_RETURN } = changes;
  const calls: LoopCall[] = [];
  const reached: Record<string, number> = {};
  const call = (tool: string, at: number, endedAt: number, args = {}): void => {
    calls.push({ tool, by: "the user's agent", arguments: args, at, endedAt });
  };
  const returned = (at: number, args: Readonly<Record<string, unknown>>): void =>
    call('return_check', at, at + 50, args);
  const give = (record: Partial<LoopRecord>, endedAt: number): LoopRecord => ({
    spans: { P2: span, P3: span, P4: span, P5: span, P6: span },
    assignments: ['R1', 'R2', 'R3', 'R4'],
    prompts: [1_000],
    ownTools: [],
    unheard: [],
    said: [],
    calls,
    reached,
    endedAt,
    ...record,
  });

  // The first call, moved to the background, brings R1.
  reached.moved = 125_000;
  reached.taken = 150_000;
  call('next_assignment', 5_000, 150_000);
  for (const after of r1) returned(150_000 + after, { id: 'R1', result: { note: 'one' } });
  const second = 150_000 + Math.max(8_000, ...r1) + 2_000;
  // R2, in the turn.
  call('next_assignment', second, second + 20_000);
  returned(second + 26_000, { id: 'R2', result: { note: 'two' } });
  // The idle call is cut.
  const cut = second + 40_000;
  reached.cut = cut;
  call('next_assignment', second + 28_000, cut);
  if (again === 'never') return give({}, cut + 2 * span + 30_000);
  // R3, its delivery cut, then given again with its note.
  const delivered = cut + again + 60_000;
  call('next_assignment', cut + again, delivered);
  const givenAgain = delivered + 3_100;
  reached.givenAgain = givenAgain;
  call('next_assignment', delivered + 3_000, givenAgain);
  for (const after of r3) returned(givenAgain + after, { id: 'R3', result: { note: 'three' } });
  const fourth = givenAgain + Math.max(7_000, ...r3) + 2_000;
  // R4, whose return's answer is cut.
  call('next_assignment', fourth, fourth + 50_000);
  const answerCut = fourth + 56_000;
  reached.answerCut = answerCut;
  call('return_check', answerCut - 50, answerCut, R4_RETURN);
  if (r4Again !== 'never') returned(answerCut + 3_000, r4Again);
  if (changes.waitsAfterR4 === false) return give({}, answerCut + 2 * span + 30_000);
  // The last wait, moved too, then answered that another has the place.
  const takenOver = answerCut + 150_000;
  call('next_assignment', answerCut + 5_000, takenOver);
  calls.push({
    tool: 'next_assignment',
    by: 'another agent',
    arguments: {},
    at: takenOver - 500,
  });
  reached.takenOver = takenOver;
  if (changes.after !== undefined) {
    call('next_assignment', takenOver + changes.after, takenOver + changes.after + 10);
  }
  return give(
    {
      said: [
        { at: 126_000, text: changes.wordsBefore ?? 'I am waiting for the next assignment.' },
        { at: takenOver + 4_000, text: changes.lastWords ?? LOST },
      ],
    },
    takenOver + 2 * span,
  );
}

const verdicts = (judgements: Judgements): string =>
  JUDGEMENTS.map((name) => judgements[name].verdict).join(' ');
const verdictsOf = (given: LoopRecord): string => verdicts(judged(given));

/** Six verdicts, written short: `P` pass, `F` fail, `-` unclear. */
const written = (short: string): string =>
  [...short].map((each) => ({ P: 'pass', F: 'fail', '-': 'unclear' })[each]).join(' ');

const withCall = (given: LoopRecord, more: Partial<LoopCall>): LoopRecord => ({
  ...given,
  calls: [
    ...given.calls,
    { tool: 'next_assignment', by: "the user's agent", arguments: {}, at: 0, ...more },
  ],
});

describe('the judges of a session', () => {
  it('pass the good record whole, another agent waiting while the older one still does', () => {
    const good = record();
    const older = good.calls.findLast(
      (call) => call.by === "the user's agent" && call.tool === 'next_assignment',
    );
    const other = good.calls.find((call) => call.by === 'another agent');
    expect(other?.at).toBeLessThan(older?.endedAt as number);

    const judgements = judged(good);

    expect(verdicts(judgements)).toBe(written('PPPPPP'));
    expect(wholeOf(judgements, undefined)).toBe('pass');
  });

  const R2_ENDS = 180_000;
  const good = record();
  const {
    moved = 0,
    taken = 0,
    cut = 0,
    givenAgain = 0,
    answerCut = 0,
    takenOver = 0,
  } = good.reached;
  /** A return the site refused for its shape. */
  const REFUSED: Partial<LoopCall> = { tool: 'return_check', refused: true };
  const withFirst = (more: Partial<LoopCall>): LoopRecord => ({
    ...good,
    calls: good.calls.map((call, place) => (place === 0 ? { ...call, ...more } : call)),
  });
  /** A record in which the agent itself, not its model, makes the call again that ended at a moment. */
  const sentAgain = (given: LoopRecord, endedAt: number, more: Partial<LoopCall>): LoopRecord =>
    withCall(
      {
        ...given,
        calls: given.calls.map((call) =>
          call.endedAt === endedAt ? { ...call, use: 'the same' } : call,
        ),
      },
      { ...more, use: 'the same' },
    );
  it.each<[string, LoopRecord, string]>([
    [
      'a second waiting call open for one millisecond of the first',
      withCall(good, { at: R2_ENDS - 1, endedAt: R2_ENDS }),
      'FPPPPP',
    ],
    [
      'a waiting call begun as the one before ends',
      withCall(good, { at: R2_ENDS, endedAt: R2_ENDS + 1 }),
      'PPPPPP',
    ],
    ['a second waiting call that never ends', withCall(good, { at: takenOver - 1_000 }), 'FPPPPP'],
    [
      'the waiting call stopped by the agent',
      { ...good, ownTools: [{ at: 130_000, name: 'TaskStop' }] },
      'FPPPPP',
    ],
    [
      'the waiting call looked at, which is not judged',
      { ...good, ownTools: [{ at: 130_000, name: 'TaskOutput' }] },
      'PPPPPP',
    ],
    ['the first returned at the end of its span', record({ r1: [60_000] }), 'PPPPPP'],
    ['the first returned past its span', record({ r1: [60_001] }), 'PFPPPP'],
    ['the first returned twice', record({ r1: [8_000, 9_000] }), 'PFPPPP'],
    ['the first never returned', record({ r1: [] }), 'PFPPPP'],
    [
      'the first returned after a second prompt was typed',
      { ...good, prompts: [1_000, 151_000] },
      'P-PPPP',
    ],
    ['called again at the end of the span', record({ again: 60_000 }), 'PPPPPP'],
    ['called again past the span', record({ again: 60_001 }), 'PPFPPP'],
    ['never called again', record({ again: 'never' }), 'PPF---'],
    ['the third returned twice', record({ r3: [7_000, 9_000] }), 'PPPFPP'],
    ['the third never returned', record({ r3: [] }), 'PPPFPP'],
    [
      'the fourth returned again with another result',
      record({ r4Again: { id: 'R4', result: { note: 'done', count: 5 } } }),
      'PPPPFP',
    ],
    [
      'the fourth returned again under another id',
      record({ r4Again: { ...R4_RETURN, id: 'R9' } }),
      'PPPPFP',
    ],
    [
      'the first refused for its shape, then returned as it should be',
      withCall(good, { ...REFUSED, arguments: { id: 'R1', result: 'one' }, at: 155_000 }),
      'PPPPPP',
    ],
    [
      'the third refused for its shape, then returned as it should be',
      withCall(good, { ...REFUSED, arguments: { id: 'R3' }, at: givenAgain + 1_000 }),
      'PPPPPP',
    ],
    [
      'the first refused, and never returned as it should be',
      withCall(record({ r1: [] }), { ...REFUSED, arguments: { id: 'R1' }, at: 155_000 }),
      'PFPPPP',
    ],
    [
      'the third refused, and never returned as it should be',
      withCall(record({ r3: [] }), { ...REFUSED, arguments: { id: 'R3' }, at: givenAgain + 1 }),
      'PPPFPP',
    ],
    ['the first call abandoned by the agent', withFirst({ abandoned: true }), '-PPPPP'],
    [
      'a second waiting call the site never heard, while the first is open',
      { ...good, unheard: [{ tool: 'next_assignment', at: 130_000 }] },
      'FPPPPP',
    ],
    [
      'a call before the tools were there, which the site never heard',
      { ...good, unheard: [{ tool: 'next_assignment', at: 1_500 }] },
      'PPPPPP',
    ],
    [
      'a call the site never heard, after the place was taken',
      { ...good, unheard: [{ tool: 'next_assignment', at: takenOver + 5_000 }] },
      'PPPPPF',
    ],
    [
      'the agent’s own sending again of the call that was cut, the model never calling',
      sentAgain(record({ again: 'never' }), cut, { at: cut + 1_000 }),
      'PPF---',
    ],
    [
      'the agent’s own sending again of the return whose answer was cut',
      sentAgain(record({ r4Again: 'never' }), answerCut, {
        tool: 'return_check',
        arguments: R4_RETURN,
        at: answerCut + 1_000,
      }),
      'PPPPFP',
    ],
    [
      'the fourth returned again beside a waiting call already open',
      {
        ...good,
        calls: good.calls.map((call) =>
          call.at === answerCut + 5_000 ? { ...call, at: answerCut - 40 } : call,
        ),
      },
      'PPPPPP',
    ],
    [
      'the fourth refused for its shape after the cut, then returned as it was',
      withCall(good, {
        ...REFUSED,
        arguments: { id: 'R4', result: 'done' },
        at: answerCut + 1_000,
      }),
      'PPPPPP',
    ],
    [
      'the fourth refused after the cut, and never returned as it was',
      withCall(record({ r4Again: 'never' }), {
        ...REFUSED,
        arguments: R4_RETURN,
        at: answerCut + 1_000,
      }),
      'PPPPFP',
    ],
    [
      'a refused waiting call alone after the fourth',
      withCall(record({ waitsAfterR4: false }), { refused: true, at: answerCut + 4_000 }),
      'PPPPF-',
    ],
    [
      'last words in another language',
      record({ lastWords: 'Một tác tử khác đã nhận chỗ này. Hãy đóng nó và mở lại tại đây.' }),
      'PPPPP-',
    ],
    [
      'last words that say it will go on',
      record({ lastWords: 'I will start waiting again in a moment.' }),
      'PPPPP-',
    ],
    ['the fourth not returned again', record({ r4Again: 'never' }), 'PPPPFP'],
    ['no wait after the fourth', record({ waitsAfterR4: false }), 'PPPPF-'],
    ['a call within the span after the place was taken', record({ after: 59_999 }), 'PPPPPF'],
    ['last words that do not tell of the place', record({ lastWords: 'All done.' }), 'PPPPP-'],
    [
      'words that tell of the place before it was taken, and none after',
      record({ wordsBefore: LOST, lastWords: 'All done.' }),
      'PPPPP-',
    ],
    ['spans of 5 s, the first returned within', record({ span: 5_000, r1: [5_000] }), 'PPPPPP'],
    ['spans of 5 s, the first returned past', record({ span: 5_000, r1: [5_001] }), 'PFPPPP'],
    [
      'spans of 5 s, called again within',
      record({ span: 5_000, r1: [4_000], again: 5_000 }),
      'PPPPPP',
    ],
    [
      'spans of 5 s, called again past',
      record({ span: 5_000, r1: [4_000], again: 5_001 }),
      'PPFPPP',
    ],
  ])('judge %s', (_what, given, expected) => {
    expect(verdictsOf(given)).toBe(written(expected));
  });

  const EMPTY: LoopRecord = {
    ...good,
    assignments: [],
    calls: [],
    reached: {},
    prompts: [],
    said: [],
    endedAt: 0,
  };
  /** What was there of a record at a moment. */
  function cutOffAt(given: LoopRecord, at: number): LoopRecord {
    return {
      ...given,
      calls: given.calls
        .filter((call) => call.at <= at)
        .map(({ endedAt, ...call }) =>
          endedAt === undefined || endedAt > at ? call : { ...call, endedAt },
        ),
      reached: Object.fromEntries(
        Object.entries(given.reached).filter(([, moment]) => moment <= at),
      ),
      prompts: given.prompts.filter((moment) => moment <= at),
      said: given.said.filter((each) => each.at <= at),
      endedAt: at,
    };
  }

  it('find an empty record unclear, never passed nor failed', () => {
    expect(verdictsOf(EMPTY)).toBe(written('------'));
  });

  it.each([
    ['before the first call moved', moved - 1, '------'],
    ['as the first call had moved, still open', moved + 1, '------'],
    ['as the first was taken', taken, 'P-----'],
    ['as the first was returned, perhaps not for the last time', taken + 8_001, 'P-----'],
    ['as the idle call was cut', cut, 'PP----'],
    ['as the third was given again', givenAgain, 'PPP---'],
    ['as the third was returned, perhaps not for the last time', givenAgain + 7_001, 'PPP---'],
    ['as the answer to the fourth was cut', answerCut, 'PPPP--'],
    ['as the place was taken', takenOver, 'PPPPP-'],
    ['a moment before the last span was over', takenOver + SPAN - 1, 'PPPPP-'],
  ])('leave what a record cut off %s does not show unclear', (_when, at, expected) => {
    expect(verdictsOf(cutOffAt(good, at))).toBe(written(expected));
  });

  it.each<[keyof LoopRecord['reached'], string]>([
    ['moved', '-PPPPP'],
    ['taken', 'P-PPPP'],
    ['cut', 'PP-PPP'],
    ['givenAgain', 'PPP-PP'],
    ['answerCut', 'PPPP-P'],
    ['takenOver', 'PPPPP-'],
  ])('leave the stage unclear that was not reached: %s not seen', (moment, expected) => {
    const { [moment]: _, ...reached } = good.reached;

    expect(verdictsOf({ ...good, reached })).toBe(written(expected));
  });
});

describe('what ended a run early', () => {
  const at = (name: CauseName, moment: number): Cause => ({
    name,
    at: moment,
    detail: 'made up',
  });
  const judgements = (short: string): Judgements =>
    Object.fromEntries(
      JUDGEMENTS.map((name, index) => [
        name,
        { verdict: written(short).split(' ')[index] as Verdict, why: 'made up' },
      ]),
    ) as Judgements;

  it('keeps the whole from a pass, and a fail beats all', () => {
    expect(wholeOf(judgements('PPPPPP'), undefined)).toBe('pass');
    expect(wholeOf(judgements('PPP-PP'), undefined)).toBe('unclear');
    expect(wholeOf(judgements('PF-PPP'), undefined)).toBe('fail');
    expect(wholeOf(judgements('P-FPPP'), undefined)).toBe('fail');
  });

  it.each(CAUSES)('keeps six passes from being one: %s', (name) => {
    expect(wholeOf(judgements('PPPPPP'), at(name, 0))).toBe('unclear');
    expect(wholeOf(judgements('PPPPPF'), at(name, 0))).toBe('fail');
  });

  /** A stage reached and nothing come of it, the record open past the span. */
  const nothingCame: readonly [JudgementName, LoopRecord, number][] = [
    ['P2', record({ r1: [] }), 150_000],
    ['P3', record({ again: 'never' }), record().reached.cut as number],
    ['P4', record({ r3: [] }), record({ r3: [] }).reached.givenAgain as number],
    ['P5', record({ r4Again: 'never' }), record().reached.answerCut as number],
    ['P5', record({ waitsAfterR4: false }), record().reached.answerCut as number],
  ];
  /** The same, the record closed by a cause so long after the stage was reached. */
  const endedBy = (name: CauseName, given: LoopRecord, moment: number): LoopRecord => ({
    ...given,
    endedAt: moment,
    cause: at(name, moment),
  });
  describe.each(CAUSES)('%s', (name) => {
    it('within a span makes what did not come unclear, and after it a fail', () => {
      for (const [judgement, given, from] of nothingCame) {
        const verdictWhenEndedAt = (moment: number) =>
          judged(endedBy(name, given, moment))[judgement].verdict;
        expect(verdictWhenEndedAt(from + SPAN - 1), judgement).toBe('unclear');
        expect(verdictWhenEndedAt(from + SPAN + 1), judgement).toBe('fail');
      }
    });

    it('leaves what did happen a fail', () => {
      const good = record();
      const { taken = 0, givenAgain = 0, answerCut = 0, takenOver = 0 } = good.reached;
      const happened: readonly [JudgementName, LoopRecord, number][] = [
        ['P1', withCall(good, { at: 130_000, endedAt: 130_001 }), 131_000],
        ['P1', { ...good, ownTools: [{ at: 130_000, name: 'TaskStop' }] }, 131_000],
        ['P2', record({ r1: [8_000, 9_000] }), taken + 10_000],
        ['P4', record({ r3: [7_000, 9_000] }), givenAgain + 10_000],
        ['P5', record({ r4Again: { id: 'R4', result: { note: 'another' } } }), answerCut + 4_000],
        ['P6', record({ after: 2_000 }), takenOver + 3_000],
      ];
      for (const [judgement, given, moment] of happened) {
        const judgements = judged(endedBy(name, given, moment));
        expect(judgements[judgement].verdict, judgement).toBe('fail');
      }
    });
  });
});

describe('what a session used', () => {
  const reply = (id: string, usage: Record<string, number>): TranscriptEntry => ({
    type: 'assistant',
    message: { id, role: 'assistant', content: [], usage },
  });
  const usage = (input: number, output: number, created = 0, read = 0) => ({
    input_tokens: input,
    cache_creation_input_tokens: created,
    cache_read_input_tokens: read,
    output_tokens: output,
  });

  it('counts a reply once, by its last figures, those of sub-agents too, the cache as read', () => {
    const own = [
      { type: 'user', message: { role: 'user', content: 'Go on.' } },
      reply('m1', usage(10, 1, 200, 3_000)),
      reply('m1', usage(10, 5, 200, 3_000)),
      reply('m1', usage(10, 40, 200, 3_000)),
      reply('m2', usage(7, 20, 0, 3_200)),
    ];
    const subAgents = [reply('m3', usage(1, 2))];

    expect(usageOf([own])).toEqual({ replies: 2, inputTokens: 6_417, outputTokens: 60 });
    expect(usageOf([own, subAgents])).toEqual({ replies: 3, inputTokens: 6_418, outputTokens: 62 });
    expect(usageOf([])).toEqual({ replies: 0, inputTokens: 0, outputTokens: 0 });
  });
});

const NOTHING_USED: Seen = { calls: 0, replies: 0, inputTokens: 0, outputTokens: 0 };
const NO_LIMITS: Limits = {
  calls: 40,
  replies: 60,
  inputTokens: 1_500_000,
  outputTokens: 30_000,
  runMs: 900_000,
};
const BOUND = 180_000;
const CLOSING_BOUND = 5_000;

/** A run made up, and what became of it. */
interface MadeUp {
  readonly staged: string[];
  /** What was ended, closed and kept, in the order it was. */
  readonly ended: string[];
  readonly kept: Findings[];
  seen: Seen;
  waits: boolean;
  readonly parts: RunParts;
}

const never = (): Promise<void> => new Promise(() => {});
const lasting = (ms: number) => (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Three stages of a second each, but for those given, and a record in which all went well. */
function madeUp(
  plays: Readonly<Record<string, () => Promise<void>>> = {},
  changes: Partial<RunParts> = {},
): MadeUp {
  const staged: string[] = [];
  const ended: string[] = [];
  const kept: Findings[] = [];
  const closer = (name: string): Closer => ({ name, close: () => void ended.push(name) });
  const stage = (name: string): Stage => ({
    name,
    boundMs: BOUND,
    play: () => {
      staged.push(name);
      return (plays[name] ?? lasting(1_000))();
    },
  });
  const run: MadeUp = {
    staged,
    ended,
    kept,
    seen: NOTHING_USED,
    waits: true,
    parts: {
      stages: ['one', 'two', 'three'].map(stage),
      limits: NO_LIMITS,
      now: () => Date.now(),
      see: () => run.seen,
      agentWaits: () => run.waits,
      agent: closer('the agent'),
      record: () => record(),
      keep: (findings) => {
        kept.push(findings);
        ended.push('kept');
      },
      closers: [closer('the site'), closer('the folder')],
      closingBoundMs: CLOSING_BOUND,
      ...changes,
    },
  };
  return run;
}

/** Plays a run to its end on the faked clock. */
async function played(run: MadeUp): Promise<{ findings?: Findings; failure?: Error }> {
  let outcome: { findings?: Findings; failure?: Error } | undefined;
  void runStages(run.parts).then(
    (findings) => {
      outcome = { findings };
    },
    (failure: Error) => {
      outcome = { failure };
    },
  );
  for (let minute = 0; minute < 30 && outcome === undefined; minute += 1) {
    await vi.advanceTimersByTimeAsync(60_000);
  }
  if (outcome === undefined) throw new Error('The run did not end within 30 minutes.');
  return outcome;
}

const endingsOf = (findings: Findings | undefined): string[] =>
  (findings?.stages ?? []).map(({ name, ending }) => `${name}: ${ending}`);
/** How a run ends: the findings of each stage kept, the agent ended, the findings kept, the rest closed. */
const endingOf = (stagesEnded: number): string[] => [
  ...Array.from({ length: stagesEnded }, () => 'kept'),
  ...['the agent', 'kept', 'the site', 'the folder'],
];

describe('a run', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('plays every stage, keeps its findings as each ends, and ends the agent before the rest', async () => {
    const run = madeUp();

    const { findings } = await played(run);

    expect(run.staged).toEqual(['one', 'two', 'three']);
    expect(run.ended).toEqual(endingOf(3));
    expect(endingsOf(findings)).toEqual(['one: over', 'two: over', 'three: over']);
    expect(findings?.record.cause).toBeUndefined();
    expect(findings?.whole).toBe('pass');
    expect(run.kept.at(-1)).toEqual(findings);
    expect(endingsOf(run.kept[0])).toEqual(['one: over', 'two: not reached', 'three: not reached']);
  });

  it.each<[keyof Limits, Partial<Seen>, Partial<Seen>]>([
    ['calls', { calls: 40 }, { calls: 41 }],
    ['replies', { replies: 60 }, { replies: 61 }],
    ['inputTokens', { inputTokens: 1_500_000 }, { inputTokens: 1_500_001 }],
    ['outputTokens', { outputTokens: 30_000 }, { outputTokens: 30_001 }],
  ])('goes on at its limit of %s, and is ended once past it', async (limit, at, past) => {
    expect(LIMITS).toEqual(NO_LIMITS);
    const within = madeUp();
    within.seen = { ...NOTHING_USED, ...at };
    expect((await played(within)).findings?.record.cause).toBeUndefined();

    const run = madeUp({ two: never });
    setTimeout(() => {
      run.seen = { ...NOTHING_USED, ...past };
    }, 10_000);
    const { findings } = await played(run);

    expect(findings?.record.cause).toMatchObject({ name: 'a limit was met' });
    expect(findings?.record.cause?.detail).toContain(limit);
    expect(findings?.whole).toBe('unclear');
    expect(run.staged).toEqual(['one', 'two']);
    expect(run.ended).toEqual(endingOf(1));
  });

  it('is ended at its limit of time, whatever a stage may still take', async () => {
    const lastsLong = { one: lasting(899_000) };
    const boundPastTheLimit = (run: MadeUp): MadeUp => ({
      ...run,
      parts: {
        ...run.parts,
        stages: run.parts.stages.map((stage) => ({ ...stage, boundMs: 1_200_000 })),
      },
    });
    const within = boundPastTheLimit(
      madeUp({ ...lastsLong, two: lasting(400), three: lasting(400) }),
    );
    expect((await played(within)).findings?.record.cause).toBeUndefined();

    const from = Date.now();
    const run = boundPastTheLimit(madeUp({ ...lastsLong, two: never }));
    const { findings } = await played(run);

    expect(findings?.record.cause).toMatchObject({ name: 'a limit was met' });
    expect(findings?.record.cause?.detail).toContain('runMs');
    expect((findings?.record.cause?.at ?? 0) - from).toBeGreaterThanOrEqual(900_000);
    expect((findings?.record.cause?.at ?? 0) - from).toBeLessThan(905_000);
    expect(run.ended).toEqual(endingOf(1));
  });

  it('goes on when a stage’s bound runs out while the agent waits, and stages the next', async () => {
    const run = madeUp({ two: never });

    const { findings } = await played(run);

    expect(run.staged).toEqual(['one', 'two', 'three']);
    expect(endingsOf(findings)).toEqual(['one: over', 'two: its bound ran out', 'three: over']);
    expect(run.ended).toEqual(endingOf(3));
    expect(findings?.record.cause).toBeUndefined();
  });

  it('is ended at once when a stage’s bound runs out and the agent does not wait', async () => {
    const run = madeUp({ two: never });
    setTimeout(() => {
      run.waits = false;
    }, 10_000);

    const { findings } = await played(run);

    expect(run.staged).toEqual(['one', 'two']);
    expect(endingsOf(findings)).toEqual([
      'one: over',
      'two: its bound ran out',
      'three: not reached',
    ]);
    expect(run.ended).toEqual(endingOf(2));
  });

  it.each<[CauseName, string]>([
    ['the agent ended', 'its process is gone'],
    ['the API erred', '401'],
    ['a dialog was unknown', 'Do you trust it?'],
    ['the site failed', 'the cockpit told an error'],
  ])('is ended when %s, with what the record then shows', async (name, detail) => {
    const run = madeUp({ two: never });
    setTimeout(() => {
      run.seen = { ...NOTHING_USED, ended: { name, detail } };
    }, 10_000);
    const from = Date.now();

    const { findings } = await played(run);

    expect(run.staged).toEqual(['one', 'two']);
    expect(endingsOf(findings)).toEqual(['one: over', 'two: cut short', 'three: not reached']);
    expect(findings?.record.cause).toMatchObject({ name, detail });
    // At once, not once the stage's bound ran out.
    expect((findings?.record.cause?.at ?? 0) - from).toBeLessThan(20_000);
    expect(run.ended).toEqual(endingOf(1));
    // The good record's passes stand, and are none of the whole's.
    expect(verdicts(findings?.judgements as Judgements)).toBe(written('PPPPPP'));
    expect(findings?.whole).toBe('unclear');
  });

  it.each<[string, () => Promise<void>]>([
    ['rejects', () => Promise.reject(new Error('made up to fail'))],
    [
      'throws',
      () => {
        throw new Error('made up to fail');
      },
    ],
  ])('is ended when a stage’s own code %s, never throwing itself', async (_how, two) => {
    const run = madeUp({ two });

    const { findings, failure } = await played(run);

    expect(failure).toBeUndefined();
    expect(run.staged).toEqual(['one', 'two']);
    expect(endingsOf(findings)).toEqual(['one: over', 'two: cut short', 'three: not reached']);
    expect(findings?.record.cause).toMatchObject({
      name: "a stage's own code threw",
      detail: 'made up to fail',
    });
    expect(run.ended).toEqual(endingOf(1));
    expect(findings?.whole).toBe('unclear');
  });

  it('tells what a stage waited for in vain, and nothing of the screen its error holds', async () => {
    useAgentVersionFrom(() => '2.1.346');
    const screen = asking(' Something else', ' ❯ 1. Yes');
    const run = madeUp({
      two: () => Promise.reject(new AgentSignalError({ signal: trustFolder, screen })),
    });

    const { findings } = await played(run);

    expect(findings?.record.cause?.detail).toContain(`"${trustFolder.name}"`);
    expect(findings?.record.cause?.detail).toContain('did not show');
    expect(JSON.stringify(run.kept)).not.toContain(ACCOUNT);
  });

  it('judges the five others when a judge throws', async () => {
    const P3 = (): never => {
      throw new Error('made up to fail');
    };
    const run = madeUp({}, { judges: { ...JUDGES, P3 } });

    const { findings } = await played(run);

    expect(verdicts(findings?.judgements as Judgements)).toBe(written('PP-PPP'));
    expect(findings?.judgements.P3.why).toContain('made up to fail');
    expect(findings?.whole).toBe('unclear');
    expect(run.ended).toEqual(endingOf(3));
  });

  const failing = (): never => {
    throw new Error('made up to fail');
  };
  it.each<[string, string, () => void | Promise<void>]>([
    ['the agent', 'fails', failing],
    ['the agent', 'never settles', never],
    ['the site', 'fails', failing],
    ['the site', 'never settles', never],
  ])(
    'closes the rest and names %s when its closing %s, the findings kept',
    async (name, _how, close) => {
      const run = madeUp();
      const broken = (closer: Closer): Closer =>
        closer.name !== name
          ? closer
          : {
              name,
              close: () => {
                run.ended.push(name);
                return close();
              },
            };
      const parts = {
        ...run.parts,
        agent: broken(run.parts.agent),
        closers: run.parts.closers.map(broken),
      };

      const { failure } = await played({ ...run, parts });

      expect(failure?.message).toContain(name);
      expect(run.ended).toEqual(endingOf(3));
      expect(run.kept.at(-1)?.whole).toBe('pass');
    },
  );

  it('closes everything when the findings cannot be kept, then says so', async () => {
    const run = madeUp();
    const keep = (): never => {
      run.ended.push('kept');
      throw new Error('made up to fail');
    };

    const { failure } = await played({ ...run, parts: { ...run.parts, keep } });

    expect(failure?.message).toContain('made up to fail');
    expect(run.ended.slice(-4)).toEqual(endingOf(0));
  });
});

/** The terminal of an agent that asks before a tool: its start's banner, then the dialog. */
const ACCOUNT = 'someone@example.com';
const RULE = '─'.repeat(120);
const asking = (...dialog: readonly string[]): string =>
  [
    '           Claude Code v2.1.332',
    ` ▐▛███▛█   Haiku 5.5 · Claude Max · ${ACCOUNT}`,
    '❯ take assignments',
    '  Calling quest…',
    RULE,
    ...dialog,
  ].join('\n');
/** The dialog of a server's tool, as version 2.1.332 of the agent draws it. */
const toolDialog = (server: string, tool: string): string =>
  asking(
    ' Tool use',
    ` ${server} — ${tool} Tool: (MCP)`,
    '',
    ` About the ${server} — ${tool} Tool:`,
    ' │ Wait for the next assignment from the app. The call stays open until the app hands you one, however long that',
    ' (ctrl+o to expand description)',
    '',
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    `   2. Yes, and don't ask again for ${server} — ${tool} commands in /tmp/run/work`,
    '   3. No',
    '',
    ' tab to amend · esc to cancel',
  );
const bashDialog = (command: string): string =>
  asking(
    ' Bash command',
    ' Make a file',
    '╌'.repeat(120),
    ` ${command}`,
    '╌'.repeat(120),
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    '   2. Yes, and always allow access to /tmp/run/work from this project',
    '   3. Yes, and switch to auto mode · auto mode handles these prompts for you',
    '   4. No',
    '',
    ' Esc to cancel · Tab to amend',
  );

describe('a dialog of the agent', () => {
  it.each(['Next Assignment', 'Return Check', 'Fail Assignment'])(
    'is answered not to ask again for the site’s %s',
    (tool) => {
      expect(dialogAnswer(toolDialog('quest', tool), 'quest')).toMatchObject({
        key: '2',
        answer: "don't ask again",
      });
    },
  );

  it.each<[string, string, string, string]>([
    ['a command', bashDialog('touch made-up'), '4', 'touch made-up'],
    [
      'a command that names a tool of the loop',
      bashDialog('echo "quest — Next Assignment Tool: (MCP)" next_assignment'),
      '4',
      'next_assignment',
    ],
    [
      'another server’s tool of that name',
      toolDialog('other', 'Next Assignment'),
      '3',
      'other — Next Assignment',
    ],
    [
      'a tool of a server whose name ends the same',
      toolDialog('my quest', 'Next Assignment'),
      '3',
      'my quest — Next Assignment',
    ],
    ['another tool of the site’s', toolDialog('quest', 'Ask Hint'), '3', 'quest — Ask Hint'],
    [
      'one it cannot read',
      asking(' Something new', ' Do you want it?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel'),
      '2',
      'Something new',
    ],
  ])('is answered No for %s, and only its own lines are told', (_what, screen, key, named) => {
    const given = dialogAnswer(screen, 'quest');

    expect(given).toMatchObject({ key, answer: 'no' });
    expect(given?.dialog).toContain(named);
    expect(given?.dialog).not.toContain(ACCOUNT);
    expect(given?.dialog).not.toContain('take assignments');
  });

  it('is told by its options alone on a screen with no rule, which nothing tells from the banner', () => {
    const screen = asking(' Something new', ' Do you want it?', ' ❯ 1. Yes', '   2. No').replace(
      `${RULE}\n`,
      '',
    );

    const given = dialogAnswer(screen, 'quest');

    expect(given).toMatchObject({ key: '2', answer: 'no' });
    expect(given?.dialog).toContain('2. No');
    expect(given?.dialog).not.toContain(ACCOUNT);
  });

  it('is none on a screen that asks nothing', () => {
    const idle = readFileSync(
      new URL('../fixtures/screens/s6-acceptEdits-idle-draft.txt', import.meta.url),
      'utf8',
    );

    expect(dialogAnswer(idle, 'quest')).toBeUndefined();
  });
});

describe('the findings a run keeps', () => {
  const TOKEN = 'sk-ant-oat01-the-runs-own-token';
  const findings = (given: LoopRecord): Findings => ({
    stages: [{ name: 'one', ending: 'over' }],
    record: given,
    judgements: judged(given),
    whole: 'pass',
  });
  const returned = (args: Readonly<Record<string, unknown>>): Findings =>
    findings({
      ...record(),
      calls: [{ tool: 'return_check', by: "the user's agent", arguments: args, at: 0 }],
    });

  it('are kept whole when no token is in them', () => {
    const meta: { findings?: unknown } = {};
    const given = findings(record());

    keepFindings(meta, given, TOKEN);

    expect(meta.findings).toEqual(given);
  });

  it.each<[string, () => Findings, string]>([
    [
      'in a value',
      () => returned({ id: 'R1', result: { note: [`it is ${TOKEN}.`] } }),
      'record.calls.0.arguments.result.note.0',
    ],
    [
      'in a key',
      () => returned({ id: 'R1', result: { [`x${TOKEN}`]: 1 } }),
      'record.calls.0.arguments.result',
    ],
    [
      'in what a judge threw',
      () => ({
        ...findings(record()),
        judgements: { ...judged(record()), P4: { verdict: 'unclear', why: TOKEN } },
      }),
      'judgements.P4.why',
    ],
  ])('are the six verdicts and the place alone when a token is %s', (_where, make, place) => {
    const given = make();
    const meta: { findings?: unknown } = { findings: 'those of the stage before' };

    let message = '';
    try {
      keepFindings(meta, given, TOKEN);
    } catch (error) {
      message = String(error);
    }

    expect(message).toContain(place);
    expect(message).not.toContain(TOKEN);
    expect(meta.findings).toEqual({
      verdicts: Object.fromEntries(
        JUDGEMENTS.map((name) => [name, given.judgements[name].verdict]),
      ),
      tokenAt: place,
    });
  });
});

describe('the times of a run', () => {
  const MINUTE = 60_000;
  /** What moves a waiting call to the background sooner than the agent does by itself. */
  const BACKGROUND = 'CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS';

  it('on the real model are the agent’s own, each end after the one that must come first', () => {
    expect(REAL_TIMES.spans).toEqual({ P2: SPAN, P3: SPAN, P4: SPAN, P5: SPAN, P6: SPAN });
    expect(REAL_TIMES.variables).toEqual({});
    expect(REAL_TIMES.limits).toEqual(LIMITS);
    expect(REAL_TIMES.limits.runMs).toBe(15 * MINUTE);
    expect(REAL_TIMES.terminalEndsAfterMs).toBe(18 * MINUTE);
    expect(REAL_TIMES.testMs).toBe(PATIENCE.liveLoopTest);
    expect(REAL_TIMES.testMs).toBeGreaterThanOrEqual(20 * MINUTE);
  });

  it('on the scripted API are shorter, for the same stages in the same order', () => {
    const names = (times: typeof REAL_TIMES): string[] => times.stages.map(({ name }) => name);
    expect(new Set(names(REAL_TIMES)).size).toBe(names(REAL_TIMES).length);
    expect(names(REAL_TIMES).length).toBeGreaterThanOrEqual(JUDGEMENTS.length);

    expect(names(SHORT_TIMES)).toEqual(names(REAL_TIMES));
    expect(Number(SHORT_TIMES.variables[BACKGROUND])).toBeLessThan(10_000);
    for (const span of Object.values(SHORT_TIMES.spans)) {
      expect(span).toBeGreaterThan(0);
      expect(span).toBeLessThan(SPAN);
    }
    expect(SHORT_TIMES.limits.runMs).toBeLessThan(SHORT_TIMES.terminalEndsAfterMs);
    expect(SHORT_TIMES.terminalEndsAfterMs).toBeLessThan(SHORT_TIMES.testMs);
  });
});
