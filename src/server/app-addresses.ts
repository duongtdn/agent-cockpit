import { networkInterfaces } from 'node:os';
import type { NetworkAddress } from './driver.js';

/**
 * The names that reach the loopback, or every local address, whatever the
 * machine's interfaces: an app's port is denied on each. `::` is among
 * them: a sandboxed command reached an app listening on every address
 * through it when it was not listed.
 */
const LOOPBACK_NAMES: readonly string[] = ['localhost', '127.0.0.1', '0.0.0.0', '::1', '::'];

/**
 * Gives every address a program of this machine reaches a server by.
 *
 * @param ports - The ports the server listens on.
 * @param interfaces - The addresses of the machine's interfaces, as they are now by default.
 * @returns Each port on the loopback names and on each address, each once.
 */
export function appAddresses(
  ports: readonly number[],
  interfaces: readonly string[] = interfaceAddresses(),
): NetworkAddress[] {
  const hosts = new Set([...LOOPBACK_NAMES, ...interfaces]);
  return ports.flatMap((port) => [...hosts].map((host) => ({ host, port })));
}

function interfaceAddresses(): string[] {
  return Object.values(networkInterfaces()).flatMap((addresses) =>
    (addresses ?? []).map(({ address }) => address),
  );
}
