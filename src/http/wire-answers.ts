import type { ServerResponse } from 'node:http';
import type { z } from 'zod';
import {
  CockpitError,
  type CockpitErrorCode,
  isCockpitError,
  issuesOf,
} from '../shared/cockpit-error.js';
import { type ErrorResponse, RETRY_AFTER_SECONDS, type RetryResponse } from '../shared/wire.js';

/**
 * The HTTP status that carries each code on the wire. The client reads the
 * error from the body alone, its code and fields, so the status is for
 * what stands between — logs, proxies, a developer's network panel — and says the
 * kind of failure in HTTP's terms:
 *
 * - 400: the request does not fit (its arguments, its answer, its prompt);
 * - 401: it carries no proof that it is the person's browser, or the app
 *   knows no user of it;
 * - 403: the request checks refuse it whatever it carries;
 * - 404: it names nothing the cockpit has (a job, a key, an id);
 * - 409: the state of the unit of work refuses it;
 * - 502: the agent, or the model's API, failed to do it (the one-shot
 *   call's failures included);
 * - 503: the machine cannot run it now (no agent, the cap reached, no
 *   port of the app's known, no sandbox where the app asked for one);
 * - 504: the agent did not confirm it in time;
 * - 500: a code no request can raise (creating the cockpit, the
 *   client's own), should one ever reach the wire.
 *
 * A record over every code, so that a new code cannot be left out.
 */
export const STATUS_OF_CODE: Readonly<Record<CockpitErrorCode, number>> = {
  'invalid-options': 500,
  'unsupported-machine': 500,
  'cockpit-locked': 500,
  'host-unavailable': 500,
  'terminal-unavailable': 500,
  'unknown-job': 404,
  'invalid-arguments': 400,
  'not-a-choice': 400,
  'folder-outside-app': 400,
  'folder-changed': 409,
  'unknown-key': 404,
  'wrong-state': 409,
  'prompt-not-taken': 409,
  'prompt-too-long': 400,
  'interrupt-unconfirmed': 504,
  'agent-not-found': 503,
  'agent-too-old': 503,
  unobservable: 502,
  'session-cap-reached': 503,
  'no-app-port': 503,
  'sandbox-unavailable': 503,
  'unknown-id': 404,
  'already-settled': 409,
  'terminal-only': 409,
  'invalid-answer': 400,
  // No route assigns: only the app's own server can raise these three.
  'agent-absent': 500,
  'line-full': 500,
  'invalid-input': 500,
  'not-logged-in': 502,
  'model-unavailable': 502,
  'invalid-output': 502,
  'api-error': 502,
  aborted: 500,
  refused: 403,
  'no-token': 401,
  'no-user': 401,
  unreachable: 500,
  'internal-failure': 500,
};

/** An answer to a browser, before it is written: a status and a body. */
export interface WireAnswer {
  readonly status: number;
  /** JSON; absent for an answer with no body. */
  readonly body?: string;
  readonly headers?: Readonly<Record<string, string>>;
}

/** The answer to a request that is not served because the cockpit is closed. */
export const CLOSED: WireAnswer = { status: 503 };

/**
 * The answer to a request that is to be made again, and checked afresh: no
 * verdict of the checks, which may admit it now. The client makes it again,
 * its streams reconnect. Told apart from an error by its body.
 */
export const COME_AGAIN: WireAnswer = {
  status: 503,
  headers: { 'retry-after': String(RETRY_AFTER_SECONDS) },
  body: JSON.stringify({ retry: true } satisfies RetryResponse),
};

/** The answer to a plain request to a WebSocket's path. */
export const UPGRADE_REQUIRED: WireAnswer = { status: 426, headers: { upgrade: 'websocket' } };

/** The answer to an operation done that gives nothing. */
export const NO_CONTENT: WireAnswer = { status: 204 };

/**
 * The answer that carries what an operation gives.
 *
 * @param value - What it gives.
 */
export function json(value: unknown): WireAnswer {
  return { status: 200, body: JSON.stringify(value) };
}

/**
 * Reads a request's body as its route takes it; one that does not fit is
 * refused as the operation's arguments are.
 *
 * @param text - The body.
 * @param shape - What the route takes.
 * @returns The body, read.
 * @throws `CockpitError` `invalid-arguments`, with each issue.
 */
export function bodyOf<Body>(text: string, shape: z.ZodType<Body>): Body {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  const parsed = shape.safeParse(body);
  if (parsed.success) return parsed.data;
  throw new CockpitError('invalid-arguments', 'The request’s body does not fit.', {
    issues: issuesOf(parsed.error.issues),
  });
}

/**
 * Gives the answer that carries a failure: a `CockpitError` with its
 * status and its JSON (an {@link ErrorResponse}); anything else — a bug, or
 * a failure no code names, such as a session an earlier run left on the
 * host — as 500 with no body, so that nothing of the server's inside
 * reaches the browser.
 *
 * @param error - What the operation threw.
 */
export function answerOfFailure(error: unknown): WireAnswer {
  if (!isCockpitError(error)) return { status: 500 };
  return errorAnswer(error);
}

/** The answer that carries a `CockpitError`. */
export function errorAnswer(error: CockpitError): WireAnswer {
  const body: ErrorResponse = { error: error.toJSON() as unknown as ErrorResponse['error'] };
  return { status: STATUS_OF_CODE[error.code], body: JSON.stringify(body) };
}

/**
 * Writes an answer to an HTTP request. Nothing the cockpit answers may be
 * kept by a cache: it tells what stands now.
 */
export function writeAnswer(response: ServerResponse, answer: WireAnswer): void {
  response.writeHead(answer.status, headersOf(answer)).end(answer.body);
}

/**
 * The headers of an answer after which its connection ends: a handshake
 * refused, or a request refused before the end of its body.
 *
 * @param answer - The answer.
 */
export function closingHeadersOf(answer: WireAnswer): Record<string, string> {
  return {
    ...headersOf(answer),
    connection: 'close',
    'content-length': String(Buffer.byteLength(answer.body ?? '')),
  };
}

/** The headers every answer is written with, its own among them. */
function headersOf(answer: WireAnswer): Record<string, string> {
  return {
    'cache-control': 'no-store',
    ...(answer.body === undefined ? {} : { 'content-type': 'application/json' }),
    ...answer.headers,
  };
}
