# agent-cockpit

Drive coding agents, in their real terminal UI, from your app's own web UI.

`@duongtdn/agent-cockpit` is a library for a Node app's server and its browser
code. The coding agent does the work; the cockpit starts, resumes, watches and
steers its sessions, carries the app's typed messages and the work it hands to
the agent, and gives the app a framework-free client and, when the app wants
one, a live terminal mounted in its page. It ships no web UI of its own. It
works through drivers; Claude Code is the first.

It has two modes. In **local mode** the app runs on a person's own machine, and
the cockpit starts the agent there. In **hosted mode** the app is a site with
many users: each runs their own agent, on their own machine and with their own
login, and connects it to the site, which hands it work and starts nothing on
that machine. [Which mode](docs/guide.md#which-mode) compares them.

## What it does

In local mode:

- **[Jobs](docs/guide.md#jobs)**: the app declares what the agent can be
  asked to do; its page draws a launcher form from each job's description
  and choices.
- **[Units of work](docs/guide.md#units-of-work)**: a run, a send, an open
  or a fresh start of a key's session, its conversation resumed in every
  state, its record kept across restarts, the person's half-typed draft
  kept when a prompt is typed ([run, send and open](docs/guide.md#run-send-and-open)).
- **[Sessions and their states](docs/guide.md#sessions-and-their-five-states)**,
  followed live from the app's server or its page; the app
  [interrupts, ends and removes](docs/guide.md#interrupt-end-and-remove)
  them, and idle sessions end after a timeout.
- **[The terminal](docs/guide.md#the-terminal)**: the agent's real TUI,
  mounted in the app's page.
- **[Asks](docs/guide.md#asks)**: the agent's permissions, questions, plans
  to approve and its MCP servers' input requests, several at once and a
  background task's too, followed on the app's server or its page and
  answered there or in the terminal, the first answer winning; "Allow for
  the session" is never wider than the call, a form's values are checked
  against it, and a task's ask is held for the app until a terminal
  attaches.
- **[The channel](docs/guide.md#the-channel)**: the app's messages reach
  the agent as tools of the cockpit's own MCP server: notices the app is
  told of, requests the agent waits on until the app answers, settled by
  an interrupt or the session's end, and
  [assignments](docs/guide.md#assignments): work the app's server hands an
  agent that waits for it, queued while the agent is busy, cancelled when
  the person says so, its result checked against the app's schema, with
  the agent's place in the loop told to the page; a denied channel is
  reported on the session.
- **[The activity stream](docs/guide.md#the-activity-stream)**: what each
  session does, as events an app follows live from its server or its page,
  across a dropped connection, and read back from the agent's own record
  as history.
- **[The one-shot call](docs/guide.md#the-one-shot-call)**: the app's server
  calls the agent once, headless, for text or an object its schema checks,
  with no session.
- **Access and confinement**: the cockpit serves the loopback by default,
  with a token from the app's link, and the app may open it beyond the
  machine with its own `authorize` ([security](docs/security.md)); every
  session's settings keep the agent from the cockpit's files, the app's
  port and the files the cockpit can name that would start code at its
  next launch.
- **[The Claude Code driver](docs/guide.md#the-claude-code-driver)**: its
  options (mode, rules, model, plugin, sources of settings, the sandbox), a
  job's own driver part, the agent's version checked before each launch,
  start-up dialogs, failed turns, background tasks and compaction.

In hosted mode, the channel alone:

- **[Hosted: your users' own agents](docs/guide.md#hosted-your-users-own-agents)**:
  the same declaration, notices, requests and assignments, over the site's own
  users. An agent connects with a token the site gave its user, a page follows
  with the site's cookie and is told of its own user's agents alone, and
  `claudeCodeSetup` gives the commands by which a user connects their Claude
  Code. Accounts, tokens and TLS are the site's:
  [what the app must do itself](docs/security.md#hosted-mode-what-it-guards-and-what-the-app-must-do-itself).

This project is not affiliated with or endorsed by Anthropic. "Claude Code"
names the agent the first driver drives.

## What a machine needs

In local mode:

- Linux (WSL2 included), with tmux 3.2a or later.
- Node 22 or later.
- Only for an app that mounts a terminal, and only on Linux and WSL: a
  C/C++ toolchain, `make` and Python 3, to compile `node-pty`, which that
  app installs. An app with no terminal needs none of them.
- The coding agent, installed and logged in: Claude Code for the first
  driver, at a version within its tested range
  ([docs/machines.md](docs/machines.md#the-agents-tested-range)) or newer.
- For the agent's sandbox, which the person turns on in their own settings
  or the app asks for: `bubblewrap` and `socat`, and user namespaces.

In hosted mode the site's server needs Node 22 or later and nothing else of
these; each user's machine, Claude Code and a shell of Linux, macOS or WSL.

[docs/machines.md](docs/machines.md) has the details, and how to check each.

## Installing

```sh
npm install @duongtdn/agent-cockpit zod fastify node-pty
```

zod 4 is a peer dependency. Fastify is an optional one, for apps that mount
the cockpit with the Fastify adapter, as the page below does. `node-pty` is
an optional one too, for apps that mount a terminal, as the page below
does: the cockpit loads it as it starts, and refuses to start
(`terminal-unavailable`) when it cannot. On Linux and WSL npm compiles it
as it installs; with pnpm, allow its build script (`pnpm approve-builds`).
An app that mounts no terminal leaves `node-pty` out and sets
`terminal: 'off'` in `createCockpit`'s options: it installs with no build
tools. [docs/machines.md](docs/machines.md#installing-on-linux) has the
details. A hosted site leaves it out too.

## A first working page

This is local mode; a site starts from
[the guide's hosted section](docs/guide.md#hosted-your-users-own-agents).

Three files in an empty folder, with the packages above installed and
`"type": "module"` in its `package.json`: a server that mounts the cockpit
and offers one job, a page that runs it and shows the session's state and
its terminal.

`server.js`:

```js
import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCockpit } from '@duongtdn/agent-cockpit';
import { claudeCode } from '@duongtdn/agent-cockpit/claude-code';
import { cockpitFastify } from '@duongtdn/agent-cockpit/fastify';
import Fastify from 'fastify';
import { z } from 'zod';

const cockpit = await createCockpit({
  name: 'first-page',
  directory: process.cwd(), // where the agent works
  driver: claudeCode(),
  jobs: [
    {
      id: 'hello',
      title: 'Say hello',
      args: z.object({}),
      key: () => 'hello',
      prompt: () => 'Say hello, and say in one sentence what this folder holds.',
    },
  ],
});

// The page's files, and the browser modules it imports, as the packages built them.
const here = import.meta.dirname;
const built = dirname(
  dirname(fileURLToPath(import.meta.resolve('@duongtdn/agent-cockpit/client'))),
);
const fromCockpit = createRequire(import.meta.resolve('@duongtdn/agent-cockpit/terminal'));
const packageOf = (name) => dirname(fromCockpit.resolve(`${name}/package.json`));
const files = new Map([
  ['/', join(here, 'index.html')],
  ['/page.js', join(here, 'page.js')],
  ['/modules/xterm/xterm.css', join(packageOf('@xterm/xterm'), 'css', 'xterm.css')],
  ['/modules/xterm/xterm.mjs', join(packageOf('@xterm/xterm'), 'lib', 'xterm.mjs')],
  ['/modules/addon-fit/addon-fit.mjs', join(packageOf('@xterm/addon-fit'), 'lib', 'addon-fit.mjs')],
]);
for (const folder of ['client', 'terminal', 'shared']) {
  for (const file of await readdir(join(built, folder))) {
    if (file.endsWith('.js'))
      files.set(`/modules/agent-cockpit/${folder}/${file}`, join(built, folder, file));
  }
}
const types = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
};

const app = Fastify();
await app.register(cockpitFastify(cockpit), { prefix: '/cockpit' });
for (const [path, file] of files) {
  app.get(path, async (_request, reply) =>
    reply.type(types[extname(file)]).send(await readFile(file)),
  );
}
await app.listen({ host: '127.0.0.1', port: 4310 });
console.log(`Open ${cockpit.link('http://127.0.0.1:4310/')}`);

process.once('SIGINT', async () => {
  await cockpit.close(); // first: it closes the page's WebSockets; the sessions go on in tmux
  await app.close();
});
```

`index.html`:

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>A first page</title>
    <link rel="stylesheet" href="/modules/xterm/xterm.css" />
    <script type="importmap">
      {
        "imports": {
          "@duongtdn/agent-cockpit/client": "/modules/agent-cockpit/client/index.js",
          "@duongtdn/agent-cockpit/terminal": "/modules/agent-cockpit/terminal/index.js",
          "@xterm/xterm": "/modules/xterm/xterm.mjs",
          "@xterm/addon-fit": "/modules/addon-fit/addon-fit.mjs"
        }
      }
    </script>
    <script type="module" src="/page.js"></script>
  </head>
  <body>
    <button id="run" type="button">Say hello</button>
    <p id="state">Connecting…</p>
    <div id="terminal" style="height: 24rem"></div>
  </body>
</html>
```

`page.js`:

```js
import { createCockpitClient } from '@duongtdn/agent-cockpit/client';
import { mountTerminal } from '@duongtdn/agent-cockpit/terminal';

const client = createCockpitClient({ baseUrl: '/cockpit' }); // takes the token from the link
const state = document.getElementById('state');
let terminal;

client.on('error', (error) => {
  state.textContent = `Not connected (${error.code}): open the link the server printed.`;
});
client.sessions.follow((sessions) => {
  const session = sessions.find(({ key }) => key === 'hello');
  state.textContent = session === undefined ? 'No session yet.' : `hello: ${session.state}`;
});

document.getElementById('run').addEventListener('click', async () => {
  await client.run('hello', {});
  terminal ??= mountTerminal(document.getElementById('terminal'), 'hello', { baseUrl: '/cockpit' });
});
```

Run `node server.js` in that folder and open the link it prints. Press
_Say hello_: the state goes `starting`, `busy`, then `idle`, and the
terminal shows the agent's own TUI with its answer; type in it as in any
terminal. The first time the agent runs in a folder it does not trust yet,
it asks first: the state is `waiting`, and the terminal shows its dialog
with "No, exit" selected, which Enter would take, ending the session. Pick
"Yes, I trust this folder" (Down, then Enter), and the agent takes the
prompt. Stop the server with Ctrl+C: the session goes on in tmux.

[docs/guide.md](docs/guide.md#getting-started) goes through the same
calls, says what each does, and shows the server on a plain `node:http`
server.
[examples/jobs-console](examples/jobs-console/DEMO.md) is a whole app: a
Fastify app that mounts the cockpit, offers four jobs and prints its link,
and a page in plain JavaScript that draws a launcher form for each job,
runs, opens and starts afresh, follows the sessions and mounts a terminal.
It runs with no login against a scripted API.
[examples/translate-and-access](examples/translate-and-access/DEMO.md) shows
access: the link and its token, the app's own API checking it, a page of
the network refused, then served once the app opens itself with
`authorize`, the app's routes that change something refusing pages of
other origins, the terminal kept to the machine, and the token renewed;
and a translation through a route of the app's own that makes a one-shot
call, its cost shown.
[examples/asks-on-page](examples/asks-on-page/DEMO.md) shows the agent's
asks on a page with no terminal: each permission the agent asks, with its
tool, input and description, answered Allow, Allow for the session or Deny
with a message; one only the terminal can answer, shown as such; and every
ask settled, with what settled it.
[examples/house-design](examples/house-design/DEMO.md) shows the channel:
a model the agent publishes, drawn on the page; a review the agent waits
for, answered there; and a review asked for later, which the app's own
route sends as a prompt that resumes the session.
[examples/study-desk](examples/study-desk/DEMO.md) shows assignments: a page
that hands the agent a question to answer or an attempt to check through
the app's own routes, the line with each one's state, place and result, a
cancel, the agent's presence, and the agent's own question answered within
an assignment. Its second server is
[an app's own site](examples/study-desk/DEMO.md#as-an-apps-own-site), in hosted
mode: two users sign in, each connects a Claude Code by the commands their page
shows, and neither sees the other's work.

## Documents

- [docs/guide.md](docs/guide.md) — the concepts an app meets.
- [docs/api.md](docs/api.md) — the reference: every entry point, export and
  error code.
- [docs/security.md](docs/security.md) — whom the cockpit defends against,
  opening beyond loopback, the token, answering asks, what the agent is kept
  from in each permission mode, and what an app must do itself, a hosted one
  above all.
- [docs/machines.md](docs/machines.md) — supported platforms and versions,
  the agent's tested range, and how a release sets it.
- [CHANGELOG.md](CHANGELOG.md) — what changed, release by release.

## Working on the cockpit

```sh
pnpm install
pnpm check      # the whole regression: typecheck, lint, tests, build, pack; before a push
pnpm test:smoke # CI's sanity check: the main journeys once each
COCKPIT_LIVE_TOKEN=<token> pnpm test:live   # the live suite, on the real model: by hand only
```

The tests need tmux 3.2a or later and Node 22.18 or later. Some run the real
Claude Code, a development dependency at one exact version, against a
scripted API on the machine itself: they need no login, send nothing to
Anthropic, and leave the person's own Claude Code and its configuration
alone. [CLAUDE.md](CLAUDE.md) has the conventions.

## License

MIT — see [LICENSE](LICENSE).
