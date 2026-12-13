import type { Session } from '../../shared/session.js';
import type { ScreenStateSigns } from '../driver.js';
import { ScreenWatch } from './screen-watch.js';
import type { Withdrawable } from './session-states.js';

/** What a session's withdrawn-prompt watch works with. */
export interface WithdrawnWatchOptions {
  /**
   * Reads the screen's text now; `undefined` when it cannot be read, or
   * shows a person's scrolling back, which is skipped.
   */
  readonly read: () => Promise<string | undefined>;
  /** The driver's signs of the agent's state, of which only a withdrawn prompt or compaction is read here. */
  readonly signs: Pick<ScreenStateSigns, 'promptWithdrawn' | 'compactionWithdrawn'>;
  /**
   * Called once the screen shows what it watches withdrawn: the watch has
   * stopped, and the agent waits for a prompt. The `idle` session it makes
   * begins the stretch {@link WithdrawnWatch.isIdleSinceWithdrawn} tells.
   */
  readonly onWithdrawn: (what: Withdrawable) => void;
}

/**
 * Reads a session's screen, while its open turn's prompt may be withdrawn,
 * for the one fact nothing else tells: an Esc pressed before the model
 * answered put the prompt back into the empty input box, and the turn is
 * over. It serves an Esc a person pressed in the terminal and the
 * cockpit's own interrupt alike. An Esc on a compaction begun `idle` puts
 * its command back the same way. The core says what may be
 * withdrawn as the session's course changes, and none once the turn told
 * anything else, ended, or the session is not `busy`. The first read of a
 * prompt is one interval after it was taken: the agent redraws the
 * withdrawn box a tenth of a second or more after the Esc.
 */
export class WithdrawnWatch {
  readonly #options: WithdrawnWatchOptions;
  #what: Withdrawable | undefined;
  #screen: ScreenWatch<string> | undefined;
  /** Whether {@link WithdrawnWatchOptions.onWithdrawn} runs: the change it makes is the withdrawn idle. */
  #withdrawing = false;
  /** Whether the session is `idle` since the screen showed it withdrawn. */
  #idleSinceWithdrawn = false;

  /** @param options - See {@link WithdrawnWatchOptions}. */
  constructor(options: WithdrawnWatchOptions) {
    this.#options = options;
  }

  /**
   * Watches for this withdrawn: goes on for what it watches already, starts
   * anew for another, stops for none.
   *
   * @param what - What may be withdrawn now; `undefined` for nothing.
   */
  follow(what: Withdrawable | undefined): void {
    if (what !== undefined && isSame(what, this.#what)) return;
    this.stop();
    if (what === undefined) return;
    this.#what = what;
    this.#screen = new ScreenWatch({
      read: this.#options.read,
      onReading: (text) => this.#take(text, what),
    });
    this.#screen.start();
  }

  /**
   * Takes the session at each of its changes: the `idle` session made as
   * the screen was read withdrawn begins an idle stretch that lasts until
   * the session leaves `idle` (a task finishing changes it, and keeps it so).
   *
   * @param session - The session as it is now.
   */
  changed(session: Session): void {
    if (session.state !== 'idle') this.#idleSinceWithdrawn = false;
    else if (this.#withdrawing) this.#idleSinceWithdrawn = true;
  }

  /** Whether the session is `idle` since the screen showed its prompt or compaction withdrawn. */
  isIdleSinceWithdrawn(): boolean {
    return this.#idleSinceWithdrawn;
  }

  /** Stops watching: nothing is called from now on, until a prompt is followed again. */
  stop(): void {
    this.#screen?.stop();
    this.#screen = undefined;
    this.#what = undefined;
  }

  #take(text: string, what: Withdrawable): void {
    if (!this.#shows(text, what)) return;
    this.stop();
    this.#withdrawing = true;
    try {
      this.#options.onWithdrawn(what);
    } finally {
      this.#withdrawing = false;
    }
  }
  #shows(text: string, what: Withdrawable): boolean {
    const { signs } = this.#options;
    return what === 'compaction'
      ? signs.compactionWithdrawn(text)
      : signs.promptWithdrawn(text, what.prompt);
  }
}

function isSame(what: Withdrawable, other: Withdrawable | undefined): boolean {
  if (what === 'compaction' || other === 'compaction') return what === other;
  return what.prompt === other?.prompt;
}
