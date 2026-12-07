import type { StartupDialog } from '../../shared/session.js';
import type { ScreenReading } from '../driver.js';
import { ScreenWatch } from './screen-watch.js';

/**
 * How long a launched agent may show neither a hook, nor a dialog, nor its
 * input box before the cockpit ends it as one it cannot observe: a session
 * whose state no hook tells is never left running. Claude Code sends its
 * first hook within 0.4 s of its launch on an idle machine; the slowest
 * seen took 5.2 s, three agents starting at once on two CPUs that other
 * work also loaded, and each agent starting beside it added about 0.7 s.
 * This leaves about six times the slowest: a bound too short ends a
 * healthy agent, one too long only keeps a silent one a little longer.
 * The wait starts again when a dialog leaves the screen, since a person
 * may answer it at any time.
 */
export const START_DEADLINE_MS = 30_000;

/**
 * How long after its input box first shows a launched agent has to send
 * its first hook. Claude Code's `SessionStart` comes about 0.1 s before the
 * box (0.32–0.34 s against 0.44 s), and the hook is a Node process the
 * agent starts: this leaves room for that process on a loaded machine. An
 * agent whose hooks are turned off shows the ordinary box and nothing else
 * (no screen says so), and is known this soon rather than at
 * {@link START_DEADLINE_MS}.
 */
export const READY_BOUND_MS = 5_000;

/** The dialog a screen showed: its name, when the driver knows it. */
export interface DialogShown {
  /** Which dialog; absent for one the driver does not recognize. */
  readonly dialog?: StartupDialog;
}

/**
 * The dialog a reading shows, as the session waits for it: a start-up
 * dialog by its name; a panel, or a dialog the driver does not know, with
 * none.
 *
 * @param reading - A reading of a dialog or a panel.
 */
export function dialogShown(
  reading: Extract<ScreenReading, { shows: 'dialog' | 'panel' }>,
): DialogShown {
  return reading.shows === 'dialog' && reading.dialog !== undefined
    ? { dialog: reading.dialog }
    : {};
}

/**
 * A reading of the screen at start-up: what it shows, and, for a watch
 * that takes the agent's readiness from it, whether the agent shows it
 * waits for a prompt.
 */
export type StartUpReading = ScreenReading & {
  /** Whether the agent is ready for a prompt by its screen; read only for a watch given `onReady`. */
  readonly ready?: boolean;
};

/** What a start-up watch works with. */
export interface StartUpWatchOptions {
  /** Reads what the screen shows now; `undefined` when it cannot be read. */
  readonly read: () => Promise<StartUpReading | undefined>;
  /** Called at each reading of a dialog: the session waits for a person in the terminal. */
  readonly onDialog: (shown: DialogShown) => void;
  /**
   * Called once the deadline passed with no dialog on screen: the watch has
   * stopped, and the session cannot be observed.
   */
  readonly onDeadline: () => void;
  /**
   * Called once two readings in a row showed the input box with the agent
   * ready for a prompt, the watch stopped: for a session found live with no
   * hook to come, launched with no prompt and idle since, which nothing but
   * its screen tells. None for a launch, whose first hook tells it.
   */
  readonly onReady?: () => void;
  /**
   * The dialog the screen shows as the watch begins, read before it: for a
   * session found live at a dialog. The deadline waits while it shows, and
   * a process that goes before the next reading left it.
   */
  readonly shownAtStart?: DialogShown;
}

/**
 * Watches a launched agent's screen until its first hook, which stops it:
 * a dialog suspends the deadline while it shows, the input box brings it
 * nearer ({@link READY_BOUND_MS}), anything else leaves it at
 * {@link START_DEADLINE_MS}.
 */
export class StartUpWatch {
  readonly #options: StartUpWatchOptions;
  readonly #screen: ScreenWatch<StartUpReading>;
  #deadline: NodeJS.Timeout | undefined;
  #boxSeen = false;
  #dialogShown: DialogShown | undefined;
  #panelSeen = false;
  /** Whether the last reading showed the agent ready for a prompt. */
  #readySeen = false;

  /** @param options - See {@link StartUpWatchOptions}. */
  constructor(options: StartUpWatchOptions) {
    this.#options = options;
    this.#dialogShown = options.shownAtStart;
    this.#screen = new ScreenWatch({
      read: options.read,
      onReading: (reading) => this.#take(reading),
    });
  }

  /**
   * The dialog the screen showed when it last told something, if it was
   * one: a process that goes then left it.
   */
  get dialogShown(): DialogShown | undefined {
    return this.#dialogShown;
  }

  /**
   * Whether a panel showed: one only a launch prompt opens, past every
   * start-up dialog, so that the agent was past its start then, though its
   * first hook was not heard yet.
   */
  get panelSeen(): boolean {
    return this.#panelSeen;
  }

  /** Starts watching, with the deadline from now, but while a dialog shown at its start shows. */
  start(): void {
    if (this.#dialogShown === undefined) this.#arm(START_DEADLINE_MS);
    this.#screen.start();
  }

  /** Stops watching: no reading and no deadline from now on. */
  stop(): void {
    this.#screen.stop();
    clearTimeout(this.#deadline);
    this.#deadline = undefined;
  }

  #take(reading: StartUpReading): void {
    if (this.#takenAsReady(reading)) return;
    switch (reading.shows) {
      case 'dialog':
      case 'panel':
        if (reading.shows === 'panel') this.#panelSeen = true;
        this.#dialogShown = dialogShown(reading);
        this.#boxSeen = false;
        clearTimeout(this.#deadline);
        this.#deadline = undefined;
        this.#options.onDialog(this.#dialogShown);
        return;
      case 'input-box':
        this.#dialogShown = undefined;
        if (!this.#boxSeen) {
          this.#boxSeen = true;
          this.#arm(READY_BOUND_MS);
        }
        return;
      case 'unknown':
      case 'nothing':
        // A redraw between two screens keeps the dialog it showed last.
        if (this.#deadline === undefined) this.#arm(START_DEADLINE_MS);
        return;
    }
  }

  /** Whether the reading makes the agent ready, the second in a row to show it so: the watch is over. */
  #takenAsReady(reading: StartUpReading): boolean {
    const ready =
      this.#options.onReady !== undefined &&
      reading.shows === 'input-box' &&
      reading.ready === true;
    if (!ready) {
      this.#readySeen = false;
      return false;
    }
    if (!this.#readySeen) {
      this.#readySeen = true;
      return false;
    }
    this.stop();
    this.#options.onReady?.();
    return true;
  }

  #arm(ms: number): void {
    clearTimeout(this.#deadline);
    this.#deadline = setTimeout(() => {
      this.stop();
      this.#options.onDeadline();
    }, ms);
  }
}
