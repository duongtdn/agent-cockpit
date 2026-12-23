import { createServer } from 'node:http';
import { Duplex } from 'node:stream';
import type { ServedApp } from './handshake-text.ts';

/**
 * A connection of a browser's to the app's server, in memory: the two ends of
 * one, the server's given to a real `node:http` server that never listens. So
 * the HTTP parser, `ws` and its frames are the real ones, nothing is on the
 * network, and it all runs on a faked clock. The server's end stops taking
 * what is written to it when it is told to: what waits there is then known to
 * the byte.
 */

/** A write that waits to be taken, or the end of all of them. */
interface Held {
  /** What of it is not taken yet; `null` for the end. */
  left: Buffer | null;
  /** Tells the writer that all of it was. */
  readonly done: () => void;
}

/** One end of a connection. What it is written reaches the other a step later. */
export class WireEnd extends Duplex {
  /** All it was sent, in order. */
  readonly arrived: Buffer[] = [];
  #peer: WireEnd | undefined;
  /** What was written and is not taken, in order. */
  readonly #held: Held[] = [];
  /** How many bytes more it takes. */
  #room = Number.POSITIVE_INFINITY;
  /** Whether it stops taking once the answer to the handshake went. */
  #stopsAfterHead = false;
  /** Whether it ends by a reset, which the other end is told. */
  #resets = false;
  #failing: { readonly at: 'cork' | 'write'; readonly cause: unknown } | undefined;

  constructor() {
    // As a real socket's: a text waits as it was given, and is counted by its characters.
    super({ decodeStrings: false });
  }

  /** Two ends of one connection. */
  static pair(): readonly [WireEnd, WireEnd] {
    const ends = [new WireEnd(), new WireEnd()] as const;
    ends[0].#peer = ends[1];
    ends[1].#peer = ends[0];
    return ends;
  }

  /**
   * Has this end take what it is written, or hold it.
   *
   * @param takes - Whether it takes it; what waits then goes.
   */
  takes(takes: boolean): void {
    this.#stopsAfterHead = false;
    this.takesSome(takes ? Number.POSITIVE_INFINITY : 0);
  }

  /** Takes the first write of those that wait, and holds the rest. */
  takesOne(): void {
    this.takesSome(this.#held[0]?.left?.length ?? 0);
  }

  /**
   * Takes so many bytes of what waits, or of what comes, and holds the rest.
   * As the system does it: of a write taken in part, the writer is told nothing.
   */
  takesSome(bytes: number): void {
    this.#room = bytes;
    this.#take();
  }

  /** Has this end take the head of an HTTP answer, and hold all that follows it. */
  takesTheHeadAlone(): void {
    this.#stopsAfterHead = true;
  }

  /**
   * Has the next call of a step of a write throw, once.
   *
   * @param at - `cork`, the first step of a WebSocket's frame, or `write`.
   * @param cause - What is thrown.
   */
  failsNext(at: 'cork' | 'write', cause: unknown): void {
    this.#failing = { at, cause };
  }

  /** Breaks the connection as a reset does: the other end is told `ECONNRESET`. */
  reset(): void {
    this.#resets = true;
    this.destroy();
  }

  override cork(): void {
    this.#failAt('cork');
    super.cork();
  }

  override write(chunk: unknown, ...rest: unknown[]): boolean {
    this.#failAt('write');
    return (super.write as (...args: unknown[]) => boolean).call(this, chunk, ...rest);
  }

  override _read(): void {}

  override _write(given: Buffer | string, encoding: BufferEncoding, done: () => void): void {
    const chunk = typeof given === 'string' ? Buffer.from(given, encoding) : given;
    this.#held.push({ left: chunk, done });
    this.#take();
    if (this.#stopsAfterHead && chunk.includes('\r\n\r\n')) this.takes(false);
  }

  override _final(done: () => void): void {
    this.#held.push({ left: null, done });
    this.#take();
  }

  override _destroy(error: Error | null, done: (error: Error | null) => void): void {
    this.#held.length = 0;
    // What is on its way arrives first; what waited is lost.
    const told = this.#resets
      ? Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
      : undefined;
    process.nextTick(() => this.#peer?.destroy(told));
    done(error);
  }

  #take(): void {
    for (let first = this.#held[0]; first !== undefined; first = this.#held[0]) {
      if (this.#room === 0) return;
      const { left } = first;
      const taken = left?.subarray(0, this.#room) ?? null;
      process.nextTick(() => (this.#peer as WireEnd).#arrives(taken));
      if (left !== null && taken !== null) {
        this.#room -= taken.length;
        first.left = left.subarray(taken.length);
        if (first.left.length > 0) return;
      }
      this.#held.shift();
      first.done();
    }
  }

  #failAt(at: 'cork' | 'write'): void {
    if (this.#failing?.at !== at) return;
    const { cause } = this.#failing;
    this.#failing = undefined;
    throw cause;
  }

  #arrives(chunk: Buffer | null): void {
    if (this.destroyed || this.readableEnded) return;
    if (chunk !== null) this.arrived.push(chunk);
    this.push(chunk);
    // As a socket does it: the end is told though nobody reads.
    if (chunk === null) this.read(0);
  }
}

/**
 * Creates an app's server that never listens.
 *
 * @param served - Whom its requests and its upgrades are handed to.
 * @returns A function that opens a connection to it: the browser's end, then the server's.
 */
export function memoryServer(served: ServedApp): () => readonly [WireEnd, WireEnd] {
  const server = createServer((request, response) => served.handle(request, response));
  server.on('upgrade', (request, socket, head) => served.upgrade(request, socket, head));
  return () => {
    const [browser, app] = WireEnd.pair();
    server.emit('connection', app);
    return [browser, app];
  };
}
