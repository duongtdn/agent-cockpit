/**
 * The id of a channel request made from the agent's own id of its call:
 * the same text for the same session, conversation and call, in every
 * process of the app, so that a request pending when the server stopped
 * is told to the app again by the id it already holds.
 *
 * @packageDocumentation
 */

import { createHash } from 'node:crypto';

/**
 * Makes a request's id from where its call was made, shaped as the
 * random UUID it stands in for (its version and variant bits those of
 * `randomUUID`'s, an app that checks the shape seeing no change), its
 * other bits a SHA-256 of the three.
 *
 * @param key - The session's key.
 * @param conversationId - The conversation its agent works in.
 * @param ref - The agent's own id of the call.
 * @returns The id.
 */
export function requestIdOf(key: string, conversationId: string, ref: string): string {
  // NUL never occurs in a key, a conversation's id or a call's id: the three stay apart.
  const hex = createHash('sha256').update(`${key}\0${conversationId}\0${ref}`).digest('hex');
  const variant = ((Number.parseInt(hex.charAt(16), 16) & 0x3) | 0x8).toString(16);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `${variant}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join('-');
}
