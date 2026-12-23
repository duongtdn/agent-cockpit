import { createHmac, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CockpitError } from '../../src/shared/cockpit-error.ts';
import {
  createSecrets,
  noteDigests,
  type Secrets,
  type Shown,
  stopNotingDigests,
  strangersIn,
} from '../support/secrets.ts';

// The search every hosted test ends with: that it finds what it looks for wherever it is planted,
// and nothing where nothing is, so that a green one says something.

const NOTHING: Shown = { records: [], errors: [], answers: [], console: [] };
const PLAIN = { headers: {}, body: undefined, frames: [] };

/** Each place a mark may show, given the text that holds it, and the name the search gives it. */
const SINKS: readonly [name: string, plant: (text: string) => Partial<Shown>][] = [
  ['a record', (text) => ({ records: [{ target: { key: 'k' }, input: { deep: [text] } }] })],
  [
    'an error',
    (text) => ({
      errors: [new CockpitError('unknown-id', `No request has the id ${text}.`, { id: 'r-1' })],
    }),
  ],
  ['a header', (text) => ({ answers: [{ ...PLAIN, headers: { 'x-seen': text } }] })],
  ['a body', (text) => ({ answers: [{ ...PLAIN, body: { error: { message: text } } }] })],
  ['an event', (text) => ({ answers: [{ ...PLAIN, frames: [{ result: text }] }] })],
  [
    'a page’s socket',
    (text) => ({ pages: [{ place: 'a page’s socket', text: `HTTP/1.1 101\r\n\r\n${text}` }] }),
  ],
  ['the console', (text) => ({ console: [['failed:', new Error(text)]] })],
];

let secrets: Secrets;

/** A mark of each kind, as a text of the run would hold it. */
const KINDS: readonly [name: string, make: () => string][] = [
  ['cookie', () => secrets.cookie()],
  ['token', () => secrets.token()],
  ['header', () => secrets.header()],
  ['body', () => secrets.body()],
  ['session', sessionGiven],
  ['digest', () => createHmac('sha256', 'a key').update('a token').digest('hex')],
];

/** A session id noted, as an agent is given it. */
function sessionGiven(): string {
  const id = randomUUID();
  secrets.session(id);
  return id;
}

const ENCODINGS = ['hex', 'base64', 'base64url'] as const;

beforeEach(() => {
  noteDigests();
  secrets = createSecrets();
});

afterEach(stopNotingDigests);

describe('the search for what must never show', () => {
  it('finds each kind of mark in each place, a token and a digest in each encoding, and nothing in an app’s own texts', () => {
    for (const [kind, make] of KINDS) {
      const mark = make();
      for (const [place, plant] of SINKS) {
        expect(secrets.foundIn({ ...NOTHING, ...plant(`before ${mark} after`) })).toEqual([
          `${kind} in ${place}`,
        ]);
      }
    }
    for (const encoding of ENCODINGS) {
      const token = Buffer.from(secrets.token()).toString(encoding);
      const digest = createHmac('sha256', 'a key').update(encoding).digest().toString(encoding);
      expect(secrets.foundIn({ ...NOTHING, records: [token] })).toEqual(['token in a record']);
      expect(secrets.foundIn({ ...NOTHING, records: [digest] })).toEqual(['digest in a record']);
    }
    expect(secrets.digests()).toBe(1 + ENCODINGS.length);

    const deep = new Error('It broke.');
    deep.stack = `Error: It broke.\n    at serve (/srv/${'folder/'.repeat(40)}app.js:1:1)`;
    const innocent: Shown = {
      records: [randomUUID(), 'a1b2'.repeat(16), 'Zx-9_'.repeat(9).slice(0, 43), 'k'.repeat(100)],
      errors: [deep, Object.assign(new Error('Refused.'), { cause: new Error(secrets.token()) })],
      // The session id's own header at `initialize` is where it belongs.
      answers: [{ ...PLAIN, headers: { 'mcp-session-id': sessionGiven() } }],
      console: [['listening on', 8080]],
    };
    expect(secrets.foundIn(innocent)).toEqual([]);
  });
});

describe('the search for strangers', () => {
  const ann = { user: 'ann@quest.example', ids: ['r-ann', 'c-ann'], marks: ['mark-1.'] };
  const bob = { user: 'bob@quest.example', ids: ['r-bob', 'c-bob'], marks: ['mark-2.'] };
  const found = (user: string | undefined, text: string) =>
    strangersIn([{ user, place: 'a page’s socket', text: `before ${text} after` }], [ann, bob]);

  it('finds another’s id, record, connection and text on a page, its own user’s id too, and each on a page that is nobody’s', () => {
    expect(found(ann.user, 'bob@quest.example')).toEqual([
      'the id of bob@quest.example in a page’s socket',
    ]);
    for (const id of bob.ids) {
      expect(found(ann.user, id)).toEqual(['a record of bob@quest.example in a page’s socket']);
    }
    expect(found(ann.user, 'mark-2.')).toEqual(['a text of bob@quest.example in a page’s socket']);
    expect(found(ann.user, 'ann@quest.example')).toEqual([
      'the id of ann@quest.example in a page’s socket',
    ]);
    expect(found(undefined, 'r-ann mark-2.')).toEqual([
      'a record of ann@quest.example in a page’s socket',
      'a text of bob@quest.example in a page’s socket',
    ]);
  });

  it('finds a short name as a text of its own alone, and nothing in what is a page’s own', () => {
    const short = { user: 'ann', ids: [], marks: [] };
    const page = (text: string) => strangersIn([{ user: 'x', place: 'it', text }], [short]);

    expect(page('{"user":"ann"}')).toEqual(['the id of ann in it']);
    expect(page('{"type":"channel"}')).toEqual([]);
    expect(found(ann.user, 'r-ann c-ann mark-1.')).toEqual([]);
  });
});
