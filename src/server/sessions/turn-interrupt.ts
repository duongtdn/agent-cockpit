import { CockpitError } from '../../shared/cockpit-error.js';
import type { InterruptResult, Session } from '../../shared/session.js';
import type { InputBoxClearing, JsonValue, SessionInterrupting } from '../driver.js';
import { SessionHostError } from '../session-host/session-host-error.js';
import { fulfilledWithin } from './abort-race.js';
import { wrongState } from './refusals.js';
import type { WithdrawnWatch } from './withdrawn-watch.js';

/**
 * What an interrupt does with a session: nothing, there being no turn to
 * stop; refuse, the session not yet started; or stop its turn.
 */
export type Interruption = 'nothing' | 'refused' | 'stop-the-turn';

/**
 * Tells what an interrupt does with a session, as it is.
 *
 * | Session | Interrupt |
 * |---|---|
 * | none, `idle`, `ended` | Nothing: no turn runs. |
 * | `starting` | Refused. |
 * | `busy` | Stops the turn. |
 * | `waiting` in the terminal only (a start-up dialog, a panel, a screen the driver cannot read) | Nothing: no turn runs behind it, and a key could answer a dialog the cockpit never answers. |
 * | `waiting` on anything else (an ask, a channel request, an ask shown in the terminal) | Stops the turn. |
 *
 * @param session - The session, `undefined` when there is none.
 * @returns What the interrupt does.
 */
export function interruptionOf(session: Session | undefined): Interruption {
  switch (session?.state) {
    case undefined:
    case 'idle':
    case 'ended':
      return 'nothing';
    case 'starting':
      return 'refused';
    case 'busy':
      return 'stop-the-turn';
    case 'waiting':
      return session.pending.every((each) => each.kind === 'terminal' && each.id === undefined)
        ? 'nothing'
        : 'stop-the-turn';
  }
}

/** What an interrupt works with: the session, as the sessions core keeps it. */
export interface InterruptedSession {
  /** The session's key: its name on the host, and what an error names. */
  readonly key: string;
  /** The session as it is now: `undefined` when there is none. */
  session(): Session | undefined;
  /** Called with the session at each change: the interrupt adds itself while it waits. */
  readonly changeListeners: Set<(session: Session) => void>;
  /** Tells whether the session is `idle` since the screen showed the turn's prompt withdrawn. */
  readonly withdrawal: Pick<WithdrawnWatch, 'isIdleSinceWithdrawn'>;
  /** Whether keys may be pressed into it: the cockpit is not ending it, and the core is open. */
  takesKeys(): boolean;
  /**
   * Presses keys in the session's terminal, leaving a person's scrolling
   * back first. Rejects with what the host fails with: `no-session` for a
   * session gone.
   */
  sendKeys(keys: readonly string[]): Promise<void>;
  /** Ends a session found gone from the host, as the next list of the host would. */
  gone(): Promise<void>;
  /**
   * Stops the turn by a reply when its oldest held ask the app can answer
   * takes one, in one synchronous step: the reply written to that ask's
   * hook, then every ask of the turn settled `cancelled` and told. The
   * others' hooks are left open, for the agent closes them as it reads
   * the reply, until {@link releaseHooksLeftOpen}. An ask whose hook is
   * found closed was let go by the agent: it is settled `cancelled`, and
   * the next one decides.
   *
   * @param reply - The driver's reply that stops a turn.
   * @returns Whether a hook took the reply: false when the turn holds no
   * ask the app can answer, each one's hook was found closed, or the
   * oldest takes no reply (nothing written: keys stop it).
   */
  stopByReply(reply: JsonValue): boolean;
  /** Ends with `{}` each hook {@link stopByReply} left open that the agent has not closed since. */
  releaseHooksLeftOpen(): void;
  /**
   * Clears the agent's input box, the page's terminals' keys held
   * meanwhile. Rejects with what the host fails with. Absent for the
   * interrupt an end asks first: its process is signalled next, and no
   * key goes into it once its end was asked.
   */
  readonly clearInputBox?: () => Promise<InputBoxClearing>;
}

/** The interrupt's ways, and when it gives up. */
export interface InterruptOptions {
  /** How the driver stops a turn, and how long the session has to be `idle` after it. */
  readonly interrupting: SessionInterrupting;
  /** Aborted by the core's close: the wait stops, and the interrupt is refused. */
  readonly closing: AbortSignal;
  /** What the interrupt is refused with once the core is closed. */
  readonly refusal: () => unknown;
}

/**
 * Interrupts a session's turn, as {@link interruptionOf} says, and resolves
 * once that is confirmed.
 *
 * A turn is stopped once, never again whatever follows, by what the
 * session waits on as the interrupt reads it, in that same step:
 *
 * | The turn | Stopped by |
 * |---|---|
 * | holds an ask the app can answer, the oldest taking a reply | The driver's reply, written to that ask's hook; every ask of the turn settled `cancelled`; no key. |
 * | else waits on an ask answerable in the terminal only | The driver's keys for it. |
 * | else (the oldest held ask taking no reply among it) | The driver's keys for a `busy` turn; the asks settled as the interruption is read. |
 *
 * The session then has the driver's bound to be `idle`:
 * the turn ended, the transcript recorded the interruption, or the screen
 * showed the prompt withdrawn, which is then cleared from the input box,
 * since the app asked to stop, when the target can clear it (an end's
 * interrupt leaves it). A turn stopped by the reply and not confirmed in
 * time gets the busy plan's keys once, and the bound again, unless the
 * session is being ended or was found gone: a Yes in the terminal leaves
 * the hook the reply went to unread until the tool has run. However the clearing ends — the box left
 * holding text, none shown, the host failing — the interrupt resolves
 * `interrupted`: the turn did stop. A session that ends meanwhile had no
 * turn left to stop.
 *
 * @param target - The session.
 * @param options - See {@link InterruptOptions}.
 * @returns `interrupted` once the session is `idle`; `nothing-to-interrupt`
 * with the session's state (none for no session) when no turn runs, or
 * once the session ended.
 * @throws `CockpitError` `wrong-state` on a `starting` session;
 * `interrupt-unconfirmed` with the key and the last state when the session
 * was not `idle` within the bound (or the second one, after the reply): it
 * is left as it is. What the host fails
 * with as the keys are pressed. The refusal once the core is closed first.
 */
export async function interruptTurn(
  target: InterruptedSession,
  options: InterruptOptions,
): Promise<InterruptResult> {
  const session = target.session();
  const interruption = interruptionOf(session);
  if (session === undefined || interruption === 'nothing') return nothingToInterrupt(session);
  if (interruption === 'refused') throw wrongState(session);
  return stopTheTurn(target, options);
}

async function stopTheTurn(
  target: InterruptedSession,
  options: InterruptOptions,
): Promise<InterruptResult> {
  const { closing, refusal } = options;
  // Listened to before the turn is stopped, which its end may answer at once.
  const rest = restingState(target);
  try {
    const stoppedBy = await stopNow(target, options.interrupting);
    const settled = await restedWithin(target, rest.reached, stoppedBy, options);
    if (closing.aborted) throw refusal();
    if (settled === undefined) throw unconfirmed(target);
    if (settled.state === 'ended') return nothingToInterrupt(settled);
    if (target.withdrawal.isIdleSinceWithdrawn()) await clearWithdrawnPrompt(target);
    // The clearing waits on the host: the core may have closed meanwhile.
    if (closing.aborted) throw refusal();
    return { action: 'interrupted', state: 'idle' };
  } finally {
    rest.stop();
    // Also when the turn could not be stopped: the host failed, the core closed.
    target.releaseHooksLeftOpen();
  }
}

/** How a turn was stopped: by the driver's reply on a held hook, or by keys. */
type StoppedBy = 'reply' | 'keys';

/**
 * Waits the driver's bound for the session to rest. A turn stopped by a
 * reply and not confirmed gets the busy plan's keys once, and the bound
 * again: after a Yes in the terminal the agent no longer reads the hook
 * the reply went to, though the ask is pending until the tool has run.
 *
 * @returns The session once it rested; `undefined` when it did not within
 * the bound, or the core closed first.
 */
async function restedWithin(
  target: InterruptedSession,
  reached: Promise<Session>,
  stoppedBy: StoppedBy,
  { interrupting, closing }: InterruptOptions,
): Promise<Session | undefined> {
  const settled = await fulfilledWithin(reached, interrupting.boundMs, closing);
  // Confirmed or not, the agent reads no reply on them from now on.
  target.releaseHooksLeftOpen();
  if (settled !== undefined || stoppedBy === 'keys' || closing.aborted) return settled;
  const pressed = await pressKeys(target, interrupting.busy.keys);
  // Not pressed, the session is being ended or was found gone: no wait, only what it came to.
  return fulfilledWithin(reached, pressed ? interrupting.boundMs : 0, closing);
}

/**
 * Stops the turn by what the session waits on, as {@link interruptTurn}'s
 * table says, chosen in the step that carries it out: nothing the session
 * does in between can make it stale.
 */
async function stopNow(
  target: InterruptedSession,
  interrupting: SessionInterrupting,
): Promise<StoppedBy> {
  if (target.stopByReply(interrupting.appAsk.reply)) return 'reply';
  const { terminalAsk, busy } = interrupting;
  await pressKeys(target, waitsOnATerminalAsk(target.session()) ? terminalAsk.keys : busy.keys);
  return 'keys';
}

/** Whether a session waits on an ask answerable in the terminal only: an entry of kind `terminal` with an ask's id. */
function waitsOnATerminalAsk(session: Session | undefined): boolean {
  return (
    session?.state === 'waiting' &&
    session.pending.some((each) => each.kind === 'terminal' && each.id !== undefined)
  );
}

/**
 * Presses keys into a session the cockpit is not ending (the end tells
 * what becomes of it); one found gone is ended at once.
 *
 * @returns Whether the keys went in: false for a session the cockpit is
 * ending, or found gone.
 */
async function pressKeys(target: InterruptedSession, keys: readonly string[]): Promise<boolean> {
  if (!target.takesKeys()) return false;
  try {
    await target.sendKeys(keys);
    return true;
  } catch (error) {
    if (!(error instanceof SessionHostError && error.reason === 'no-session')) throw error;
    await target.gone();
    return false;
  }
}

/** Clears the prompt the interrupt withdrew: the turn stopped, whatever the clearing comes to. */
async function clearWithdrawnPrompt(target: InterruptedSession): Promise<void> {
  try {
    await target.clearInputBox?.();
  } catch (error) {
    if (!(error instanceof SessionHostError)) throw error;
  }
}

/** The next `idle` or `ended` session, as the target tells its changes. */
function restingState(target: InterruptedSession): {
  readonly reached: Promise<Session>;
  stop(): void;
} {
  let listener: (session: Session) => void = () => {};
  const reached = new Promise<Session>((resolve) => {
    listener = (session) => {
      if (session.state === 'idle' || session.state === 'ended') resolve(session);
    };
  });
  target.changeListeners.add(listener);
  return { reached, stop: () => void target.changeListeners.delete(listener) };
}

function nothingToInterrupt(session: Session | undefined): InterruptResult {
  return session === undefined
    ? { action: 'nothing-to-interrupt' }
    : { action: 'nothing-to-interrupt', state: session.state };
}

function unconfirmed(target: InterruptedSession): CockpitError<'interrupt-unconfirmed'> {
  const state = target.session()?.state ?? 'ended';
  return new CockpitError(
    'interrupt-unconfirmed',
    `The session ${target.key} was not seen idle after its turn was interrupted; it is ${state}.`,
    { key: target.key, state },
  );
}
