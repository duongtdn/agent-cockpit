import type {
  ActivityHistoryOptions,
  ActivityPage,
  ChannelCallEvent,
  HistoryItem,
} from '../../shared/activity.js';
import { CockpitError } from '../../shared/cockpit-error.js';
import type { BackgroundTask, HistoryEntry } from '../../shared/session.js';
import { isSessionKey } from '../../shared/session.js';
import type { RecordEntry, RecordReading } from '../driver.js';
import type { ActivityPlaces, CutWatch } from './activity.js';
import { type ActivityFact, createActivityMapping, reasonOf } from './mapping.js';
import { CONVERSATION_HEAD, type RecordPlace } from './stream.js';

/**
 * How much one page of history holds, in bytes of its items' JSON: the
 * newest whole entries before its end that fit, and at least one.
 */
export const ACTIVITY_PAGE_BYTES = 262_144;

/** What history reads of a key's record: its conversations and what was done in them. */
export interface HistoryRecord {
  /** The conversation the key works in. */
  readonly conversationId: string;
  /** The key's earlier conversations, oldest first. */
  readonly earlierConversations: readonly string[];
  /** The runs, opens and sends, oldest first. */
  readonly history: readonly HistoryEntry[];
  /** The key's work folder. */
  readonly directory: string;
}

/** One record of the agent's that history reads: a conversation's of a key, or a task's own. */
export interface RecordRequest {
  readonly key: string;
  readonly conversation: string;
  /** A background task's own record, in place of the conversation's. */
  readonly task?: string;
  /** The key's work folder. */
  readonly directory: string;
}

/** What history reads. */
export interface ActivityHistoryParts {
  /** The keys' records. */
  readonly records: { get(key: string): HistoryRecord | undefined };
  /** The live sessions: whether the key has one, and the conversation it works in. */
  readonly sessions: {
    session(key: string): unknown;
    conversationOf(key: string): string | undefined;
  };
  /** The turns the key's record keeps as the app's, with those heard and not yet written. */
  readonly appTurnsOf: (key: string) => ReadonlySet<string>;
  /** The live activity: the places its events keep, the read place, the cut. */
  readonly activity: ActivityPlaces;
  /** Reads a record of the agent's; `undefined` when the agent keeps none. */
  readonly readRecord: (request: RecordRequest) => Promise<RecordReading | undefined>;
  /** The kind of a call of a tool of the app's channel; `undefined` for a tool it does not serve. */
  readonly channelKind?: (message: string) => ChannelCallEvent['kind'] | undefined;
}

/**
 * `cockpit.activity.history`: reads a page of a key's history.
 *
 * @throws `TypeError` for a key that is no session key, or options that do not fit.
 * @returns The page; rejects with `unknown-key`, `unknown-id`, or the file
 * system's error for a record it cannot read.
 */
export type ActivityHistory = (
  key: string,
  options?: ActivityHistoryOptions,
) => Promise<ActivityPage>;

/** Where a page ends, in the record; with the key's cut watched when it ends at the record's end. */
interface PageEnd extends RecordPlace {
  readonly cut?: CutWatch;
}

/** What a page is read from, decided at the call. */
interface Reading {
  readonly key: string;
  readonly directory: string;
  /** The conversations read, oldest first, up to the one the page ends in. */
  readonly conversations: readonly string[];
  /** Whether a marker goes before each conversation but the oldest of the key's. */
  readonly marked: (conversation: string) => boolean;
  readonly end: PageEnd;
  readonly history: readonly HistoryEntry[];
  /**
   * The live current conversation (the live session's, or the one the
   * key's last live marker named): with no record yet, it is not gone.
   */
  readonly liveConversation: string | undefined;
  readonly appTurns: ReadonlySet<string>;
}

/** A page's unit: one entry's items, or a conversation's head with its oldest entry's. */
interface Unit {
  readonly offset: number;
  readonly items: readonly HistoryItem[];
}

const HISTORY_PLACE = 'h1:';
const HEAD = 'head';
const DIGITS = /^\d+$/;

/**
 * Creates the history of the keys' activity: each page read from the
 * agent's records through the same mapping as the live stream, with a
 * fresh context per conversation, ending where its `before` names (a page's
 * place, or a live cursor: through it), or where the key's session reads
 * the record now, or at the record's end (the key's cut, when a session
 * resumes it while the page is read). What decides the page is read in the
 * call, before anything is awaited.
 *
 * @returns The history.
 */
export function createActivityHistory(parts: ActivityHistoryParts): ActivityHistory {
  return (key, options) => {
    if (!isSessionKey(key)) throw new TypeError(`${JSON.stringify(key)} is no session key.`);
    const asked = checkedOptions(options);
    let reading: Reading;
    let task: string | undefined;
    try {
      task = asked.task;
      reading = readingAt(parts, key, asked);
    } catch (error) {
      return Promise.reject(error);
    }
    const page =
      task === undefined ? keyPage(parts, reading) : taskPage(parts, reading, task, asked.before);
    return page.finally(() => reading.end.cut?.stop());
  };
}

function checkedOptions(options: unknown): ActivityHistoryOptions {
  if (options === undefined) return {};
  if (typeof options !== 'object' || options === null || Array.isArray(options)) {
    throw new TypeError('The options of history are an object.');
  }
  for (const name of ['before', 'conversation', 'task'] as const) {
    const value = (options as Record<string, unknown>)[name];
    if (value !== undefined && typeof value !== 'string') {
      throw new TypeError(`The option ${name} of history is a text.`);
    }
  }
  return options as ActivityHistoryOptions;
}

/** Decides, in the call, what a page is read from and where it ends. */
function readingAt(
  parts: ActivityHistoryParts,
  key: string,
  asked: ActivityHistoryOptions,
): Reading {
  const record = parts.records.get(key);
  const live = parts.sessions.session(key) !== undefined;
  const sessionConversation = live ? parts.sessions.conversationOf(key) : undefined;
  if (record === undefined && sessionConversation === undefined) {
    throw new CockpitError('unknown-key', `No unit of work has the key ${JSON.stringify(key)}.`, {
      key,
    });
  }
  const scope = [
    ...(record === undefined ? [] : [...record.earlierConversations, record.conversationId]),
  ];
  // A move whose record write is still queued: the session's, then the one the live marker named.
  for (const moved of [sessionConversation, parts.activity.lastBegun(key)]) {
    if (moved !== undefined && !scope.includes(moved)) scope.push(moved);
  }
  const liveConversation = sessionConversation === undefined ? undefined : scope.at(-1);
  if (asked.conversation !== undefined && !scope.includes(asked.conversation)) {
    throw unknownId(asked.conversation);
  }
  const end = endOf(parts, key, scope, asked, live);
  const ending = scope.indexOf(end.conversation);
  const upTo = ending === -1 ? scope : scope.slice(0, ending + 1);
  const only = asked.conversation;
  const conversations = only === undefined ? upTo : upTo.includes(only) ? [only] : [];
  const oldest = scope[0];
  return {
    key,
    directory: record?.directory ?? '.',
    conversations,
    marked: (conversation) => only === undefined && conversation !== oldest,
    end: only !== undefined && only !== end.conversation ? { conversation: only, k: 0 } : end,
    history: record?.history ?? [],
    liveConversation,
    appTurns: new Set(parts.appTurnsOf(key)),
  };
}

/** Where the page ends: see {@link createActivityHistory}. */
function endOf(
  parts: ActivityHistoryParts,
  key: string,
  scope: readonly string[],
  { before, task }: ActivityHistoryOptions,
  live: boolean,
): PageEnd {
  const newest = scope.at(-1) as string;
  if (before === undefined) return readEnd(parts, key, newest, live);
  if (before.startsWith(HISTORY_PLACE)) {
    const place = historyPlace(before);
    if (place === undefined || !scope.includes(place.conversation) || place.task !== task) {
      throw unknownId(before);
    }
    return { conversation: place.conversation, offset: place.offset, k: 0 };
  }
  if (task !== undefined) throw unknownId(before);
  const through = parts.activity.through(key, before);
  if (through === undefined) throw unknownId(before);
  if (through.place === undefined) return readEnd(parts, key, newest, live);
  const { conversation, offset, k } = through.place;
  return offset === undefined ? recordEnd(parts, key, conversation) : { conversation, offset, k };
}

/** The key's read place now, or the record's end when no session of the key reads it. */
function readEnd(parts: ActivityHistoryParts, key: string, newest: string, live: boolean): PageEnd {
  const read = parts.activity.readPlace(key);
  if (live && read?.offset !== undefined) {
    return { conversation: read.conversation, offset: read.offset, k: 0 };
  }
  return recordEnd(parts, key, read?.conversation ?? newest);
}

function recordEnd(parts: ActivityHistoryParts, key: string, conversation: string): PageEnd {
  return { conversation, k: 0, cut: parts.activity.watchCut(key, conversation) };
}

/**
 * A place of history: `h1:<conversation>:<offset>`, `h1:<conversation>:head`
 * (before the conversation's head), or `h1:<conversation>:<task>:<offset>`.
 */
function historyPlace(
  place: string,
): { conversation: string; task?: string; offset: number } | undefined {
  const fields = place.slice(HISTORY_PLACE.length).split(':');
  const offset = fields.at(-1) ?? '';
  if (fields.length === 2 && offset === HEAD && fields[0] !== '') {
    return { conversation: fields[0] as string, offset: CONVERSATION_HEAD };
  }
  if (!DIGITS.test(offset) || fields.some((field) => field === '')) return undefined;
  if (fields.length === 2) return { conversation: fields[0] as string, offset: Number(offset) };
  if (fields.length === 3) {
    return { conversation: fields[0] as string, task: fields[1] as string, offset: Number(offset) };
  }
  return undefined;
}

function placeOf(conversation: string, offset: number, task?: string): string {
  if (task !== undefined) return `${HISTORY_PLACE}${conversation}:${task}:${offset}`;
  return `${HISTORY_PLACE}${conversation}:${offset === CONVERSATION_HEAD ? HEAD : offset}`;
}

function unknownId(id: string): CockpitError {
  return new CockpitError(
    'unknown-id',
    `No conversation or place of the key is ${JSON.stringify(id)}.`,
    {
      id,
    },
  );
}

/** The key's page: its conversations newest first, each one's units, until the page is full. */
async function keyPage(parts: ActivityHistoryParts, reading: Reading): Promise<ActivityPage> {
  const page = pageOf();
  for (const conversation of [...reading.conversations].reverse()) {
    const units = await conversationUnits(parts, reading, conversation);
    const full = page.take(units, (unit) => placeOf(conversation, unit.offset));
    if (full) break;
  }
  return page.done();
}

/** A conversation's units, oldest first, up to the page's end; its head with the oldest. */
async function conversationUnits(
  parts: ActivityHistoryParts,
  reading: Reading,
  conversation: string,
): Promise<Unit[]> {
  const { key, directory, end } = reading;
  const ending = end.conversation === conversation ? end : undefined;
  // Before the conversation's head: nothing of it.
  if (ending?.offset === CONVERSATION_HEAD) return [];
  const record = await parts.readRecord({ key, conversation, directory });
  const mapping = createActivityMapping({
    key,
    conversation,
    sourceOf: ({ turn }) => (turn !== undefined && reading.appTurns.has(turn) ? 'app' : 'terminal'),
    ...(parts.channelKind === undefined ? {} : { channelKind: parts.channelKind }),
  });
  const units: Unit[] = [];
  let firstAt: string | undefined;
  if (record !== undefined) {
    let lastAt = startedAt(reading.history, conversation);
    for await (const entry of entriesBefore(record, ending)) {
      firstAt ??= entry.at;
      lastAt = entry.at ?? lastAt;
      const at = lastAt ?? new Date().toISOString();
      const items = entry.facts.flatMap((fact) => mapping(fact, at));
      const kept =
        ending !== undefined && entry.from === ending.offset ? items.slice(0, ending.k) : items;
      if (kept.length > 0) units.push({ offset: entry.from, items: kept });
    }
  }
  // The live current conversation, not written yet, is not gone: it has its marker alone.
  const gone = record === undefined && conversation !== reading.liveConversation;
  const head = headOf(reading, conversation, gone, firstAt);
  if (head.length === 0) return units;
  const [oldest, ...rest] = units;
  return [{ offset: CONVERSATION_HEAD, items: [...head, ...(oldest?.items ?? [])] }, ...rest];
}

/**
 * A record's entries before a page's end: those that begin before its
 * offset, and the entry at it when the end counts its first items; never
 * one at or past the key's cut, looked at before each entry. Stops before
 * reading past the end.
 */
async function* entriesBefore(
  record: RecordReading,
  ending: PageEnd | undefined,
): AsyncGenerator<RecordEntry> {
  const iterator = record[Symbol.asyncIterator]();
  try {
    for (;;) {
      const next = await iterator.next();
      if (next.done === true) return;
      const entry = next.value;
      const cut = ending?.cut?.from();
      if (cut !== undefined && entry.from >= cut) return;
      if (ending?.offset !== undefined) {
        if (entry.from > ending.offset || (entry.from === ending.offset && ending.k === 0)) return;
        yield entry;
        if (entry.to >= ending.offset && (ending.k === 0 || entry.from === ending.offset)) return;
      } else {
        yield entry;
      }
    }
  } finally {
    await iterator.return?.();
  }
}

/** The marker before a conversation, and its gone item when the agent no longer keeps it. */
function headOf(
  reading: Reading,
  conversation: string,
  gone: boolean,
  firstAt: string | undefined,
): HistoryItem[] {
  const head: HistoryItem[] = [];
  if (reading.marked(conversation)) {
    const first = reading.history.find((entry) => entry.conversationId === conversation);
    const reason = reasonOf(first);
    const at = first?.action === 'started' ? first.at : firstAt;
    head.push({
      type: 'conversation-began',
      key: reading.key,
      conversation,
      reason,
      ...(at === undefined ? {} : { at }),
    });
  }
  if (gone) {
    const entries = reading.history.filter((entry) => entry.conversationId === conversation);
    const from = entries[0]?.at;
    const to = entries.at(-1)?.at;
    head.push({
      type: 'conversation-gone',
      key: reading.key,
      conversation,
      ...(from === undefined ? {} : { from }),
      ...(to === undefined ? {} : { to }),
    });
  }
  return head;
}

/** When the key first worked in a conversation, by its record. */
function startedAt(history: readonly HistoryEntry[], conversation: string): string | undefined {
  return history.find((entry) => entry.conversationId === conversation)?.at;
}

/**
 * A task's page: the task found by its start in the key's conversations,
 * newest first, then its own record read with a fresh context.
 */
async function taskPage(
  parts: ActivityHistoryParts,
  reading: Reading,
  task: string,
  before: string | undefined,
): Promise<ActivityPage> {
  const found = await findTask(parts, reading, task);
  if (found === undefined) return { items: [] };
  const { key, directory } = reading;
  const { conversation, started } = found;
  const record = await parts.readRecord({ key, conversation, task, directory });
  if (record === undefined) return { items: [] };
  const place = before === undefined ? undefined : historyPlace(before);
  if (place !== undefined && place.conversation !== conversation) return { items: [] };
  const ending: PageEnd | undefined =
    place === undefined ? undefined : { conversation, offset: place.offset, k: 0 };
  const mapping = createActivityMapping({
    key,
    conversation,
    sourceOf: () => 'terminal',
    ...(parts.channelKind === undefined ? {} : { channelKind: parts.channelKind }),
  });
  const ofTask = { id: started.id, type: started.type };
  const units: Unit[] = [];
  let lastAt: string | undefined;
  for await (const entry of entriesBefore(record, ending)) {
    lastAt = entry.at ?? lastAt;
    const at = lastAt ?? new Date().toISOString();
    const items = entry.facts.flatMap((fact) =>
      mapping(fact.type === 'channel-called' ? { ...fact, task: ofTask } : fact, at),
    );
    if (items.length > 0) units.push({ offset: entry.from, items });
  }
  const page = pageOf();
  page.take(units, (unit) => placeOf(conversation, unit.offset, task));
  return page.done();
}

/** The conversation whose record tells the task started, newest first, and the task. */
async function findTask(
  parts: ActivityHistoryParts,
  reading: Reading,
  task: string,
): Promise<{ conversation: string; started: BackgroundTask } | undefined> {
  const { key, directory } = reading;
  for (const conversation of [...reading.conversations].reverse()) {
    const record = await parts.readRecord({ key, conversation, directory });
    if (record === undefined) continue;
    for await (const entry of record) {
      const started = entry.facts.find(
        (fact): fact is Extract<ActivityFact, { type: 'task-started' }> =>
          fact.type === 'task-started' && fact.task.id === task,
      );
      if (started !== undefined) return { conversation, started: started.task };
    }
  }
  return undefined;
}

/** A page being filled, newest unit first, within {@link ACTIVITY_PAGE_BYTES}. */
function pageOf() {
  const taken: HistoryItem[][] = [];
  let bytes = 0;
  let oldest: string | undefined;
  let before: string | undefined;
  return {
    /**
     * Takes a conversation's units, newest first, while they fit.
     *
     * @returns `true` once the page is full: a unit did not fit.
     */
    take(units: readonly Unit[], place: (unit: Unit) => string): boolean {
      for (let index = units.length - 1; index >= 0; index -= 1) {
        const unit = units[index] as Unit;
        const size = unit.items.reduce(
          (sum, item) => sum + Buffer.byteLength(JSON.stringify(item)),
          0,
        );
        if (taken.length > 0 && bytes + size > ACTIVITY_PAGE_BYTES) {
          before = oldest;
          return true;
        }
        taken.unshift([...unit.items]);
        bytes += size;
        oldest = place(unit);
      }
      return false;
    },
    done(): ActivityPage {
      const items = taken.flat();
      return before === undefined ? { items } : { items, before };
    },
  };
}
