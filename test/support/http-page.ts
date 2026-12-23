import { once } from 'node:events';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { text } from 'node:stream/consumers';
import { WebSocket } from 'ws';
import {
  CHANNEL_RESPOND_PATH,
  type ChannelServerMessage,
  FOLLOW_CHANNEL_PATH,
  WIRE_SUBPROTOCOL,
} from '../../src/shared/wire.ts';
import { SITE, SITE_HOST } from './hosted-pages.ts';
import { PATIENCE } from './patience.ts';

/** What a page that follows was sent. */
export interface Followed {
  readonly messages: readonly ChannelServerMessage[];
  /** Goes, as a page that is closed. */
  leave(): void;
}

/**
 * A page of a hosted cockpit's user over real connections, its server behind
 * a proxy that passes `Host` on: the site's origin and the user's cookie
 * with each request, as a browser sends them.
 */
export class HttpPage {
  readonly #port: number;
  readonly #mount: string;
  readonly #cookie: string;

  /**
   * @param port - Where the app's server listens, on 127.0.0.1.
   * @param mount - The path the browser side is mounted at.
   * @param cookie - The `cookie` header.
   */
  constructor(port: number, mount: string, cookie: string) {
    this.#port = port;
    this.#mount = mount;
    this.#cookie = cookie;
  }

  /** Follows the channel; resolves once its first message came. */
  async follow(): Promise<Followed> {
    const messages: ChannelServerMessage[] = [];
    const socket = new WebSocket(
      `ws://127.0.0.1:${this.#port}${this.#mount}${FOLLOW_CHANNEL_PATH}`,
      [WIRE_SUBPROTOCOL],
      { origin: SITE, headers: { host: SITE_HOST, cookie: this.#cookie } },
    );
    socket.on('message', (data: Buffer) => messages.push(JSON.parse(data.toString('utf8'))));
    await once(socket, 'message', { signal: AbortSignal.timeout(PATIENCE.condition) });
    socket.on('error', () => {});
    return { messages, leave: () => socket.close() };
  }

  /** Answers a request; gives the status, and the code of a refusal. */
  async answer(id: string, output: unknown): Promise<readonly [number | undefined, unknown]> {
    const sent = httpRequest({
      port: this.#port,
      host: '127.0.0.1',
      agent: false,
      method: 'POST',
      path: `${this.#mount}${CHANNEL_RESPOND_PATH}`,
      headers: {
        host: SITE_HOST,
        origin: SITE,
        cookie: this.#cookie,
        'content-type': 'application/json',
      },
    });
    sent.end(JSON.stringify({ id, output }));
    const [answer] = (await once(sent, 'response', {
      signal: AbortSignal.timeout(PATIENCE.condition),
    })) as [IncomingMessage];
    const body = await text(answer);
    return [answer.statusCode, body === '' ? undefined : JSON.parse(body).error?.code];
  }
}
