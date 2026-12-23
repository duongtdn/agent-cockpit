import { expect } from 'vitest';
import type { ChannelShape } from '../../src/channel/index.ts';
import {
  type CockpitClient,
  createCockpitClient,
  createHostedCockpitClient,
} from '../../src/client/index.ts';
import { WIRE_SUBPROTOCOL, wireSubprotocols } from '../../src/shared/wire.ts';
import { openPage } from './browser-page.ts';

/**
 * The two clients a page has, of a cockpit of sessions and of a hosted one,
 * for the tests of what they share: one following of the channel, whatever
 * says who the page is.
 */

const TOKEN = 'kq3J_x-9Zt0aPbXw2eYc8vRm4nLs6uHd1oQiGfAjK7E';

/** Where a page stands when a test does not care. */
export const PAGE_ORIGIN = 'http://127.0.0.1:8765';

/**
 * What both clients have. Its records are typed as those of a cockpit of
 * sessions, which a hosted one's fit: what each is typed as has a test of its own.
 */
export type EitherClient<C extends ChannelShape | undefined = undefined> = Pick<
  CockpitClient<C>,
  'channel' | 'on' | 'serverTime'
>;

/** One of the two clients, and how its page says who it is. */
export interface ChannelClient {
  readonly name: string;
  create<C extends ChannelShape | undefined = undefined>(options: {
    readonly baseUrl: string;
    readonly channel?: C;
  }): EitherClient<C>;
  /** Opens the page it runs in, on this origin where it must be the server's. */
  page(origin?: string): void;
  /** The subprotocols its handshake offers. */
  readonly offers: readonly string[];
  /** What the address of its channel's socket is, for the one the wire's path makes: that very one, or with the page's own text. */
  follows(address: string): unknown;
  /** The token its requests carry in the wire's header. */
  readonly sends: string | undefined;
}

/** The address of a hosted page's socket: its path, then 32 hex digits of the page's own and nothing else. */
export const ofAHostedPage = (address: string): unknown => {
  const path = address.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return expect.stringMatching(new RegExp(`^${path}\\?page=[0-9a-f]{32}$`));
};

/** Both clients. */
export const CHANNEL_CLIENTS: readonly ChannelClient[] = [
  {
    name: 'createCockpitClient',
    create: (options) => createCockpitClient(options),
    page: () => void openPage(`${PAGE_ORIGIN}/#cockpit=${TOKEN}`),
    offers: wireSubprotocols(TOKEN),
    follows: (address) => address,
    sends: TOKEN,
  },
  {
    name: 'createHostedCockpitClient',
    create: <C extends ChannelShape | undefined>(options: {
      readonly baseUrl: string;
      readonly channel?: C;
    }) => createHostedCockpitClient(options) as unknown as EitherClient<C>,
    page: (origin = PAGE_ORIGIN) => void openPage(`${origin}/`),
    offers: [WIRE_SUBPROTOCOL],
    follows: ofAHostedPage,
    sends: undefined,
  },
];
