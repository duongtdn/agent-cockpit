import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import type { Cockpit } from '../../src/server/index.ts';
import { baseUrlOf } from './wire-client.ts';

/**
 * An app on a plain `node:http` server, the cockpit mounted under a prefix
 * as the guide shows. It listens before the cockpit exists: with the
 * neutral handler the app gives the cockpit its port, so it must know it
 * first.
 */
export interface NodeHttpApp {
  /** The port it listens on. */
  readonly port: number;
  /** The mount's base URL, `http://<address>:<port><prefix>`. */
  readonly base: string;
  /** Mounts the cockpit: until then, a request under the prefix is answered 503. */
  serve(cockpit: Pick<Cockpit, 'handle' | 'upgrade'>): void;
  /** Destroys every socket the app passed to the cockpit, as a server that drops them. */
  dropSockets(): void;
  /**
   * Keeps each upgrade that arrives from now on unanswered, until `admit`,
   * which passes them to the cockpit in the order they came.
   */
  holdUpgrades(): HeldUpgrades;
  /** Ends every connection and stops listening. */
  close(): Promise<void>;
}

/** The upgrades an app holds unanswered. */
export interface HeldUpgrades {
  /** The paths of the upgrades held, under the mount, in the order they came. */
  readonly paths: readonly string[];
  /** Passes the upgrades held to the cockpit, in order, and holds no more. */
  admit(): void;
}

/**
 * Starts a `node:http` app listening on an address of the machine, on a
 * port the system chooses.
 *
 * @param address - The address it listens on.
 * @param prefix - The prefix the cockpit is mounted under.
 */
export async function startNodeHttpApp(address: string, prefix = '/cockpit'): Promise<NodeHttpApp> {
  let cockpit: Pick<Cockpit, 'handle' | 'upgrade'> | undefined;
  const under = (request: IncomingMessage): boolean => {
    const url = request.url ?? '/';
    const rest = url.slice(prefix.length);
    if (!url.startsWith(prefix) || !(rest === '' || rest.startsWith('/') || rest.startsWith('?'))) {
      return false;
    }
    request.url = rest.startsWith('/') ? rest : `/${rest}`;
    return true;
  };
  const server: Server = createServer((request, response) => {
    if (!under(request)) return void response.writeHead(404).end('the app’s own');
    if (cockpit === undefined) return void response.writeHead(503).end();
    cockpit.handle(request, response);
  });
  const upgraded = new Set<Duplex>();
  let holding: { push(upgrade: [IncomingMessage, Duplex, Buffer]): void } | undefined;
  const upgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    upgraded.add(socket);
    socket.once('close', () => upgraded.delete(socket));
    cockpit?.upgrade(request, socket, head);
  };
  server.on('upgrade', (request, socket, head) => {
    if (!under(request) || cockpit === undefined) return void socket.destroy();
    if (holding !== undefined) return void holding.push([request, socket, head]);
    upgrade(request, socket, head);
  });
  await new Promise<void>((resolve) => server.listen(0, address, resolve));
  const listening = server.address() as AddressInfo;
  return {
    port: listening.port,
    base: `${baseUrlOf(listening)}${prefix}`,
    serve(mounted) {
      cockpit = mounted;
    },
    dropSockets() {
      for (const socket of upgraded) socket.destroy();
    },
    holdUpgrades() {
      const held: [IncomingMessage, Duplex, Buffer][] = [];
      const paths: string[] = [];
      holding = {
        push: (each) => {
          paths.push(each[0].url ?? '');
          held.push(each);
        },
      };
      const holder = holding;
      return {
        paths,
        admit() {
          if (holding === holder) holding = undefined;
          for (const each of held.splice(0)) upgrade(...each);
        },
      };
    },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
