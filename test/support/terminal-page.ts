import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { servePage } from './served-page.ts';

/**
 * A page that mounts a session's terminal, as an app's page would, served to
 * a real browser from the cockpit's own source: the browser modules have
 * their types stripped (Node's own stripping: no bundler), xterm.js comes
 * from the package's ESM build through an import map, and its style sheet
 * is linked. The page reads `baseUrl` and `key` from its query and keeps, on
 * `window`, the mounted terminal (`terminal`), every status it gave
 * (`statuses`) and every error, as JSON (`errors`).
 */
export interface TerminalPage {
  /** The page's address for a mount; the fragment carries the app's token. */
  url(options: { baseUrl: string; key: string; token: string }): string;
  /** Stops serving. */
  close(): Promise<void>;
}

const PAGE = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <link rel="stylesheet" href="/node_modules/@xterm/xterm/css/xterm.css" />
    <style>
      body { margin: 0; }
      #terminal { width: 800px; height: 400px; }
    </style>
    <script type="importmap">
      {
        "imports": {
          "@xterm/xterm": "/node_modules/@xterm/xterm/lib/xterm.mjs",
          "@xterm/addon-fit": "/node_modules/@xterm/addon-fit/lib/addon-fit.mjs"
        }
      }
    </script>
  </head>
  <body>
    <div id="terminal"></div>
    <script type="module">
      import { mountTerminal } from '/src/terminal/index.js';
      const query = new URLSearchParams(location.search);
      window.statuses = [];
      window.terminal = mountTerminal(document.getElementById('terminal'), query.get('key'), {
        baseUrl: query.get('baseUrl'),
      });
      window.terminal.on('status', (status) => window.statuses.push(status));
      window.errors = [];
      window.terminal.on('error', (error) => window.errors.push(error.toJSON()));
    </script>
  </body>
</html>`;

/** The files the page may load beside the client's: the terminal's source and xterm.js's builds. */
const SERVED =
  /^\/(src\/terminal\/[a-z-]+\.js|node_modules\/@xterm\/[a-z-]+\/(lib\/[a-z-]+\.mjs|css\/xterm\.css))$/;

/**
 * Serves the page and the files it loads, as an app's server serves its
 * pages: alone ({@link startTerminalPage}), or beside a mounted wire.
 */
export function serveTerminalPage(request: IncomingMessage, response: ServerResponse): void {
  void servePage(request, response, PAGE, SERVED);
}

/** The page's address on an origin; the fragment carries the app's token. */
export function terminalPageUrl(
  origin: string,
  { baseUrl, key, token }: { baseUrl: string; key: string; token: string },
): string {
  return `${origin}/?${new URLSearchParams({ baseUrl, key })}#cockpit=${token}`;
}

/** Starts serving a {@link TerminalPage} on a free loopback port. */
export async function startTerminalPage(): Promise<TerminalPage> {
  const server = createServer(serveTerminalPage);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    url: (options) => terminalPageUrl(`http://127.0.0.1:${port}`, options),
    close: async () => {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };
}
