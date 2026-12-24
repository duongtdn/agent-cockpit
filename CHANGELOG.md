# Changelog

What changes for an app that uses `@duongtdn/agent-cockpit`, release by
release. The versions follow semantic versioning; before 1.0, a minor release
may break.

## Unreleased

### Fixed

- One false reply from tmux no longer ends a live session. On a machine short
  of memory, tmux could say that no server runs while the app's did: the
  session was told `ended`, `reason: 'lost'`, its agent still running, and
  every later `send`, `run` or `open` of its key failed `session-exists` until
  the app's server restarted. A session is now told gone only once its agent's
  process is gone too.
- A `run`, a `send`, an `open` or a `remove` on a key listed `ended` whose
  agent runs all the same takes its session back, as a restart of the app's
  server does, and then acts on it as it is; the agent's work under way is kept.

## 0.6.0 - 2026-12-24

The Claude Code driver's tested range is 2.1.346 to 2.1.357.

Tested on Ubuntu 26.04.1 LTS (tmux 3.6) and Ubuntu 22.04.5 LTS (tmux 3.2a), Linux x64.

### Added

- `@duongtdn/agent-cockpit/hosted`, a new entry: the channel alone, for an
  app's own site whose users each run their agent on their own machine and
  connect it over the network. `createHostedCockpit({ name, channel,
  authenticate, browserUser, origins, assignments, limits })` serves the
  agents at `handleAgent`, by the user a bearer token is of and the key its
  address names, and the site's pages at `handle` and `upgrade`, each shown
  the channel of the user `browserUser` says it is of, and no other's; its
  `channel` has the members of `cockpit.channel` over `{ user, key }`, and
  `revoke(user)` ends a user's agents and closes their pages. See
  [Hosted cockpit](docs/api.md#hosted-cockpit).
- `createHostedCockpitClient({ baseUrl, channel })`, in
  `@duongtdn/agent-cockpit/client`: a hosted cockpit's page. It has the
  `channel` of `createCockpitClient`, `on('error')` and `serverTime()`, holds
  no token, and tells `no-user` when its person is signed out. A page belongs to
  the user it first connected as: once its browser is another's, it is given nothing
  and sends nothing more, and is told `no-user`, on which the app reloads it; it
  asks whose it is as it is shown again. Whom the app drew it for before it
  connected the cockpit does not know: the app asks its own route at each
  `connected`. `on('connected')` tells each connection, once the followers were
  told what changed. Types
  `HostedCockpitClient`, `HostedCockpitClientOptions`,
  `HostedClientMembersOf` and `PagePlace`.
- `claudeCodeSetup({ name, url, key })`, in
  `@duongtdn/agent-cockpit/claude-code`: the commands with which a user of a
  hosted cockpit connects their own Claude Code to one key (keep the token,
  add the entry, start, and their undoing). None holds a token: the user
  types theirs into their own terminal. Types `ClaudeCodeSetup` and
  `ClaudeCodeSetupOptions`. See
  [A user's Claude Code](docs/api.md#a-users-claude-code).
- `agentFastify(cockpit)`, in `@duongtdn/agent-cockpit/fastify`: mounts a
  hosted cockpit's `handleAgent` on Fastify. `cockpitFastify` mounts its pages'
  side, as it does a cockpit of sessions.
- Assignments: work the app hands an agent through the channel, and whose
  result the agent returns. `assignment({ description, input, output })`
  declares one beside the notices and the requests
  (`@duongtdn/agent-cockpit/channel`, with the types `Assignment`,
  `AssignmentNames`, `AssignInput` and `AssignmentResult`). The agent waits
  for work on the tool `next_assignment` and returns it with `return_<name>` or
  `fail_assignment`. On the server, `cockpit.channel.assign({ key },
  message, input)` hands one (refused `invalid-input`, `agent-absent` or
  `line-full`), `presence({ key })` reads where the agent stands in the
  loop; on the server and in the browser client, `followAssignments`,
  `followPresence` and `cancel(id)`. A browser cannot hand an assignment.
  New types: `ChannelAssignment`, `ChannelPresence`, `CancelResult`,
  `ChannelTarget` (server). New option: `createCockpit({ assignments: {
  lineLimit, grace, silenceLimit } })`. New path: `POST /channel/cancel`.
  Assignments are kept in memory: a restart of the app's server keeps
  none.
- An error code, `no-user` (401): a hosted cockpit's page whose browser is
  signed in to no account, or to another than the page is of. `refused.cause`
  has a new value, `'limit'`, and `internal-failure.where` three,
  `'agent-endpoint'`, `'authenticate'` and `'browserUser'`, all of a hosted
  cockpit alone: an app that switches on either handles them.
- `CockpitClient.serverTime()`: the time by the server's clock, as the
  channel's stream last told it. A page measures a presence's `silentSince`
  against it, whatever its own clock says.
- `examples/study-desk`: assignments in an app, handed through its own
  routes, followed and cancelled on its page; and the guide's section
  [Assignments](docs/guide.md#assignments).
- `examples/study-desk/server-hosted.js`: the same desk as an app's own site,
  on a hosted cockpit. Its users sign in, make a token, and connect their own
  Claude Code by the commands their page shows. The guide's section
  [Hosted: your users' own agents](docs/guide.md#hosted-your-users-own-agents)
  goes through it and says which mode an app is for, and the security document
  says
  [what such an app must do itself](docs/security.md#hosted-mode-what-it-guards-and-what-the-app-must-do-itself).

### Changed

- `Pending.kind` has a fourth value, `'next-assignment'`: a `waiting`
  session whose agent waits for its next assignment lists it, with no
  `id`. An app that switches on `kind` handles it (a page shows the
  session as ready for work), and a `send` to such a session is refused
  `wrong-state` with it. It appears only with an assignment declared.
- An activity `channel-call` event's `kind` has a third value,
  `'assignment'`, for a call of a tool of the assignment loop: its
  `message` is the tool's name, and it has no `id`. It appears only with
  an assignment declared.
- Every record of the channel that has `session` (`ChannelCall`,
  `ChannelSettled`, `ChannelAssignment`, `ChannelPresence`) has `target`
  beside it: the same `{ key }`, as `assign` and `presence` take one. A
  handler that reads `record.target?.key` knows whose work it is without
  knowing that a session is behind it.
- The browser client tells `lost` for each request a `follow` gave that the
  cockpit no longer knows as the page connects again: the app's server was
  started anew, or remembers its settlement no longer. It was told nothing, and
  the row stayed open on the page. On a page `lost` means no more than that: the
  app's own store may say how it ended. See
  [`lost` on a page](docs/api.md#lost-on-a-page).
- `ChannelCall` has `assignment?`: the id of the assignment the agent held
  when the call was taken.
- The first message of `/follow/channel` carries `at`, `assignments`,
  `assignmentsSettled` and `presence` beside `pending` and `settled`; the
  socket also sends `channel-assignment` and `channel-presence` messages. A
  client of an earlier version ignores them.
- The message of the client's `unreachable` for a request the server asked
  for again both times says so, and no longer names a renewal of the token.
- `cockpitFastify` takes what has `handle` and `upgrade` (the type
  `MountedCockpit`), and is generic no more: a call that wrote its type
  argument by hand drops it.
- `Cockpit` and `CockpitClient` are type aliases, no longer interfaces. An
  interface may extend them and a helper may be generic over their
  declaration as before; members can no longer be added to them by
  declaration merging.

### Fixed

- A live stream or a terminal whose connection was refused no longer waits for
  as long as the browser does on a server, or a proxy, that goes silent when asked
  why: after 15 seconds `on('error')` is told `unreachable`, and it is tried again.
- A bare `Cockpit` or `CockpitClient` takes one of any declaration, or of
  none, as the reference says: the compiler refused each but those of the
  very same declaration.
- `channel.on` and `channel.follow`, on both sides, type what their handler
  is given also when the declaration holds one message, or one request,
  alone: its `input` was `never`, and its `message` any string.
- A notice or a request whose input schema makes of it what JSON cannot
  write (a `BigInt` of a transform) no longer stops what the pages are
  told: while such a request was pending, a page that connected was sent
  nothing, and the failure, an unhandled rejection, could end the app's
  server. It is left out of what a page's `channel.on` and `channel.follow`
  give and of the activity snapshots' `requests`, and reported once on the
  server's `console.error`; the server's handlers are given it as before,
  and the activity's `channel-call` event still shows the call, with its
  arguments as the agent sent them.
- A message of over 1 MiB from a page (a paste into the terminal, say) closes
  its socket alone (`1009`): it ended the process of the app's server.
- A hook or a call of the channel sent behind another on one connection
  (HTTP pipelining) is let go of when that connection is lost: its ask or its
  request stayed pending, with nobody left to read an answer.
- A failure while the server opens a page's WebSocket closes that socket
  (`1011`: the client reconnects) and goes to `cockpit.on('error')`,
  instead of an unhandled rejection.

## 0.5.5 - 2026-12-23

The Claude Code driver's tested range is 2.1.346 to 2.1.356.

Tested on Ubuntu 26.04.1 LTS (tmux 3.6) and Ubuntu 22.04.5 LTS (tmux 3.2a), Linux x64.

### Fixed

- A subagent's report that Claude Code hands to its session as a message of
  its own is a turn the agent began itself: the activity's `prompt` tells it
  with `source: 'agent'` and no `text`, live and in history. It was told as
  a prompt typed in the terminal, with the report as its `text`.

## 0.5.4 - 2026-12-22

The Claude Code driver's tested range is 2.1.346 to 2.1.355.

Tested on Ubuntu 26.04.1 LTS (tmux 3.6) and Ubuntu 22.04.5 LTS (tmux 3.2a), Linux x64.

### Fixed

- `interrupt` on a session whose agent is gone resolves
  `nothing-to-interrupt` with `state: 'ended'` also when the session waited
  on a channel request and its turn's interruption had been read already: it
  resolved `interrupted`, with `state` `'idle'` or `'waiting'`, just before
  the session was told `ended`.

## 0.5.3 - 2026-12-20

The Claude Code driver's tested range is 2.1.346 to 2.1.353.

Tested on Ubuntu 26.04.1 LTS (tmux 3.6) and Ubuntu 22.04.5 LTS (tmux 3.2a), Linux x64.

### Fixed

- The published declarations no longer import `ws`. An app that type-checks
  its dependencies (`skipLibCheck: false`) failed with `TS7016` inside
  `dist/server/http/pty-bridge.d.ts`, because `@types/ws` is not installed
  with the package. The terminal bridge now names a small socket interface of
  its own, which a `ws` WebSocket fits.

## 0.5.2 - 2026-12-20

The Claude Code driver's tested range is 2.1.346 to 2.1.353.

Tested on Ubuntu 26.04.1 LTS (tmux 3.6) and Ubuntu 22.04.5 LTS (tmux 3.2a), Linux x64.

### Fixed

- A start-up dialog of Claude Code is recognized by its choice, not by its
  header or its question: a screen that asks the person to pick between rows
  (a `❯` mark on one of them) is a dialog the session waits on in the
  terminal, with `pending: [{ kind: 'terminal' }]`, where a reworded one used
  to be taken for a screen the driver did not know and could end a launch
  `unobservable` after 30 seconds. The bypass warning, the login choice and
  the first run's theme picker keep their names (`bypass-permissions`,
  `login`, `onboarding`) when only their header or question changes; a
  dialog whose choice is worded in a way the driver does not know is a
  dialog with no name, never another one.

- A prompt a person typed with an image attached, whose text reads like the
  agent's interruption marker, is no longer taken for an interruption: only
  the agent's own entry is.
- The agent's interruption, the end of a local command (`/clear`, `/context`,
  `/compact`, an unknown command) and the prompt of a turn it began for a
  background task are read by the fields of the entries it records, with the
  words it uses today as the other sign, so that a session still ends its
  turn, a launch command its wait, and a task's notification its turn when
  the agent rewords one of them. A command's own name row is never taken for
  its end.
- A panel a local command opens (`/help`, `/status`, `/cost`, `/config`,
  `/model`) is recognized by the frame the agent draws it under as well as by
  its words: one whose words changed is a panel with no name, the session
  `waiting` on it at once and `idle` when it closes, where it used to wait
  5 seconds as a screen the driver did not know. The agent's version is read
  from the first three-number token of the first line `claude --version`
  prints (`Claude Code 2.1.354`, `v2.1.353`), not only a line that begins with
  it.

### Changed

- The driver reads the agent's wording in one module, each reading with the
  versions of Claude Code it was seen on and a fallback for when the agent
  rewords it: by structure where the agent gives one (a start-up dialog by its
  choice, an entry by its fields), by its words otherwise.
- A nightly run now compares the screens and transcripts of the newest Claude
  Code release with the saved ones and reports each that reads differently.
- Tests and documents are restated around what each guards; no change to the
  package's interface.

## 0.5.1 - 2026-12-19

The Claude Code driver's tested range is 2.1.346 to 2.1.353.

Tested on Ubuntu 26.04.1 LTS (tmux 3.6) and Ubuntu 22.04.5 LTS (tmux 3.2a), Linux x64.

### Fixed

- The folder's trust dialog of Claude Code 2.1.353 is named again: a session
  waiting on it reports `pending: [{ kind: 'terminal', dialog: 'trust-folder' }]`
  and, when the person declines it, ends `declined` with `dialog: 'trust-folder'`.
  2.1.353 reworded the dialog's header and question, and the driver, which took
  them for the dialog's name, read it as a dialog with no name (the session
  waited and could be answered all the same). The driver now names it by its
  choice (an option that trusts a folder), and, where that is reworded too,
  reports a dialog with no name and never another one.

## 0.5.0 - 2026-12-18

The Claude Code driver's tested range is 2.1.346 to 2.1.351.

Tested on Ubuntu 22.04.2 LTS (tmux 3.2a) and Ubuntu 22.04.5 LTS (tmux 3.2a), Linux x64.

### Added

- `claudeCode({ sandbox: { allowedDomains } })`: hosts the agent's sandboxed
  commands may reach, in the sandbox's own form (`host`, `host:port`,
  `*.domain`, `[ipv6]:port`), written into the session's allow-list after the
  cockpit's own listener. A sandboxed session can reach a narrow listener of
  the app's on another port, a git host or a package registry, and still
  runs no command outside the sandbox. The app's own ports stay refused
  whatever the list holds: an entry that names one fails the launch with
  `invalid-options`, and `claudeCode()` refuses with `invalid-options` an
  entry that matches nothing or opens the whole network (`*`). The sandbox
  matches a host as written: `localhost` is not `127.0.0.1`. See the guide's
  "The sandbox".

## 0.4.1 - 2026-12-17

The Claude Code driver's tested range is 2.1.346 to 2.1.351.

Tested on Ubuntu 26.04.1 LTS (tmux 3.6) and Ubuntu 22.04.5 LTS (tmux 3.2a), Linux x64.

### Changed

- The tested range reaches Claude Code 2.1.351. The driver needed no change:
  in 2.1.348 and 2.1.351 the agent changed the words of the turn it starts
  after a background task is stopped, closes a blocked MCP call's connection
  after cancelling it, and, in `plan` mode, asks about a network reach
  beyond the allow-list when the turn ends instead of as the command runs
  (the session reads `idle` meanwhile, and a `send` closes the ask, no reach
  made). The contract rows now state what the driver relies on, not those
  details.

## 0.4.0 - 2026-12-15

The Claude Code driver's tested range is 2.1.346 to 2.1.347.

Tested on Ubuntu 26.04.1 LTS (tmux 3.6) and Ubuntu 22.04.5 LTS (tmux 3.2a), Linux x64.

### Changed

- `node-pty` is no longer a dependency: it is an optional peer
  (`^1.1.0`), there only for an app that mounts a terminal. An app with no
  terminal installs the cockpit with no native module and no build tools,
  on every platform. Unless `terminal` is `'off'`, `createCockpit` loads
  `node-pty` as it starts. Breaking, for both kinds of app:
  - an app that mounts a terminal adds `node-pty` to its own dependencies
    (`npm install node-pty`; on Linux and WSL it compiles, as before);
  - an app that mounts no terminal and leaves `terminal` at its default
    (`'on'`) sets `terminal: 'off'`, or it fails to start
    (`terminal-unavailable`).

### Added

- The error code `terminal-unavailable`: `createCockpit` rejects with it
  when the terminal is on and `node-pty` could not be loaded (not
  installed, or its build failed), before it opens anything; the loader's
  error is its `cause`. An app that switches over every code adds it.

### Fixed

- `activity` told a conversation a fresh run or open began as `cleared`,
  not `fresh` or `fresh-on-request`, when its agent ended before it spoke
  and a later resume of it failed to start.
- A channel request the agent made as a restarted server was taking its
  session back was first told `lost`, then opened under another id; after
  one more restart the app was never told that one was lost. It now opens
  once, under the id every later server settles it by.
- `activity`, for a session a restarted server took back, told the first
  compaction or turn end of a new conversation (a fresh run, `/clear`) as
  soon as it was heard, placed back in the conversation left, when that
  conversation's record had shown one before the move. It now waits for
  the new conversation's own entry, and the history's places never go
  back.
- `activity` told no `conversation-began` for a `/clear` typed in a
  session a restarted server took back while the turn before's end was
  still waiting for the agent's record.

## 0.3.0 - 2026-12-13

The Claude Code driver's tested range is 2.1.346 to 2.1.346.

Tested on Ubuntu 26.04.1 LTS (tmux 3.6) and Ubuntu 22.04.5 LTS (tmux 3.2a), Linux x64.

### Changed

- The Claude Code driver follows Claude Code 2.1.346, the version the
  contract tests are now pinned to: the next release's tested range starts
  there, and an older agent is then refused (`agent-too-old`).

### Fixed

- On Claude Code 2.1.346, a `/compact` interrupted by an Esc left its
  session `busy`: the agent no longer records the interruption when the
  input box was empty. Sends were refused and `interrupt` rejected
  `interrupt-unconfirmed` until a person typed in the terminal. The cockpit
  now reads the command back in the input box, on the agent's screen, and
  the session returns to the `idle` it left. An `interrupt` from the app
  also clears the command from the box; after an Esc in the terminal it
  stays there.

## 0.2.0 - 2026-12-11

The Claude Code driver's tested range is 2.1.341 to 2.1.341.

Tested on Ubuntu 26.04.1 LTS (tmux 3.6) and Ubuntu 22.04.5 LTS (tmux 3.2a), Linux x64.

### Changed

- The Claude Code driver follows Claude Code 2.1.341, the version the
  contract tests are now pinned to: the next release's tested range starts
  there, and an older agent is then refused (`agent-too-old`).
- A question asked in the terminal no longer offers "Chat about this"
  (Claude Code 2.1.341 dropped it): a question is answered there by an
  option or a free answer, settled `terminal`, or Esc, `cancelled`.

### Fixed

- On Claude Code 2.1.341, whose key hints are in lower case, the driver
  read the panels a launch prompt opens (`/help`, `/model`) and the
  question about a custom API key as a screen it does not know: a session
  launched with `/help` never went `idle` once the panel closed, and one
  that met the key question ended `unobservable`. The driver now reads
  their words whatever their case.
- On Claude Code 2.1.341, a permission dialog drawn while the input box
  holds text leaves the box under it, keeping the keys until it is sent or
  cleared. A `send` stopped by such a dialog (`wrong-state`) left what it
  had typed in the box, where the person's next Enter, meant for the
  dialog, sent it to the model. The driver now clears what it typed, and
  presses nothing more: the dialog answers at once, and the refusal names
  the keys that bring the person's draft back. Such a screen reads as a
  dialog, not as an input box ready for a prompt, also when the box under
  it looks empty: a `send` whose prompt was taken as a tool's dialog came
  could leave in the box the driver's own mark, which the agent never
  draws, and the person's keys then went into that box, never the dialog.
  The driver now takes it out there too, and as well where the dialog is
  not drawn at all until the box is sent or cleared (a question or a plan:
  `Claude has a question for you. It shows once you send or clear what
  you're typing.`), which left the plan hidden.

## 0.1.1 - 2026-12-10

The Claude Code driver's tested range is 2.1.337 to 2.1.337, as in 0.1.0.

Tested on Ubuntu 26.04.1 LTS (tmux 3.6) and Ubuntu 22.04.5 LTS (tmux 3.2a), Linux x64.

### Changed

- Each release states, in its section here, the systems and the tmux
  versions its tests ran on (`Tested on …`). tmux 3.2a, the oldest the
  cockpit supports, is now tested every night: the integration tests and
  every contract row run on Ubuntu 22.04, whose tmux is 3.2a
  ([docs/machines.md](docs/machines.md)).

## 0.1.0 - 2026-12-10

The first release. The Claude Code driver's tested range is 2.1.337 to
2.1.337: an older agent is refused (`agent-too-old`), a newer one runs
with the `untested-version` notice.

### Added

- The package's six entry points: `.`, `./fastify`, `./claude-code`,
  `./channel`, `./client`, `./terminal`.
- `notice`, `request` and `defineChannel` from `./channel`, with the types
  `Notice`, `Request`, `ChannelMessage` and `Channel`: the channel
  declaration an app's server and pages share. They check nothing; the
  cockpit checks a declaration when it starts (`invalid-options`).
- `createCockpit({ name, directory, driver, jobs, hiddenEnv?, stateDirectory?,
  agentPort?, authorize?, origins?, terminal?, port? })` from `.`, with the types `Cockpit`, `CockpitOptions`,
  `Job`, `RunResult`, `Session` and `EndReason`: checks its options
  (`invalid-options`, any other option refused) and the machine
  (`unsupported-machine`), takes the app's lock (`cockpit-locked`), opens
  the state folder, the app's token and the agent-facing listener. The
  cockpit runs a job (`run`; the units of work below), lists and follows
  the sessions (a follower that throws stops neither the others nor the
  change: what it threw goes to `console.error`), gives the page's link with the token in its fragment
  (`link`), serves the browser on the mounted handler (`handle`,
  `upgrade`: running a job, listing and following the sessions, and each
  session's terminal over a WebSocket), and `close()`s, the sessions going
  on in tmux: it refuses new calls first, before it waits for anything, a
  call still waiting for its key's turn is rejected and never runs, one
  under way makes no folder and writes no record from then on, the close
  waits for the records being written before it releases the lock, and
  nothing is ended or killed after `close()`. The state folder (`$XDG_STATE_HOME/agent-cockpit/<name>` by
  default) and the app's token are readable by the app's user alone; the
  token and the agent-facing port stay the same from one start to the next.
  The state folder is the cockpit's own: one that exists must be the user's
  and is narrowed to the user alone, and each file read in it must be a
  regular file of the user's (never a symbolic link), else `invalid-options`;
  a token's file others could read gives way to a new token. Every folder
  above it must be the user's or root's, writable by others only with the
  sticky bit, by its group only so or when it is the user's private group (its
  only member in `/etc/group`, nobody else's primary group in `/etc/passwd`),
  else `invalid-options` with nothing created; the missing ones are created
  `0755` whatever the umask. On WSL2, a state folder on a Windows drive is
  refused. A state root (the default one, or `stateDirectory`, as given or
  resolved) whose path holds `*`, `?`, `[`, `]`, `{`, `}`, `(`, `)`, `\` or
  a control character is refused (`invalid-options`): a permission rule
  would read it as its own.
- The app's lock: a Linux abstract unix socket named from an id in the state
  folder. A second process of the app waits 5 seconds, then rejects with
  `cockpit-locked`, whose `holder` is the holding process's id or
  `'another-user'` (its message says how to replace the lock's id).
- The handler is mounted: it is given the requests under the app's prefix,
  the prefix removed from the URL. A path under the mount it does not know
  is answered 404, and an upgrade to one is refused; a `CockpitError` is
  answered with an HTTP status of its code and the error as JSON.
- The handler's request checks, for every request and upgrade: refused
  (`refused`) from beyond the loopback, through a forwarding header, to a
  local address other than `127.0.0.1` or `::1`, or with a `Host` or
  `Origin` other than `127.0.0.1`, `localhost` or one of the app's
  `origins`; then `no-token` without the app's token.
- Opening beyond loopback: `authorize(request)` alone admits a remote
  request (from another address, or with a forwarding header), with no
  token; a throw or a rejection refuses it and is reported. It must settle:
  the cockpit sets no time limit on it, and answers 503 a request still
  waiting on it when the cockpit closes. It is asked once a request.
  `origins` lists
  the origins allowed beyond `127.0.0.1` and `localhost`. `terminal: 'on' |
  'loopback' | 'off'` switches the terminal (`refused`, `'terminal-off'`).
  `createCockpit` refuses `authorize` with a driver whose sessions are open
  (their network, or their file tools' unasked writes) and the app did not
  accept it.
- `cockpit.verify(request)`, for the app's own API routes, and
  `cockpitHeaders()` from `./client`, the header a page sends them.
- `cockpit.renewToken()`: a new token in force, the old one refused at once,
  every browser-facing WebSocket closed; a request or a handshake whose
  admission overlapped the renewal is refused with a retryable 503 and
  made again as a new request, `authorize` asked once for each: the
  client makes a run again once, a second later, and its streams and
  terminals reconnect, none of them reporting it as an error.
- `cockpit.on('error', handler)` and the code `internal-failure` (`where`:
  `'handler'`, `'authorize'` or `'agent-listener'`; `cause`): the
  failures the cockpit answered with a bare 500, and an `authorize` that
  threw. Never on the wire; `console.error` while there is no handler.
- The confinement lines, written into every Claude Code session: a `Read`
  and an `Edit` deny on each state root; the app's ports denied to the
  sandbox's network on every local address and loopback name; the
  agent-facing listener allowed; `allowUnsandboxedCommands: false`. They do
  not turn the sandbox on. The app's ports: `port` (one or several), or
  read by `cockpitFastify` from the server at each launch; a launch with
  none known is refused with `no-app-port` (503).
- The agent-facing listener refuses 403 a request that looks like a
  browser's (an `Origin`, or a `Host` other than exactly
  `127.0.0.1:<port>`) before its token is read.
- `cockpitFastify(cockpit)` from `./fastify`: mounts the cockpit under the
  prefix it is registered with, its WebSocket upgrades included, and tells
  it the ports the server listens on.
- `CockpitError` and `isCockpitError`, from `.`, `./client` and
  `./terminal`, with the types `CockpitErrorCode`, `CockpitErrorFields` and
  `Issue`: one error class, a
  kebab-case `code`, and the fields of each code. `JSON.stringify` keeps an
  error's `name`, `code`, `message` and fields.
- The types `SessionState`, `Pending` and `StartupDialog`, from `.` and
  `./client`: what the errors' fields are made of.
- `createCockpitClient({ baseUrl })` from `./client`, with the types
  `CockpitClient`, `CockpitClientOptions`, `RunResult`, `Session` and
  `EndReason`: takes the app's token from the link's fragment, removes it
  from the address bar and keeps it in the origin's local storage, and sends
  it in a header and a WebSocket subprotocol, never in a URL; a link
  opened later in the same tab (`hashchange`) is taken the same way.
  `run(jobId, args)` rejects with the server's `CockpitError`, or
  `unreachable` (an answer that breaks off included);
  `sessions.follow(handler)` reconnects by itself after a drop (0.5 s,
  doubling up to 10 s), and at once with a new link's token;
  `on('error', handler)` tells why a stream could not connect (`no-token`,
  `refused`, `unreachable`). A handler that throws stops neither the other
  handlers nor the stream: what it threw goes to `console.error`.
  `invalid-options` for a `baseUrl` that is not a path or an HTTP URL.
- `claudeCode({ permissionMode?, permissions?, acceptOpenNetwork?, model?,
  pluginDir?, settingSources?, otherMcpServers?, sandbox? })` from
  `./claude-code`, with the types `ClaudeCodeOptions`, `PermissionMode` and
  `PermissionRules`: the Claude Code driver, which launches `claude` with settings of its own in the
  cockpit's state folder and without the inherited `CLAUDE_CODE_*` and
  `CLAUDECODE` variables. A session in `default` or `dontAsk` counts as
  confined; one in `plan`, `auto` or `bypassPermissions` as open for its
  network (a sandboxed command reaches beyond the cockpit's allow-list
  unasked), and one in `acceptEdits`, `auto` or `bypassPermissions` for its
  writes (the file tools write files unasked, outside the sandbox, which a
  hook may run): an app opened beyond loopback accepts an open mode with
  `acceptOpenNetwork: true`, and the refusal's reason says which. `model` is the
  sessions' model (`--model`); `pluginDir` the app's plugin
  (`--plugin-dir`, an existing folder); `settingSources` the only sources
  of settings read below the session's own (`--setting-sources`);
  `otherMcpServers: false` keeps every other MCP server out
  (`--strict-mcp-config`). Any other option is refused with
  `invalid-options`.
- Every session's settings carry an `Edit` deny on the files the cockpit
  can name that start code at the agent's next launch:
  `.claude/settings.json`, `.claude/settings.local.json` and `.mcp.json`
  wherever they are, and every file of a `.claude/hooks`, `.claude/agents`
  or `.claude/skills` folder; the person's own `settings.json`, the legacy
  `.config.json` and every `.claude*.json` in the agent's configuration
  folder, every `.claude*.json` in the home, and their `plugins`, `agents`
  and `skills` folders. In a cockpit session the agent can never edit one,
  even when asked, so that it cannot plant a hook, an MCP server or a
  plugin that would run outside the sandbox at the next start (a project's
  `.mcp.json` runs with no one asked in `bypassPermissions`). In
  `acceptEdits` (inside the work folder), `auto` and `bypassPermissions`
  the agent's file tools write unasked and act as the person: the denies
  are defense in depth, not a boundary. A `CLAUDE_CONFIG_DIR` or
  a `HOME` those denies could miss (relative, or holding a character a
  permission rule reads as its own) is refused with `invalid-options`
  (issues with an empty path), by `createCockpit` and again by each launch.
- `claudeCode({ sandbox: true | { excludedCommands?,
  allowUnsandboxedCommands? } })` turns the agent's sandbox on for every
  session, with `failIfUnavailable`; it only turns it on (`false` is
  refused). A launch whose agent's `PATH` lacks `bwrap` or `socat`, or
  whose `bwrap` cannot make the nested user namespace the agent's sandbox
  makes (an AppArmor-confined one; probed once per `bwrap` while it
  passes, bounded to 10 seconds), is refused with `sandbox-unavailable`;
  an agent that stops for want of the sandbox otherwise ends its session
  `lost`.
- `mountTerminal(element, key, { baseUrl, theme?, fontFamily?, fontSize? })`
  from `./terminal`: a session's terminal (xterm.js) in the app's element,
  fitted to it, attached over a WebSocket with the app's token, reconnecting
  after a drop and at once with a new link's token, `ended` once the
  session is gone; the driver's key rules;
  copy through OSC 52 and Ctrl+C on the terminal's own selection; status
  events; `on('error', handler)`, which tells why it could not connect
  (`no-token`, `refused`, `unreachable`), and stops it on `terminal-off`;
  a `status` or `error` handler that throws stops neither the others nor
  the terminal, and goes to `console.error`;
  `focus()` and `dispose()`, with the types `MountedTerminal`,
  `MountTerminalOptions` and `TerminalStatus`. Any program in a session can
  write the person's clipboard through OSC 52; none can read it.

- `cockpit.status()` (`CockpitStatus`: `{ agentVersion?, tested,
  testedRange }`) and `cockpit.on('untested-version', handler)`
  (`UntestedVersion`), with `TestedRange`, from `.`. `cockpit.on` throws `TypeError` for an event it does not have.
- `claudeCode.job({ permissionMode?, permissions?, model? })` from
  `./claude-code`, with the type `ClaudeCodeJobPart`: builds a job's driver
  part, `invalid-options` when it does not fit. The types
  `ClaudeCodeSandbox` and `ClaudeCodeOptions.sandbox`.
- The types `TurnError` and `BackgroundTask`, from `.` and `./client`; an
  `idle` session's `error` and `backgroundTasks`, an `ended` one's
  `dialog`.
- Sessions follow more of Claude Code: a turn that fails on an API error is
  `idle` with its `error` (`server`, overloads included; `rate-limit`;
  `other`) until a later turn; `idle` lists the `backgroundTasks` still
  running, each gone when it finishes, and a task's own work never moves
  the state; a `/compact` begun while `idle` is `busy`, then the same
  `idle`, its `since` kept, and changes nothing inside a turn; an
  automatic compaction never moves the state (Claude Code may write its
  summary in the background and apply it at a later request); a turn the
  person interrupts in the terminal ends `idle`. The driver's settings
  carry the hooks `StopFailure`, `PreCompact`, `PostCompact`,
  `SubagentStart` and `SubagentStop`.
- The error code `sandbox-unavailable` (`cause`, 503).
- `createCockpit({ hiddenEnv })`: the names of the server's variables no
  session's agent gets, nor the app's tmux server (each launch removes
  them from a server's global environment that had them). Hygiene, not a
  boundary: a process of the app's user can read the server's own
  environment. A job's `driver` part (`claudeCode.job(…)`),
  checked at `createCockpit` and again at each run (`invalid-options`),
  its mode, rules and model laid over the driver's at launch; a part that
  opens the network of a cockpit opened beyond loopback, unaccepted, is
  refused naming the job.
- The agent's version is read at `createCockpit` (for `status()`; no agent
  is no failure there) and before each launch: no agent, or one that
  fails, hangs (10 seconds) or prints no version to `--version` →
  `agent-not-found` (the message says why, `cause` what it printed);
  older than the tested range → `agent-too-old`, nothing listed; newer, or
  a build with a suffix (`2.1.340-beta`) not older than the range → the
  session runs and `on('untested-version')` tells it once per version.
  The agent's version is asked once per executable (its real path and
  time of change); a failure is not kept.
- Until its first hook, the cockpit reads the agent's screen: a run
  resolves `waiting` at a start-up dialog (`pending: [{ kind: 'terminal',
  dialog }]`; a dialog of no known name, such as the question about a
  custom API key, has no `dialog`), `starting` again once the person
  answers it in the terminal, and a session left at one ends `declined`
  with its `dialog`. With no dialog on screen, an agent that sends no hook
  within 30 seconds of its launch (or of a dialog leaving the screen), or
  within 5 seconds of showing its input box (every hook turned off), is
  ended and refused with `unobservable`.
- A launch prompt the agent takes without a turn (a local command such as
  `/clear`, `/context` or an unknown name) is `idle` once the agent writes
  the command's end into its conversation (for `/clear`, the new one). A
  panel it opens (`/help`, `/cost`, `/status`, `/config`, `/model`) is
  read on the screen: `waiting` (`kind: 'terminal'`) while it shows,
  `idle` once it closed, even when the agent's first hook came after the
  panel showed or closed (never `starting` again); a screen the driver does not know, shown 5
  seconds after the first hook, or a dialog of no name, is `waiting` the
  same way, and stays so when the input box shows again, until the
  agent's next hook or entry: only a named panel's close is `idle`. The
  input box alone, or the box while the agent works, leaves the session
  `starting`, never guessed `idle` or `busy`.
- A session follows the conversation the agent moves to: Claude Code's
  `/clear` starts one under a new id, and what the cockpit reads outside
  the hooks, and an ended session's `canResume`, follow it; a
  conversation known to be new (launched, not resumed, or moved to) is
  read from its start, what the agent wrote before the cockpit followed
  it included (an
  interruption recorded in the conversation left just before the move
  still ends the turn open then). A compaction begun `idle` that fails
  (Claude Code's `StopFailure` of the compaction's own agent, told from a
  background task's by the tasks the session's hooks named) or is
  interrupted (no hook: the agent writes the command's caveat alone into
  its conversation, and only a caveat recorded once the compaction began
  ends it, never an earlier command's entries written late) returns the
  session to the `idle` it left; no screen is read for it. An interruption the agent recorded before the next prompt
  was taken leaves the new turn `busy`.
- Units of work. A job may carry `options` (option sources, `{ choices,
  suggestions: true }` for one that only suggests), `directory(args)` and
  `fresh`, checked at `createCockpit` (`invalid-options`: `args` an object
  schema JSON Schema can describe, each source for a field of it); the
  types `Choice`, `JobDescription`, `SessionRecord`, `HistoryEntry`,
  `RunOptions`, `OpenOptions`, `SendResult` and `OpenResult` (from `.` and
  `./client`). `run(jobId, args, { fresh? })` acts by the state of the
  key's unit of work: no record → `started`; `ended` → `resumed` with the
  prompt, or `started` (`fresh` for a fresh job, `conversation-gone` when
  the agent no longer keeps the conversation); `idle` → `sent` (typed, the
  person's draft kept), or, launched with other settings, ended
  (`restarted`) and `resumed` with `settings-changed`; `starting`, `busy`,
  `waiting` → `wrong-state`; a job with no prompt starts or resumes at
  `idle`, and on a live session has `nothing-to-send`. With `fresh`, a new
  conversation (`fresh-on-request`), a live session ended first, its
  stopped background tasks listed in `stoppedTasks`. `send(key, prompt)`
  types into `idle`, resumes `ended` with the settings of the key's last
  run, `unknown-key` with no record. `open(key, { fresh? })` resumes
  `ended` with no prompt, `nothing-to-open` on a live session or no
  record. An open or a send to an `ended` session re-checks the last run's
  job as defined now (`unknown-job` when it is gone) with its recorded
  arguments, its driver part included (`invalid-options`, an open mode
  refused beyond loopback without `acceptOpenNetwork`). A value not
  among its field's choices is refused `not-a-choice`; a folder outside
  the app's `folder-outside-app` (`folder` as the job gave it, no path of
  the server in its message), created when missing, the agent launched
  in its real path; another folder than the one the key's record keeps
  `folder-changed` (but for a start of a new conversation, which records
  the job's folder anew); a prompt that is empty or only whitespace
  `invalid-arguments` (its issue at `prompt`), one over 100,000 characters
  `prompt-too-long`. A job's `key` gives `[a-z0-9-]+` of 100 characters at
  most (a key names a tmux session, a folder and a file of the state
  folder), else the run is refused `invalid-options`. A job with no prompt restarts an `idle` session
  launched with other settings (`resumed`, `settings-changed`). A session
  is ended for a fresh start or a restart by SIGTERM (a kill after 5
  seconds), a turn under way interrupted first, as an end does. A first prompt over 120,000
  UTF-8 bytes, too long for the agent's command line, is typed once the
  agent started and drew its input box, the page's terminals' keys held
  from the agent's start: the session stays `starting` until the agent
  takes it, and the call settles then; not taken, it is `idle`, the call
  rejects as a send does, and the unit of work is recorded, the run kept
  out of the key's history. A start-up dialog shown first makes the
  session `waiting` and lets the keys through for the person, the keys
  kept until then dropped (typed toward the input box, they would answer
  a dialog unseen); the prompt is typed once the person answered it, the
  call pending until then without holding the key: the session is
  recorded at once, the calls on the key act on it as `waiting` (a run or
  a send `wrong-state`, an open `nothing-to-open`, a `fresh` run or open
  ends it; any end, the agent's exit among them, settles the pending call
  `ended`, its history entry kept, a dialog shown once the agent started
  too), the session's state tells what
  became of the prompt (`busy` taken, `idle` not), and the call's history
  entry goes in the order the calls were asked. Calls on one key run
  one at a time. A session the cap is ending takes no send and no run
  until it is gone (`wrong-state`). `jobs()` describes the jobs (their
  schema as JSON Schema, which fields have choices, whether there is a
  prompt; never a key, prompt, folder or driver part); `options(jobId,
  field, argsSoFar?)` reads a field's choices. The handler serves `POST
  /send`, `POST /open`, `GET /jobs` and `POST /options`, and `run`'s
  `fresh`.
- Records per key in the state folder (`records/<key>.json`, 0600),
  loaded at `createCockpit`: each listed session carries its `record` (its
  conversation, the earlier ones, the history of its runs and opens, a run
  typed into a live session among them as `sent`, each run's arguments as
  the run was given them, copied at the call, read through the job's schema again at an open
  or a send; a send is not kept); a
  recorded key with no live session is listed `ended` (`lost` when it was
  recorded before the server started). A record that is not the cockpit's
  own (a link, another user's, torn) is refused `invalid-options`.
- `createCockpit({ maxSessions })`: a cap on live sessions, off by
  default. At the cap a launch ends the `idle` session idle longest with
  no background task, no terminal attached and no call of its key under
  way (`ended`, `session-cap`),
  else is refused `session-cap-reached` (`cap`, `live`).
- A prompt is typed keeping the person's draft: stashed in the input
  box's kill ring, put back after. The first Enter waits for the box to
  show the prompt's end (two seconds at most): under load, an Enter right
  after a long prompt's last write was taken as a line break. A send stopped by anything but the
  input box (a turn the agent began by itself, a dialog) fails
  `wrong-state`; what was typed is cleared and the draft put back while
  the box still shows and the agent has used no tool (one may ask, its
  dialog drawn over the box a moment later); otherwise nothing more is
  typed (a key could answer the dialog) and the error's message says the draft is in the kill ring
  and which keys bring it back. A box showing an entry recalled from the
  prompt history (`History n/m`) is not typed over: the send fails
  `wrong-state`, nothing typed. Control characters but the tab and the
  line break are left out of a typed prompt.
- Every Claude Code session's settings set the input box's editor to the
  standard one (`editorMode: "normal"`): the person's vim mode is off in the
  cockpit's sessions, where the cockpit types prompts.
- `CockpitClient` gains `send`, `open`, `jobs` and `options`, and `run`'s
  `fresh`, each made again once when a renewal of the token overlapped it.
- `TerminalStatus` gains `held`: while the cockpit types a prompt into a
  session, the page's terminals attached to it keep sending what the
  person types, and the server keeps it, then passes it to the session
  once the send is over, in order, each key as it was sent (at most 50 ms
  apart), and the status is `open` again. A start-up dialog shown while a
  long first prompt waits for the input box drops the keys kept instead
  (the wire's `released` carries `discarded: true`, which the mounted
  terminal does not show yet). A terminal that keeps over a
  megabyte of keys is closed with 1008. A person's own `tmux attach` is not
  held.
- A terminal's output goes in fewer messages: what the session draws in one
  turn of the server's event loop is joined. A terminal whose socket holds
  more than 4 MiB of output (a page that stopped reading) is closed with
  `4001`, the session and its other terminals untouched, and the mounted
  terminal reconnects at once (`connecting`, then `open`): the screen is
  drawn anew, and the lines that scrolled past meanwhile are missing from
  its scrollback.

- `cockpit.interrupt(key)`, `end(key)` and `remove(key)`, the client's too
  (`POST /interrupt`, `/end`, `/remove`, each `{ key }`), with the types
  `InterruptResult`, `EndResult` and `RemoveResult` from `.` and
  `./client`. Each runs on its key's queue after the calls asked before
  it, and refuses `starting` with `wrong-state`. An interrupt presses the
  driver's keys once on a `busy` session (one Esc) and resolves
  `interrupted` once `idle` is confirmed, else rejects
  `interrupt-unconfirmed` after 5 seconds; a prompt withdrawn by it into
  an empty input box is cleared, as is one a person's Esc in the terminal
  withdrew while the interrupt waited; a draft is never touched. The
  `idle` an interrupt reaches lists the background tasks listed before the
  turn and the subagents the turn started; a shell or a monitor the turn
  started is listed from the next end of a turn. An end interrupts a
  `busy` turn first (a prompt that interrupt withdraws is left in the box:
  no key is pressed once an end was asked but its interrupt's own), then
  ends the session (`reason: 'app'`), resolving with the background tasks
  it stopped; the conversation and record are kept. A remove ends a live
  session the same way, then deletes the key's record and session folder
  (the agent's transcripts are left) and forgets the key; a key listed
  with no record (a first launch that failed) is removed too, and only a
  key with neither a record nor a session has `nothing-to-remove`. An end
  or a remove asked while the cockpit ends the session already (the cap, a
  restart, the idle timeout) joins that end, its reason kept; when that
  end's kill fails, it then ends the session by its state then, a `busy`
  turn interrupted first. A kill that fails leaves the session live: `end`
  and `remove` reject with the host's error (500 with no body on the wire,
  `internal-failure` to `on('error')`), and a remove that fails keeps the
  key's record.
- `createCockpit({ idleTimeout })`: `'<n>ms'`, `'<n>s'`, `'<n>m'` or
  `'<n>h'` (at most 2,147,483,647 ms), or `false`; `'30m'` by default. A
  session `idle` that long is ended (`reason: 'idle-timeout'`), unless a
  background task runs, a terminal is attached or a call of its key is
  under way: it is then checked again one timeout later, and ended at the
  first check that finds it `idle` and held by nothing, so within one
  timeout of the hold going. An end that fails is written to
  `console.error` (not to `on('error')`) and tried again one timeout
  later.
- An Esc pressed in the terminal that withdraws a prompt the agent had
  not begun on (the prompt back in the input box, no spinner) now reads as
  `idle`; the prompt is left in the box.
- A session `waiting` in the terminal (a start-up dialog, a panel, an
  unread screen) gets no key from an interrupt (`nothing-to-interrupt`)
  nor from an end (SIGTERM alone, `reason: 'app'`).
- Ending a session that outlives its bound kills its tmux session, then
  its process group if it is still alive: a process that ignores SIGTERM
  and SIGHUP is gone too.
- Asks: the agent's permissions, offered to the app. `cockpit.asks` and
  the client's `asks` (`follow(key | '*', handler)`, `answer(id, answer)`,
  `on('settled', handler)`), with the types `Ask`, `PermissionAsk`,
  `AskAnswer`, `PermissionAnswer` and `AskSettled` from `.` and
  `./client`, and the wire's `POST /asks/answer` and WebSocket
  `/follow/asks` (`?key=` for one session). A permission Claude Code asks
  is held on its `PermissionRequest` hook (registered with a 30-day
  timeout, with `PostToolUseFailure`, `PostToolBatch` and `Notification`)
  while its terminal shows the dialog; the first answer, the app's or the
  person's, wins. An ask is `{ id, key, kind: 'permission', tool, input,
  description?, answerable, since }`, its input frozen; a follower gets
  the pending asks at once, in the order they opened, then each new one;
  the settled event `{ id, key, by }` once per settlement, the app's own
  answers included, `by` `'app'`, `'terminal'` (a Yes in the terminal, or
  a "No" with a text, the agent going on) or `'cancelled'` (a plain "No"
  or Esc, an interrupt, the session's end). A permission's answer is
  `{ allow: true, remember?: 'session' }` or `{ allow: false, message? }`;
  `answer` resolves once it is handed to the agent and refuses, in this
  order, `unknown-id`, `already-settled` (`by`; a key's 1,000 most recent
  settled asks remembered until it is removed), `terminal-only` and
  `invalid-answer`. "Remember" adds one session rule, never wider than the
  call: a `Bash` call's exact command, `Edit(//<path>)` for a `Write` or an
  `Edit`, `Read(//<path>)` for a `Read`, the tool for any other tool, and
  nothing (allowed once) for another file tool or a call no rule can spell
  exactly. A handler that throws goes to `console.error` and stays
  subscribed. The client's follows reconnect as `sessions.follow` does,
  each ask given once and again when it changes, and a settlement made
  while a socket was down told as it reconnects; its `on('settled')` tells
  only the asks its follows gave.
- A session is `waiting` while an ask is pending: `pending` lists each
  (`{ kind: 'ask', id }`, or `{ kind: 'terminal', id }` for one only the
  terminal can answer) in the order they opened, its `since` kept as asks
  open and settle; `busy` once the last is answered, `idle` once an
  interruption that settled it is recorded. A run or a send on it is
  refused `wrong-state`, an open has nothing to open, and the idle timeout
  and the cap never end it.
- An ask Claude Code shows in its terminal alone, with no
  `PermissionRequest` (in `auto` and `plan`, behind an API endpoint that
  does not pass its server-side check), is listed from its `Notification`
  as an ask `answerable: 'terminal'`, with the call's tool and input, the
  session `waiting` on it; an answer from the app is refused
  `terminal-only`.
- Interrupt and end on a session waiting on asks: an ask the app can answer
  is stopped by the driver's reply on its hook (a denial that interrupts),
  no key, every ask of the turn settled `cancelled`; a reply not confirmed
  within the bound (the person's Yes in the terminal leaves the hook
  unread until the tool has run) is followed by one Esc and the bound
  again, so an interrupt or an end may wait twice the bound. An ask only
  the terminal can answer is stopped by one Esc.
- A `fresh` run or open on a session in a turn interrupts the turn first,
  as an end does, then ends the session: the partial answer stays in the
  conversation. Other keys' launches never wait behind that interrupt.
- `cockpit.close()` with asks pending settles nothing and tells nobody: the
  held hooks are dropped, and the agent keeps its dialogs in the terminal.
- `renewToken()` closes the asks' followers too.
- `examples/asks-on-page`: a page with no terminal that follows every ask
  and answers it, or says where to answer one only the terminal can.
- Questions and plan approval, offered to the app as asks: the types
  `QuestionAsk`, `Question`, `QuestionOption`, `QuestionAnswer`, `PlanAsk`
  and `PlanAnswer` from `.` and `./client`, `Ask` and `AskAnswer` grown by
  them. A question Claude Code asks (`AskUserQuestion`) is `{ id, key,
  kind: 'question', questions: [{ text, header?, options: [{ label,
  description? }], multiple }], answerable, since }`, answered `{ answers }`,
  one `{ choices }` or `{ text }` per question in order; a plan
  (`ExitPlanMode`) is `{ id, key, kind: 'plan', plan, answerable, since }`,
  `plan` the plan file's Markdown or empty, answered `{ approve: true,
  mode? }` or `{ approve: false, message? }`. Both are held on their
  `PermissionRequest` while the terminal shows the dialog, the first answer
  winning; a question in `dontAsk` is held on its `PreToolUse` (registered
  with a 30-day timeout too) and offered to the app alone. `invalid-answer`
  checks an answer against its ask's content (one answer per question, each
  label one of its question's options, given once, one unless `multiple`)
  and a plan's `mode` against where it holds: refused when the agent does
  not go on in it after a plan, or when the cockpit is opened beyond
  loopback and the mode is open and not accepted. A call answered in the
  terminal is settled by its own `tool_use_id`. An interrupt stops a turn
  on a question or a plan by the hook's reply, and on a question held in
  `dontAsk` by one Esc. `examples/asks-on-page` gains the jobs "Ask me" and
  "Plan a change", their asks drawn and answered on its page.
- An MCP server's input request (an elicitation), offered to the app as an
  ask: the types `InputAsk`, `InputForm`, `InputField` and `InputAnswer`
  from `.` and `./client`, `Ask` and `AskAnswer` grown by them, and
  `AskSettled.answer`. An input request is `{ id, key, kind: 'input',
  server, message, form?, url?, answerable, since }`, `form` its fields in
  MCP's flat shapes as the cockpit read them, `url` an absolute `http` or
  `https` URL; answered `{ action: 'accept', values? }`, `{ action:
  'decline' }` or `{ action: 'cancel' }`, an accept's values checked
  against the form (`invalid-answer` at `['values', field]`, inside a list
  at `['values', field, index]`). `createCockpit({ elicitations })`:
  `'terminal'` by default, the terminal shows the form and the ask is
  answerable there only, its settlement carrying the person's answer
  (`answer`); `'app'` holds the request (Claude Code's `Elicitation` hook,
  registered with a 30-day timeout) for the app. A request the cockpit
  cannot check opens no ask. A server that gives up settles it
  `cancelled`. An interrupt on a held one presses one Esc and closes its
  hook with a cancel; on a form shown in the terminal, one Esc closes the
  form and, once the agent told it closed, one more stops the turn. The
  client's `asks.on('settled')` passes the settlement's `answer` on.
  `examples/asks-on-page` gains the job "Describe the house": the app's own
  plugin gives its sessions an MCP server whose form the page draws and
  answers.
- Several asks at once, and a background task's asks. Every kind of ask
  carries `task?: { id, type }`, set when a background task asked it (its
  id as the session's `backgroundTasks` names it); with Claude Code a
  task asks permissions and MCP forms, never a question or a plan. A
  task's ask is held for the app while no terminal is attached to its
  session, and goes to the terminal when one is: attached as it opens, it
  is offered `answerable: 'terminal'`; attached later (the page's terminal
  at once, any other within a second), the held ask is given again to
  `asks.follow` under the same id, `answerable: 'terminal'`, in its place
  among the pending, and an answer is refused `terminal-only`. A terminal
  detaching never brings it back. A task's form follows `elicitations`
  first: under `'terminal'` it goes to the terminal at once, or once an
  interrupt under way is over. A session waits on a task's ask whatever
  its own turn does: an `idle` session is `waiting` while it is pending, and `idle` again, with its last message
  and tasks, once it is settled; `send` and `run` refuse it meanwhile.
  The session's own turn's end, batch end and interrupt settle only its
  own asks; a task's ask is settled by its task's answers in the
  terminal, its task's end, or the session's. `interrupt` resolves
  `{ action: 'interrupted', state: 'waiting' }` when its own turn stopped
  while a task's ask is pending, `nothing-to-interrupt` with `waiting` on
  a session waiting on a task's ask alone, and refuses `wrong-state` (its
  `pending` listing the task's ask) an interrupt that would need keys
  while a task's ask shows in the terminal, where a key would answer it;
  `end` goes on past that refusal. `examples/asks-on-page` gains the jobs
  "Read and ask" (three asks at once) and "A background task".
- The channel in a session. `createCockpit({ channel })` takes a
  declaration of `./channel`, checked as the cockpit starts with every
  other option (one `invalid-options`, the declaration's issues under
  `channel`; with a channel, Claude Code's driver takes an app `name` of
  letters, digits, `_` or `-` only, each tool's full name
  `mcp__<name>__<message>` at most 128 characters). Every launch's agent is
  served the messages as tools of an MCP server named after the app, on the
  agent-facing listener (`/channel`), with the launch's own token as its
  bearer header and a timeout of 30 days; Claude Code's launch allows the
  server and keeps a long call in the turn. `cockpit.channel.on(message,
  handler)` tells every call as it arrives, `follow(message, handler,
  settled?)` a request message's pending requests then each new one, and
  each settlement, and `respond(id, output)` answers (`already-settled`,
  `unknown-id`, `invalid-answer`). A session waiting on a request is
  `waiting`, `{ kind: 'request', id }` listed with the asks; a background
  task's request carries its task. An interrupt cancels a request (one Esc);
  an end settles every request of the launch `cancelled` as it begins,
  before the signal, and the launch's later calls are refused. A session
  whose launch found the channel hidden from the agent (a permission deny,
  `deniedMcpServers`, an `allowedMcpServers` list without it, in any
  settings source the launch loads, or the app's own permissions) carries
  `channelDenied: ChannelDenial[]` in every state but `ended`.
  `createCockpitClient({ baseUrl, channel })` takes the same declaration,
  and `client.channel` gives the same members over the wire (one stream;
  a request that arrived while it was down given once from the next
  snapshot, a notice of that time lost to the page). New types from `.`
  and `./client`: `ChannelCall`, `ChannelRequest`, `ChannelSettled`,
  `ChannelDenial`; from `./channel`: `ChannelShape`. `Cockpit`,
  `CockpitOptions`, `CockpitClient` and `CockpitClientOptions` are generic
  over the declaration; `cockpitFastify` takes a cockpit of any.
- `examples/house-design`: the channel in an app. The agent publishes a
  house's model, drawn as a plan on the page, and waits for the person's
  review there, or asks for it later and ends its turn; a review given
  later goes through the app's own route, which sends it as a prompt,
  resuming an ended session. The guide's "The channel" is taught from it.
- The activity stream. `cockpit.activity.follow(key, handler)` and the
  client's `activity.follow(key, handler, snapshot?)` give each event of a
  session's activity (`prompt` with its source, `message`, `tool-started`,
  `tool-finished`, `ask-opened`, `ask-settled`, `channel-call`,
  `task-started`, `task-finished`, `compacted`, `turn-ended`,
  `interrupted`), each with its cursor; the cockpit holds the newest 1 MiB
  of each key's events until the key is removed, a follow beginning with
  them. The client reconnects after its last cursor: the events missed, or
  a `gap` with an `ActivitySnapshot` when they were let go. Both entries
  export the types `ActivityEvent`, `LiveActivityEvent`, `ActivityGap`,
  `ActivitySnapshot` and `PromptSource`. The wire gains
  `/follow/activity`. The events come in the agent's own order, a moment
  after they happen (2 s at most); the agent's texts are read from its
  transcript. `examples/jobs-console` shows each card's activity in a
  pane.
- The activity's history: `cockpit.activity.history(key, options?)` and
  the client's `activity.history(key, options?)` read a page of a key's
  history from the agent's own record of its conversations, the same
  events a follow gives, in the same order, newest page first (256 KiB
  at most, `before` reaching the next older one). `before` takes a live
  cursor (an event's, a snapshot's, a gap's): the page holds what the
  stream told through it, so a page joins its follow with nothing told
  twice. `conversation` reads one conversation alone, `task` a background
  task's own activity. A `conversation-began` event, live and in history,
  tells each move of a key to a new conversation with its reason
  (`fresh`, `fresh-on-request`, `conversation-gone`, `cleared`); a
  history item `conversation-gone` stands for a conversation the agent no
  longer keeps. Every follow, the server's and the client's, gives the
  snapshot as each connection opens, the first included, with the
  `cursor` its events follow. Both entries export the types
  `ActivityHistoryOptions`, `ActivityPage`, `HistoryItem`,
  `ConversationBegan`, `ConversationGone` and `ConversationReason`. The
  wire gains `/activity/history`. `examples/jobs-console` reads a card's
  history into its pane, and older pages on demand.
- The client's `sessions.list()`: the sessions, once, as the server's.
- Sessions left live by an earlier process of the app are taken back as the
  cockpit starts: each launch keeps a launch file in its session's folder,
  and `createCockpit` accepts each found session's token again, rebuilds
  its state from the agent's record and screen (`idle`, `busy`, `waiting`
  in the terminal, `starting`), takes in order what it told meanwhile,
  records a launch that never settled, and resolves once each is listed.
  A session whose agent reports elsewhere, or with no launch file, is ended
  `unobservable`; one with neither file nor record is killed. The new code
  `host-unavailable` fails `createCockpit` when tmux cannot list or end the
  app's sessions.
- What a session taken back had pending when the server stopped is listed
  again: an ask whose call of its own its record holds open behind a
  dialog is taken back, a permission, a question or a plan of a new id,
  `answerable: 'terminal'` (the app's answer refused `terminal-only`),
  settled `terminal` once the call ends; an MCP form, a background task's
  ask or a dialog over several calls is a wait in the terminal with no
  ask. A channel request the agent was waiting on keeps its id, which is
  now made from the agent's own id of the call, and is settled `lost`
  (`ChannelSettled.by`, emitted from now on); the session waits on it until
  the agent lets go of the call. A record that lags a dialog on screen is
  read again for up to 2 s before the session is rebuilt.
- The tmux server dying under live sessions ends each `lost`, its asks and
  requests settled as at any end; the next launch starts a new server.
- `cockpit.oneShot(prompt, { model, system?, output?, signal? })`, with the
  types `OneShotOptions`, `OneShotResult` and `OneShotUsage`: one headless
  call of the agent from the app's server, with no session, no terminal and
  no tool, none of the person's or the project's settings, instructions,
  hooks or MCP servers, its prompt on standard input at any length. It
  resolves with the text, or with `output` (a zod schema of an object) the
  schema's parse of the model's object, checked again, typed; with its
  cost, tokens and duration. It rejects with `invalid-options`,
  `agent-not-found`, `agent-too-old`, `not-logged-in`,
  `model-unavailable`, `api-error`, `invalid-output`, and the new code
  `aborted` when the app's `signal` ends it (its agent's process ended).
  `close()` ends the calls under way. Each call has a folder of its own in
  the state folder, `one-shot/`, removed before it settles. A driver now
  needs `oneShotCommand` and `readOneShot` (`invalid-options` otherwise).
  `examples/translate-and-access` translates through a route of the app's
  own.
- `createCockpit` checks the machine's Node, after the platform and before
  tmux: an older one than 22, the package's `engines`, is rejected with
  `unsupported-machine` (`what: 'node'`, `found` its version, `required:
  '22 or later'`), before any session host or state folder is made.

### Not yet: refused or missing in this version

- `createCockpit` refuses every option but `name`, `directory`, `driver`,
  `jobs`, `hiddenEnv`, `stateDirectory`, `agentPort`, `authorize`,
  `origins`, `terminal`, `port`, `maxSessions`, `idleTimeout`,
  `elicitations` and `channel`, and every job field but
  `id`, `title`, `description`, `args`, `key`, `prompt`, `driver`,
  `options`, `directory` and `fresh`, with `invalid-options`.
- A one-shot call reads none of the person's Claude Code settings: a
  provider, gateway or proxy set only in their `env` reaches their
  sessions, not a call, which uses the server's environment.
- A denial of the channel held in server-managed settings or an operating
  system's policy is not reported: no file the driver reads holds them.
