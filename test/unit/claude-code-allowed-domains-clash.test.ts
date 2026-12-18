import { describe, expect, it } from 'vitest';
import { allowedDomainClashes } from '../../src/claude-code/allowed-domains.ts';
import type { NetworkAddress } from '../../src/server/driver.ts';

/**
 * The app's addresses of a launch, as the confinement gives them: every
 * loopback name and every address of an interface, on each of its ports.
 */
const HOSTS = ['localhost', '127.0.0.1', '0.0.0.0', '::1', '::', '192.168.1.5'];
const APP_ADDRESSES: NetworkAddress[] = [8765, 9000].flatMap((port) =>
  HOSTS.map((host) => ({ host, port })),
);

function clashesOf(...entries: string[]): unknown[] {
  return allowedDomainClashes(entries, APP_ADDRESSES);
}

describe("the allowed domains that name a port of the app's", () => {
  it.each([
    'localhost:8765',
    'LOCALHOST:8765',
    '127.0.0.1:8765',
    '127.0.0.2:8765',
    '127.255.255.254:8765',
    '0.0.0.0:8765',
    '[::1]:8765',
    '[::]:8765',
    '192.168.1.5:8765',
    '[::ffff:127.0.0.1]:8765',
    '[::ffff:192.168.1.5]:8765',
    '127.0.0.1:9000',
  ])('clash: %s', (entry) => {
    expect(clashesOf(entry)).toEqual([
      { path: ['sandbox', 'allowedDomains', 0], message: expect.stringMatching(/\b(8765|9000)\b/) },
    ]);
  });

  it.each([
    '127.0.0.1',
    'localhost',
    '127.0.0.1:8766',
    'localhost:80',
    'example.com:8765',
    '*.example.com:8765',
    '192.168.1.6:8765',
    '128.0.0.1:8765',
    '[::2]:8765',
  ])('do not clash: %s', (entry) => {
    expect(clashesOf(entry)).toEqual([]);
  });

  it('are all given, each at its own place, naming the port and no host the app did not give', () => {
    const issues = allowedDomainClashes(
      ['localhost:8765', 'example.com:8765', '127.0.0.2:9000'],
      APP_ADDRESSES,
    );

    expect(issues).toEqual([
      { path: ['sandbox', 'allowedDomains', 0], message: expect.stringContaining('8765') },
      { path: ['sandbox', 'allowedDomains', 2], message: expect.stringContaining('9000') },
    ]);
  });

  it('are none when the app gives no entry', () => {
    expect(clashesOf()).toEqual([]);
  });
});
