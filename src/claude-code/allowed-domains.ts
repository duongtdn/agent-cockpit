import { isIPv4 } from 'node:net';
import type { NetworkAddress } from '../server/driver.js';

/** One entry of the app's allow-list that does not fit, as `checkOptions` reports it. */
export interface AllowedDomainIssue {
  readonly path: readonly (string | number)[];
  readonly message: string;
}

/**
 * The reasons an entry is refused. Each names a form the sandbox's matching
 * never gives a request, or that opens more than it says: the sandbox's own
 * schema takes any text, so a dead entry would otherwise look as if it worked.
 */
const REASONS = {
  text: 'An allowed domain is a text, not empty or blank.',
  shape: 'An allowed domain is a host and port alone, with no space, scheme, path, user or query.',
  everything:
    '`*` alone would open the whole network: accept an open network with `acceptOpenNetwork`, not through the allow-list.',
  wildcard: 'A `*` stands only as the first label, as in `*.example.com`.',
  dot: 'A host that ends in a dot matches no request.',
  address:
    'A numeric IPv4 host is written as a dotted quad of four decimal numbers (`127.0.0.1`): the entry is matched as written, so any other form matches nothing.',
  port: 'The port is a whole number from 1 to 65535.',
};

const NOT_A_HOST_AND_PORT = /[\s/\\@?#]/;
const NUMERIC_LABEL = /^(\d+|0x[0-9a-f]+)$/i;
const DOTTED_QUAD_LABEL = /^(0|[1-9]\d{0,2})$/;
const PORT = /^[1-9]\d{0,4}$/;
const MAX_PORT = 65_535;
const V4_MAPPED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;

/** An entry cut into its host and its port. */
interface Split {
  readonly host: string;
  readonly port?: string;
  /** An IPv6 literal, with or without brackets: no label rules apply to it. */
  readonly ipv6: boolean;
}

function splitEntry(entry: string): Split | undefined {
  if (entry.startsWith('[')) {
    const close = entry.indexOf(']');
    if (close < 0) return undefined;
    const rest = entry.slice(close + 1);
    if (rest === '') return { host: entry.slice(0, close + 1), ipv6: true };
    return rest.startsWith(':')
      ? { host: entry.slice(0, close + 1), port: rest.slice(1), ipv6: true }
      : undefined;
  }
  const colons = entry.split(':').length - 1;
  if (colons >= 2) return { host: entry, ipv6: true };
  if (colons === 0) return { host: entry, ipv6: false };
  const at = entry.indexOf(':');
  return { host: entry.slice(0, at), port: entry.slice(at + 1), ipv6: false };
}

function hostProblem(host: string): string | undefined {
  if (host.includes('*')) {
    const wildcard = host.startsWith('*.') && host.length > 2 && !host.slice(2).includes('*');
    if (!wildcard) return REASONS.wildcard;
  }
  if (host.endsWith('.')) return REASONS.dot;
  const labels = host.split('.');
  if (!labels.every((label) => NUMERIC_LABEL.test(label))) return undefined;
  const quad =
    labels.length === 4 &&
    labels.every((label) => DOTTED_QUAD_LABEL.test(label) && Number(label) <= 255);
  return quad ? undefined : REASONS.address;
}

/**
 * Says why an entry of `sandbox.allowedDomains` is refused.
 *
 * @param entry - What the app gave.
 * @returns The reason, or `undefined` for an entry that fits.
 */
export function allowedDomainProblem(entry: unknown): string | undefined {
  if (typeof entry !== 'string' || entry.trim() === '') return REASONS.text;
  if (NOT_A_HOST_AND_PORT.test(entry)) return REASONS.shape;
  if (entry === '*') return REASONS.everything;
  const split = splitEntry(entry);
  if (split === undefined || split.host === '') return REASONS.shape;
  if (split.port !== undefined && !(PORT.test(split.port) && Number(split.port) <= MAX_PORT)) {
    return REASONS.port;
  }
  return split.ipv6 ? undefined : hostProblem(split.host);
}

/** A host as the sandbox's deny reads it: lower case, no brackets, a v4-mapped IPv6 as its IPv4. */
function denyHostOf(host: string): string {
  const bare = host.replace(/^\[|\]$/g, '').toLowerCase();
  return V4_MAPPED.exec(bare)?.[1] ?? bare;
}

/** Whether a host is an IPv4 address of the loopback range, which the deny of the app's names does not list. */
function isLoopbackRange(host: string): boolean {
  return isIPv4(host) && host.startsWith('127.');
}

/**
 * Finds the entries that name a port of the app's on one of its addresses
 * or on any address of `127.0.0.0/8`: the sandbox refuses that port whatever
 * the allow-list says, and on the rest of the range it would reach an app
 * that listens on every address. An entry with no port is never one.
 *
 * @param entries - The app's entries, each already of a fitting form.
 * @param appAddresses - The app's addresses of the launch.
 * @returns One issue for each clashing entry, at its place in the list.
 */
export function allowedDomainClashes(
  entries: readonly string[],
  appAddresses: readonly NetworkAddress[],
): AllowedDomainIssue[] {
  const ports = new Set(appAddresses.map(({ port }) => port));
  const hosts = new Set(appAddresses.map(({ host }) => denyHostOf(host)));
  return entries.flatMap((entry, index) => {
    const { host, port } = splitEntry(entry) ?? {};
    if (host === undefined || port === undefined || !ports.has(Number(port))) return [];
    const named = denyHostOf(host);
    if (!hosts.has(named) && !isLoopbackRange(named)) return [];
    return [
      {
        path: ['sandbox', 'allowedDomains', index],
        message: `Names port ${port}, a port of the app's own: the sandbox refuses it on every address of the machine, whatever the allowed domains say.`,
      },
    ];
  });
}
