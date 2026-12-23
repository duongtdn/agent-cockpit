import { describe, expect, it } from 'vitest';
import { pageMarkOf } from '../../src/hosted/page-mark.ts';
import { ANNS_MARK, PAGE_TEXT } from '../support/hosted-pages.ts';
import { ANN, BOB } from '../support/hosted-users.ts';

/**
 * The mark by which a page tells its user from another. Each mark here was
 * made by OpenSSL, not by the code:
 *
 *   printf %s <user> | openssl dgst -sha256 -hmac <page> -binary | basenc --base64url
 *
 * its padding left out.
 */

const OTHER_PAGE = 'fedcba9876543210fedcba9876543210';

describe('the mark of a page', () => {
  it.each([
    ['a page and its user', ANN, PAGE_TEXT, ANNS_MARK],
    ['the same page, another user', BOB, PAGE_TEXT, 'qFU5jGyvqXqkD0cGCWrEl4_5K84Xbu5S24Zu52BmCbI'],
    ['the same user, another page', ANN, OTHER_PAGE, '_oT_pSmwU7_wKlP8pgk20GVs9Ma6BGxlg_IsHXzp2bE'],
  ])(
    'is made of the user’s id and the page’s text, and of nothing else: %s',
    (_of, user, page, mark) => {
      expect(pageMarkOf(user, `/follow/channel?page=${page}`)).toBe(mark);
    },
  );

  it.each([
    ['no query', ''],
    ['a query with no page', '?other=1'],
    ['an empty text', '?page='],
    ['31 digits', `?page=${PAGE_TEXT.slice(1)}`],
    ['33 digits', `?page=${PAGE_TEXT}0`],
    ['capitals', `?page=${PAGE_TEXT.toUpperCase()}`],
    ['a letter past f', `?page=${PAGE_TEXT.slice(1)}g`],
    ['a line’s end after it', `?page=${PAGE_TEXT}%0A`],
  ])('is none for a page that sends %s', (_what, query) => {
    expect(pageMarkOf(ANN, `/follow/channel${query}`)).toBeUndefined();
  });
});
