import { createHmac } from 'node:crypto';
import { pageOfFollowChannel } from '../shared/wire.js';

/**
 * Says whose a page is by a mark that only this page can compare: the
 * HMAC-SHA256 of the user's id, keyed by the text the page drew for itself.
 * It is made of nothing the process keeps, so that a cockpit started anew
 * gives the same; and it tells a page nothing but whether its user is still
 * the same, two pages of one user having two.
 *
 * @param user - The user's id.
 * @param url - The request's URL, which holds the page's text.
 * @returns The mark, in base64url; nothing for a page that sends no text of
 * the right form.
 */
export function pageMarkOf(user: string, url: string): string | undefined {
  const page = pageOfFollowChannel(url);
  return page && createHmac('sha256', page).update(user).digest('base64url');
}
