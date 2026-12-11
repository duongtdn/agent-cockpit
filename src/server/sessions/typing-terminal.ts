import type { Session, SessionState } from '../../shared/session.js';
import {
  type DraftTerminal,
  type DriverEvent,
  type InputBox,
  type TerminalScreen,
  TypingStoppedError,
  type TypingTerminal,
} from '../driver.js';
import type { SessionHost } from '../session-host/session-host.js';
import { SessionHostError } from '../session-host/session-host-error.js';

/**
 * Why a write is refused once the agent used a tool: a dialog is drawn a
 * while after its hook, and a key that checked the screen just before
 * could answer it.
 */
const TOOL_USED = 'The agent uses a tool, which may ask over the box.';

/**
 * How long a write that puts the draft back, once the agent used a tool,
 * waits for the screen to show a dialog that waits for the box: a dialog is
 * drawn a moment after its hook.
 */
export const DIALOG_DRAWN_BOUND_MS = 3000;

/** How often the screen is read while that write waits. */
const DIALOG_DRAWN_INTERVAL_MS = 50;

/** What a session's typing terminal works with. */
export interface TypingTerminalOptions {
  /** The session's key, its name on the host. */
  readonly key: string;
  /** Where the session lives. */
  readonly host: Pick<SessionHost, 'sendText' | 'sendKeys' | 'readScreen'>;
  /** Reads the agent's input box from its screen: the driver's. */
  readonly readInputBox: (text: string) => InputBox | undefined;
  /**
   * Tells a dialog drawn over the input box that waits for it, the box
   * holding text and taking the keys: the driver's sign.
   */
  readonly dialogWaitsForTheBox: (text: string) => boolean;
  /**
   * The session as its hooks tell it now; `undefined` once the core no
   * longer hears it (ended, being ended, or the core closed).
   */
  readonly session: () => Session | undefined;
}

/**
 * A live session's terminal, as the core gives it to the driver to type a
 * prompt: every write checked first, against the hooks and the screen.
 *
 * Until a prompt is taken, the session must stay in the state the typing
 * began in (`idle`, or `starting` for a first prompt typed after the
 * start): a turn begun by itself, an ask, a dialog or its end stops the
 * typing. Once one is taken, only its own turn may show (`busy`, or
 * `idle` again once it ended), and no tool used in it: a prompt taken that
 * is not the one typed, anything waiting for a person, or a tool, which
 * may ask over the box at any moment, stops it. Before every write the
 * screen must show the input box, as the driver reads it. Once stopped,
 * the driver may still put the person's draft back through
 * {@link restoring}, whose writes need only the session heard and its box
 * shown, with no dialog waiting for the box. Once a tool was used, a
 * restoring write needs instead a dialog that waits for the box, the box
 * holding text: a key then reaches the box, never the dialog. The first
 * such write waits a bounded while for it ({@link DIALOG_DRAWN_BOUND_MS}).
 */
export class SessionTypingTerminal implements TypingTerminal {
  readonly #options: TypingTerminalOptions;
  readonly #begunIn: SessionState | undefined;
  /** The prompts the agent took since the typing began, in order; `undefined` for one with no text. */
  readonly #taken: (string | undefined)[] = [];
  readonly #waiters = new Set<() => void>();
  /** The prompt the driver waits for, as the agent carries it, once it says. */
  #expected: string | undefined;
  #stopped = false;
  /**
   * Whether the agent used a tool since the typing began: one may ask, and
   * its dialog be drawn over the box at any moment.
   */
  #toolUsed = false;
  /** Whether a write to put the draft back was refused: every later one is. */
  #restoreStopped = false;
  /** Whether a restoring write already waited for a dialog that waits for the box. */
  #waitedForTheDialog = false;
  #closed = false;

  readonly restoring: DraftTerminal = {
    typeText: (text) => this.#restoreChecked(() => this.#typeText(text)),
    pressKeys: (keys) => this.#restoreChecked(() => this.#pressKeys(keys)),
    readScreen: () => this.readScreen(),
  };

  constructor(options: TypingTerminalOptions) {
    this.#options = options;
    this.#begunIn = options.session()?.state;
  }

  /** Takes what the session's hooks told while the prompt is typed. */
  heard(events: readonly DriverEvent[]): void {
    for (const event of events) {
      if (event.type === 'working') this.#toolUsed = true;
      if (event.type !== 'prompt-taken') continue;
      this.#taken.push(event.prompt);
      for (const waiter of this.#waiters) waiter();
    }
  }

  /** Ends the terminal: every later write is refused, and no wait goes on. */
  close(): void {
    this.#stopped = true;
    this.#closed = true;
    for (const waiter of this.#waiters) waiter();
  }

  async typeText(text: string): Promise<void> {
    await this.#checked(() => this.#typeText(text));
  }

  async pressKeys(keys: readonly string[]): Promise<void> {
    await this.#checked(() => this.#pressKeys(keys));
  }

  /** Reads the screen; a session gone stops the typing, as a write to it does. */
  async readScreen(): Promise<TerminalScreen> {
    const { text, cursor } = await this.#written(
      () => this.#options.host.readScreen(this.#options.key),
      () => {
        this.#stopped = true;
        this.#restoreStopped = true;
      },
    );
    return { text, cursor };
  }

  promptTaken(prompt: string, withinMs: number): Promise<boolean> {
    this.#expected = prompt;
    return new Promise((resolve) => {
      const answer = (taken: boolean): void => {
        clearTimeout(timer);
        this.#waiters.delete(look);
        resolve(taken);
      };
      const look = (): void => {
        if (this.#taken.includes(prompt)) answer(true);
        else if (this.#stopped) answer(false);
      };
      const timer = setTimeout(() => answer(false), withinMs);
      this.#waiters.add(look);
      look();
    });
  }

  /** Runs a write once the session is checked; a refused check refuses every later write. */
  async #checked(write: () => Promise<void>): Promise<void> {
    const why = this.#refusalByHooks() ?? (await this.#refusalByScreen());
    if (why !== undefined) {
      this.#stopped = true;
      throw new TypingStoppedError(why);
    }
    await this.#written(write, () => {
      this.#stopped = true;
    });
  }

  /**
   * Runs a write that puts the draft back while the session is heard and
   * shows its box; once a tool was used, while a dialog waits for the box.
   */
  async #restoreChecked(write: () => Promise<void>): Promise<void> {
    const why =
      this.#refusalToRestore() ??
      (this.#toolUsed
        ? await this.#refusalUnlessTheBoxKeepsTheKeys()
        : await this.#refusalByScreen());
    if (why !== undefined) {
      this.#restoreStopped = true;
      throw new TypingStoppedError(why);
    }
    await this.#written(write, () => {
      this.#restoreStopped = true;
    });
  }

  /** Runs a write or a read; a session gone meanwhile stops the writes. */
  async #written<T>(write: () => Promise<T>, stop: () => void): Promise<T> {
    try {
      return await write();
    } catch (error) {
      if (error instanceof SessionHostError && error.reason === 'no-session') {
        stop();
        throw new TypingStoppedError('The session is gone.');
      }
      throw error;
    }
  }

  #typeText(text: string): Promise<void> {
    return this.#options.host.sendText(this.#options.key, text, {
      // One write: the driver sizes it, small enough to read as typing.
      chunkLength: Math.max(1, Array.from(text).length),
      pauseMs: 0,
    });
  }

  #pressKeys(keys: readonly string[]): Promise<void> {
    return this.#options.host.sendKeys(this.#options.key, keys);
  }

  #refusalToRestore(): string | undefined {
    if (this.#closed) return 'The typing is over.';
    if (this.#restoreStopped) return 'Putting the draft back was stopped.';
    return this.#options.session() === undefined ? 'The session is no longer heard.' : undefined;
  }

  /**
   * Refuses a write unless a dialog waits for the box, which keeps the
   * keys; the first time, once the screen showed it within the bound.
   */
  async #refusalUnlessTheBoxKeepsTheKeys(): Promise<string | undefined> {
    const deadline = Date.now() + (this.#waitedForTheDialog ? 0 : DIALOG_DRAWN_BOUND_MS);
    this.#waitedForTheDialog = true;
    for (;;) {
      if (this.#options.dialogWaitsForTheBox(await this.#screenText())) return undefined;
      if (this.#closed || Date.now() >= deadline) return TOOL_USED;
      await new Promise((resolve) => setTimeout(resolve, DIALOG_DRAWN_INTERVAL_MS));
    }
  }

  #refusalByHooks(): string | undefined {
    if (this.#stopped) return 'The typing was stopped.';
    const session = this.#options.session();
    if (session === undefined) return 'The session is no longer heard.';
    if (this.#taken.length === 0) {
      return session.state === this.#begunIn
        ? undefined
        : `The session is ${session.state}: the typing began at ${this.#begunIn}.`;
    }
    if (this.#taken.some((prompt) => prompt !== this.#expected)) {
      return 'The agent took a prompt other than the one typed.';
    }
    if (session.state !== 'busy' && session.state !== 'idle') {
      return `The session is ${session.state}, inside the prompt's turn.`;
    }
    return this.#toolUsed ? TOOL_USED : undefined;
  }

  async #refusalByScreen(): Promise<string | undefined> {
    const text = await this.#screenText();
    if (this.#options.dialogWaitsForTheBox(text)) return 'A dialog waits over the box.';
    return this.#options.readInputBox(text) === undefined
      ? 'The screen shows no input box.'
      : undefined;
  }

  /** The screen's text; none once the session is gone. */
  async #screenText(): Promise<string> {
    const { text } = await this.#options.host
      .readScreen(this.#options.key)
      .catch((error: unknown) => {
        if (error instanceof SessionHostError && error.reason === 'no-session') return { text: '' };
        throw error;
      });
    return text;
  }
}
