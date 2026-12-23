# Guide

The concepts an app meets when it uses `@duongtdn/agent-cockpit`. For the
exact names and types, read the [API reference](api.md).

Everything this guide describes is built. The README's
[first working page](../README.md#a-first-working-page) is the shortest
app that runs; "Getting started" below says what its calls do and what it
does not show. [examples/jobs-console](../examples/jobs-console/DEMO.md) is
a whole app that does what this guide shows;
[examples/translate-and-access](../examples/translate-and-access/DEMO.md)
shows access, and a one-shot call through a route of the app's own;
[examples/asks-on-page](../examples/asks-on-page/DEMO.md) shows the agent's
asks answered on a page;
[examples/house-design](../examples/house-design/DEMO.md) shows the channel;
[examples/study-desk](../examples/study-desk/DEMO.md) shows assignments,
work the app hands the agent, and, by its second server, a site whose users
connect agents of their own.

An app runs in one of two modes. A tool that a person runs on their own
machine starts the agent there: that is local mode, and all of this guide but
one section. A site whose users each run their own agent is
[hosted mode](#hosted-your-users-own-agents): read that section, and
[The channel](#the-channel) and [Assignments](#assignments) before it.

## Getting started

### The server

The app creates one cockpit in its server, with its name, its folder, the
driver and its jobs, mounts it under a prefix, and prints the link a person
opens. The README's [first working page](../README.md#a-first-working-page)
does it on Fastify, in its `server.js`: `createCockpit`, then
`app.register(cockpitFastify(cockpit), { prefix: '/cockpit' })`, then
`app.listen` on `127.0.0.1`, and `cockpit.link(…)` printed.

`createCockpit` takes the app's lock: a second process of the same app
waits 5 seconds for the first to exit, then rejects with `cockpit-locked`.
Unless its `terminal` option is `'off'`, it first loads `node-pty`, which
the terminal needs and the app declares (see [the terminal](#the-terminal)):
an app whose page mounts no terminal sets `terminal: 'off'` and installs no
`node-pty`.
On a stop, `await cockpit.close()` before closing the server: it closes the
page's WebSockets, which would hold the server open. It refuses new calls
first, before it waits for anything, and kills nothing: the sessions go on
in tmux, a call still waiting for its key's turn is rejected and never
runs, and nothing is ended or killed, and no record written, after
`close()`.

Listen on `127.0.0.1` (or `::1`): by default the cockpit serves the
loopback only, and refuses what reaches it otherwise
([security](security.md)). The Fastify adapter tells the cockpit the ports
the server listens on, so that the agent's sandbox is kept from them; a run
before the server listens is refused with `no-app-port`.

On a plain `node:http` server, the app gives the cockpit only the requests
under its prefix, the prefix removed from the URL, and keeps the rest. It
gives the cockpit its port too, which the cockpit cannot read from the
server (`port`; a list for several), or every run is refused with
`no-app-port`:

```js
import { createServer } from 'node:http';

const PORT = 4310;
const PREFIX = '/cockpit';

const cockpit = await createCockpit({
  name: 'my-app',
  directory: process.cwd(),
  driver: claudeCode(),
  jobs,
  port: PORT, // the port the server listens on, below
});

/** Removes the prefix from the request's URL; false when the request is not under it. */
function underPrefix(request) {
  const url = request.url ?? '/';
  const rest = url.slice(PREFIX.length);
  if (!url.startsWith(PREFIX) || !(rest === '' || rest.startsWith('/') || rest.startsWith('?'))) {
    return false;
  }
  request.url = rest.startsWith('/') ? rest : `/${rest}`;
  return true;
}

const server = createServer((request, response) => {
  if (underPrefix(request)) cockpit.handle(request, response);
  else serveTheApp(request, response);
});
server.on('upgrade', (request, socket, head) => {
  if (underPrefix(request)) cockpit.upgrade(request, socket, head);
  else socket.destroy();
});
server.listen(PORT, '127.0.0.1');
```

A server that serves nothing but the cockpit gives it every request as it
comes. Every path under the prefix is the cockpit's: one it does not know is
answered 404, never passed on to the app.

### The page

The page uses two browser entries: `./client` to run jobs and follow the
sessions, `./terminal` to mount a session's terminal. Both take `baseUrl`,
the prefix the cockpit is mounted under. The page links xterm.js's style
sheet, `@xterm/xterm/css/xterm.css`.

The README's `page.js` uses both. `createCockpitClient({ baseUrl })` takes
the token from the link (below). `client.on('error', handler)` tells why the
client cannot connect (`no-token`, `refused`, `unreachable`), and
`client.sessions.follow(handler)` gives the sessions' list at once, then at
every change. `client.run(jobId, args)` resolves once the session left
`starting`, with what it did: `{ action: 'started', state: 'busy' }` for a
first run (see [Run, send and open](#run-send-and-open)).
`mountTerminal(element, key, { baseUrl })` mounts the session's terminal,
and `terminal.on('status', handler)` follows it: `connecting`, `open`,
`held`, `closed` or `ended` (see [The terminal](#the-terminal)).

With a bundler, import the entries by their names, and the style sheet from
the page's code or its HTML. Without one, the page loads the modules as the
package built them, through an import map, as the README's `index.html`
does. The app's server then serves the `.js` files of the package's
`dist/client/`, `dist/terminal/` and `dist/shared/` folders (the entries
import one another by relative paths), xterm.js's `lib/xterm.mjs` and
`css/xterm.css`, and `@xterm/addon-fit`'s `lib/addon-fit.mjs`, as the
README's `server.js` does. xterm.js is a dependency of the cockpit, not of
the app: under pnpm, which lets a package see only its own dependencies,
the app finds it from the cockpit's entry
(`createRequire(import.meta.resolve('@duongtdn/agent-cockpit/terminal'))`).

### The link

The person opens the link the server printed:
`http://127.0.0.1:4310/#cockpit=<token>`. The client takes the token from
the fragment, removes it from the address bar and keeps it in the page's
local storage, so a reload needs no link. A link pasted into a tab that
already shows the page is taken too, and the page reconnects with it. A
page without the token is
refused with `no-token`: the app tells the person to open the link. The
token stays the same from one start of the app to the next.

### The app's own API routes

The cockpit checks only the requests under its mount. A route of the app's
that should answer only the person's page checks the same token: the page
sends `cockpitHeaders()` (from `./client`), the server calls
`cockpit.verify(request)`.

```js
// The page
import { cockpitHeaders } from '@duongtdn/agent-cockpit/client';
const answer = await fetch('/api/whoami', { headers: cockpitHeaders() });

// The server (Fastify)
app.get('/api/whoami', async (request, reply) => {
  if (!cockpit.verify(request)) return reply.code(401).send();
  return { from: request.socket.remoteAddress };
});
```

Guard the API routes, not the pages: opening the link, or reloading, is a
navigation, which carries no header, so a page guarded by `verify` would
never load.

### Renewing the token

`await cockpit.renewToken()` replaces the token: the old link stops working
at once, every page's WebSockets are closed (its terminals too), and each
page needs the new link, which `cockpit.link(…)` now gives. An app offers it
when a link may have leaked. It is the only act that closes every open
socket: an app's sign-out ends no WebSocket a page already holds.

### Opening beyond loopback

An app reached from other machines opens the cockpit itself, with its own
proof of who the person is:

```js
const cockpit = await createCockpit({
  // …
  authorize: (request) => signedIn(request), // the app's sign-in, e.g. its session cookie
  origins: ['https://app.example'], // where its pages are served from
  terminal: 'loopback', // a shell stays on the machine
});
cockpit.on('error', (failure) => log(failure.where, failure.cause)); // an authorize that threw, a 500
```

A request from another address, or one a proxy forwarded, is served only
when `authorize` resolves `true`; a local request still needs the token.
`authorize: (request) => cockpit.verify(request)` opens it by the link
alone. `authorize` must settle, as the request waits for it and the cockpit
sets no time limit on it; one still pending when the cockpit closes is
answered 503. `authorize` should check a proof the person holds, never a header a
client sets itself, and with a browser's WebSockets it receives no header of
the page's: a cookie of the app's sign-in reaches it. TLS, accounts and
sign-in are the app's. A cockpit opened this way is refused with a Claude
Code driver in `acceptEdits`, `plan`, `auto` or `bypassPermissions`, whose
sessions reach the network or write files without asking, unless the app
accepts it with `claudeCode({ acceptOpenNetwork: true })`.

A sign-in's cookie reaches every port of its host, so a page of any other
server on the machine sends it too. The app's own routes that change
something (signing in or out, renewing the token) refuse a request whose
`Origin`, when it has one, is not exactly one of the app's own, port
included, as `examples/translate-and-access` does.
[Security](security.md#opening-beyond-loopback) has the details.

## Jobs

What an app declares: a named piece of work for the agent. A job has an
`id`, a `title` and a `description`; its arguments, a zod 4 object schema
every run is checked against (`invalid-arguments`), each field's `label`
and `hint` given as its metadata (`.meta({ label, hint })`); its `key`,
which names the unit of work from the arguments (`[a-z0-9-]+`, 100
characters at most, else the run is refused `invalid-options`: a key names
a tmux session and a folder and a file of the state folder; the sample
below gives every name a key of its own, a long one cut and hashed); its
`prompt`, built from the arguments, or none for a job the person types
into; and, each optional:

- `options`: a field's choices from the app's data, by field. A source is
  a function of the arguments filled so far (sync or async), so one
  field's choices may depend on another's; it returns `{ value, label? }`
  choices. A run's value must be one of them (`not-a-choice`), unless the
  source is given as `{ choices, suggestions: true }`: then they are only
  suggestions, and any value fits.
- `directory(args)`: the folder the agent works in, relative to the app's
  folder and inside it (`folder-outside-app` otherwise, every link
  followed), made when missing. Without it, the app's folder. A unit of
  work keeps the folder of its first start: a later run whose job gives
  another is refused (`folder-changed`), unless it starts a new
  conversation.
- `fresh: true`: a run that finds the key's session `ended` starts a new
  conversation rather than resuming it.
- `driver`: the job's driver part, below.

```js
import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

// A key from a name: lower-case letters and digits as they are, any other
// character as its code point in hex between two `-` (`src/a.js` gives
// `src-2f-a-2e-js`), so that two names never share a key; past 100
// characters, cut, and ended with `--` and a hash of the name.
function keyOf(prefix, name) {
  const part = [...name]
    .map((c) => (/[a-z0-9]/.test(c) ? c : `-${c.codePointAt(0).toString(16)}-`))
    .join('');
  const key = `${prefix}${part}`;
  if (key.length <= 100) return key;
  const hash = createHash('sha256').update(name).digest('hex').slice(0, 16);
  return `${key.slice(0, 82)}--${hash}`;
}

// The app's data: its folders, and the files of one of them. The folder a
// page gives is checked first: a source must not list what lies elsewhere.
async function namesIn(folder, isWanted) {
  const entries = await readdir(folder, { withFileTypes: true });
  return entries.filter(isWanted).map((entry) => ({ value: entry.name }));
}
const listFolders = () => namesIn('.', (entry) => entry.isDirectory());
async function listFiles(folder) {
  const folders = await listFolders();
  if (!folders.some((choice) => choice.value === folder)) return [];
  return namesIn(folder, (entry) => entry.isFile());
}

const cockpit = await createCockpit({
  // …
  jobs: [
    {
      id: 'explain',
      title: 'Explain a file',
      args: z.object({
        folder: z.string().meta({ label: 'Folder' }),
        file: z.string().meta({ label: 'File', hint: 'One of the folder’s files.' }),
      }),
      options: {
        folder: () => listFolders(), // [{ value: 'src' }, { value: 'notes' }]
        file: ({ folder }) => listFiles(folder), // depends on the folder chosen
      },
      key: ({ folder, file }) => keyOf('file-', join(folder, file)),
      prompt: ({ folder, file }) => `Explain the file ${folder}/${file}.`,
    },
    {
      id: 'work',
      title: 'Work in a folder',
      args: z.object({ folder: z.string().meta({ label: 'Folder' }) }),
      options: { folder: { choices: () => listFolders(), suggestions: true } },
      key: ({ folder }) => keyOf('folder-', folder),
      directory: ({ folder }) => folder, // no prompt: the person types in the terminal
    },
  ],
});
```

A page draws its launcher from the jobs, never from a copy of their
schemas: `client.jobs()` gives each job's id, title, description, its
schema as JSON Schema (the input it takes, each field's `label` and `hint`
on the field), `options` naming each field with a source (`'choices'` or
`'suggestions'`) and `hasPrompt`; never its key, prompt, folder, `fresh` or
driver part, which stay on the server. `client.options(jobId, field,
argsSoFar)` reads a field's choices, given what the form holds so far (the
source sees it checked against the schema made partial); a page reads a
field's choices again when a field it depends on changes.

```js
const [job] = await client.jobs();
for (const [name, field] of Object.entries(job.schema.properties)) {
  addField(name, field.label ?? name, field.hint, job.options[name]); // a select for 'choices', a datalist for 'suggestions'
}
const folders = await client.options('explain', 'folder', {});
const files = await client.options('explain', 'file', { folder: 'src' });
const result = await client.run('explain', { folder: 'src', file: 'greet.js' });
```

`createCockpit` checks each job (`invalid-options`): its `args` an object
schema JSON Schema can describe, each source for one of its fields,
`directory` a function, `fresh` `true`.

A job's driver part changes, for its own sessions, what the driver's
options set for every session. For Claude Code, `claudeCode.job(…)` builds
it, with a mode, rules and a model:

```js
const cockpit = await createCockpit({
  // …
  driver: claudeCode({ permissionMode: 'default', permissions: { deny: ['Bash(git push:*)'] } }),
  jobs: [
    {
      id: 'review',
      title: 'Review a change',
      args: z.object({ pr: z.number().int().positive() }),
      key: ({ pr }) => `review-${pr}`,
      prompt: ({ pr }) => `Review pull request #${pr}.`,
      driver: claudeCode.job({ permissionMode: 'plan', model: 'opus' }),
    },
  ],
});
```

The part's mode and model replace the driver's; its rules are added after
the driver's, so the app's deny and ask rules always hold. The plugin, the
sources of settings, the sandbox and the acceptance of an open mode stay
the app's. A part that does not fit is refused with `invalid-options`, at
`createCockpit` and again when the job runs. A part whose mode is open
(`acceptEdits`, `plan`, `auto`, `bypassPermissions`) is refused in a cockpit
opened beyond loopback, as the driver's own mode would be, unless the
driver accepts it (`acceptOpenNetwork`).

## Units of work

What a job's run works on, named by a key, and how one conversation stays
with it. Runs whose arguments give one key share a unit of work, whichever
job they are of: drafting a chapter and revising it, explaining a file and
reviewing it. The agent keeps its context across them.

The cockpit keeps a record per key in its state folder, until the app
removes it: the conversation a resume takes up, the earlier ones (left by a
fresh start, a conversation the agent no longer kept, or the agent's own
move, such as Claude Code's `/clear`), its folder, the settings its session
was launched with, and the history of its runs and opens — each with its
job, arguments as the run was given them (never what the schema made of
them), time, what it did (`started`, `resumed`, `sent`), why, and
the conversation it acted in. A send is not in the history. Every listed
session carries its `record`. A restarted server takes back every session
it finds live in tmux, in the state its agent's record and screen tell, and
lists every other recorded key `ended` (`lost`), ready to be resumed. What
a session had pending is listed again: an ask is taken back, answerable in
the terminal only (a page points the person there), and a channel request
keeps the id the page holds and is settled `lost`, so a page following the
channel drops it. A tmux server that dies under live sessions ends each
`lost`.

`createCockpit({ maxSessions })` caps the live sessions: at the cap a
launch ends the `idle` session idle longest that has no background task, no
terminal attached and no call of its key under way (`ended`,
`session-cap`), else is refused `session-cap-reached`. Off by default.

## Sessions and their five states

The agent running for a unit of work, in its own tmux session, and its
state: `starting` (the agent is launching), `busy` (it works on a turn),
`idle` (it waits for a prompt; `lastMessage` is the last turn's answer,
`error` why it failed when it ended on an error of the model's API, and
`backgroundTasks` the tasks the agent still runs in the background),
`waiting` (it waits for a person, or for the app: an answer, or its next
assignment) and `ended` (no agent runs; `reason` says
why, `canResume` whether its conversation is still kept). Each state carries
`since`, when it began. A turn the person interrupts in the terminal ends
`idle`; a background task's work never makes the session `busy`, but the
turn the agent starts itself when a task finishes does; an automatic
compaction never does (Claude Code runs one inside a turn, or writes its
summary in the background, beside a turn, after it or while idle, and
applies it at a later request); a `/compact` begun
while `idle` is `busy`, then the same `idle` again, its `since` kept, also
when it fails or the person interrupts it (the agent's screen or its
conversation tells the interruption, since no hook the cockpit reads does). A conversation the agent moves to (Claude Code's `/clear` starts one
under a new id) is the one the session follows from then on, and the one
an ended session's `canResume` tells of, and a resume will take up. `cockpit.sessions.follow` and the client's
`sessions.follow` give the whole list at once, then at every change.

A session is `waiting` while the agent asks a person (see
[Asks](#asks)): `pending` lists each ask, `{ kind: 'ask', id }` for one
the app can answer, `{ kind: 'terminal', id }` for one only the terminal
can. It is also `waiting` for something in the terminal that is no ask
(`pending: [{ kind: 'terminal', dialog? }]`, no `id`): a start-up dialog the agent
shows before it takes a first prompt (`trust-folder`,
`bypass-permissions`, `onboarding`, `login`), a dialog it shows that the
driver has no name for, or a panel a launch prompt opened (`/help`,
`/cost`, `/status`, `/config`, `/model`, or one the driver has no name
for, told by the frame the agent draws it under, or, for a screen it does not
know, shown 5 seconds after the agent started). The
person answers it in the mounted terminal, and the session goes on. A
panel's close makes the session `idle`; a screen the driver does not
know, or a dialog of no name, leaves it `waiting` until the agent's next hook or transcript entry,
never guessed `idle` from the input box alone. A
person who leaves a start-up dialog ("No", or Esc) ends the session
`declined`, with its `dialog`: the app tells them what the next launch will
meet again.

## Run, send and open

Starting or resuming a session with a job, sending it a prompt, and opening
it with none.

- **Run** (`run(jobId, args, { fresh? })`) acts by the state of its key's
  session: with no record it starts the agent with the prompt; on `ended`
  it resumes the conversation with the prompt (or starts a new one for a
  `fresh` job, or when the agent no longer keeps it, `conversation-gone`:
  the page tells the person the agent does not remember); on `idle` it
  types the prompt (`sent`), restarting the session first, conversation
  kept, when the run's settings differ from those it was launched with
  (another job of the key, or the job changed: `settings-changed`); while
  the session is `starting`, `busy` or `waiting` it is refused
  (`wrong-state`). A job without a prompt has nothing to send to a live
  session (`nothing-to-send`).
- **Send** (`send(key, prompt)`) continues a unit of work with a prompt of
  the app's or the person's: typed into an `idle` session, its settings
  kept; an `ended` one is resumed with the prompt and the settings of the
  key's last run. A send never begins a unit of work (`unknown-key`).
- **Open** (`open(key, { fresh? })`) resumes an `ended` unit of work with
  no prompt, for the person to type in the terminal: no turn spent. A live
  session, or a key with no record, has nothing to open
  (`nothing-to-open`). Mounting a terminal never opens a session.
- **Fresh** (`{ fresh: true }` on a run or an open) starts over: a new
  conversation for the key, with the job's prompt or with none. A live
  session is ended first (the result lists the background tasks it
  stopped); the earlier conversation stays in the record.

An open or a send to an `ended` session takes the key's last run again —
its job as the app defines it now, with the recorded arguments — and makes
every check of a run again: a job gone is `unknown-job`. Calls on one key
run one at a time, each on the state the one before left; nothing waits
for a session to become `idle`. A launch resolves once the session leaves
`starting`: `busy`; `idle` for a job without a prompt, or one the agent
takes without a turn (a local command such as `/clear`); `waiting` at a
start-up dialog; `ended` when the agent was gone first. A launch is refused
when the agent is missing or cannot be run (`agent-not-found`), older than
the driver was tested on (`agent-too-old`), or cannot be sandboxed as the
app asked (`sandbox-unavailable`), and ended with `unobservable` when the
agent neither reports nor shows a dialog in time.

A prompt holds more than whitespace (`invalid-arguments` otherwise) and at
most 100,000 characters (`prompt-too-long`). A prompt typed
into a session keeps what the person left in its input box: the half-typed
draft is put back after, and the page's terminal holds the person's keys
meanwhile. Should anything but the box show up while it types (a turn the
agent began by itself, a dialog), the send stops (`wrong-state`); the draft
is put back while the box still shows, else the error's message says where
it is and which keys bring it back. A person browsing the prompt history in
the box (Up recalled a past prompt) is not typed over: the send is refused
(`wrong-state`), nothing typed. A first prompt too long for the agent's
command line is typed the same way once the agent has started, the
page's terminals held from its start: the session stays `starting` until
the agent takes it, and the run settles then. A start-up dialog shown
first makes the session `waiting`; the prompt is typed once the person
answered it, and the run stays pending until then, but holds up nothing
else: the calls on the key act on the `waiting` session meanwhile (a send
refused `wrong-state`, a `fresh` run ends it, the pending run settling
`ended`), and the session's state tells what became of the prompt (`busy`
when the agent took it, `idle` when not). The keys the person typed
before the dialog showed are dropped, never typed, as they were aimed at
the input box, not at the dialog. A session the cockpit is
ending to make room under the cap takes no send or run (`wrong-state`).
The [API
reference](api.md#units-of-work) has the tables.

## Interrupt, end and remove

Stopping a turn, ending a session, and removing a unit of work: what a
page's Stop, End and Remove buttons call (`interrupt(key)`, `end(key)`,
`remove(key)`, on the server's cockpit and the browser's client alike).
Each takes its place among its key's calls, after those asked before it,
as run, send and open do: a Stop clicked while a send types waits for the
send, then stops the turn it began. None of them fails for nothing to
do: each says so in its result, with the session's state, so that a
button clicked just as the turn ended, or twice, is no error. Each is
refused on a `starting` session (`wrong-state`): the agent has not yet
taken its first prompt.

| State                     | Interrupt                       | End                                         | Remove                                          |
| ------------------------- | ------------------------------- | ------------------------------------------- | ----------------------------------------------- |
| `busy`                    | The turn stopped: `interrupted` | The turn stopped first, then ended: `ended` | Ended as `end` ends it, then removed: `removed` |
| `waiting` in the terminal | `nothing-to-interrupt`, no key  | Ended, no key: `ended`                      | Ended, then removed: `removed`                  |
| `idle`                    | `nothing-to-interrupt`          | Ended: `ended`                              | Ended, then removed: `removed`                  |
| `ended`                   | `nothing-to-interrupt`          | `nothing-to-end`                            | Removed: `removed`                              |
| no record                 | `nothing-to-interrupt`          | `nothing-to-end`                            | `nothing-to-remove` (when no session either)    |
| `starting`                | `wrong-state`                   | `wrong-state`                               | `wrong-state`                                   |

A session `waiting` on an ask (see [Asks](#asks)) or on a request of the
app's channel (see [The channel](#the-channel)) is stopped and ended as a
`busy` one. "`waiting` in the terminal" in the table is a dialog, a panel
or a screen, no ask.

**Stop** (`interrupt`) does what the person's Esc does in the terminal:
it stops the agent's turn, and resolves once the session is `idle` again,
confirmed by the driver, never guessed (`interrupted`; a turn may have
begun since, which the sessions' list tells). For Claude Code that is one
Esc, never a second, whatever follows: two would open the agent's rewind
menu. The answer written so far stays in the conversation, marked as
interrupted, and the next prompt carries on from it. When the session is
not seen `idle` within the driver's bound (5 seconds for Claude Code), the
call rejects `interrupt-unconfirmed` with the last state known, nothing
more pressed (Stop on an ask may wait twice that: see [Asks](#asks)): the
page shows the state the list gives and lets the person
try again or end the session. A session `waiting` in the terminal (a
start-up dialog, a panel, a screen the driver cannot read) runs no turn,
and a key there could answer a dialog nobody saw: Stop presses nothing and
resolves `nothing-to-interrupt` with the state, which tells the page that
a person must act in the terminal. The agent's background tasks go on;
the `idle` session lists them (a shell or a monitor the stopped turn
started is listed only once a later turn ends).

**The withdrawn prompt.** An Esc that lands before the agent began on a
prompt (the model has not answered yet) does not interrupt: the agent
takes the prompt back into its input box, out of the conversation, as if
it had not been sent. No hook tells it; the cockpit reads it on the
agent's screen (the box holding exactly the prompt, no sign of work
above it) and the session is `idle`. After the cockpit's own Stop it then
clears the prompt from the box, the page's terminals held meanwhile, since
the person asked to stop; an Esc a person presses in the terminal while
that Stop waits cannot be told from the cockpit's, and its prompt is
cleared too. An Esc a person presses at any other time leaves the prompt
in the box, theirs to edit or send. Over a draft in the box the same Esc
interrupts instead, and the draft is kept as it was: the cockpit never
clears a box that holds anything but what that Esc put back.

A `/compact` begun while `idle` goes the same way: an Esc puts the command
back into the empty box, the session is the `idle` it was before, and the
cockpit's own Stop clears the command.

**End** (`end`) stops the agent's process: the session is `ended`
(`reason: 'app'`), and keeps its conversation and record, which the next
run, send or open resumes. On a `busy` session the turn is stopped first,
as Stop stops it, so that the answer written so far stays in the
conversation, then the process is ended whether or not that was
confirmed: the person asked to end it. A prompt that Esc withdraws (it
landed before the agent began) is left in the box, out of the
conversation: no key is pressed once an end was asked but that one Esc. An `idle` session, or one
waiting in the terminal, is ended at once, no key pressed: an End clicked
behind a start-up dialog nobody answers closes it, and its `reason` is
`app`, not `declined`. For Claude Code the process is sent SIGTERM; one
still there after 5 seconds has its tmux session killed, then whatever of
its process group is left. The call resolves once the process is gone,
with the background tasks that stopped with it (`stoppedTasks`, empty when
none ran): an `idle` session lists them beforehand in `backgroundTasks`,
so a page that wants the person to confirm stopping them asks before it
calls `end`. A session the cockpit is ending already (the cap, a restart,
the idle timeout) has that end awaited, and its reason stays.

**Remove** (`remove`) ends a live session as End does, then deletes
everything the cockpit wrote for the key (its record, the session's
folder with its settings and hook token) and forgets the key: it leaves
the sessions' list, followers are told, and its next run starts a new
conversation. It resolves `removed`, with the background tasks it stopped
when it ended a session. The agent's own transcripts are left where the
agent keeps them: they are the person's, who may still resume them in
their own terminal. A key listed with no record (a first launch that
failed) is removed as any other; one with neither a record nor a session
has `nothing-to-remove`. The cockpit expires no record by itself: Remove
is how an app lets a unit of work go.

**Failures.** A session that outlives the bound and cannot be killed is
left live: `end` and `remove` reject with the machine's error, which is no
`CockpitError` (a 500 with no body on the wire, which the client reports
as `unreachable`; `internal-failure` to `cockpit.on('error')`), and a later
End may kill it. A remove that fails, there or deleting a file, keeps the
key's record, so the key stays listed and a Remove clicked again finishes:
a page shows the failure and lets the person click again.

**Idle sessions end by themselves.** A session left `idle` for the app's
`idleTimeout` (30 minutes by default; `false` turns it off) is ended as
End ends it, with `reason: 'idle-timeout'`, so that agents nobody uses do
not pile up; the next run resumes the conversation after a start of a
second or two. The time counts from when the session became `idle`; a
turn, and each new `idle`, starts it again. Three things hold a session:
a background task running, a terminal attached (a page's mounted terminal
or a person's own `tmux attach`), and a call of the app's under way on its
key. A session held when its time is up is not ended then: it is checked
again one timeout later, and again after each check that finds it held,
then ended at the first check that finds it `idle` and held by nothing. So
a reload of the page never ends a session, and a session whose terminal
closed lives on for up to one more timeout; an app that wants it gone
sooner calls `end`. Once its end has begun, a prompt sent meanwhile is
refused (`wrong-state`), and an End or a Remove joins it, the reason kept.
An idle end that fails is written to `console.error` and tried again one
timeout later.

## Asks

What the agent asks a person before it goes on, and how an app shows and
answers it. This version offers four kinds: the **permission** (the agent
asks whether it may run a tool: `Bash` with a command, `Write` on a file),
the **question** (a few questions, each with its options and room for a
free answer), the **plan** to approve before the agent leaves plan
mode, and an MCP server's **input request** (a form to fill, or a URL to
open). Several may be pending at once, of mixed kinds; a background task
asks too.

**Both sides may answer; the first answer wins.** When Claude Code asks a
permission, a question or a plan's approval, its terminal shows the dialog
at once, and the cockpit holds
the agent's hook and offers the same ask to the app. A person at the
terminal is never blocked by the app, and an app without a terminal can
answer from its page. The cockpit sets no deadline: an ask waits until
someone answers it, interrupts the turn, or ends the session. While one is
pending the session is `waiting`, `pending` listing each ask by its id.

```js
// in the page: follow the asks of every session ('*'), or of one key
const stop = client.asks.follow('*', (ask) => {
  // { id, key, kind: 'permission', tool, input, description?, answerable, since }
  showAsk(ask); // tool, input and description come from the agent: show them as text
});
client.asks.on('settled', ({ id, key, by, answer }) => markSettled(id, by, answer)); // 'app' | 'terminal' | 'cancelled'

await client.asks.answer(ask.id, { allow: true });
await client.asks.answer(ask.id, { allow: true, remember: 'session' });
await client.asks.answer(ask.id, { allow: false, message: 'Not in this folder.' });

// { id, key, kind: 'question', questions: [{ text, header?, options: [{ label, description? }], multiple }], … }
await client.asks.answer(question.id, {
  answers: [{ choices: ['Mango'] }, { text: 'Red, but not too bright' }], // one per question, in order
});

// { id, key, kind: 'plan', plan, … }: plan is Markdown, empty when the agent shows none
await client.asks.answer(plan.id, { approve: true });
await client.asks.answer(plan.id, { approve: true, mode: 'acceptEdits' });
await client.asks.answer(plan.id, { approve: false, message: 'Keep the old API.' });
```

The app's server has the same calls on `cockpit.asks`. A follower
gets the pending asks at once, then each new one, so a reloaded page, or
one opened later, finds the ask still waiting; following never changes
what the agent is answered. A page whose socket dropped reconnects by
itself and learns which of its asks were settled meanwhile.

**Answering.** Allow lets the call run; a denial's message reaches the
model, which goes on with it (with none, Claude Code tells the model
"Permission denied by hook"). An answer that comes late is refused
`already-settled`, with who settled the ask, so a page whose person
answered in the terminal just before can say so; `unknown-id`,
`terminal-only` and `invalid-answer` are the other refusals, in that
order. `on('settled')` tells every settlement once, the app's own answers
included: `app`, `terminal` when a person answered in the terminal (a Yes,
or a "No" with a text, a question answered, a plan
approved or "Tell Claude what to change", the agent going on), `cancelled`
when nobody did (a plain "No" or Esc in the terminal, an interrupt, the
session's end).

**Questions and plans.** A question's answer names, for each question in
order, either the labels chosen (exactly one unless the question is
`multiple`) or a free text; a label the question does not offer, or one
too many, is refused `invalid-answer` with an issue pointing at it, before
the agent sees anything. A question is answered whole: to decline, stop
the turn. A plan is approved, the session going on in the agent's mode
after a plan (`default` for Claude Code), or in the `mode` the answer
names; or rejected, its message reaching the model, which goes on
planning. A `mode` the agent ignores after a plan (`bypassPermissions`,
`plan`) is refused, and so, in a cockpit opened beyond loopback, is one
the cockpit would not launch a session in (`acceptEdits`, `auto`) unless
the driver accepts open modes. In `dontAsk`, Claude Code would deny a
question at once: the cockpit holds it for the app instead, which alone
can answer it (the terminal shows no dialog).

**An MCP server's input request.** An MCP server the agent calls may ask
the person for input: a form (`form`, its fields as MCP's JSON Schema of
flat fields) or a URL to open (`url`). Where it goes is the app's choice,
for every session, with `createCockpit({ elicitations })`:

- `'terminal'` (the default): the agent's terminal shows the form at once,
  and the cockpit offers it to the app `answerable: 'terminal'`, for a page
  to show where to answer. When the person answers there, the settlement
  is `terminal` and carries their answer (`answer: { action: 'accept',
  values: { roof: 'flat' } }`, a `decline`, or a `cancel` for Esc).
- `'app'`: the cockpit holds the request and offers it to the app; the
  terminal shows only that the agent waits. An app with no terminal
  mounted, as [examples/asks-on-page](../examples/asks-on-page/DEMO.md),
  takes them so.

```js
// { id, key, kind: 'input', server, message, form?, url?, answerable, since }
await client.asks.answer(input.id, { action: 'accept', values: { roof: 'pitched', floors: 2 } });
await client.asks.answer(link.id, { action: 'accept' }); // a URL: the person opens it themselves
await client.asks.answer(input.id, { action: 'decline' }); // or { action: 'cancel' }
```

The values are checked against the form before the server sees them:
every required field, no other, each of its type, within its bounds, one
of its choices, of its format; a value that does not fit is refused
`invalid-answer` at `['values', field]`, the ask still pending, so the page
can show the person what to fix. The cockpit fills no `default`: a page
that shows one sends it. A request the cockpit cannot check (a field or
keyword outside MCP's flat shapes, a URL that is not `http` or `https`) is
never offered to the app: the terminal shows it, and the session stays
`busy`. A server that gives up on its request (its own timeout) settles
it `cancelled`. An app gives its sessions MCP servers through its own
plugin (`claudeCode({ pluginDir })`, the plugin's `.mcp.json`); with
`otherMcpServers: false` a plugin's MCP servers do not start at all.

**Allow for the session** (`remember: 'session'`) also lets later calls
like this one through until the session ends, never wider than what the
person saw: a `Bash` call is remembered as that exact command (`touch b`
asks again after `touch a` was remembered), a `Write` or an `Edit` as that
one file, a `Read` as that file, any other tool as the tool. Where the
cockpit cannot write a rule that means exactly that call (another file
tool, a path or command with a character the agent's rule syntax reads as
its own), the call is allowed once and the next one asks again. Nothing is
written to the person's or the project's settings, and the app's deny and
ask rules still hold.

**An ask only the terminal can answer.** In `auto` and `plan`, behind an
API endpoint that does not pass the agent's server-side safety check (a
gateway that does not forward it), Claude Code asks some actions in its
terminal alone, with no hook the cockpit can hold. It tells the cockpit by
a notification about 6.5 seconds later; the session then shows `waiting`
on an ask with `answerable: 'terminal'`, with the tool and its input. The
app cannot answer it (`terminal-only`): a page shows where to answer it,
or offers Stop and End. Nothing runs meanwhile; the agent waits for a
person.

**Stop and End.** Stop on a session waiting on asks stops its turn: an ask
the app can answer is stopped by the cockpit's reply on the agent's hook,
no key pressed, every ask of the turn settled `cancelled`; an ask only the
terminal can answer, or a question held in `dontAsk` or an input request
held for the app, which no reply stops, by one Esc (the input request's
hook is then closed with a cancel). An MCP server's form shown in the
terminal takes two: one Esc closes the form, and once the agent tells it
closed, one more stops the turn; the cockpit never presses two in a row
on the input box. If the reply is not confirmed in time
(the person had just answered Yes in the terminal, and the agent no
longer reads the hook while the tool runs), the cockpit presses one Esc,
then waits again. End stops the turn so before it ends the session.

**Several asks at once.** One reply of the agent may hold several calls
that ask: two `Read`s outside its folder and a question, say. Each is its
own ask, offered at once, listed in the order they opened; the page
answers them in any order, a person may answer some in the terminal, and
each settles on its own. Stop settles every ask of the turn at once.

**A background task's asks.** A task the session's turn started in the
background asks on its own, even once the session's turn is over: the
ask carries `task: { id, type }` (the id the session's `backgroundTasks`
names), and the session is `waiting` on it, then back to what its own
turn left (`idle` with its last message, often) once it is answered. For
Claude Code a task asks permissions and MCP forms. Where it goes depends
on whether a terminal is attached to the session:

- no terminal: the cockpit holds it for the app, as a session's own
  permission (a task's form follows `elicitations` first: under
  `'terminal'` it goes to the terminal at once);
- a terminal attached: the agent shows it there, and the app gets it
  `answerable: 'terminal'`; one that attaches while the ask is held takes
  it then (at once for the page's own terminal, within a second for a
  person's `tmux attach`), and `asks.follow` gives the ask again under its
  id, `answerable: 'terminal'`. Detaching never brings it back.

A page that mounts a terminal redraws the ask as answerable there. Stop
stops the session's own turn and leaves a task's ask as it is; while a
task's ask shows in the terminal Stop is refused (`wrong-state`, listing
it) unless a held ask of the session's own lets the cockpit stop the
turn by its reply: any key would answer the task's dialog in the
person's place. End ends the session all the same, the task with it.

**Closing the server** settles nothing and tells nobody: the agent keeps
its dialog in the terminal, where a person may still answer it.
[examples/asks-on-page](../examples/asks-on-page/DEMO.md) answers asks on a
page with no terminal; the [API reference](api.md#asks) has every field,
answer and refusal.

## The channel

The typed messages an app declares between its pages and the agent:
notices, which the agent sends and goes on, requests, on which it waits
in its turn until the app answers, and assignments, work the app hands the
agent and whose result the agent returns: [Assignments](#assignments),
below, is theirs.
[examples/house-design](../examples/house-design/DEMO.md)
is the app this section is taken from: the agent publishes a house's model
(a notice), drawn as a plan on the page, then waits for the person's review
(a request), or asks for it later and ends its turn.

### The declaration, shared

The app declares the messages once, in a file its server and its pages both
import, and gives the declaration to `createCockpit` and to
`createCockpitClient`. Each message has a description, which the agent
reads, and zod schemas: a notice's input; a request's input and output;
an assignment's input and output.

From [examples/house-design/channel.js](../examples/house-design/channel.js):

```js
export const channel = defineChannel({
  publishModel: notice({
    description:
      'Publish the house model for the person to see, drawn as a plan. Call it after every version, before asking for a review.',
    input: houseModel,
  }),
  awaitReview: request({
    description:
      'Wait for the person’s review of a version you published. Returns { approved, comments }: when not approved, each comment names a room’s id and what to change.',
    input: reviewAsked,
    output: review,
  }),
  reviewRequested: notice({
    description:
      'Ask for a review of a version you published, to come later, then end your turn: the review arrives as a message.',
    input: reviewAsked,
  }),
});
```

`review`, the request's output, is exported too: the app checks a review
given later with the same schema, so that both ways take the same answer.
The page imports the declaration, so zod loads in the page. A bundler does
it; with none, the page's import map names `zod` and
`@duongtdn/agent-cockpit/channel`, and the server serves zod's ES modules
and the package's built `channel/` beside `client/` and `shared/`, as the
example's `server.js` does.

### What the agent is told

The agent sees each message as a tool, `mcp__<app's name>__<message>`
(with a channel, the app's name is letters, digits, `_` and `-`):
`mcp__house-design__publishModel` here. The tools' descriptions come from
the declaration; the prompt says which to call, and when.

From [examples/house-design/jobs.js](../examples/house-design/jobs.js):

```js
  if (review === 'now') {
    return `Design the house ${house}. Publish its model with the channel's tool publishModel, then wait for my review with awaitReview. When I ask for changes, revise the model, publish it again and wait for my review again, until I approve it.`;
  }
```

A skill can hold the same instructions, and runs unchanged in the real
agent; the example keeps them in its job, so that one file of the app holds
the prompt that answers later too. The agent connects to the channel as its
session starts: a call in its first reply waits until the channel is
connected, then goes through. The driver allows the channel's tools, so
they run unasked unless the person's own settings say to ask.

### The server keeps the notices

The cockpit keeps no notice. The server is told each as it comes, with the
session it came from, and keeps what its pages need.

From [examples/house-design/server.js](../examples/house-design/server.js):

```js
cockpit.channel.on('publishModel', (call) => {
  if (call.session) houses.published(call.session.key, call.input);
});
cockpit.channel.on('reviewRequested', (call) => {
  if (call.session) houses.reviewAsked(call.session.key, call.input, call.since);
});
```

A notice and the page's read of the server's store may cross, so what is
kept follows rules, one module that the server's store and the page both
import: only a newer model is kept, and a newer model drops a review
awaited of an older one.

From [examples/house-design/house-rules.js](../examples/house-design/house-rules.js):

```js
export function withModel(entry, model) {
  if (entry.model !== undefined && model.version <= entry.model.version) return entry;
  const { awaited, ...rest } = entry;
  if (awaited !== undefined && awaited.version < model.version) return { ...rest, model };
  return { ...entry, model };
}
```

### The page

A page takes the notices live with `on`. It does not get one that came
while it was closed or its socket was down, so it also reads the server's
store back, at each delivery of `client.sessions.follow` (a turn that
published ends with a change of its session), and the server's view wins.
It follows a request with `follow`: the pending requests first, so a
reloaded page finds its panels, then each new one, and each settlement.

From [examples/house-design/page/page.js](../examples/house-design/page/page.js):

```js
client.channel.on('publishModel', (call) => {
  if (call.session) update(call.session.key, (entry) => withModel(entry, call.input));
});
// …
client.channel.follow('awaitReview', reviews.requested, reviews.settled);
```

`respond` answers a request; the panel closes when its settlement comes,
whatever settled it: the app's answer (`by: 'app'`), or the agent no longer
waiting (`cancelled`: an interrupt, the session's end, the app's cancel of
the assignment the request was made within). An answer that does
not fit the output schema is refused `invalid-answer`, with its issues; one
already settled, by another page, `already-settled`.

From [examples/house-design/page/reviews-view.js](../examples/house-design/page/reviews-view.js):

```js
    try {
      await actions.respond(id, review);
    } catch (error) {
      // Settled already, by another page or by the agent: its settlement closes the panel.
      if (error.code === 'already-settled') return;
```

A request makes its session `waiting`, listed beside the asks, on "the
app"; _Stop_ (`interrupt`) or _End_ settles it `cancelled`.

### Answering later

A request always blocks the agent's turn. When the person will answer
later, perhaps after the session has ended, the agent sends a notice
instead (`reviewRequested`) and ends its turn; the session is `idle`. The
app keeps what it awaits, and when the person answers, its own route checks
the answer, writes the prompt that carries it (as the design prompt told the
agent it comes) and sends it: a send resumes an `ended` session with it. A
send while the session is `busy` or `waiting` is refused `wrong-state`; the
app keeps the answer awaited, to be sent at `idle`: the example's page says
so under the panel, and the person sends it again.

From [examples/house-design/server.js](../examples/house-design/server.js):

```js
    const parsed = review.safeParse(request.body?.review);
// …
    // Taken out before the send, so that two posts of one review cannot both send it.
    const claimed = houses.claim(key, version);
// …
    try {
      return await cockpit.send(key, reviewPrompt(key, version, parsed.data));
    } catch (error) {
      houses.restore(key, claimed);
```

The route is guarded as every app route is (`cockpit.verify`, above), and,
since it sends a prompt into a session as the cockpit's own send does, it
refuses a page of another origin.

### A denied channel

When the person's settings hide the channel from the agent, the session
says so in `channelDenied`, with the file and the rule to change. The
[API reference](api.md#channel) has every member, field and refusal.

## Assignments

A notice and a request begin with the agent. An assignment begins with the
app: work it hands an agent that waits for some, and whose result the agent
returns. [examples/study-desk](../examples/study-desk/DEMO.md) is the app
this section is taken from: a page where a person asks a question or gives
an attempt at an exercise to check, and the person's agent does the work.

### Declaring one

An assignment is declared beside the other messages, in the file the server
and the page share. Its input is what the app sends, its output what the
agent returns. A request declared with them can be asked while the agent is
on an assignment, as `clarify` is here.

From [examples/study-desk/channel.js](../examples/study-desk/channel.js):

```js
export const channel = defineChannel({
  answer: assignment({
    description:
      'Answer the person’s question in a few sentences. If it is unclear, ask what they mean with clarify first.',
    input: z.object({ question: z.string().min(1).max(500) }),
    output: z.object({ answer: z.string().min(1).max(2000) }),
  }),
  check: assignment({
    description:
      'Check the person’s attempt at an exercise: passed says whether it meets the task, note says why in one sentence. An attempt that does not meet the task is a result with passed false, not a failure.',
    input: z.object({
      task: z.string().min(1).max(500),
      attempt: z.string().min(1).max(2000),
    }),
    output: z.object({ passed: z.boolean(), note: z.string().min(1).max(500) }),
  }),
  clarify: request({
    description:
      'Ask the person what they mean, while you hold a question of theirs that is unclear, and wait for their reply.',
    input: z.object({ question: z.string().min(1).max(300) }),
    output: z.object({ reply: z.string().min(1).max(500) }),
  }),
});
```

### The agent in the loop

With an assignment declared, the agent is given three more kinds of tool:
`next_assignment`, which it calls and waits on; `return_<name>`, one for
each assignment (`return_answer`, `return_check`); and `fail_assignment`,
for work that cannot be done. The channel itself tells the agent how the
loop goes, so the app's prompt says only to enter it. In the example a job
sends it.

From [examples/study-desk/jobs.js](../examples/study-desk/jobs.js):

```js
export const LOOP_PROMPT =
  "Work for the study desk: call the channel's tool next_assignment and do each assignment it hands you, until I tell you to stop.";
```

A skill or a plugin's command can hold the same sentence: that is how an
app that types nothing into the person's terminal ships it. The cockpit
starts no turn of its own: with no prompt, no agent waits.

A session whose agent waits for work is `waiting`, listed with `{ kind:
'next-assignment' }`: a page shows it as ready for work, not as needing an
answer. A `run` or a `send` to it is refused `wrong-state`: interrupt it
first.

### Handing work: a route of the app's

`assign` is on the server only; the browser client has none. What is handed
to an agent is a prompt by another way, and what a page may ask of an agent
is the app's to decide. So the page posts to a route of the app's, one for
each kind of work, never one that takes a message's name from the page. The
routes check who asks before they read a body: the app's token, and, since
they put text before an agent, no page of another origin.

From [examples/study-desk/server.js](../examples/study-desk/server.js):

```js
api.addHook('onRequest', async (request, reply) => {
  if (!cockpit.verify(request)) {
    return reply.code(401).send({ error: 'no-token', message: 'Only the app’s page.' });
  }
  const { origin } = request.headers;
  if (origin !== undefined && !appOrigins().includes(origin)) {
    return reply
      .code(403)
      .send({ error: 'wrong-origin', message: `A page of ${origin} cannot hand work.` });
  }
});
```

A route takes from the page only what a person may give, by name, and
builds the rest from the app's own data: here the page sends the exercise's
id and the attempt, and the task the agent reads is the app's. The size is
bounded twice, by the route (`HANDING` holds a `bodyLimit`) and by the
lengths the declaration gives, which `assign` checks. `TARGET` is whom the
work is for: `{ key }`, the session whose agent takes it.

From [examples/study-desk/handing.js](../examples/study-desk/handing.js):

```js
api.post('/checks', HANDING, async (request, reply) => {
  const exercise = exerciseOf(request.body?.exercise);
  if (exercise === undefined) {
    return reply
      .code(404)
      .send({ error: 'unknown-exercise', message: 'The app has no such exercise.' });
  }
  // The task is the app's own; the page gives the attempt alone.
  const input = { task: exercise.task, attempt: request.body.attempt };
  return handedOrRefused(reply, assign(request, 'check', input));
});
```

The routes know nothing of who asked: each server gives them `assign`, which
hands the work to the agent of whoever did. Here that is always the one
person's.

From [examples/study-desk/server.js](../examples/study-desk/server.js):

```js
const assign = (_request, message, input) => cockpit.channel.assign(TARGET, message, input);
addHandingRoutes(api, assign);
```

`assign` resolves with the assignment as handed, never with its result:
`taken`, by an agent that waited, or `queued` at a `place` behind the work
its agent is on. It is refused `invalid-input` when the input does not fit
the declaration; `agent-absent` when the target's agent is not in the loop
(no session, or one that neither waits nor works: send it the prompt that
puts it there); `line-full` when its line is full (16 by default). The
example answers each with a status of its own:

From [examples/study-desk/handing.js](../examples/study-desk/handing.js):

```js
async function handedOrRefused(reply, handing) {
  try {
    return await handing;
  } catch (error) {
    if (!isCockpitError(error)) throw error;
    switch (error.code) {
      case 'invalid-input':
        return reply.code(400).send({ error: error.code, issues: error.issues });
      case 'agent-absent':
      case 'line-full':
        return reply.code(409).send({ error: error.code, message: error.message });
      default:
        throw error;
    }
  }
}
```

### Following: the app keeps the results

`followAssignments` tells each change of an assignment as a new record:
`queued` again when its place changes, `taken`, then `done` with the
`output`, `failed` with the agent's `reason`, `cancelled`, or `lost` when
nobody will return it (the session ended, the agent left the loop or was
silent for too long, the app's server restarted). On a page `lost` may also
say that the cockpit has forgotten how it ended while the page was not
connected: the app's own store is then right.

From [examples/study-desk/server.js](../examples/study-desk/server.js):

```js
cockpit.channel.followAssignments('answer', work.told);
cockpit.channel.followAssignments('check', work.told);
```

The cockpit keeps assignments in memory, and gives a page that opens late
the open ones only: the app keeps the results its pages need. Two rules
make a store that takes records from more than one source, as the page's
does below: a settled record is final, but for a page's `lost`, and the
order is by when each was handed, whichever record came first.

From [examples/study-desk/work.js](../examples/study-desk/work.js):

```js
    told(assignment) {
      const before = kept.get(assignment.id);
      const givesWay =
        before === undefined || isOpen(before) || (before.state === 'lost' && !isOpen(assignment));
      if (givesWay) kept.set(assignment.id, assignment);
    },
// …
function byWhenHanded(a, b) {
  return (
    compare(a.since, b.since) || compare(placeInLine(a), placeInLine(b)) || compare(a.id, b.id)
  );
}
```

`since`, when it was handed, never changes; of two handed in one
millisecond, the one still in line came later.

### The page: the line and the cancel

A page follows the same way: the open assignments first, as they stand,
then each change. It reads what settled earlier back from the app's route,
at each delivery of `client.sessions.follow`, and takes only the settled
records from it: the cockpit alone says what is open, so that an answer
that comes late cannot reopen a row. A read that fails is tried again until
one goes through: nothing else would bring those rows back.

From [examples/study-desk/page/desk.js](../examples/study-desk/page/desk.js):

```js
function told(assignment) {
  work.told(assignment);
  line.draw(work.list());
}

client.channel.followAssignments('answer', told);
client.channel.followAssignments('check', told);
client.channel.follow('clarify', line.asked, line.settled);
// …
const answer = await askApp('/api/work');
if (!answer.ok) throw new Error(`status ${answer.status}`);
return (await answer.json()).filter((assignment) => !isOpen(assignment));
```

An agent's result fits the output schema and is otherwise text a model
wrote: draw it as text, never as markup.

`cancel(id)` is always allowed. An assignment still queued leaves the line;
one taken is `cancelled` at once, and its agent learns at its next call on
the channel, which tells it to stop and wait for the next. For one that
settled first, `cancel` resolves `nothing-to-cancel`: it is no error, and
the example then reads its store back. The row changes when the record
comes, not when the cancel resolves.

From [examples/study-desk/page/line-view.js](../examples/study-desk/page/line-view.js):

```js
button.addEventListener('click', async () => {
  refusal.textContent = '';
  try {
    await cancel();
  } catch (error) {
    refusal.textContent = explain(error);
  }
});
```

### Presence, and what the person decides

`followPresence` tells where each agent stands in the loop, read from its
calls alone: `waiting`, `working` or `absent`; on the server,
`presence({ key })` reads one now. An agent at work has `silentSince`, when
its last call came, but not while a request of its waits for an answer. It is
by the server's clock, and so is measured against `client.serverTime()`, the
`now` of these lines.

From [examples/study-desk/page/presence-view.js](../examples/study-desk/page/presence-view.js):

```js
function wordsOf({ state, silentSince }, now) {
  if (state === 'waiting') return 'waiting for work';
  if (state === 'absent') return 'absent';
  // At work with no silence to count: a request of the agent's is open.
  if (silentSince === undefined) return 'working — waits for your reply';
  return `working — silent for ${lengthOf(now - Date.parse(silentSince))}`;
}
```

The cockpit guesses nothing about a silent agent: a long silence may be
long work. The page shows it, and the person, who can see the agent's
terminal, cancels or sends the agent back. An interrupt settles no
assignment either: the agent may still return it in a later turn. It is
`lost` when its session ends: an interrupted session left `idle` ends by
itself after `idleTimeout` (30 minutes by default). Where nothing ends the
session first, a limit stands behind (`silenceLimit`, an hour by default),
after which the assignment is `lost`.

So the page offers the prompt that puts the agent in the loop whenever the
agent does not wait for work and its session can take a prompt. It reads
the session too, since an agent stopped while it held an assignment still
counts as `working`:

From [examples/study-desk/page/page.js](../examples/study-desk/page/page.js):

```js
function canBePutToWork() {
  const takesAPrompt = session === undefined || ['idle', 'ended'].includes(session.state);
  return takesAPrompt && presence.state !== 'waiting';
}
```

### The agent's question within an assignment

A notice or a request the agent makes while it holds an assignment carries
its id, in `assignment`: the cockpit sets it, the agent does not. The
example draws the question under the row it belongs to. Cancelling the
assignment settles the open request `cancelled`.

From [examples/study-desk/page/line-view.js](../examples/study-desk/page/line-view.js):

```js
function placeQuestions() {
  for (const { element, assignment } of questions.values()) {
    const home = rows.get(assignment)?.element ?? elements.otherQuestions;
    if (element.parentElement !== home) home.append(element);
  }
}
```

### A failure, and a result that says no

`fail_assignment` is for work whose result cannot be given in the shape the
declaration asks for; the assignment is `failed`, with the agent's reason
in words. An answer that says no is a result: declare an output that can
say it, as `check` does with `passed`, or every "no" comes back as a
failure with free text. A result that does not fit the output schema never
reaches the app: the agent is told what is wrong and corrects it. Declare
one whose value JSON can write: a result the schema turns into something
else (a `BigInt`) is refused to the agent, which can only give another or
fail the assignment.

### A restart

After a restart of the app's server no assignment is left. The client of a
page that reconnects tells `lost` for each one it held open, and `absent`
for the agent; a `cancel` of an earlier id is refused `unknown-id`; what an
agent returns for one is dropped. The app that must not lose work hands it
again, from its own store. An agent that waited finds its way back by
itself, within about two minutes; until then `assign` is refused
`agent-absent`. The [API reference](api.md#channel) has every member, field
and refusal.

## Hosted: your users' own agents

Everything else in this guide is **local mode**: the cockpit runs on the
person's own machine, in the app's server, and starts the agent there. This
section is of **hosted mode**: your app is a site with many users, each user
runs their own Claude Code on their own machine, with their own login and plan,
and it connects to your site over the network. The site hands it work and is
given the results.
[examples/study-desk](../examples/study-desk/DEMO.md#as-an-apps-own-site) is the
app this section is taken from: the desk of [Assignments](#assignments), above,
served to two users by a second server file.

### Which mode

|                             | Local: `createCockpit`                                        | Hosted: `createHostedCockpit`                                                          |
| --------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Your app is                 | a tool a person runs on their own machine                     | a site, one server for all its users                                                   |
| The agent runs              | on that machine, in tmux                                      | on each user's machine, wherever they are                                              |
| Who starts it               | the app: `run`, `send`, `open`                                | the user, in their own terminal. **The app starts nothing on their machine**           |
| How work reaches it         | a prompt the app sends, or an assignment                      | an assignment, once the user told their agent to take them                             |
| What a page has             | sessions, terminal, asks, activity, the channel               | the channel alone, of the user signed in                                               |
| Permissions, files, sandbox | the app's and the cockpit's rules, in each session's settings | the user's own: the app has no say, and is told nothing of what the agent does besides |
| Who a caller is             | whoever holds the app's link                                  | the app's own accounts and tokens                                                      |
| The server's machine needs  | tmux, Claude Code and its login ([machines](machines.md))     | Node 22 or later, and none of these                                                    |

If your app must type a prompt, show the terminal, or answer the agent's
permission asks, it is a local app. An app may be both: the declaration, the
handlers and the views are the same in the two modes, and only two things
change:

- the factory: `createHostedCockpit` on the server, `createHostedCockpitClient`
  on the page;
- whom work is for: `{ user, key }` in place of `{ key }`. A key names one place
  a user's agent works at, a course or a project; a small app has one key for
  everybody, as here.

What your site brings, and the cockpit does not have: accounts and a sign-in, a
token for each user's agent, a store of the results, TLS, and a limit on how
often anybody may ask. [Security](security.md#hosted-mode-what-it-guards-and-what-the-app-must-do-itself)
says each, with its reason: read it before you open such a site.

### The files

```sh
npm install @duongtdn/agent-cockpit zod fastify
```

The excerpts below are the example's own files. To start from the whole of it,
copy the folder
[examples/study-desk](https://github.com/duongtdn/agent-cockpit/tree/main/examples/study-desk)
into an app of yours, one whose `package.json` says `"type": "module"`, and run
`node server-hosted.js` in it (`server.js`, the job of `jobs.js`, and
`index.html` and `page.js` of `page/` are local mode's). It prints two users to
sign in as, and the command for an agent that calls no model: that one is of a
clone of the repository, after `pnpm install` there. Without it, any Claude Code
of yours does, and each question is then a real model call.

These are the files the two modes share, taught above:

- `channel.js`, the declaration ([Declaring one](#declaring-one));
- `handing.js`, the routes that hand work, `work.js`, a store of the results,
  and `page/desk.js`, the forms and the line ([Assignments](#assignments));
- `page-files.js`, which serves the page and the browser modules it imports:
  the package's `client/`, `channel/` and `shared/` as built, and zod's, named in
  the page's import map. With a bundler you need none of it.

### The server

The cockpit is given the app's own two answers to "who is this?": of a token an
agent sends, and of a browser's request. It has two mounts: the agents reach
one, with a token; the pages reach the other, with the app's cookie.

From [examples/study-desk/server-hosted.js](../examples/study-desk/server-hosted.js):

```js
const cockpit = createHostedCockpit({
  name: APP_NAME,
  channel,
  authenticate: accounts.userOfToken,
  browserUser: accounts.userOf,
  origins: [ORIGIN],
});
// …
const app = Fastify();
await app.register(agentFastify(cockpit), { prefix: '/agent' });
await app.register(cockpitFastify(cockpit), { prefix: '/cockpit' });
await app.register(theApi, { prefix: '/api' });
```

`ORIGIN` is where the browser finds your pages, exactly as it writes it: scheme,
host, and the port if there is one. On this machine that is
`http://127.0.0.1:4360`, and `http://localhost:4360` is then refused, since it is
not listed. Once the site is public it is `https://` and its name, whatever
address the server itself listens on behind your proxy.

`authenticate(token)` and `browserUser(request)` give a user's id, or
`undefined` for nobody; either may be asynchronous, and has 10 seconds. Both give
**the same id for the same person**: that is how work asked for on a page finds
that person's agent. Each is asked often, at every request and every 40 seconds
for what stays open, so a costly lookup is yours to cache. An id is never given
to another person later.

Neither the sign-in of your site nor a check of its cookie goes in front of
`/agent`: an agent has no cookie. The [API reference](api.md#hosted-cockpit) has
the same mounts for Express, with the server's `upgrade` event beside them; there
they come **before** `express.json()`, which would read the body first. On a plain
`node:http` server, your code takes the mount off `request.url` itself, as
[Getting started](#getting-started) shows.

### Signing in, and the token

A user has two proofs: a cookie, for their browser, and a token, for their agent.
Your app makes both, and the example's `accounts.js` shows what each needs. One
function says who is signed in, for the cockpit and for your own routes alike.
Were they two that can differ, a page reloaded because the cockpit knows nobody
would be drawn again by your routes, and reload for ever.

From [examples/study-desk/accounts.js](../examples/study-desk/accounts.js):

```js
userOf: (request) => signIns.get(digestOf(secretIn(request))),
// …
/** The user a token is of, or `undefined`. */
userOfToken: (token) => tokens.get(digestOf(token)),
// …
/** Makes a user's token, in place of the one they had. It is kept nowhere: show it now, once. */
newToken(user) {
  // "made-up": what the scripted agent of `DEMO.md` may be given, and nothing that looks real.
  const token = `made-up-${randomBytes(32).toString('hex')}`;
  forgetToken(user);
  tokens.set(digestOf(token), user);
  return token;
},
```

Only a digest of the token is kept, so that a copy of your store opens nothing;
the token itself is in the one answer that made it. Give yours a prefix of your
own, by which a token that leaked is recognized. A token is made of
`A-Z a-z 0-9 . _ ~ + / = -`, 1,000 characters at most.

To replace a token or take it back, **forget it first, then `revoke` the user**:

From [examples/study-desk/server-hosted.js](../examples/study-desk/server-hosted.js):

```js
api.post('/token', async ({ user }) => {
  const token = accounts.newToken(user);
  // After the old one is forgotten: before, an agent that holds it would connect again at once.
  await cockpit.revoke(user);
  return { token };
});
```

`revoke(user)` ends what the user's agents have open: their work is `lost`, they
are `absent`, and the user's pages connect again. It is no ban: whoever comes
with a token you still know is served.

### Handing work to the user's agent

As in local mode, a page asks a route of yours, and the route decides what the
agent is given. Two things are new. The work is for the agent of **the user the
cookie names**, never of one the page names:

From [examples/study-desk/server-hosted.js](../examples/study-desk/server-hosted.js):

```js
// The user is the cookie's, never one the page names.
const assign = ({ user }, message, input) =>
  cockpit.channel.assign({ user, key: DESK }, message, input);
addHandingRoutes(api, assign);
```

And the page says whom it was drawn for, which the route compares with the
cookie. A browser has one cookie for all its tabs: a page Ann left open sends
Ben's, once he signed in in another tab, and what she typed there is not for his
agent. So one hook, before every route that is a user's:

From [examples/study-desk/server-hosted.js](../examples/study-desk/server-hosted.js):

```js
api.decorateRequest('user');
api.addHook('onRequest', async (request, reply) => {
  const user = accounts.userOf(request);
  // A page left open may be another user's by now: what they typed there is not for this one's agent.
  if (user === undefined || request.headers['study-desk-user'] !== user) {
    return reply
      .code(401)
      .send({ error: 'no-user', message: 'This page is not the signed-in user’s: reload it.' });
  }
  request.user = user;
});
```

The header proves nothing, since any program can send it: the cookie is the
proof, and the header is only the page's word on whose page it is. Before that
hook, another refuses each request that changes something and does not come from
a page of yours (`Origin`), sign-in and sign-out among them.

`assign` resolves and refuses as in local mode. `agent-absent` is the everyday
case here: the user has not started their agent. Say so in your own words, and
point to how it is connected (below), as the example's page does.

### Each user's results

On the server you are told of every user's work, so keep it by its user:

From [examples/study-desk/server-hosted.js](../examples/study-desk/server-hosted.js):

```js
// Each user's results, kept apart: the cockpit tells the server everybody's.
const stores = new Map();
function workOf(user) {
  if (!stores.has(user)) stores.set(user, createWork());
  return stores.get(user);
}
for (const message of ['answer', 'check']) {
  cockpit.channel.followAssignments(message, (assignment) =>
    workOf(assignment.target.user).told(assignment),
  );
}
```

`cockpit.channel.cancel(id)` and `respond(id, …)` reach every user's too, on the
server. Leave both to the page, whose client is served only those of who is signed in; a
route of yours that takes an id from a page checks first whose it is.

### The page

The page is drawn once, for one user, and loaded again whenever that may be
another. Its client holds no token: the browser sends your cookie.

From [examples/study-desk/page/hosted.js](../examples/study-desk/page/hosted.js):

```js
const client = createHostedCockpitClient({ baseUrl: '/cockpit', channel });
client.on('error', (error) => {
  if (error.code === 'no-user') location.reload();
  else byId('connection').textContent = explain(error);
});
const presence = createPresenceView(byId('presence'), client.serverTime);
client.channel.followPresence(presence.show);

const desk = createDesk({ client, askApp, refusals: REFUSALS });
client.on('connected', () => {
  byId('connection').textContent = 'Following.';
  // What settled while the page was not connected, the app's store alone can tell. And the
  // read says whom the page was drawn for: were another signed in before the page first
  // connected, the cockpit would take it for theirs, and only this refusal loads it again.
  void desk.readBack();
});
```

- **On `no-user`, reload.** Nobody is signed in any more, or somebody else is.
  Once a page has connected, the client gives it nothing of another user's, whatever
  the order in which people sign in and out; what the page drew before stays on it
  until it is loaded again, which is why you reload it. Ask who is signed in before you make
  a client, as the example does (`/api/account`), or the sign-in page would
  reload for ever.
- **At each `connected`, read your store again, by a guarded route.** It does two
  things. It asks your app, with whom the page was drawn for, whether that is still
  who is signed in: the cockpit takes a page for the user it first connects as, so
  one drawn for Ann whose browser Ben signed in to before that is Ben's to the
  cockpit, and shows his work under her name until your route refuses the read and
  the page reloads. A page with no store to read asks any guarded route of yours. And
  it brings what was handed and settled while the page was not connected, which is
  told by nobody. An assignment told `lost`
  may only be one the cockpit no longer knows: your store is right
  ([`lost` on a page](api.md#lost-on-a-page)).

The rest is local mode's: `desk.js` follows the assignments and the agent's
question by the same client, and does not know which of the two it was given.
What it asks of your own routes goes by one function, which says whom the page was
drawn for and reloads it on a `401`:

From [examples/study-desk/page/hosted.js](../examples/study-desk/page/hosted.js):

```js
async function askApp(path, init) {
  const headers = { ...init?.headers, 'study-desk-user': account.user };
  const answer = await fetch(path, { ...init, headers });
  if (answer.status === 401) location.reload();
  return answer;
}
```

### How a user connects their Claude Code

The app cannot do this for them, so its page tells them how. `claudeCodeSetup`
gives the commands to show; it runs nothing.

From [examples/study-desk/server-hosted.js](../examples/study-desk/server-hosted.js):

```js
const setup = claudeCodeSetup({ name: APP_NAME, url: `${ORIGIN}/agent`, key: DESK });
```

From [examples/study-desk/page/connect-view.js](../examples/study-desk/page/connect-view.js):

```js
/** What puts the agent to work, once a session: Claude Code waits for its person's word. */
const SENTENCE = 'Call next_assignment and keep the loop going.';
// …
showToCopy(byId('keep-token'), commands.keepToken);
showToCopy(byId('add-entry'), commands.addEntry);
showToCopy(byId('start'), commands.start);
showToCopy(byId('sentence'), SENTENCE);
showToCopy(byId('remove-entry'), commands.removeEntry);
showToCopy(byId('forget-token'), commands.forgetToken);
```

What the user does, and what your page has to say at each step, since no command
can ([page/hosted.html](../examples/study-desk/page/hosted.html) has the words):

| Step                                                   | When                          | What they meet                                                                                                                                                                                                    |
| ------------------------------------------------------ | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Make a token, on your page                          | once, and to replace it       | It is shown once                                                                                                                                                                                                  |
| 2. Run `keepToken`                                     | once on each machine          | It asks for the token: they paste it **then**, and nothing shows. It is kept in a file only their account can read                                                                                                |
| 3. Run `addEntry`, in a new, empty folder              | once a folder                 | Your site is added to Claude Code's settings, for that folder alone                                                                                                                                               |
| 4. Run `start`, in the folder                          | each time they want to work   | The first time, Claude Code asks whether to trust the folder, with "No, exit" selected. A yes lets it run the command that makes the headers, which it may not mention: say that it is `cat` of `setup.tokenFile` |
| 5. Type the sentence, once Claude Code is ready        | once each time it was started | Claude Code asks before it first uses each tool of your site's. Until the first is allowed your page says `absent`, then `waiting`. "No such tool": it was still connecting, tell it again                        |
| To undo it: `removeEntry` in the folder, `forgetToken` | when they leave               | The entry and the token's file are gone                                                                                                                                                                           |

The commands are for a shell of Linux, macOS or WSL; the package's tests run them
on Linux. They hold no token, so a page may show them to anyone.

From then on the user stays on your page. What they may ask you about:

- **The agent says it waits in the background.** After about two minutes Claude
  Code moves a waiting call there and ends its turn. That is normal: the next
  assignment wakes it. The terminal stays open.
- **They closed the terminal, or their machine slept.** The agent is `absent`
  within about a minute and what it held is `lost`; your app hands that again if
  it must not be lost. They run `start` and type the sentence again.
- **They made a new token.** The agent that waited goes on trying for about a
  minute, and takes the new one if it was kept by then. After that it is closed
  and started again.
- **They started a second agent on the same key.** The newer one has the work, and
  the older is told to stop.

### Running the site

- **One process.** Every line and connection is in the memory of the process that
  serves it, so one process serves all the agents and the pages. A restart loses
  what is open: a page is told `lost`, and an agent that waited is told to call
  again, some times. In the example the accounts are in memory too; yours are not.
- **TLS**, since a token and a cookie go in every request.
- **`Cache-Control: no-store`** on every answer of a user's own, the one with a new
  token above all, as the example's API sets it. The cockpit's own answers have it.
- **A proxy in front** passes the `Host` and WebSockets on, does not buffer the
  answers, and does not cut one that is written to every 15 seconds. It answers
  its own refusals of an agent, a limit's among them, with 429 or 503: Claude Code
  takes a 401 or a 403 for a bad token. The package's tests run behind no proxy:
  try yours with an agent that waits for some minutes. One that keeps the sign-in
  itself answers a signed-out browser with a 401 under the pages' mount, and never
  with a redirect, which [tells a page nothing](security.md#hosted-mode-what-it-guards-and-what-the-app-must-do-itself).
- **`server.keepAliveTimeout = 65_000`** on `node:http` and Express, or an agent
  opens a connection for each answer it sends. Fastify's own default is longer.
- **To stop**, `cockpit.close()` first, which ends the agents' calls and the
  pages' WebSockets, then the server, which those would hold open.

The [API reference](api.md#hosted-cockpit) has every option, bound and refusal.

## The activity stream

What a session does, as events an app follows live: each prompt and who
gave it, each text the agent showed, each tool call with a one-line summary
and how it ended, each ask and its settlement, each call of the app's
channel, each background task's start and finish, a compaction, the end of
each turn (with its error when it failed), an interruption, and the move
to a new conversation. The events
are the same whatever the agent; the [API reference](api.md#activity) has
every field.

On the server:

```js
const stop = cockpit.activity.follow(key, (event) => {
  if (event.type === 'tool-started') log(`${event.tool}: ${event.summary}`);
});
```

The handler gets the events the cockpit holds of the key, oldest first,
then each new one, in the agent's own order: a reply's text before the
tool it calls, the last text before the turn's end, even when the session
ends or a `/clear` follows at once. The cockpit reads the
texts from the agent's transcript and keeps that order by holding what the
agent's hooks tell until the transcript catches up, so an event reaches the
handler a moment after it happened (2 s at most), with `at` the time it
happened. On the page, the client does the same over the wire:

```js
const stop = client.activity.follow(
  key,
  (event) => {
    if (event.type === 'gap')
      redraw(event.snapshot); // older events were let go
    else pane.add(event);
  },
  (snapshot) => showWhereItStands(snapshot), // as each connection opens
);
```

Across a dropped connection the client reconnects by itself after the last
event it received, and the cockpit gives what the page missed. It holds the
newest 1 MiB of each key's events, until the key is removed or the server
stops; when it no longer holds all the page missed (a long absence, a
removal, a restart of the app's server), the page gets a `gap` with where
the key stands — its session, its pending asks and channel requests — and
the events from then on. That snapshot is the present: an event the
cockpit still holds for the agent's order may follow it, such as the
`ask-opened` of an ask the snapshot already lists (the same ask, by its
`id`).

A key's line may span several conversations of its agent: a run or an
open with `fresh`, a conversation the agent no longer kept, or a `/clear`
typed in its terminal starts a new one. The stream tells each move once, as
a `conversation-began` event between the last event of the conversation
left and the first of the new one, with its `reason` (`fresh`,
`fresh-on-request`, `conversation-gone` or `cleared`); every event names
its `conversation`.

### Reading history

What came before the events the cockpit holds (the turns before the page
was loaded, before a `gap`, before the server started) is read from the
agent's own record of its conversations, a page at a time:

```js
let joined = false;
let older;
const stop = client.activity.follow(
  key,
  async (event) => {
    if (event.type !== 'gap') return pane.add(event);
    redraw(event.snapshot);
    pane.fillBefore(event, (await client.activity.history(key, { before: event.cursor })).items);
  },
  async (snapshot) => {
    if (joined) return; // the first connection's: what came before its events
    joined = true;
    const page = await client.activity.history(key, { before: snapshot.cursor });
    pane.prepend(page.items);
    older = page.before;
  },
);

// "Earlier": the next older page, while there is one.
async function earlier() {
  if (older === undefined) return;
  const page = await client.activity.history(key, { before: older });
  pane.prepend(page.items);
  older = page.before;
}
```

A page ending at a cursor holds what the stream told through that cursor
and nothing after it, so the history and the events join with nothing told
twice and nothing missed, conversation boundaries included. Its items are
the same events, oldest first, but for what the agent does not record (an
ask's opening and settlement, a withdrawn prompt), and a
`conversation-gone` stands for a conversation the agent no longer keeps.
`history(key, { task })` reads a background task's own activity; `{
conversation }` one conversation alone. The [API
reference](api.md#history) has the rest.

A prompt's `source` says who began the turn: `app` for a prompt the
cockpit gave the agent, `terminal` for one a person typed in its terminal,
`agent` for a turn the agent began itself (a background task's
notification, a subagent's report). An ask is told opened once: who may answer it now is read
from `asks.follow`.

## The one-shot call

Some work needs the model, not a session: a translation, a summary, a
label for a text. `cockpit.oneShot(prompt, { model })` calls the agent
once, headless, and gives back its answer: no session, no terminal, no
tool, nothing listed in `sessions`, nothing kept. With `output`, a zod
schema of an object, the model answers with an object the schema
describes, which the cockpit checks again, and `result` is the schema's
parse of it, typed.

A call spends on the account the agent is logged in with, so it belongs
to the app's server: the cockpit gives a page no way to make one. An app
that offers it to a page puts its own route between them, which proves
the page, bounds what the page may ask, and turns a failure into an
answer the page can show. The route of the example _Translate and access_
translates a text into Vietnamese.

From [examples/translate-and-access/server.js](../examples/translate-and-access/server.js):

```js
const Translation = z.object({ translation: z.string() });
```

```js
api.post('/translate', async (request, reply) => {
  if (proofOf(request) === undefined) return refuse(reply);
  const text = request.body?.text;
  if (typeof text !== 'string' || text.length < 1 || text.length > MOST_TEXT_CHARACTERS) {
    return reply.code(400).send({
      error: 'bad-text',
      message: `Give a text of 1 to ${MOST_TEXT_CHARACTERS} characters.`,
    });
  }
  // The call ends when it takes too long, or when the page stops waiting for it.
  const pageGone = new AbortController();
  reply.raw.on('close', () => pageGone.abort());
  try {
    const { result, cost, duration } = await cockpit.oneShot(text, {
      model: 'haiku',
      system: "Translate the user's text into Vietnamese. Give only the translation.",
      output: Translation,
      signal: AbortSignal.any([AbortSignal.timeout(TRANSLATION_TIMEOUT_MS), pageGone.signal]),
    });
    return { translation: result.translation, cost, duration };
  } catch (error) {
    if (!isCockpitError(error)) throw error;
    const status = error.code === 'aborted' ? 504 : 502;
    return reply.code(status).send({
      code: error.code,
      ...(error.code === 'api-error' && error.status !== undefined ? { status: error.status } : {}),
    });
  }
});
```

- **The signal** is the app's bound: a call has none of its own. The
  agent's process is ended when it aborts, and the call rejects with
  `aborted`, the signal's reason as its `cause`. Here it aborts after a
  minute, or when the page's request closes: nobody waits for the answer
  any longer.
- **The cost** comes with every answer, in US dollars, as the agent
  estimates it, with the tokens and the duration. The example shows it
  beside the translation; an app that bills or caps its calls counts it.
- **The failures** are `CockpitError`s: `not-logged-in`,
  `model-unavailable`, `api-error` (with the API's `status`),
  `invalid-output` (no object the schema takes), `aborted`, and the
  agent's `agent-not-found` and `agent-too-old`, as a launch has. The
  route answers each with its code, never with the error's message, which
  is for logs.
- **The provider** is the one the server's environment names
  (`ANTHROPIC_BASE_URL`, a proxy, a cloud provider's variables), on the
  agent's login. A call reads none of the person's Claude Code settings:
  a provider set only there reaches their sessions, not a call. Set it in
  the server's environment for both.

A call runs in the state folder, with none of the project's or the
person's instructions, hooks or MCP servers, and writes no conversation.
`close()` ends the calls under way, which reject with an error with no
code. The options, the result and every error are in the
[API reference](api.md#one-shot-call).

## The terminal

The agent's real terminal, mounted in the app's page. `mountTerminal(element,
key, { baseUrl })` puts an xterm.js terminal of the cockpit's own in the
app's element, fits it to the element and follows its size, and attaches it
to the session. The app owns the element, its size and how the status
shows; the cockpit owns the rest: reconnecting after a drop, the keys the
agent needs (for Claude Code, Shift+Enter types a new line), and copying.
Text the session copies — the agent's own selection, tmux's — reaches the
person's clipboard; a selection of the terminal's own, made with Shift+drag
(Option+drag on macOS), is copied by Ctrl+C, which then sends nothing to the
agent. `dispose()` removes the terminal; the session goes on. Once the
session has ended there is nothing to attach to: the status is `ended`.
`terminal.on('error', handler)` tells why it could not connect (`no-token`,
`refused` with its `cause`, `unreachable`); refused by the app's `terminal`
switch (`terminal-off`), it stays `closed` and stops trying.

The terminal needs `node-pty`, which the app declares in its own
`package.json` (`npm install node-pty`; on Linux and WSL it compiles, with
python3, `make` and a C++ compiler, see [machines](machines.md#installing-on-linux)).
The cockpit loads it as it starts, unless `terminal` is `'off'`; when it
cannot, `createCockpit` rejects with `terminal-unavailable`, its `cause`
the loader's error, before it opens anything. An app that mounts no
terminal sets `terminal: 'off'`: it needs no `node-pty`, and every terminal
request is refused `terminal-off`.

The server sends a terminal what the session draws as it comes, the pieces
that arrive together joined into one message. A page that stops reading (a
tab the browser froze, a sleeping laptop, a dead connection) is let go once
the server holds 4 MiB of output for it: its socket is closed with `4001`
and the terminal reconnects at once (`connecting`, then `open`), the screen
drawn anew; the lines that scrolled past meanwhile are missing from its
scrollback. The session and its other terminals go on untouched.

While the cockpit types a prompt into a session (a send, a run into an
`idle` session, a long first prompt), every page terminal attached to it is
`held`: what the person types is kept by the server, not typed into the
app's prompt, and reaches the session once the send is over, however it ended — in the order typed, each key as it was
sent, so that the agent reads typing, not a paste; the status is then
`open` again. One exception: while a long first prompt waits for the input
box, a start-up dialog in its place drops the keys kept, so that they
answer no dialog the person had not seen; the status is `open` again and
the keys typed from then on reach the dialog (the terminal does not yet
tell the person that keys were dropped). A long prompt takes a while to type (about 25 seconds for
100,000 characters), so a page shows the status. Resizing still applies.
A terminal closed during the send drops what it kept, and one that keeps
over a megabyte of keys is closed (it reconnects, held). A person's own
`tmux attach` to the session is not held.

## The Claude Code driver

`claudeCode(options?)` is the driver an app gives `createCockpit`. It
launches `claude` from the server's `PATH` in a tmux session, with settings
of its own: the hooks that report to the cockpit, the app's rules, and the
lines that keep the agent from the cockpit's files, the app's port and
the files the cockpit can name that start code at its next launch: its
settings, its configuration files and `.mcp.json`, the hooks' scripts,
agents and skills of a `.claude` folder, the person's plugins, agents and
skills ([security](security.md#keeping-the-agent-out)). In `acceptEdits`
(inside the work folder), `auto` and `bypassPermissions` the agent's file
tools write unasked and act as the person: those denies are defense in
depth, not a boundary.
The person's own Claude Code settings still load below them, unless the app
narrows them. One of theirs gives way in every session: the input box's
editor is the standard one (`editorMode: "normal"`), so a person who uses
vim mode does not have it in the cockpit's sessions — in vim's NORMAL mode,
which the screen does not show, a prompt the cockpit types would run as
vim's commands. Its options ([reference](api.md#claudecodeoptions)):

- `permissionMode` and `permissions`: the mode every session runs in
  (`default` unless the app says), and the rules it writes above the
  person's and the project's. A job's driver part may change them for its
  sessions.
- `model`: the model of every session, else the person's default.
- `pluginDir`: the app's own Claude Code plugin, for its sessions only.
- `settingSources` and `otherMcpServers: false`: fewer of the person's and
  the project's settings, and none of their MCP servers.
- `acceptOpenNetwork`: needed with an open mode (its network, or its file
  tools' unasked writes), in a cockpit opened beyond loopback
  ([security](security.md#each-modes-network-and-writes)).
- `sandbox`: the agent's sandbox, below.

### The sandbox

The agent's sandbox confines the commands it runs: their files and their
network. The person may turn it on in their own settings; an app that
needs it gives `claudeCode({ sandbox: true })`, or the sandbox's
exceptions (`{ excludedCommands, allowUnsandboxedCommands,
allowedDomains }`). The option
only turns the sandbox on: left out, the person's settings decide, and
`false` is refused. A session the app asked to sandbox never runs
unsandboxed: a launch where the sandbox's programs are missing (`bwrap`
and `socat`, on Linux), or where `bwrap` cannot make the nested namespace
the sandbox needs (an AppArmor-confined one, probed once), is refused with
`sandbox-unavailable`, whose `cause` says what to install or allow, and an
agent that finds the sandbox unavailable in any other way stops before it
takes the prompt (the session ends `lost`).
[Machines](machines.md#the-agents-sandbox) says what a machine needs.

An app that runs its sessions in the sandbox to hide a secret its server
keeps in a file, and whose scripts must still reach a narrow listener of
the app's on another port, a git host or a package registry, lists them in
`allowedDomains`, without letting any command out of the sandbox:

```ts
claudeCode({
  sandbox: { allowedDomains: ['127.0.0.1:8766', 'github.com', '*.npmjs.org'] },
});
```

Each entry is written into the session's allow-list as given, after the
cockpit's own listener. Four things to know:

- **The spelling counts.** The sandbox matches a host as the command
  writes it: `localhost:8766` does not let `127.0.0.1:8766` through, nor the
  reverse, and `[::1]` and `0.0.0.0` are hosts of their own. A numeric
  spelling is read as the address it stands for (`127.1`, `2130706433`),
  so `127.0.0.1:8766` serves those too. Give the spelling your scripts use.
- **A port is optional.** `github.com` opens every port of the host;
  `github.com:443` only that one. `*.npmjs.org` covers every subdomain, not
  `npmjs.org` itself.
- **Your own port is never reachable.** The sandbox refuses the ports your
  server listens on, whatever the list holds, in every mode. An entry that
  names one (by any local spelling, `127.0.0.2` and the rest of
  `127.0.0.0/8` included) fails the launch with `invalid-options`, its issue
  at `['sandbox', 'allowedDomains', i]`. Never list your server's own public
  host: it would reach your server from afar, and nothing can tell it.
- **The list is not the whole list.** The person's own settings add their
  entries (a project's are ignored, unless the app lets commands out of the
  sandbox with `allowUnsandboxedCommands: true`), and
  in `bypassPermissions` every host passes unasked; in `default` a host not
  listed is not reached without the person's say-so.

A form that matches nothing (a URL, a trailing dot, `*` anywhere but as the
first label, `127.1` as an entry) is refused by `claudeCode()` with
`invalid-options`, and so is `*` alone, which would open the whole network:
that is `acceptOpenNetwork`'s, not the list's. A job's driver part does not
take `allowedDomains`.

### Versions

Each driver is tested on a range of the agent's versions.
`cockpit.status()` gives the version last read, whether it was tested, and
the range. Before each launch the driver reads the version of the agent
the launch would run: a missing agent, or one that fails, hangs (10
seconds) or prints no version to `--version`, is refused with
`agent-not-found`, one older than the range with `agent-too-old`; a newer
one, or a build with a suffix (`2.1.340-beta`), runs, and
`cockpit.on('untested-version', handler)` tells the app once per version,
so that it can warn the person. [Machines](machines.md#the-agents-tested-range)
gives the range.

### Variables

Each launch starts from the server's environment. The app names its
secrets in `createCockpit({ hiddenEnv })`, and no agent gets them, nor the
app's tmux server; the driver removes Claude Code's own variables, which a
server started from a Claude Code terminal would otherwise pass on. Hiding
is hygiene, not a boundary: a process of the app's user, the agent among
them, can read the server's own environment
([security](security.md#the-variables-an-app-hides)). A `CLAUDE_CONFIG_DIR`
or a `HOME` that is relative, or whose path holds a character a permission
rule reads as its own, is refused with `invalid-options`: the rules that
keep the agent from its own configuration could miss it.

## Errors

Every failure the cockpit reports is a `CockpitError`: one class, with a
kebab-case `code` that tells the failures apart and decides the other fields
the error carries, and a `message` in English for logs and developers.
`isCockpitError(value, code?)` tells one from any other thrown value. The
server and the browser client use the same class, codes and fields. The codes
are listed in the [API reference](api.md#errors). A call of the client
rejects with the error the server raised, rebuilt with its code and fields;
`unreachable` when the server cannot be reached. Why one of the client's live
streams cannot connect goes to `client.on('error', handler)`, once per failed
attempt, while the stream goes on trying. A handler of the app's that
throws, there or on a terminal, stops neither the other handlers nor the
reconnecting: what it threw goes to `console.error`.

On the server, a failure the cockpit cannot tell a page of — its handler's
own 500, an `authorize` that threw, the agent-facing listener's 500 — goes
to `cockpit.on('error', handler)` as `internal-failure`, with `where` and
the `cause` that was thrown; with no handler, to `console.error`.
