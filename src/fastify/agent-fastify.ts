import type { IncomingMessage, ServerResponse } from 'node:http';
import type { FastifyPluginAsync } from 'fastify';
import { serveUnderPrefix } from './mounted.js';

/**
 * Mounts a hosted cockpit's endpoint of the agents on a Fastify server,
 * under the prefix it is registered with:
 * `app.register(agentFastify(cockpit), { prefix: '/agent' })`. Wiring only:
 * every request under the prefix goes to `cockpit.handleAgent`, its body
 * unread, the prefix removed from the URL, so that an agent's address is
 * `<prefix>/<key>`.
 *
 * @param cockpit - The cockpit, as `createHostedCockpit` gave it.
 * @returns The plugin to register.
 */
export function agentFastify(cockpit: {
  handleAgent(request: IncomingMessage, response: ServerResponse): void;
}): FastifyPluginAsync {
  return async (fastify) =>
    serveUnderPrefix(fastify, (request, response) => cockpit.handleAgent(request, response));
}
