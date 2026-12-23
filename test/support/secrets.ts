import crypto, { type BinaryLike, type KeyLike } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { vi } from 'vitest';

/**
 * What must never show, marked and looked for: every token, request header,
 * body and session id of a run, and every keyed digest made in it. A test's
 * world makes its marks here and hands over all that was told, answered,
 * thrown and logged; what is looked for is those very values, never a shape,
 * so that an app's own identifiers are never taken for one.
 */

/** Where a mark may show. */
export interface Shown {
  /** Every record told to a follower, or resolved. */
  readonly records: readonly unknown[];
  /** Every error told or thrown: its message, stack and fields are read, never its `cause`, which is the app's own. */
  readonly errors: readonly unknown[];
  /** Every answer: its headers, but the session id `initialize` gives, and its body or events. */
  readonly answers: readonly {
    readonly headers: Readonly<Record<string, string>>;
    readonly body: unknown;
    readonly frames: readonly unknown[];
  }[];
  /** What pages were sent: every byte as text, heads included. */
  readonly pages?: readonly { readonly place: string; readonly text: string }[];
  /** Every line of the console: its arguments. */
  readonly console: readonly (readonly unknown[])[];
}

/** The kinds of mark. */
type Kind = 'cookie' | 'token' | 'header' | 'body' | 'session' | 'digest';

/** The marks of one run. */
export interface Secrets {
  /** A token that carries a mark: it reads as its number to the test, and as a secret to the search. */
  token(): string;
  /** A browser's cookie, as {@link Secrets.token} is an agent's. */
  cookie(): string;
  /** A request header's value. */
  header(): string;
  /** A member of a body no schema knows. */
  body(): string;
  /** Notes a session id, as it is given. */
  session(id: string): void;
  /** How many keyed digests were made since the run began. */
  digests(): number;
  /** Where each mark shows, as `<kind> in <place>`; none when nothing does. */
  foundIn(shown: Shown): string[];
}

/** The digests made since {@link noteDigests}, in order. */
let digests: Buffer[] = [];
let undo: (() => void) | undefined;

/**
 * Wraps `createHmac` of `node:crypto`, passing through, for every module that
 * imports it by name: each digest it gives is noted, but a page's mark.
 */
export function noteDigests(): void {
  digests = [];
  if (undo !== undefined) return;
  const original = crypto.createHmac;
  const noting = (algorithm: string, key: BinaryLike | KeyLike) => {
    const hmac = original(algorithm, key);
    if (isAPagesMark(key)) return hmac;
    const digest = hmac.digest.bind(hmac) as () => Buffer;
    return Object.assign(hmac, {
      digest(encoding?: BufferEncoding) {
        const made = digest();
        digests.push(made);
        return encoding === undefined ? made : made.toString(encoding);
      },
    });
  };
  Object.assign(crypto, { createHmac: noting });
  syncBuiltinESMExports();
  undo = () => {
    Object.assign(crypto, { createHmac: original });
    syncBuiltinESMExports();
  };
}

/**
 * Whether a digest is a page's mark, keyed by the text the page draws for
 * itself: made to be sent to that page, and no secret of the server's.
 */
const isAPagesMark = (key: BinaryLike | KeyLike): boolean =>
  (typeof key === 'string' || Buffer.isBuffer(key)) && /^[0-9a-f]{32}$/.test(key.toString());

/** Undoes {@link noteDigests}. */
export function stopNotingDigests(): void {
  undo?.();
  undo = undefined;
}

/** What `console` was given since {@link watchConsole}, in order: one list for every method. */
export function watchConsole(): (readonly unknown[])[] {
  const lines: (readonly unknown[])[] = [];
  for (const method of ['error', 'warn', 'log', 'info', 'debug'] as const) {
    vi.spyOn(console, method).mockImplementation((...line) => void lines.push(line));
  }
  return lines;
}

/**
 * A text without the blocks of one character a test fills it with to reach a
 * size, which no mark holds: several MiB of them would take seconds to search.
 */
function withoutFilling(text: string): string {
  if (text.length < LONG_TEXT) return text;
  const kept: string[] = [];
  for (let at = 0; at < text.length; at += BLOCK) {
    const block = text.slice(at, at + BLOCK);
    if (block !== block.charAt(0).repeat(block.length)) kept.push(block);
  }
  return kept.join('');
}

const LONG_TEXT = 64 * 1024;
const BLOCK = 4096;

/** Makes the marks of a run. */
export function createSecrets(): Secrets {
  const marks: [Kind, string][] = [];
  const marked = (kind: Kind, begins: string) => (): string => {
    const mark = `${begins}-SECRET-${marks.length + 1}`;
    marks.push([kind, mark]);
    return mark;
  };
  const from = digests.length;
  return {
    cookie: marked('cookie', 'ck'),
    token: marked('token', 'tok'),
    header: marked('header', 'hdr'),
    body: marked('body', 'body'),
    session: (id) => void marks.push(['session', id]),
    digests: () => digests.length - from,
    foundIn(shown) {
      const forms: [Kind, string][] = [
        ...marks.flatMap(([kind, mark]) =>
          [mark, ...encodingsOf(Buffer.from(mark))].map((form): [Kind, string] => [kind, form]),
        ),
        ...digests
          .slice(from)
          .flatMap((digest) =>
            [digest.toString('latin1'), ...encodingsOf(digest)].map((form): [Kind, string] => [
              'digest',
              form,
            ]),
          ),
      ];
      const found = new Set<string>();
      // By how each begins: a day of pings makes thousands of both, too many to try each in each.
      const begins = Math.min(...forms.map(([, form]) => form.length));
      const byBeginning = new Map<string, [Kind, string][]>();
      for (const [kind, form] of forms) {
        const beginning = form.slice(0, begins);
        const alike = byBeginning.get(beginning);
        if (alike === undefined) byBeginning.set(beginning, [[kind, form]]);
        else alike.push([kind, form]);
      }
      // The names of the members, the ids and the times come again in every record: each text is read once.
      const read = new Map<string, Set<string>>();
      for (const [place, long] of textsOf(shown)) {
        const places = read.get(long);
        if (places === undefined) read.set(long, new Set([place]));
        else places.add(place);
      }
      for (const [long, places] of read) {
        const text = withoutFilling(long);
        for (let at = 0; at + begins <= text.length; at += 1) {
          for (const [kind, form] of byBeginning.get(text.slice(at, at + begins)) ?? []) {
            if (!text.startsWith(form, at)) continue;
            for (const place of places) found.add(`${kind} in ${place}`);
          }
        }
      }
      for (const { place, text: long } of shown.pages ?? []) {
        const text = withoutFilling(long);
        for (const [kind, form] of forms) if (text.includes(form)) found.add(`${kind} in ${place}`);
      }
      return [...found];
    },
  };
}

/** What of a user's no page of another's may be sent. */
export interface OfUser {
  readonly user: string;
  /** The ids of their records, and the connections of their agents. */
  readonly ids: readonly string[];
  /** The texts they alone wrote. */
  readonly marks: readonly string[];
}

/** What one page was sent: whose it is, or nobody's when it was refused before that was known. */
export interface SentToPage {
  readonly user: string | undefined;
  readonly place: string;
  readonly text: string;
}

/**
 * Looks for strangers in what pages were sent: a user's id, the page's own
 * too, which none is ever told; and another's records, connections and texts.
 *
 * @param pages - What each page was sent.
 * @param users - Every user of the run, with what is theirs.
 * @returns Each found, as `<what> of <user> in <place>`; none when nothing is.
 */
export function strangersIn(pages: readonly SentToPage[], users: readonly OfUser[]): string[] {
  const found = new Set<string>();
  for (const { user: whose, place, text } of pages) {
    for (const { user, ids, marks } of users) {
      // A short name is part of many a word: as a text of its own alone.
      const id = user.includes('@') ? user : JSON.stringify(user);
      if (text.includes(id)) found.add(`the id of ${user} in ${place}`);
      if (whose === user) continue;
      if (ids.some((each) => text.includes(each))) found.add(`a record of ${user} in ${place}`);
      if (marks.some((each) => text.includes(each))) found.add(`a text of ${user} in ${place}`);
    }
  }
  return [...found];
}

/** A value's bytes in each encoding a text may hold them in, without the padding. */
function encodingsOf(bytes: Buffer): string[] {
  return [
    bytes.toString('hex'),
    bytes.toString('base64').replace(/=+$/, ''),
    bytes.toString('base64url'),
  ];
}

/** Every text of what was shown, by its place. */
function* textsOf(shown: Shown): Generator<[place: string, text: string]> {
  for (const record of shown.records) yield* named('a record', record);
  for (const error of shown.errors) yield* named('an error', error);
  for (const { headers, body, frames } of shown.answers) {
    const { 'mcp-session-id': _given, ...rest } = headers;
    yield* named('a header', rest);
    yield* named('a body', body);
    yield* named('an event', frames);
  }
  for (const line of shown.console) yield* named('the console', line);
}

function* named(place: string, value: unknown): Generator<[string, string]> {
  for (const text of textsIn(value, new Set())) yield [place, text];
}

/** Every text in a value, to its deepest member, the names of the members too; an error's own but its `cause`. */
function* textsIn(value: unknown, seen: Set<unknown>): Generator<string> {
  if (typeof value === 'string') yield value;
  if (typeof value === 'symbol' || typeof value === 'function') yield String(value);
  if (typeof value !== 'object' || value === null || seen.has(value)) return;
  seen.add(value);
  if (Buffer.isBuffer(value)) {
    yield value.toString('latin1');
    return;
  }
  if (value instanceof Map || value instanceof Set) {
    for (const each of value) yield* textsIn(each, seen);
  }
  for (const name of Object.getOwnPropertyNames(value)) {
    if (value instanceof Error && name === 'cause') continue;
    yield name;
    yield* textsIn((value as Record<string, unknown>)[name], seen);
  }
}
