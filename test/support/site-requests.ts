import type { IncomingMessage, ServerResponse } from 'node:http';
import { callRefOf } from '../../src/shared/call-ref.ts';
import { noteState } from './timeline.ts';

/**
 * The requests a hosted cockpit's site is sent, read beside the cockpit: what
 * each asks and is answered, whose it is, when it came and was done with. One
 * can be cut, or its answer in place of being sent.
 */

/** Whose a bearer is; its text is never told. */
export type Bearer = 'none' | 'no-token' | 'first' | 'second' | 'unknown';

/** A request as the site saw it, its later fields filled in as it goes on. */
export interface SiteRequest {
  /** Its place among the site's requests, from 1. */
  readonly number: number;
  /** When it came, on the machine's clock. */
  readonly at: number;
  /** The agent the user started comes by TLS; another agent of theirs, the test's, does not. */
  readonly by: "the user's agent" | 'another agent';
  readonly method: string;
  readonly path: string;
  readonly bearer: Bearer;
  /** The connection's id, once it has one. */
  readonly session: string | undefined;
  /** What it asks, by its JSON-RPC method, or that it answers a ping; none until its body is read. */
  readonly asks?: string;
  readonly id?: unknown;
  /** The tool it calls, and with what. */
  readonly tool?: string;
  readonly arguments?: Readonly<Record<string, unknown>>;
  /** The model's use of the tool the call is made for, by the id its transcript has it under. */
  readonly use?: string;
  /** The pings sent on it: each ping's id, and the request that answered it. */
  readonly pings: readonly { readonly id: unknown; readonly answeredBy?: SiteRequest }[];
  /** The text its call was answered with, as the cockpit wrote it, delivered or cut. */
  readonly answer?: string;
  /** When that answer was written. */
  readonly answeredAt?: number;
  /** That answer is a tool error: what was asked is not done. */
  readonly refused?: true;
  /** Its answer's connection was cut by the test. */
  readonly cut?: true;
  readonly status?: number;
  /** When its connection was done with it; none while it is open. */
  readonly endedAt?: number;
}

/** The requests of a site, as they come. */
export interface SiteRequests {
  /** Every request, in the order they came. */
  readonly all: readonly SiteRequest[];
  /** The calls of a tool the user's agent has open now. */
  openCalls(): readonly SiteRequest[];
  /** Records a request from here on, whoever serves it afterwards. */
  watch(request: IncomingMessage, response: ServerResponse, by: SiteRequest['by']): void;
  /** Destroys a request's connection. */
  cut(request: SiteRequest): void;
  /** Destroys, once, the connection of the user's agent's next call of a tool that is answered with no error, in place of the answer. */
  cutTheNextAnswerOf(tool: string): void;
}

type Writable<Thing> = { -readonly [Name in keyof Thing]: Thing[Name] };
/** A request as the site fills it in. */
type Seen = Writable<Omit<SiteRequest, 'pings'>> & {
  readonly pings: { id: unknown; answeredBy?: SiteRequest }[];
};

/** The JSON messages of a piece of an answer: an event stream's, or the one it is. */
function messagesIn(piece: unknown): Record<string, unknown>[] {
  const text = typeof piece === 'string' || Buffer.isBuffer(piece) ? String(piece) : '';
  const events = text.split('\n').filter((line) => line.startsWith('data: '));
  const messages = events.length > 0 ? events.map((line) => line.slice('data: '.length)) : [text];
  return messages.flatMap((message) => {
    try {
      const parsed: unknown = JSON.parse(message);
      return typeof parsed === 'object' && parsed !== null
        ? [parsed as Record<string, unknown>]
        : [];
    } catch {
      return [];
    }
  });
}

/** The text a call's result holds, and whether it is a tool error; none of a message that is no call's result. */
function resultOf({
  result,
}: Record<string, unknown>): { text: string; isError: boolean } | undefined {
  const { content, isError } = (result ?? {}) as {
    content?: readonly { readonly text?: unknown }[];
    isError?: unknown;
  };
  if (content === undefined) return undefined;
  return { text: content.map(({ text }) => String(text)).join(''), isError: isError === true };
}

/**
 * Makes the record of a site's requests, empty.
 *
 * @param bearerOf - Tells whose a request's bearer is.
 */
export function siteRequests(bearerOf: (request: IncomingMessage) => Bearer): SiteRequests {
  const requests: Seen[] = [];
  const connections = new Map<SiteRequest, IncomingMessage['socket']>();
  let answerToCut: string | undefined;

  /** Reads what a request asks beside the cockpit, which reads its body itself. */
  function watchBody(request: IncomingMessage, seen: Seen): void {
    const chunks: Buffer[] = [];
    const push = request.push.bind(request);
    request.push = (chunk: unknown, encoding?: BufferEncoding) => {
      if (chunk === null) read();
      else chunks.push(Buffer.from(chunk as Buffer));
      return push(chunk, encoding);
    };
    function read(): void {
      const [message] = messagesIn(Buffer.concat(chunks));
      if (message === undefined) return;
      const params = (message.params ?? {}) as {
        name?: string;
        arguments?: object;
        _meta?: Record<string, unknown>;
      };
      const use = callRefOf(params._meta ?? {});
      if (use !== undefined) seen.use = use;
      seen.id = message.id;
      seen.asks = typeof message.method === 'string' ? message.method : 'answers a ping';
      if (params.name !== undefined) seen.tool = params.name;
      if (params.arguments !== undefined) seen.arguments = { ...params.arguments };
      noteState('site', `${seen.number} ${seen.by}: ${seen.asks} ${seen.tool ?? ''}`);
      if ('result' in message) {
        const ping = requests.flatMap(({ pings }) => pings).find(({ id }) => id === message.id);
        if (ping !== undefined) ping.answeredBy = seen;
      }
    }
  }

  /** Reads what a request is answered, and cuts it when the test asked for it. */
  function watchAnswer(request: IncomingMessage, response: ServerResponse, seen: Seen): void {
    /** Whether the connection was cut in place of this piece. */
    const isCut = (piece: unknown): boolean => {
      for (const message of messagesIn(piece)) {
        if (message.method === 'ping') seen.pings.push({ id: message.id });
        const given = seen.asks === 'tools/call' ? resultOf(message) : undefined;
        if (given === undefined) continue;
        seen.answer = given.text;
        seen.answeredAt = Date.now();
        if (given.isError) seen.refused = true;
        if (given.isError || seen.by !== "the user's agent" || seen.tool !== answerToCut) continue;
        answerToCut = undefined;
        seen.cut = true;
        request.socket.destroy();
        return true;
      }
      return false;
    };
    const write = response.write.bind(response) as (...given: unknown[]) => boolean;
    const end = response.end.bind(response) as (...given: unknown[]) => ServerResponse;
    response.write = (...given: unknown[]) => (isCut(given[0]) ? true : write(...given));
    response.end = (...given: unknown[]) => (isCut(given[0]) ? response : end(...given));
  }

  return {
    all: requests,
    openCalls: () =>
      requests.filter(
        ({ by, asks, endedAt }) =>
          by === "the user's agent" && asks === 'tools/call' && endedAt === undefined,
      ),
    watch(request, response, by) {
      const session = request.headers['mcp-session-id'];
      const seen: Seen = {
        number: requests.length + 1,
        at: Date.now(),
        by,
        method: request.method ?? '',
        path: request.url ?? '/',
        bearer: bearerOf(request),
        session: typeof session === 'string' ? session : undefined,
        pings: [],
      };
      requests.push(seen);
      connections.set(seen, request.socket);
      response.on('close', () => {
        if (response.headersSent) seen.status = response.statusCode;
        seen.endedAt = Date.now();
        noteState(
          'site',
          `${seen.number} over: ${seen.cut ? 'cut' : (seen.status ?? 'unanswered')}`,
        );
      });
      watchBody(request, seen);
      watchAnswer(request, response, seen);
    },
    cut(request) {
      const seen = requests.find((each) => each === request);
      if (seen !== undefined) seen.cut = true;
      connections.get(request)?.destroy();
    },
    cutTheNextAnswerOf(tool) {
      answerToCut = tool;
    },
  };
}
