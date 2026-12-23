import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

/** What a mount serves pages with: a cockpit, of sessions or hosted, whatever its declaration. */
export interface MountedCockpit {
  /** Serves an HTTP request, the mount's prefix removed from its URL, its body unread. */
  handle(request: IncomingMessage, response: ServerResponse): void;
  /** Serves a WebSocket upgrade, the mount's prefix removed from its URL. */
  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void;
}

/**
 * Hands every request under the prefix a plugin is registered with to a
 * handler of Node's objects, as it came but for the prefix, removed from
 * its URL.
 *
 * @param fastify - The plugin's own instance.
 * @param handle - The handler, which reads the body and answers.
 */
export function serveUnderPrefix(
  fastify: FastifyInstance,
  handle: (request: IncomingMessage, response: ServerResponse) => void,
): void {
  const { prefix } = fastify;
  // The handler reads the body itself: no parser of Fastify's may take it first.
  fastify.removeAllContentTypeParsers();
  fastify.addContentTypeParser('*', (_request, _payload, done) => done(null));
  const serve = (request: FastifyRequest, reply: FastifyReply): void => {
    reply.hijack();
    request.raw.url = underPrefix(request.raw.url ?? '', prefix) ?? '/';
    handle(request.raw, reply.raw);
  };
  fastify.all('/', serve);
  fastify.all('/*', serve);
}

/**
 * The URL below a prefix, as a cockpit's handlers take it.
 *
 * @param url - The URL, as Node gave it.
 * @param prefix - The prefix.
 * @returns The rest, from its slash; `undefined` for a URL that is not under the prefix.
 */
export function underPrefix(url: string, prefix: string): string | undefined {
  if (!url.startsWith(prefix)) return undefined;
  const rest = url.slice(prefix.length);
  if (rest === '' || rest.startsWith('?')) return `/${rest}`;
  return rest.startsWith('/') ? rest : undefined;
}
