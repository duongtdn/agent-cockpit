import type { ChannelCall } from '../../shared/channel.js';

/**
 * Creates the check of the calls a page can be sent as the channel's
 * records: their input is what the message's schema makes of the arguments,
 * and a transform may make of them what JSON cannot write (a `BigInt`, a
 * cycle). The app's server is given such an input as it is; the channel's
 * messages and the activity snapshots' `requests` leave the call out, by
 * this check, so that it takes no other record with it. It hides nothing:
 * the activity's `channel-call` event carries the arguments as the agent
 * sent them.
 *
 * @param report - Told of each call found unwritable, once whatever asks
 * and however often: its message and why, nothing of its input. The
 * console's error output, by default.
 * @returns Whether JSON can write a call's record.
 */
export function createWritableCalls(
  report: (line: string) => void = (line) => console.error(line),
): (call: ChannelCall) => boolean {
  // By the call itself: the channel gives every reader the same frozen record.
  const checked = new WeakMap<ChannelCall, boolean>();
  return (call) => {
    const known = checked.get(call);
    if (known !== undefined) return known;
    const why = whyUnwritable(call);
    checked.set(call, why === undefined);
    if (why !== undefined) {
      report(
        `The ${call.kind} ${JSON.stringify(call.message)} (${call.id}) is left out of the channel's messages to the pages: JSON cannot write its input (${why}).`,
      );
    }
    return why === undefined;
  };
}

/** Starts the errors `JSON.stringify` itself throws, whose first line holds nothing of the value. */
const JSON_REFUSALS = ['Do not know how to serialize a BigInt', 'Converting circular structure'];

/**
 * Why JSON cannot write a value; `undefined` when it can. An error that is
 * not JSON's own came of the value's code (a `toJSON`) and may quote it:
 * its name alone is given.
 */
function whyUnwritable(value: unknown): string | undefined {
  try {
    JSON.stringify(value);
    return undefined;
  } catch (error) {
    if (!(error instanceof Error)) return 'its conversion threw';
    const [line = ''] = error.message.split('\n');
    return JSON_REFUSALS.some((refusal) => line.startsWith(refusal))
      ? line
      : `its conversion threw a ${error.name}`;
  }
}
