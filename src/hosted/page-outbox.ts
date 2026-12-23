/**
 * The most of a message one frame carries: a larger one goes in several.
 * Small, so that a page on a slow line is seen to read: at 2 kB a second it
 * takes one in less than the 40 seconds between two looks. Large enough that
 * a fast one waits for none: the next is given as the system takes the last,
 * not as the page reads it.
 */
const FRAME_BYTES = 64 * 1024;

/** How long a page may take to read what waits for it once it is being closed, and to close in turn. */
const CLOSE_WITHIN_MS = 30_000;

/**
 * What of `ws`'s socket a page needs. Written out: a declaration that named
 * `ws` would ask every app for its types.
 */
export interface PageWebSocket {
  readonly readyState: number;
  readonly OPEN: number;
  readonly bufferedAmount: number;
  send(
    bytes: Buffer,
    options: { readonly binary: boolean; readonly fin: boolean },
    taken: (error?: Error | null) => void,
  ): void;
  ping(): void;
  close(code: number, reason: string): void;
  terminate(): void;
  on(event: 'error' | 'message' | 'pong', told: () => void): unknown;
  once(event: 'close', told: () => void): unknown;
}

/** A frame not given to the socket yet. */
interface Frame {
  readonly bytes: Buffer;
  /** Whether it is the last of its message. */
  readonly last: boolean;
}

/**
 * What is on its way to one page. A message goes in frames, each given to
 * the socket once the one before was taken: so what the page reads of a large
 * one is seen as it does, where Node tells of a write only once it is taken
 * whole, and a ping passes between two of them. The messages go one after
 * another, no frame of one inside another; and a closing after them all.
 */
export class PageOutbox {
  readonly #socket: PageWebSocket;
  readonly #failed: (cause: unknown) => void;
  /** In order, those of every message that waits. */
  readonly #frames: Frame[] = [];
  /** What they take, their heads among it. */
  #framesBytes = 0;
  /** Whether the one given last is not taken yet. */
  #giving = false;
  /** How it is to be closed, once nothing waits; nothing more is taken in from then on. */
  #closing: { readonly code: number; readonly why: string } | undefined;
  /** Whether it was cut: what waited is let go of. */
  #cut = false;

  /**
   * @param socket - The page's socket, open.
   * @param failed - Told what a frame could not be sent for: the rest of what waited is let go of.
   */
  constructor(socket: PageWebSocket, failed: (cause: unknown) => void) {
    this.#socket = socket;
    this.#failed = failed;
  }

  /** Whether it takes more: not once it is being closed. */
  get open(): boolean {
    return this.#closing === undefined && this.#socket.readyState === this.#socket.OPEN;
  }

  /** How many bytes wait to be taken, frame heads among them; none once it is cut. */
  get waiting(): number {
    return this.#cut ? 0 : this.#framesBytes + this.#socket.bufferedAmount;
  }

  /**
   * Sends a message, after those that wait.
   *
   * @param text - The message.
   * @returns How many bytes it takes, frame heads among them.
   */
  send(text: string): number {
    const before = this.#framesBytes;
    for (const frame of framesOf(text)) {
      this.#frames.push(frame);
      this.#framesBytes += sizeOf(frame);
    }
    const bytes = this.#framesBytes - before;
    if (!this.#giving) this.#giveNext();
    return bytes;
  }

  /**
   * Sends a ping, before the frames that wait.
   *
   * @returns How many bytes it takes.
   * @throws What the socket failed with.
   */
  ping(): number {
    this.#socket.ping();
    return headBytes(0);
  }

  /**
   * Closes it once what waits was taken; a page that takes longer than 30
   * seconds, or does not close in turn, is cut. The first closing stands.
   *
   * @param code - The WebSocket close code.
   * @param why - Why, for whoever reads it.
   */
  close(code: number, why: string): void {
    if (this.#frames.length === 0) {
      // Behind the last frame given. From here the 30 seconds are the socket's own.
      this.#socket.close(code, why);
      return;
    }
    if (this.#closing !== undefined) return;
    this.#closing = { code, why };
    const late = setTimeout(() => this.cut(), CLOSE_WITHIN_MS);
    this.#socket.once('close', () => clearTimeout(late));
  }

  /** Ends it at once, what waits lost. */
  cut(): void {
    this.#cut = true;
    this.#letGo();
    this.#socket.terminate();
  }

  /** Gives the socket the next frame, and after the last one the closing that waits. */
  #giveNext(): void {
    const frame = this.#frames.shift();
    if (frame === undefined) return;
    this.#framesBytes -= sizeOf(frame);
    this.#giving = true;
    try {
      this.#socket.send(frame.bytes, { binary: false, fin: frame.last }, this.#taken);
    } catch (cause) {
      this.#giving = false;
      this.#letGo();
      this.#failed(cause);
      return;
    }
    if (this.#frames.length === 0 && this.#closing !== undefined) {
      this.#socket.close(this.#closing.code, this.#closing.why);
    }
  }

  readonly #taken = (error?: Error | null): void => {
    this.#giving = false;
    // The connection is gone, or its page closed it: nothing more can go.
    if (error) this.#letGo();
    else this.#giveNext();
  };

  #letGo(): void {
    this.#frames.length = 0;
    this.#framesBytes = 0;
  }
}

/** A message as its frames. As bytes: of a text, `ws` and Node count the characters that wait. */
function framesOf(text: string): readonly Frame[] {
  const bytes = Buffer.from(text);
  if (bytes.length <= FRAME_BYTES) return [{ bytes, last: true }];
  return Array.from({ length: Math.ceil(bytes.length / FRAME_BYTES) }, (_, index) => {
    const start = index * FRAME_BYTES;
    const end = start + FRAME_BYTES;
    // Each a copy: a part of the whole would keep all of it in memory until the last was taken.
    return { bytes: Buffer.from(bytes.subarray(start, end)), last: end >= bytes.length };
  });
}

/** What a frame takes on the wire. */
const sizeOf = ({ bytes }: Frame): number => bytes.length + headBytes(bytes.length);

/** The size of a frame's head as a server writes it, by the size of what it carries. */
function headBytes(length: number): number {
  if (length < 126) return 2;
  return length < 65_536 ? 4 : 10;
}
