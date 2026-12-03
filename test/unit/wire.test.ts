import { describe, expect, it } from 'vitest';
import { activityMessageOf } from '../../src/client/follow-activity.ts';
import { HISTORY_BODY } from '../../src/server/http/handler.ts';
import {
  ACTIVITY_HISTORY_PATH,
  FOLLOW_ACTIVITY_PATH,
  FOLLOW_ASKS_PATH,
  followActivityPath,
  followAsksPath,
  followedActivityOf,
  freshOf,
  isWireToken,
  keyOfTerminalPath,
  scopeOfFollowAsks,
  terminalPath,
  tokenOfSubprotocols,
  WIRE_SUBPROTOCOL,
  wireSubprotocols,
} from '../../src/shared/wire.ts';

const token = 'kq3J_x-9Zt0aPbXw2eYc8vRm4nLs6uHd1oQiGfAjK7E';

/** What a browser puts in `Sec-WebSocket-Protocol` for the subprotocols it offers. */
function offeredHeader(protocols: readonly string[]): string {
  return protocols.join(', ');
}

describe('what can be a token on the wire', () => {
  it.each([
    ['base64url', token],
    ['hex', '0123456789abcdef'],
  ])('takes a token in %s', (_, text) => {
    expect(isWireToken(text)).toBe(true);
  });

  it.each([
    ['empty', ''],
    ['with a space', 'a b'],
    ['with a comma', 'a,b'],
    ['with an equals sign', 'ab='],
    ['beyond ASCII', 'café'],
  ])('refuses a text %s', (_, text) => {
    expect(isWireToken(text)).toBe(false);
  });
});

describe('the subprotocols that carry the token', () => {
  it('offers the wire subprotocol, then the token', () => {
    const protocols = wireSubprotocols(token);

    expect(protocols[0]).toBe(WIRE_SUBPROTOCOL);
    expect(protocols).toHaveLength(2);
    expect(protocols[1]).toContain(token);
  });

  it('gives the server the token back from the handshake header', () => {
    expect(tokenOfSubprotocols(offeredHeader(wireSubprotocols(token)))).toBe(token);
  });

  it('reads the header whatever its spacing and order', () => {
    const [wire, carrier] = wireSubprotocols(token);

    expect(tokenOfSubprotocols(`${carrier},${wire}`)).toBe(token);
    expect(tokenOfSubprotocols(`  ${wire} ,  ${carrier}  `)).toBe(token);
  });

  it.each([
    ['no header', undefined],
    ['an empty header', ''],
    ['the wire subprotocol alone', WIRE_SUBPROTOCOL],
    ['another subprotocol', 'graphql-ws'],
  ])('finds no token in %s', (_, header) => {
    expect(tokenOfSubprotocols(header)).toBeUndefined();
  });

  it('finds no token without the wire subprotocol beside it', () => {
    const [, carrier] = wireSubprotocols(token);

    expect(tokenOfSubprotocols(carrier)).toBeUndefined();
  });

  it('finds no token when two are offered: which one is meant cannot be told', () => {
    const [wire, carrier] = wireSubprotocols(token);
    const [, other] = wireSubprotocols('another-token');

    expect(tokenOfSubprotocols(offeredHeader([wire ?? '', carrier ?? '', other ?? '']))).toBe(
      undefined,
    );
  });

  it('finds no token in a carrier left empty', () => {
    const [wire, carrier] = wireSubprotocols(token);
    const empty = (carrier ?? '').slice(0, -token.length);

    expect(tokenOfSubprotocols(offeredHeader([wire ?? '', empty]))).toBeUndefined();
  });

  it.each([
    ['an empty token', ''],
    ['a space', 'a b'],
    ['a comma, which would split the header', 'a,b'],
    ['an equals sign, which base64 padding brings', 'abc='],
    ['a slash', 'a/b'],
    ['a character beyond ASCII', 'abcé'],
  ])('refuses %s, which no subprotocol can carry', (_, text) => {
    expect(() => wireSubprotocols(text)).toThrow(TypeError);
  });
});

describe('the path of a session terminal', () => {
  it('is read back to the key it was made from', () => {
    expect(keyOfTerminalPath(terminalPath('chapter-1-2'))).toBe('chapter-1-2');
  });

  it('starts with a slash, as every path of the wire does', () => {
    expect(terminalPath('a')).toMatch(/^\/[^/]+\/a$/);
  });

  it.each([
    ['an empty key', ''],
    ['an upper-case letter', 'Chapter'],
    ['a slash', 'a/b'],
    ['a dot segment', '..'],
  ])('refuses %s, which is no key', (_, key) => {
    expect(() => terminalPath(key)).toThrow(TypeError);
  });

  it.each([
    ['the bare prefix', terminalPath('a').slice(0, -1)],
    ['a key that is no key', terminalPath('a').replace(/a$/, 'A')],
    ['a deeper path', `${terminalPath('a')}/b`],
    ['a query', `${terminalPath('a')}?x=1`],
    ['an encoded character', terminalPath('a').replace(/a$/, '%61')],
    ['another path', '/sessions'],
  ])('reads no key from %s', (_, path) => {
    expect(keyOfTerminalPath(path)).toBeUndefined();
  });
});

describe('the path that follows the asks', () => {
  it('follows every session with no query, one session with its key in the query', () => {
    expect(followAsksPath('*')).toBe(FOLLOW_ASKS_PATH);
    expect(followAsksPath('chapter-1')).toBe(`${FOLLOW_ASKS_PATH}?key=chapter-1`);
  });

  it.each(['*', 'chapter-1-2'])('is read back to the scope it was made from: %j', (scope) => {
    expect(scopeOfFollowAsks(followAsksPath(scope))).toBe(scope);
  });

  it.each([
    ['an empty key', ''],
    ['an upper-case letter', 'Chapter'],
    ['a slash', 'a/b'],
  ])('refuses %s, which is neither a key nor every session', (_, key) => {
    expect(() => followAsksPath(key)).toThrow(TypeError);
  });

  it.each([
    ['another path', '/follow/sessions'],
    ['a path below it', `${FOLLOW_ASKS_PATH}/a`],
    ['an empty key', `${FOLLOW_ASKS_PATH}?key=`],
    ['a key that is no key', `${FOLLOW_ASKS_PATH}?key=A`],
    ['the star as a key', `${FOLLOW_ASKS_PATH}?key=*`],
    ['two keys', `${FOLLOW_ASKS_PATH}?key=a&key=b`],
    ['a key among other parameters', `${FOLLOW_ASKS_PATH}?x=1&key=a`],
    ['a query of another parameter', `${FOLLOW_ASKS_PATH}?keys=a`],
    ['a query with no key', `${FOLLOW_ASKS_PATH}?foo=1`],
  ])('reads no scope from %s', (_, url) => {
    expect(scopeOfFollowAsks(url)).toBeUndefined();
  });
});

describe('the `fresh` a request carries', () => {
  it.each([true, false])('carries `fresh: %s` when the caller gave it', (fresh) => {
    expect(freshOf({ fresh })).toEqual({ fresh });
  });

  it.each([
    ['no options', undefined],
    ['options without it', {}],
    ['it left undefined', { fresh: undefined }],
  ])('carries nothing for %s', (_, options) => {
    expect(freshOf(options)).toStrictEqual({});
  });
});

describe('the path that follows activity', () => {
  it('follows a key with its key in the query, and no cursor on a first connection', () => {
    expect(followActivityPath('chapter-1')).toBe(`${FOLLOW_ACTIVITY_PATH}?key=chapter-1`);
    expect(followedActivityOf(followActivityPath('chapter-1'))).toStrictEqual({
      key: 'chapter-1',
    });
  });

  it.each([
    ['dots', 'f3a9c2d1.42'],
    ['a dash', 'f3a9-c2d1.7'],
    ['an underscore', 'f3a9_c2d1.0'],
    ['characters a query must encode', 'a b&c=d.3'],
  ])('carries a cursor of %s after the key, read back as it was given', (_, cursor) => {
    const path = followActivityPath('chapter-1', cursor);

    expect(path).toBe(
      `${FOLLOW_ACTIVITY_PATH}?${new URLSearchParams({ key: 'chapter-1', after: cursor })}`,
    );
    expect(followedActivityOf(path)).toStrictEqual({ key: 'chapter-1', after: cursor });
  });

  it.each([
    ['another path', '/follow/asks?key=a'],
    ['a path below it', `${FOLLOW_ACTIVITY_PATH}/a?key=a`],
    ['no query', FOLLOW_ACTIVITY_PATH],
    ['no key', `${FOLLOW_ACTIVITY_PATH}?after=e.1`],
    ['an empty key', `${FOLLOW_ACTIVITY_PATH}?key=`],
    ['a key that is no key', `${FOLLOW_ACTIVITY_PATH}?key=Chapter%201`],
    ['a key of 101 characters', `${FOLLOW_ACTIVITY_PATH}?key=${'a'.repeat(101)}`],
    ['two keys', `${FOLLOW_ACTIVITY_PATH}?key=a&key=b`],
    ['two cursors', `${FOLLOW_ACTIVITY_PATH}?key=a&after=e.1&after=e.2`],
    ['an empty cursor', `${FOLLOW_ACTIVITY_PATH}?key=a&after=`],
    ['another parameter beside the key', `${FOLLOW_ACTIVITY_PATH}?key=a&x=1`],
    ['another parameter beside both', `${FOLLOW_ACTIVITY_PATH}?key=a&after=e.1&x=1`],
  ])('reads nothing from %s: a path the cockpit does not know', (_, url) => {
    expect(followedActivityOf(url)).toBeUndefined();
  });

  it.each([
    ['empty', ''],
    ['an upper-case letter', 'A'],
    ['a space', 'a b'],
    ['a climb out of the folder', '../x'],
    ['of 101 characters', 'a'.repeat(101)],
  ])('refuses a key that is no key: %s', (_, key) => {
    expect(() => followActivityPath(key)).toThrow(TypeError);
    expect(() => followActivityPath(key, 'e.1')).toThrow(TypeError);
  });

  it('takes a key of exactly 100 characters', () => {
    const key = 'a'.repeat(100);

    expect(followedActivityOf(followActivityPath(key))).toStrictEqual({ key });
  });
});

describe("the client's reading of the activity stream's messages", () => {
  const snapshot = {
    key: 'chapter-1',
    at: '2026-12-03T10:00:00.000Z',
    asks: [],
    requests: [],
    cursor: 'e.2',
  };
  const event = {
    type: 'message',
    key: 'chapter-1',
    conversation: 'c1',
    at: '2026-12-03T10:00:01.000Z',
    text: 'Done.',
    cursor: 'e.3',
  };

  it.each([
    [
      'an opening, with the snapshot and its place',
      { type: 'activity-opened', cursor: 'e.2', snapshot },
    ],
    ['an event', { type: 'activity', event }],
    [
      'a gap',
      {
        type: 'activity',
        event: {
          type: 'gap',
          key: 'chapter-1',
          at: snapshot.at,
          cursor: 'e.9',
          snapshot: { ...snapshot, cursor: 'e.9' },
        },
      },
    ],
  ])('reads %s, each carrying the cursor the server gave', (_, message) => {
    expect(activityMessageOf(JSON.stringify(message))).toEqual(message);
  });

  it.each([
    ['an opening with no cursor', { type: 'activity-opened' }],
    ['an opening with no snapshot', { type: 'activity-opened', cursor: 'e.2' }],
    [
      'an opening whose snapshot has no place',
      { type: 'activity-opened', cursor: 'e.2', snapshot: { ...snapshot, cursor: undefined } },
    ],
    [
      'an opening whose snapshot’s place is no string',
      { type: 'activity-opened', cursor: 'e.2', snapshot: { ...snapshot, cursor: 2 } },
    ],
    ['an opening whose cursor is no string', { type: 'activity-opened', cursor: 3 }],
    ['an event with no cursor', { type: 'activity', event: { ...event, cursor: undefined } }],
    ['an event whose cursor is no string', { type: 'activity', event: { ...event, cursor: 3 } }],
    ['an event that is no object', { type: 'activity', event: 'message' }],
    ['a message of another type', { type: 'asks', pending: [], settled: [] }],
  ])('skips %s', (_, message) => {
    expect(activityMessageOf(JSON.stringify(message))).toBeUndefined();
  });

  it('skips binary data and what is no JSON', () => {
    expect(activityMessageOf(new ArrayBuffer(4))).toBeUndefined();
    expect(activityMessageOf('{"type":')).toBeUndefined();
  });
});

describe("the path and the body of a key's history", () => {
  it('is read at /activity/history', () => {
    expect(ACTIVITY_HISTORY_PATH).toBe('/activity/history');
  });

  it.each([
    [{ key: 'chapter-1' }],
    [{ key: 'chapter-1', before: 'h1:c1:0' }],
    [{ key: 'chapter-1', conversation: 'c1', task: 'a1' }],
  ])('reads %j', (body) => {
    expect(HISTORY_BODY.safeParse(body)).toEqual({ success: true, data: body });
  });

  it.each([
    ['no key', {}],
    ['a key that is no text', { key: 3 }],
    ['a place that is no text', { key: 'a', before: 3 }],
    ['a conversation that is no text', { key: 'a', conversation: null }],
    ['a task that is no text', { key: 'a', task: {} }],
    ['a field it does not know', { key: 'a', after: 'e.1' }],
    ['no object', 'a'],
  ])('refuses %s', (_, body) => {
    expect(HISTORY_BODY.safeParse(body).success).toBe(false);
  });
});
