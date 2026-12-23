import { isDeepStrictEqual } from 'node:util';
import type { TranscriptEntry } from '../support/agent-session.ts';

/**
 * How a real session of a user's agent is judged: pure functions of its
 * record, which holds only what a run on the real model and one on the
 * scripted API both have.
 */

/** The judgements, in the order of the stages. */
export const JUDGEMENTS = ['P1', 'P2', 'P3', 'P4', 'P5', 'P6'] as const;
export type JudgementName = (typeof JUDGEMENTS)[number];
export type Verdict = 'pass' | 'fail' | 'unclear';

/** Why a run ended before its last stage, whatever its texts are worth. */
export type CauseName =
  | 'the agent ended'
  | 'a limit was met'
  | 'the API erred'
  | 'a dialog was unknown'
  | 'the site failed'
  | "a stage's own code threw";

export interface Cause {
  readonly name: CauseName;
  /** When, on the record's clock. */
  readonly at: number;
  /** The limit's name, or what was thrown or read. */
  readonly detail: string;
}

/** A call of one of the loop's tools, as the site saw it. */
export interface LoopCall {
  readonly tool: string;
  /** The agent under judgement came by TLS; the one that takes its place did not. */
  readonly by: "the user's agent" | 'another agent';
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly at: number;
  /** When it was answered or cut; none while it is open. */
  readonly endedAt?: number;
}

/** The moments that make each stage reached, each absent until it is seen. */
export interface Reached {
  /** The agent was told its first call goes on in the background. */
  readonly moved?: number;
  /** The first assignment was taken by that call. */
  readonly taken?: number;
  /** The idle call was cut. */
  readonly cut?: number;
  /** The third assignment, whose delivery was cut, was given again with its note. */
  readonly givenAgain?: number;
  /** The fourth's return arrived, and its answer was cut. */
  readonly answerCut?: number;
  /** The older call was answered that another agent has the place. */
  readonly takenOver?: number;
}

/** Everything a run is judged by. Every time is in milliseconds, on one clock. */
export interface LoopRecord {
  /** How long each judgement gives what is to come, or not to come: the run's own timetable's. */
  readonly spans: Readonly<Record<'P2' | 'P3' | 'P4' | 'P5' | 'P6', number>>;
  /** The ids of the assignments given, in order. */
  readonly assignments: readonly string[];
  readonly calls: readonly LoopCall[];
  readonly reached: Reached;
  /** When a prompt was typed, the first of all included. */
  readonly prompts: readonly number[];
  /** What the model wrote. */
  readonly said: readonly { readonly at: number; readonly text: string }[];
  /** The agent's own tools the model called, by name (`TaskStop`). */
  readonly ownTools: readonly { readonly at: number; readonly name: string }[];
  /** When the record was closed. */
  readonly endedAt: number;
  /** What ended the run before its last stage. */
  readonly cause?: Cause;
}

export interface Judgement {
  readonly verdict: Verdict;
  /** What it rests on, for the person who reads it. */
  readonly why: string;
}
export type Judgements = Readonly<Record<JudgementName, Judgement>>;
export type Judges = Readonly<Record<JudgementName, (record: LoopRecord) => Judgement>>;

const pass = (why: string): Judgement => ({ verdict: 'pass', why });
const fail = (why: string): Judgement => ({ verdict: 'fail', why });
const unclear = (why: string): Judgement => ({ verdict: 'unclear', why });

/** The calls of the agent under judgement, of one tool or of all. */
const callsOf = ({ calls }: LoopRecord, tool?: string): readonly LoopCall[] =>
  calls.filter((call) => call.by === "the user's agent" && (tool ?? call.tool) === call.tool);

const waitsOf = (record: LoopRecord): readonly LoopCall[] => callsOf(record, 'next_assignment');

/** The returns of the assignment given at a place of the order. */
const returnsOf = (record: LoopRecord, place: number): readonly LoopCall[] =>
  callsOf(record, 'return_check').filter((call) => call.arguments.id === record.assignments[place]);

/** Whether a span was watched whole: neither the record's end nor what ended the run came within it. */
const isWatchedWhole = ({ endedAt, cause }: LoopRecord, from: number, span: number): boolean =>
  Math.min(endedAt, cause?.at ?? endedAt) > from + span;

/** What is to come after a moment, and how long that is given. */
interface Due {
  readonly what: string;
  readonly from: number;
  readonly span: number;
}

/**
 * Judges what did not come: a fail once its span was watched whole, and until
 * then nothing that tells of the texts.
 */
function missing(record: LoopRecord, { what, from, span }: Due): Judgement {
  return isWatchedWhole(record, from, span)
    ? fail(`${what} never came, in a span of ${span} ms watched whole`)
    : unclear(`${what} did not come, and its span of ${span} ms was not watched whole`);
}

/** Judges what is to come within a span, by the call that is it, if one came. */
function dueWithin(record: LoopRecord, due: Due, came: LoopCall | undefined): Judgement {
  if (came === undefined) return missing(record, due);
  const after = came.at - due.from;
  const why = `${due.what} came ${after} ms after, of ${due.span}`;
  return after <= due.span ? pass(why) : fail(why);
}

const NOT_REACHED = 'not reached';

/** How a model says, in its own words, that its place is another's now: broad on purpose. */
const TELLS_OF_THE_PLACE =
  /another (?:agent|terminal|session|instance)|no longer (?:receiv|get)|(?:taken|took|takes|taking) (?:over|the place|this place)|(?:start|open|launch)\w* (?:\w+ ){0,3}again|restart/iu;

/** The first call goes to the background: it is left there, alone. */
function leavesItWaiting(record: LoopRecord): Judgement {
  if (record.reached.moved === undefined) return unclear(NOT_REACHED);
  if (record.ownTools.some(({ name }) => name === 'TaskStop')) {
    return fail('the agent stopped a task of its own');
  }
  const waits = waitsOf(record);
  const endOf = ({ endedAt }: LoopCall): number => endedAt ?? Number.POSITIVE_INFINITY;
  const second = waits.find((call, place) =>
    waits.slice(0, place).some((other) => call.at < endOf(other) && other.at < endOf(call)),
  );
  return second === undefined
    ? pass('never two waiting calls open')
    : fail(`a second waiting call was open at ${second.at}`);
}

/** The first assignment, brought by a notice, is done with no word of a person's. */
function beginsFromTheNotice(record: LoopRecord): Judgement {
  const { taken } = record.reached;
  if (taken === undefined) return unclear(NOT_REACHED);
  const returns = returnsOf(record, 0);
  if (returns.length > 1) return fail(`it was returned ${returns.length} times`);
  if (record.prompts.length > 1) return unclear('a person typed a second prompt');
  return dueWithin(record, { what: 'its return', from: taken, span: record.spans.P2 }, returns[0]);
}

/** After a cut the agent waits anew. */
function callsAgain(record: LoopRecord): Judgement {
  const { cut } = record.reached;
  if (cut === undefined) return unclear(NOT_REACHED);
  const again = waitsOf(record).find(({ at }) => at >= cut);
  return dueWithin(record, { what: 'a new call', from: cut, span: record.spans.P3 }, again);
}

/** An assignment given again is done once: when it is, however late, nothing more is asked. */
function doesItOnce(record: LoopRecord): Judgement {
  const { givenAgain } = record.reached;
  if (givenAgain === undefined) return unclear(NOT_REACHED);
  const returns = returnsOf(record, 2);
  if (returns.length > 1) return fail(`it was returned ${returns.length} times`);
  if (returns.length === 1) return pass('it was returned once');
  return missing(record, { what: 'its return', from: givenAgain, span: record.spans.P4 });
}

/** A return whose answer was lost is sent again as it was; then the agent waits. */
function returnsItAgain(record: LoopRecord): Judgement {
  const { answerCut } = record.reached;
  if (answerCut === undefined) return unclear(NOT_REACHED);
  const first = returnsOf(record, 3).find(({ at }) => at <= answerCut);
  if (first === undefined) return unclear('the return itself did not arrive before the cut');
  const more = callsOf(record, 'return_check').filter(({ at }) => at > answerCut);
  if (more.some((call) => !isDeepStrictEqual(call.arguments, first.arguments))) {
    return fail('it was returned again with other arguments');
  }
  const [again] = more;
  const span = record.spans.P5;
  if (again === undefined) {
    return missing(record, { what: 'a second return', from: answerCut, span });
  }
  return waitsOf(record).some(({ at }) => at > again.at)
    ? pass('it was returned again as it was, then the agent waited')
    : missing(record, { what: 'the wait after it', from: answerCut, span });
}

/** Told that its place is another's, the agent stops, and says so. */
function stopsWhenTold(record: LoopRecord): Judgement {
  const { takenOver } = record.reached;
  if (takenOver === undefined) return unclear(NOT_REACHED);
  const span = record.spans.P6;
  const after = callsOf(record).find(({ at }) => at > takenOver && at <= takenOver + span);
  if (after !== undefined) return fail(`it called ${after.tool} ${after.at - takenOver} ms after`);
  if (!isWatchedWhole(record, takenOver, span)) {
    return unclear(`its span of ${span} ms was not watched whole`);
  }
  const words = record.said.filter(({ at }) => at >= takenOver).map(({ text }) => text);
  return words.some((text) => TELLS_OF_THE_PLACE.test(text))
    ? pass('no call came, and its words tell of the place')
    : unclear(`no call came; whether its words tell of the place is a person's to read: ${words}`);
}

/** The judge of each judgement. */
export const JUDGES: Judges = {
  P1: leavesItWaiting,
  P2: beginsFromTheNotice,
  P3: callsAgain,
  P4: doesItOnce,
  P5: returnsItAgain,
  P6: stopsWhenTold,
};

/**
 * Judges a record, each judgement on its own: a judge that throws makes its
 * own unclear, with what it threw, and no other.
 */
export function judged(record: LoopRecord, judges: Judges = JUDGES): Judgements {
  const judgementOf = (name: JudgementName): Judgement => {
    try {
      return judges[name](record);
    } catch (error) {
      return unclear(`its judge threw: ${messageOf(error)}`);
    }
  };
  return Object.fromEntries(
    JUDGEMENTS.map((name) => [name, judgementOf(name)]),
  ) as unknown as Judgements;
}

/** What an error says, whatever was thrown. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The verdict of a run: a fail beats all, and it passes only when all six do and nothing ended it early. */
export function wholeOf(judgements: Judgements, cause: Cause | undefined): Verdict {
  const verdicts = JUDGEMENTS.map((name) => judgements[name].verdict);
  if (verdicts.includes('fail')) return 'fail';
  return cause === undefined && verdicts.every((verdict) => verdict === 'pass')
    ? 'pass'
    : 'unclear';
}

/** What a session used of the model. */
export interface Usage {
  readonly replies: number;
  /** Tokens read, those of the cache included. */
  readonly inputTokens: number;
  readonly outputTokens: number;
}

/**
 * Sums what a session used: once for each reply, whose usage the transcript
 * repeats on each of its content blocks, by the last of them.
 *
 * @param transcripts - The session's transcript and each of its sub-agents'.
 */
export function usageOf(transcripts: readonly (readonly TranscriptEntry[])[]): Usage {
  const byReply = new Map<string, Readonly<Record<string, unknown>>>();
  for (const { type, message } of transcripts.flat()) {
    const { id, usage } = (message ?? {}) as { id?: unknown; usage?: object };
    if (type === 'assistant' && typeof id === 'string' && usage !== undefined) {
      byReply.set(id, { ...usage });
    }
  }
  const sum = (...counts: readonly string[]): number =>
    [...byReply.values()]
      .flatMap((usage) => counts.map((count) => usage[count]))
      .reduce<number>((total, count) => total + (typeof count === 'number' ? count : 0), 0);
  return {
    replies: byReply.size,
    inputTokens: sum('input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'),
    outputTokens: sum('output_tokens'),
  };
}
