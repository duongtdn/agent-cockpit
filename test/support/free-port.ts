import { once } from 'node:events';
import { type AddressInfo, createServer } from 'node:net';

/**
 * Finds a port of the loopback nobody listens on, for a program that must be
 * told its port before it starts. Another process may take it meanwhile: the
 * program then fails to start, with its own reason.
 *
 * @returns The port.
 */
export async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}
