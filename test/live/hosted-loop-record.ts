import type { TranscriptEntry } from '../support/agent-session.ts';
import { type HostedTlsSite, LOOP_TOOL } from '../support/hosted-tls-site.ts';
import { entryBlocks } from '../support/message-blocks.ts';
import type { SiteRequest } from '../support/site-requests.ts';
import type { LoopCall, Reached } from './hosted-loop-judges.ts';

/**
 * How the record of a session is read: from the requests its site saw and
 * the transcripts its agent wrote, which a run on the real model and one on
 * the scripted API both have.
 */

/** When an entry was written, on the machine's clock. */
export const atOf = ({ timestamp }: TranscriptEntry): number => Date.parse(String(timestamp));

/** The return whose answer was cut. */
export const theReturnCut = (site: HostedTlsSite): SiteRequest | undefined =>
  site.requests().find(({ tool, cut }) => tool === 'return_check' && cut);

/** The older agent's waiting call, answered once another agent called. */
export function theCallTakenOver(site: HostedTlsSite): SiteRequest | undefined {
  const newer = site.requests().find(({ by, tool }) => by === 'another agent' && tool);
  if (newer === undefined) return undefined;
  return site
    .requests()
    .find(
      ({ by, tool, endedAt, answer, cut }) =>
        by === "the user's agent" &&
        tool === 'next_assignment' &&
        answer !== undefined &&
        !cut &&
        (endedAt ?? 0) >= newer.at,
    );
}

/** What a session's course is read from, as far as it has come. */
export interface Course {
  readonly site: HostedTlsSite;
  /** The entries of the agent's transcripts. */
  readonly entries: readonly TranscriptEntry[];
  /** The ids of the assignments given so far, in order. */
  readonly assignments: readonly string[];
  /** The waiting call the run cut while nothing was given to it. */
  readonly idleCut: SiteRequest | undefined;
  /** When the record began, on the machine's clock. */
  readonly from: number;
}

/** What of the session's course is seen until now, by the site's requests and the transcript. */
export function reachedOf({ site, entries, assignments, idleCut, from }: Course): Reached {
  const waits = site
    .requests()
    .filter(({ by, tool }) => by === "the user's agent" && tool === 'next_assignment');
  const [first, , third] = assignments;
  const times: Readonly<Record<keyof Reached, number | undefined>> = {
    moved: whenMoved(waits[0], entries),
    taken: site.statesOf(first ?? '').find(({ state }) => state === 'taken')?.at,
    cut: idleCut?.endedAt,
    givenAgain: waits.find(
      ({ answer, cut }) => third !== undefined && !cut && answer?.includes(third),
    )?.endedAt,
    answerCut: theReturnCut(site)?.endedAt,
    takenOver: theCallTakenOver(site)?.endedAt,
  } as const;
  return Object.fromEntries(
    Object.entries(times).flatMap(([name, at]) => (at === undefined ? [] : [[name, at - from]])),
  );
}

/** When the model was told that its first call goes on in the background: it has a result, and the call was still open. */
function whenMoved(
  first: SiteRequest | undefined,
  entries: readonly TranscriptEntry[],
): number | undefined {
  const call = entries.flatMap(entryBlocks).find(({ name }) => name === LOOP_TOOL.next);
  const told = entries.find((entry) =>
    entryBlocks(entry).some(
      ({ type, tool_use_id }) => type === 'tool_result' && tool_use_id === call?.id,
    ),
  );
  if (first === undefined || call === undefined || told === undefined) return undefined;
  const at = atOf(told);
  return at < (first.endedAt ?? Number.POSITIVE_INFINITY) ? at : undefined;
}

/** A call as it is judged and kept: which assignment it returns is its `id`. */
export function recordedCall(
  { tool = '', by, at, endedAt, arguments: given = {} }: SiteRequest,
  from: number,
): LoopCall {
  const { assignment, ...rest } = given;
  return {
    tool,
    by,
    arguments: assignment === undefined ? rest : { id: assignment, ...rest },
    at: at - from,
    ...(endedAt === undefined ? {} : { endedAt: endedAt - from }),
  };
}
