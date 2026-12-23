import { expect } from 'vitest';
import type { HostedPage } from './hosted-pages.ts';
import { type HostedUser, messagesFor } from './hosted-users.ts';
import { type HostedWorld, PAGES } from './hosted-world.ts';

/**
 * What waits for a page, to the byte: texts that make a record's message of a
 * size asked for, and a user's pages that together hold what is asked.
 */

/** What a message takes on a page's socket: its text, and the head of each of its frames. */
export const wireBytes = (message: unknown): number =>
  withHeads(Buffer.byteLength(JSON.stringify(message)));

/** What a whole frame of a large message takes. */
export const FULL_FRAME = PAGES.frameBytes + 10;

/** What a text of so many bytes takes, with the heads of its frames: all full but the last. */
function withHeads(bytes: number): number {
  const full = Math.max(Math.ceil(bytes / PAGES.frameBytes) - 1, 0);
  const last = bytes - full * PAGES.frameBytes;
  return full * FULL_FRAME + last + (last < 126 ? 2 : last < 65_536 ? 4 : 10);
}

/** What was told of a user since a point of `world.told`, on a page's socket. */
export const bytesTold = (world: HostedWorld, user: string, from: number): number =>
  messagesFor(world.told.slice(from), user).reduce((sum, each) => sum + wireBytes(each), 0);

/**
 * Has a user's agent say two things that together take so many bytes on a
 * page's socket.
 *
 * @param bytes - How many: a thousand at least.
 */
export async function saysBytes(
  world: HostedWorld,
  user: HostedUser,
  bytes: number,
): Promise<void> {
  const from = world.told.length;
  await user.says('');
  const [bare] = messagesFor(world.told.slice(from), user.user);
  const left = bytes - wireBytes(bare);
  let text = left;
  while (withHeads(text) > left) text -= 1;
  await user.says('x'.repeat(text - Buffer.byteLength(JSON.stringify(bare))));
  expect(bytesTold(world, user.user, from)).toBe(bytes);
}

/**
 * Opens four pages that read nothing, for which so much waits in all: a first
 * message of about 13 MiB each, and about 3 MiB after it, so that none is near
 * its own bound, and most of a user's places are free.
 *
 * @param world - One whose agents may send 8 MiB in a call.
 * @param total - How much is to wait for the four together.
 */
export async function fullPages(
  world: HostedWorld,
  user: HostedUser,
  total: number,
): Promise<readonly HostedPage[]> {
  const HALF_OF_FIRST = 6.5 * 1024 * 1024;
  for (const each of ['a', 'b']) await user.asks(each.repeat(HALF_OF_FIRST));
  const pages: HostedPage[] = [];
  for (let page = 0; page < 3; page += 1) {
    pages.push(await world.page(user.user, { reads: false }));
  }
  const seen = await world.page(user.user);
  const first = wireBytes(seen.first);
  seen.leaves('reset');
  // Told to three pages, then to four: between them any total is met.
  const later = 1024 + ((total - 4 * (first + 1024)) % 3);
  await saysBytes(world, user, (total - 4 * (first + later)) / 3);
  pages.push(await world.page(user.user, { reads: false }));
  await saysBytes(world, user, later);
  return pages;
}
