import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { createHostedCockpit, type HostedCockpit } from '../../src/hosted/index.ts';
import { QUEST } from './channel-client.ts';
import { HttpAgent } from './http-agent.ts';
import { servePage } from './served-page.ts';

/** An app's own site with a hosted cockpit, for a real browser. */
export interface HostedSite {
  readonly origin: string;
  readonly cockpit: HostedCockpit<typeof QUEST>;
  /** An agent of a user's, at a key: of Ann's, unless another is named. */
  agent(key: string, user?: SiteUser): HttpAgent;
  /** Cuts the sockets of every page open, as a network that drops. */
  cutPages(): void;
  close(): Promise<void>;
}

/** Who may sign in. */
const USERS = ['ann', 'bob'] as const;
export type SiteUser = (typeof USERS)[number];

const tokenOf = (user: SiteUser): string => `token-of-${user}`;
const sessionOf = (user: SiteUser): string => `session=of-${user}`;

/** The page's client knows a message by its name and kind: the rest of a declaration is the server's. */
const KINDS = Object.fromEntries(Object.entries(QUEST).map(([name, { kind }]) => [name, { kind }]));

/**
 * A page that follows the requests of its user's agents: it lists each, and
 * answers one when its button is pressed with what was typed.
 */
const PAGE = `<!doctype html>
<html>
  <head><meta charset="utf-8" /></head>
  <body>
    <ul id="requests"></ul>
    <pre id="errors"></pre>
    <script type="module">
      import { createHostedCockpitClient } from '/src/client/index.js';
      const client = createHostedCockpitClient({
        baseUrl: '/cockpit',
        channel: ${JSON.stringify(KINDS)},
      });
      const failed = (error) => {
        document.getElementById('errors').textContent += JSON.stringify(error) + '\\n';
      };
      client.on('error', failed);
      client.channel.follow('ask', ({ id, input }) => {
        const item = document.createElement('li');
        const answer = Object.assign(document.createElement('input'), { ariaLabel: 'Answer' });
        const send = Object.assign(document.createElement('button'), { textContent: 'Send' });
        send.onclick = () =>
          client.channel.respond(id, { answer: answer.value }).then(() => item.remove(), failed);
        item.append(input.question, answer, send);
        document.getElementById('requests').append(item);
      });
    </script>
  </body>
</html>`;

/**
 * Starts an app's server on a free loopback port: its page at `/`, a route
 * that signs a user in with a cookie no script reads (`/sign-in`, Ann;
 * `/sign-in?as=bob`), and both sides of a hosted cockpit.
 */
export async function startHostedSite(): Promise<HostedSite> {
  const server = createServer((request, response) => {
    const url = request.url ?? '/';
    if (url.startsWith('/sign-in')) {
      const user = USERS.find((name) => url.endsWith(`?as=${name}`)) ?? 'ann';
      const cookie = `${sessionOf(user)}; HttpOnly; SameSite=Strict; Path=/`;
      response.writeHead(303, { location: '/', 'set-cookie': cookie }).end();
    } else if (url.startsWith('/cockpit/')) {
      request.url = url.slice('/cockpit'.length);
      cockpit.handle(request, response);
    } else if (url.startsWith('/agent/')) {
      request.url = url.slice('/agent'.length);
      cockpit.handleAgent(request, response);
    } else void servePage(request, response, PAGE);
  });
  const sockets = new Set<Duplex>();
  server.on('upgrade', (request, socket, head) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    request.url = request.url?.slice('/cockpit'.length);
    cockpit.upgrade(request, socket, head);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;
  const cockpit = createHostedCockpit({
    name: 'quest',
    channel: QUEST,
    authenticate: (token) => USERS.find((user) => token === tokenOf(user)),
    browserUser: ({ headers }) => USERS.find((user) => headers.cookie === sessionOf(user)),
    origins: [origin],
  });
  return {
    origin,
    cockpit,
    agent: (key, user = 'ann') => new HttpAgent(port, `/agent/${key}`, tokenOf(user)),
    cutPages() {
      for (const socket of sockets) socket.destroy();
    },
    async close() {
      await cockpit.close();
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };
}
