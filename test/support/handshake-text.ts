import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { WIRE_SUBPROTOCOL } from '../../src/shared/wire.ts';

/** What the app's server does with a request and with an upgrade. */
export interface ServedApp {
  handle(request: IncomingMessage, response: ServerResponse): void;
  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void;
}

/**
 * A request and a WebSocket handshake as bytes, for a test that writes them
 * by hand, and the answer read back.
 */

/** The answer to a handshake. */
export interface HandshakeAnswer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  /** Its JSON, or its text; `undefined` for none. */
  readonly body: unknown;
}

/** The head and the body of an answer written on a connection; nothing until both came whole. */
export function answerIn(bytes: readonly Buffer[]): HandshakeAnswer | undefined {
  const text = Buffer.concat(bytes).toString('utf8');
  const end = text.indexOf('\r\n\r\n');
  if (end === -1) return undefined;
  const [line = '', ...lines] = text.slice(0, end).split('\r\n');
  const headers = Object.fromEntries(
    lines.map((each) => {
      const colon = each.indexOf(':');
      return [each.slice(0, colon).toLowerCase(), each.slice(colon + 1).trim()];
    }),
  );
  const status = Number(line.split(' ')[1]);
  const body = status === 101 ? '' : text.slice(end + 4);
  if (Buffer.byteLength(body) < Number(headers['content-length'] ?? 0)) return undefined;
  return { status, headers, body: body === '' ? undefined : jsonOr(body) };
}

function jsonOr(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** The head a browser sends to open a socket, as text. */
export function handshakeText(
  path: string,
  headers: Readonly<Record<string, string | undefined>>,
  method = 'GET',
): string {
  const lines = Object.entries(headers).flatMap(([name, value]) =>
    value === undefined ? [] : [`${name}: ${value}`],
  );
  return `${[`${method} ${path} HTTP/1.1`, ...lines].join('\r\n')}\r\n\r\n`;
}

/** The headers a browser opens a socket of the wire with, but its `Host`, its `Origin` and its cookie. */
export const HANDSHAKE = {
  connection: 'Upgrade',
  upgrade: 'websocket',
  'sec-websocket-version': '13',
  'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
  'sec-websocket-protocol': WIRE_SUBPROTOCOL,
} as const;
