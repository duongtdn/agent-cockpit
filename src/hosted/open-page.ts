/** The largest amount waiting on one socket, beyond its first message, to which one record more is added. */
const WAITING_BYTES = 4 * 1024 * 1024;

/** The WebSocket close codes: what a page may not do or be, and a failure inside the server. */
const REFUSED = 1008;
const SERVER_ERROR = 1011;

/**
 * What of `ws`'s socket a page needs. Written out: a declaration that named
 * `ws` would ask every app for its types.
 */
export interface PageWebSocket {
  readonly readyState: number;
  readonly OPEN: number;
  readonly bufferedAmount: number;
  send(bytes: Buffer, options: { readonly binary: boolean }): void;
  ping(): void;
  close(code: number, reason: string): void;
  terminate(): void;
  on(event: 'error' | 'message' | 'pong', told: () => void): unknown;
  once(event: 'close', told: () => void): unknown;
}

/** What a page's socket is told by. */
export interface OpenPageOptions {
  /** Whether more waits for all of its user's pages than may. */
  readonly tooMuchWaits: () => boolean;
  /** Told what failed on it: it is closed then. */
  readonly reportFailure: (cause: unknown) => void;
}

/**
 * The open socket of one page: what is written to it, how much of that
 * waits to be read, and whether its browser is there. The channel is written
 * on it as on any socket.
 */
export class OpenPage {
  readonly #socket: PageWebSocket;
  readonly #options: OpenPageOptions;
  /** The bytes given to it, frame heads among them. */
  #given = 0;
  /** Those of its first message, once sent. */
  #first: number | undefined;
  /** Whether it was cut: what waited for it is let go of. */
  #cut = false;
  /** What it was found with when it was last asked whether it is there. */
  #lastAsked: { readonly waiting: number; readonly taken: number } | undefined;
  #answered = false;

  /**
   * @param socket - Its socket, open.
   * @param options - See {@link OpenPageOptions}.
   */
  constructor(socket: PageWebSocket, options: OpenPageOptions) {
    this.#socket = socket;
    this.#options = options;
    // A message over the limit is told as an error, which would crash the
    // server with no listener: `ws` closes that socket itself, 1009.
    socket.on('error', () => {});
    socket.on('message', () => this.close('A page sends nothing on this socket.'));
    socket.on('pong', () => {
      this.#answered = true;
    });
  }

  /** Whether it may still be written to: not once it is being closed. */
  get open(): boolean {
    return this.#socket.readyState === this.#socket.OPEN;
  }

  /** How many bytes wait to be read; none once it is cut. */
  get waiting(): number {
    return this.#cut ? 0 : this.#socket.bufferedAmount;
  }

  /**
   * Sends a message, the first whatever its size. Where too much waits
   * already, for it or for all of its user's pages, it is cut instead: a
   * closing would wait behind what is not read. Its client connects again,
   * and is told where the channel stands.
   *
   * @param text - The message.
   */
  send(text: string): void {
    if (!this.open) return;
    if (this.#first !== undefined && this.#isOverdue(this.#given - this.#first)) {
      this.cut();
      return;
    }
    // As bytes: of a text, `ws` and Node count the characters that wait.
    const bytes = Buffer.from(text);
    this.#given += bytes.length + headBytes(bytes.length);
    this.#first ??= this.#given;
    this.#socket.send(bytes, { binary: false });
  }

  /**
   * Calls a function once the socket is closed, however it ends.
   *
   * @param event - `'close'`.
   * @param told - The function.
   */
  once(event: 'close', told: () => void): void {
    this.#socket.once(event, told);
  }

  /**
   * Asks its browser whether it is there, by a ping. It is cut when it did
   * not answer the last one, unless it was reading meanwhile: some of what
   * waited then was taken since. What is taken with nothing waiting shows
   * nothing: the system's own buffer takes it.
   */
  ask(): void {
    if (!this.open) return;
    const taken = this.#given - this.waiting;
    const last = this.#lastAsked;
    const reads = last !== undefined && last.waiting > 0 && taken > last.taken;
    if (last !== undefined && !this.#answered && !reads) {
      this.cut();
      return;
    }
    this.#lastAsked = { waiting: this.waiting, taken };
    this.#answered = false;
    this.#given += headBytes(0);
    try {
      this.#socket.ping();
    } catch (cause) {
      this.fail(cause);
    }
  }

  /**
   * Closes it, once what waits was read: nothing more is sent.
   *
   * @param why - Why, for whoever reads the closing.
   */
  close(why: string): void {
    this.#socket.close(REFUSED, why);
  }

  /**
   * Closes it for a failure of the server's, which the app is told.
   *
   * @param cause - What was thrown.
   */
  fail(cause: unknown): void {
    this.#options.reportFailure(cause);
    this.#socket.close(SERVER_ERROR, 'The cockpit failed to serve this socket.');
  }

  /** Ends it at once, what waits for it lost. */
  cut(): void {
    this.#cut = true;
    this.#socket.terminate();
  }

  /** Whether too much waits, by what was given after the first message, which is taken before any of it. */
  #isOverdue(later: number): boolean {
    return Math.min(later, this.waiting) > WAITING_BYTES || this.#options.tooMuchWaits();
  }
}

/** The size of a frame's head as a server writes it, by the size of what it carries. */
function headBytes(length: number): number {
  if (length < 126) return 2;
  return length < 65_536 ? 4 : 10;
}
