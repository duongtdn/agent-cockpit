import { once } from 'node:events';
import { createServer } from 'node:http';
import { type AddressInfo, connect, type Socket } from 'node:net';
import { eventually } from './eventually.ts';
import { answerIn, type HandshakeAnswer, type ServedApp } from './handshake-text.ts';

/** A connection to the app's server over a real socket, written by hand: what only a real one shows is its reset. */
export interface LoopbackConnection {
  /** Sends bytes. */
  write(text: string): void;
  /** The answer, once it came whole. */
  readonly answer: HandshakeAnswer | undefined;
  /** Reads what it is sent, as it does from the first, or none of it. */
  reads(reads: boolean): void;
  /** Resets the connection, and waits until the app's end of it is closed. */
  reset(): Promise<void>;
  /**
   * Resets the connection in the very step its next request or handshake is
   * handed to the app, before the app has it: what it is answered is written
   * on a connection that is gone. Waits until the app's end of it is closed.
   */
  resetsAsServed(): Promise<void>;
}

/** An app's server on the loopback. */
export interface Loopback {
  /** Its `Host`. */
  readonly host: string;
  /** Opens a connection, and waits until the app's server has it. */
  connect(): Promise<LoopbackConnection>;
  /** Sends a request with no body on a connection of its own, and waits for its answer. */
  answerTo(text: string): Promise<HandshakeAnswer>;
  /** Ends every connection, and stops listening. */
  close(): Promise<void>;
}

/**
 * Starts an app's server on `127.0.0.1`, on a port the system chooses.
 *
 * @param served - Whom its requests and its upgrades are handed to.
 */
export async function startLoopback(served: ServedApp): Promise<Loopback> {
  const ends = new Set<Socket>();
  /** What is to be done as the app is handed what came on a connection, by the app's end. */
  const steps = new WeakMap<object, () => void>();
  const server = createServer((request, response) => {
    steps.get(request.socket)?.();
    served.handle(request, response);
  });
  server.on('upgrade', (request, socket, head) => {
    steps.get(socket)?.();
    served.upgrade(request, socket, head);
  });
  server.on('connection', (socket: Socket) => {
    ends.add(socket);
    socket.once('close', () => ends.delete(socket));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;

  async function open(): Promise<LoopbackConnection> {
    const taken = once(server, 'connection') as Promise<[Socket]>;
    const socket = connect(port, '127.0.0.1');
    const arrived: Buffer[] = [];
    socket.on('data', (chunk: Buffer) => arrived.push(chunk));
    socket.on('error', () => {});
    const [end] = await taken;
    return {
      write: (text) => void socket.write(text),
      get answer() {
        return answerIn(arrived);
      },
      reads: (reads) => void (reads ? socket.resume() : socket.pause()),
      async reset() {
        const closed = closeOf(end);
        socket.resetAndDestroy();
        await closed;
      },
      async resetsAsServed() {
        steps.set(end, () => socket.resetAndDestroy());
        await closeOf(end);
      },
    };
  }

  return {
    host: `127.0.0.1:${port}`,
    connect: open,
    async answerTo(text) {
      const connection = await open();
      connection.write(text);
      const answer = await eventually(() => {
        if (connection.answer === undefined) throw new Error('No answer came.');
        return connection.answer;
      });
      await connection.reset();
      return answer;
    },
    async close() {
      for (const end of ends) end.destroy();
      server.close();
      await once(server, 'close');
    },
  };
}

/** Waits for a socket's `close`, and for that alone: `once` of `node:events` would hear its `error` too. */
const closeOf = (socket: Socket): Promise<void> =>
  socket.closed
    ? Promise.resolve()
    : new Promise((resolve) => socket.once('close', () => resolve()));
