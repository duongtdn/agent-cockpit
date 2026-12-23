import { z } from 'zod';
import type {
  ChannelAssignment,
  ChannelCall,
  ChannelPresence,
  ChannelSettled,
} from '../shared/channel.js';
import type { ChannelCancelRequest, ChannelMessage, ChannelServerMessage } from '../shared/wire.js';

/** What a followed channel tells as it happens, each to a handler of its own. */
export interface ChannelWatcher {
  /** A call accepted, notice or request. */
  call(call: ChannelCall): void;
  /** A request settled. */
  settled(settled: ChannelSettled): void;
  /** An assignment as it stands after a change: of its state, or of a queued one's place. */
  assignment(assignment: ChannelAssignment): void;
  /** An agent's presence in the assignment loop, changed. */
  presence(presence: ChannelPresence): void;
  /** Told what this watcher threw as it was told something, where the channel has several to tell. */
  failed?(cause: unknown): void;
}

/**
 * The app's channel as the handler follows it for a browser: where it
 * stands, which a browser that reconnects is sent, then each call,
 * settlement, assignment and presence, in the order they happen.
 */
export interface FollowedChannel {
  /**
   * Where the channel stands: the requests pending, in the order they
   * opened, and the settlements remembered (the 1,000 most recent), oldest
   * first; the open assignments, the settled ones remembered, each agent in
   * the assignment loop, and this process's epoch.
   */
  snapshot(): Omit<ChannelMessage, 'type'>;
  /**
   * Tells what happens on the channel, as it happens.
   *
   * @returns A function that stops telling it.
   */
  watch(watcher: ChannelWatcher): () => void;
}

/** The socket of a page, as the channel's messages go to it. */
export interface PageSocket {
  /** Sends a message. */
  send(text: string): void;
  /** Told once the socket is closed, however it ends. */
  once(event: 'close', told: () => void): unknown;
}

/** The body of an answer to a channel request: its output of any shape, which the channel checks. */
export const CHANNEL_RESPOND_BODY = z.object({ id: z.string(), output: z.unknown().optional() });

/** The body of an assignment's cancel: its id alone. */
export const CHANNEL_CANCEL_BODY: z.ZodType<ChannelCancelRequest> = z.object({ id: z.string() });

/**
 * Sends where the channel stands, then each call accepted, each settlement,
 * each change of an assignment and of a presence, in the order they happen,
 * until the socket closes. A call whose input JSON cannot write is left
 * out, here and not of the activity, whose event has the arguments as sent;
 * its settlement, which holds no input, is told as any other.
 *
 * @param socket - The page's socket.
 * @param channel - The channel, as this page may see it.
 * @param isWritable - Tells whether JSON can write a call.
 * @param failed - Told what a later message failed with, where `channel`
 * tells its watchers so.
 */
export function followChannel(
  socket: PageSocket,
  channel: FollowedChannel,
  isWritable: (call: ChannelCall) => boolean,
  failed?: (cause: unknown) => void,
): void {
  const send = (message: ChannelServerMessage): void => socket.send(JSON.stringify(message));
  const now = channel.snapshot();
  send({ type: 'channel', ...now, pending: now.pending.filter(isWritable) });
  const stop = channel.watch({
    call: (call) => {
      if (isWritable(call)) send({ type: 'channel-call', call });
    },
    settled: (each) => send({ type: 'channel-settled', ...each }),
    assignment: (assignment) => send({ type: 'channel-assignment', assignment }),
    presence: (presence) => send({ type: 'channel-presence', presence }),
    ...(failed === undefined ? {} : { failed }),
  });
  socket.once('close', stop);
}
