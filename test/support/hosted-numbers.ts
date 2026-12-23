/**
 * What a hosted channel holds to, written out a second time on purpose: its
 * durations, its bounds and every text its agent reads. The tests hold them
 * whatever the modules that define them say.
 */

const SECOND = 1000;
const HOUR_MS = 3600 * SECOND;

/** The durations, in milliseconds, and the bounds. */
export const HOSTED = {
  /** Each held call: how often its token and its agent are asked about. */
  askEveryMs: 40 * SECOND,
  /** How long the agent has to answer a ping. */
  pingWithinMs: 30 * SECOND,
  /** How long a waiting call is held before the assignment its agent holds is given again: the first time. */
  giveAgainFirstMs: 2 * SECOND,
  /** The same, each later time. */
  giveAgainMs: 90 * SECOND,
  /** A stream nothing was written to for so long is ended before anything is written to it. */
  stillMs: 120 * SECOND,
  /** How often a held call's progress is told. */
  progressMs: 15 * SECOND,
  /** How long the app's `authenticate` may take. */
  lookupMs: 10 * SECOND,
  /** How long a body may take to come whole. */
  bodyMs: 30 * SECOND,
  /** How long the connection of a body refused on its way stands after the answer. */
  refusedBodyMs: SECOND,
  /** How long a session with nothing open, and a settlement, are kept. */
  keptMs: 24 * HOUR_MS,
  hourMs: HOUR_MS,
  graceMs: 30 * SECOND,
  silenceLimitMs: HOUR_MS,
  callsPerUser: 32,
  keysPerUser: 8,
  lineLimit: 16,
  sessionsPerUser: 64,
  perOwnerKept: 200,
  settledBytesKept: 1024 * 1024,
  settledBytesInAll: 64 * 1024 * 1024,
  cancellationsKept: 32,
  bodyBytes: 1024 * 1024,
  /** The largest body read of a request whose token could not be judged. */
  cancellationBytes: 8 * 1024,
  /** The longest JSON-RPC id, and the longest user's id. */
  idLength: 256,
} as const;

/** What the browser side holds to: its bounds are a user's, and its times in milliseconds. */
export const PAGES = {
  requests: 32,
  sockets: 32,
  /** The most of a message one frame carries. */
  frameBytes: 64 * 1024,
  /** What may wait on one socket beyond its first message. */
  waitingOnOne: 4 * 1024 * 1024,
  /** What may wait on all of a user's. */
  waitingInAll: 64 * 1024 * 1024,
  /** The largest message a page may send, which closes its socket all the same. */
  messageBytes: 1024,
  bodyBytes: 1024 * 1024,
  bodyMs: 30 * SECOND,
  /** How often an open socket is asked about. */
  beatMs: 40 * SECOND,
  lookupMs: 10 * SECOND,
  /** How long the connection of a refused body stands after the answer. */
  refusedBodyMs: SECOND,
  /** How long a socket closed waits for its page to close it too. */
  closeMs: 30 * SECOND,
} as const;

/** The status of a request whose token could not be judged. */
export const UNJUDGED_STATUS = 503;

/** What a runtime whose agents are across a network is given. */
export const REMOTE = {
  askEveryMs: HOSTED.askEveryMs,
  pingWithinMs: HOSTED.pingWithinMs,
  giveAgainFirstMs: HOSTED.giveAgainFirstMs,
  giveAgainMs: HOSTED.giveAgainMs,
  instructions: 'What to do after a lost connection.',
} as const;

/** What every agent whose app assigns work is told of the loop, in both modes. */
export const LOOP_TEXT =
  "This server hands you work as assignments. Call next_assignment and wait: its result is one assignment, { id, kind, input }. Do the work, then return its result with return_<kind>, or call fail_assignment with a reason if it cannot be done, each time giving the assignment's id. Then call next_assignment again, every time, until the person tells you to stop. Wait for the result of return_<kind> or fail_assignment before you call next_assignment: never send the two calls together, since next_assignment gives you nothing new while you hold an assignment. You hold one assignment at a time.";

const WAIT_FOR_NEXT = 'Call next_assignment to wait for the next one.';

/** Every text a hosted agent reads that a local one does not. */
export const HOSTED_TEXT = {
  stop: 'Another agent, started later, now takes the work of this place. Stop: do not call next_assignment again now. Tell the person that this terminal no longer receives work, and how to have it back: close this agent and start it again here, then ask it to wait for work. An agent started again takes the place at once.',
  replaced: 'Another call of yours waits in place of this one. Nothing is to be done.',
  alreadyOpen:
    'A call of next_assignment is already open on this connection. Wait for its result: one call at a time. If you know of no such call, because it was interrupted or stopped, the app was not told of it: tell the person to close this agent and start it again, and then to ask it to wait for work.',
  note: 'Given again: this is the same assignment, not a new one. Another call of yours may have brought it already, or may still bring it. If you have begun it, or it is under way, go on with it. Do it once, and return it once.',
  alreadyDone: (id: string) =>
    `The app already has your result of the assignment ${id}: the first time you sent it, it was taken. Nothing more is to be done for it.`,
  alreadyFailed: (id: string) =>
    `The app was already told that the assignment ${id} cannot be done. Nothing more is to be done for it.`,
  waitForNext: WAIT_FOR_NEXT,
  goOn: (id: string, kind: string) =>
    `You hold the assignment ${id}, of kind "${kind}": go on with it.`,
  instructions: [
    'If next_assignment ends with an error that says it never answered, timed out, lost its connection or is not connected, nothing is wrong with your work: the network dropped or this machine slept. Call it again, up to five times in a row. Between two attempts wait about 30 seconds if you can do so without asking the person anything; if you cannot, call again at once. If the fifth fails too, stop, tell the person that the connection is down, and wait for them.',
    'If a return_... or fail_assignment ends that way, send it again exactly as it was, by the same rule: if the first one arrived, you are told so and nothing is taken twice. If you are told that the assignment is no longer yours, it is settled: do not send it again, call next_assignment.',
    'While nothing is to be done, next_assignment may be moved to the background after about two minutes. That is normal and it goes on waiting: end your turn, and do not call it again, stop it or check on it. When the app hands you an assignment, a notification that this task completed brings it as its result: that result is your next assignment. Do it at once, as if the call had just returned, though the notification says it is no message from the person.',
  ].join('\n'),
  unjudged:
    'The app could not check your token just now, and nothing was done. Make the same call again in a minute.',
  tooManyCalls: 'Too many calls of yours are open: end one, then call again.',
  tooManyKeys: (places: number) =>
    `You already wait for work in ${places} places, the most one person may have at once. Tell the person to close the agent of one of them, then call next_assignment again.`,
  tooManyAgents: 'Too many agents of yours are connected. Close one, then connect again.',
} as const;
