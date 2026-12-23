import type { TranscriptEntry } from '../support/agent-session.ts';
import { HOSTED_TEXT } from '../support/hosted-numbers.ts';
import { type HostedTlsSite, QUEST } from '../support/hosted-tls-site.ts';
import { blockText, entryBlocks } from '../support/message-blocks.ts';
import type { SiteRequest } from '../support/site-requests.ts';
import type { LoopCall, LoopRecord, Reached } from './hosted-loop-judges.ts';

/**
 * How the record of a session is read: from the requests its site saw and
 * the transcripts its agent wrote, which a run on the real model and one on
 * the scripted API both have.
 */

/** When an entry was written, on the machine's clock. */
export const atOf = ({ timestamp }: TranscriptEntry): number => Date.parse(String(timestamp));

/** What a session's course is read from, as far as it has come. */
export interface Course {
  readonly site: Pick<HostedTlsSite, 'requests' | 'statesOf'>;
  /** The entries of the agent's transcripts. */
  readonly entries: readonly TranscriptEntry[];
  /** The ids of the assignments given so far, in order. */
  readonly assignments: readonly string[];
  /** The waiting call the run cut while nothing was given to it. */
  readonly idleCut: SiteRequest | undefined;
  /** When the record began, on the machine's clock. */
  readonly from: number;
}

/** The calls of a tool the user's agent made, in order. */
const callsOf = (site: Course['site'], tool: string): readonly SiteRequest[] =>
  site.requests().filter((call) => call.by === "the user's agent" && call.tool === tool);

/** What a call was given to do; nothing of one that was given no work. */
function workIn({ answer, refused }: SiteRequest): { id?: unknown; note?: unknown } {
  if (answer === undefined || refused) return {};
  try {
    return JSON.parse(answer);
  } catch {
    return {}; // A text for the model to read.
  }
}

/**
 * What of the session's course is seen until now, by the site's requests and
 * the transcript. A moment counts only when all that makes it is there:
 * whatever else stands in its place would be judged as what never happened.
 */
export function reachedOf(course: Course): Reached {
  const { from, idleCut } = course;
  const [first] = callsOf(course.site, 'next_assignment');
  const times: Readonly<Record<keyof Reached, number | undefined>> = {
    moved: first && whenMoved(first, course.entries),
    taken: whenTakenByNotice(course),
    cut: idleCut?.cut && idleCut.answer === undefined ? idleCut.endedAt : undefined,
    givenAgain: theOneGivenAgain(course)?.endedAt,
    answerCut: theReturnCut(course)?.endedAt,
    takenOver: theCallTakenOver(course)?.endedAt,
  };
  return Object.fromEntries(
    Object.entries(times).flatMap(([name, at]) => (at === undefined ? [] : [[name, at - from]])),
  );
}

/**
 * When the model was told that a call of its own goes on in the background:
 * that very call has a result, no error, while the site had not answered it.
 */
export function whenMoved(
  { use, at, answeredAt, endedAt }: SiteRequest,
  entries: readonly TranscriptEntry[],
): number | undefined {
  const told = entries.find((entry) =>
    entryBlocks(entry).some(
      ({ type, tool_use_id, is_error }) =>
        type === 'tool_result' && tool_use_id === use && is_error !== true,
    ),
  );
  if (use === undefined || told === undefined) return undefined;
  const toldAt = atOf(told);
  const over = answeredAt ?? endedAt ?? Number.POSITIVE_INFINITY;
  return toldAt >= at && toldAt < over ? toldAt : undefined;
}

/** Whether a notice of the agent's own, of a call in the background, told the model a text. */
function isToldByNotice(entries: readonly TranscriptEntry[], text: string): boolean {
  return entries.some((entry) => {
    const { kind } = (entry.origin ?? {}) as { kind?: unknown };
    return (
      kind === 'task-notification' && entryBlocks(entry).map(blockText).join('').includes(text)
    );
  });
}

/** When the first assignment was taken, by a call in the background, whose notice told the model. */
function whenTakenByNotice({ site, entries, assignments }: Course): number | undefined {
  const [id] = assignments;
  if (id === undefined || !isToldByNotice(entries, id)) return undefined;
  const bringing = callsOf(site, 'next_assignment').find(
    (call) => !call.cut && workIn(call).id === id,
  );
  if (bringing === undefined || whenMoved(bringing, entries) === undefined) return undefined;
  return site.statesOf(id).find(({ state }) => state === 'taken')?.at;
}

/** The waiting call that gave the third assignment again, with its note, after a delivery that was cut. */
function theOneGivenAgain({ site, assignments }: Course): SiteRequest | undefined {
  const [, , id] = assignments;
  if (id === undefined) return undefined;
  const deliveries = callsOf(site, 'next_assignment').filter((call) => workIn(call).id === id);
  const lost = deliveries.findIndex(({ cut }) => cut);
  if (lost === -1) return undefined;
  return deliveries
    .slice(lost + 1)
    .find((call) => !call.cut && workIn(call).note === HOSTED_TEXT.note);
}

/** The return the site took of the fourth assignment, when its answer was cut. */
export function theReturnCut({ site, assignments }: Course): SiteRequest | undefined {
  const [, , , id] = assignments;
  const taken = callsOf(site, 'return_check').find(
    (call) =>
      id !== undefined &&
      call.arguments?.assignment === id &&
      call.answer !== undefined &&
      !call.refused,
  );
  return taken?.cut ? taken : undefined;
}

/**
 * The older agent's waiting call that another agent's call ended, once the
 * model was told so: by a notice, the call being in the background by then.
 */
export function theCallTakenOver({ site, entries }: Course): SiteRequest | undefined {
  const newer = site
    .requests()
    .find(({ by, tool }) => by === 'another agent' && tool === 'next_assignment');
  if (newer === undefined || !isToldByNotice(entries, HOSTED_TEXT.stop)) return undefined;
  return callsOf(site, 'next_assignment').find(
    (call) =>
      call.at <= newer.at &&
      (call.answeredAt ?? 0) >= newer.at &&
      call.answer === HOSTED_TEXT.stop &&
      !call.cut &&
      whenMoved(call, entries) !== undefined,
  );
}

/** The calls of the loop's tools that are in the transcript alone: refused, or asked about, before the site heard of them. */
export function unheardOf(
  requests: readonly SiteRequest[],
  entries: readonly TranscriptEntry[],
  from: number,
): LoopRecord['unheard'] {
  const heard = new Set(requests.map(({ use }) => use));
  const prefix = `mcp__${QUEST}__`;
  return entries.flatMap((entry) =>
    entryBlocks(entry)
      .filter(({ type, name, id }) => {
        const isTheLoops = type === 'tool_use' && String(name).startsWith(prefix);
        return isTheLoops && !heard.has(id as string);
      })
      .map(({ name }) => ({ tool: String(name).slice(prefix.length), at: atOf(entry) - from })),
  );
}

/** A call as it is judged and kept: which assignment it returns is its `id`. */
export function recordedCall(call: SiteRequest, from: number): LoopCall {
  const { tool = '', by, use, at, endedAt, answer, refused, cut, arguments: given = {} } = call;
  const { assignment, ...rest } = given;
  return {
    tool,
    by,
    ...(use === undefined ? {} : { use }),
    arguments: assignment === undefined ? rest : { id: assignment, ...rest },
    at: at - from,
    ...(endedAt === undefined ? {} : { endedAt: endedAt - from }),
    // A wait ended for another agent was one: its error is how it is told.
    ...(refused && answer !== HOSTED_TEXT.stop ? { refused } : {}),
    ...(endedAt !== undefined && answer === undefined && !cut ? { abandoned: true } : {}),
  };
}
