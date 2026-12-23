# Security

What the cockpit defends, against whom, and what is left to the app.

**Status:** everything this document describes is built: the request checks
and the app's opening beyond loopback, the link's token and its renewal, the
agent-facing listener, hosted mode's two sides, the asks and what answering
them allows, the lines that keep the agent away from the
cockpit's own files, the app's port and the files it can name that would
start code at the agent's next launch, the sandbox an app asks for, the variables an app hides, the state
folder's trust, ending and removing sessions, the one-shot call, and the terminal's clipboard. Each limit is stated where it applies, and the last
section gathers them.

## Whom the cockpit defends against

A page that drives a coding agent can do what the agent can do. The
terminal is a shell on the machine. Running a job, sending a prompt or
answering an ask is a shell by another route: one "allow" lets the agent
run a command. Following the sessions shows the content of the work. The
cockpit guards all of them alike.

That is a cockpit of sessions (`createCockpit`), which most of this document is
of. A **hosted** one runs no agent and serves an app's many users: it is of
"Hosted mode" and the two sections after it, below, and nothing before them.

A cockpit of sessions runs them on a person's own machine, for that person. It
keeps out:

- other machines: everything from beyond the loopback is refused, unless
  the app opens the cockpit with its own `authorize`;
- pages of other sites open in the person's browser: refused by their
  `Origin` and, against DNS rebinding, by the `Host` they name;
- other users of the machine, and the person's other local servers and
  programs that do not hold the link: refused without the app's token;
- the agent itself, within what its permission rules and its sandbox
  allow: the cockpit writes into every session the lines that keep it from
  the cockpit's files, the app's port and the files it can name that would
  start code at its next launch (see "Keeping the agent out").

It does not defend against another process of the person's own account,
which can do whatever the person can, nor against an agent left free to run
any code outside a sandbox, nor, in a mode whose file tools write unasked
(`acceptEdits` inside the work folder, `auto`, `bypassPermissions`),
against the agent's own file tools, which act as the person there (see the
last section).

## The loopback default

The cockpit serves the browser on the app's own server, and checks every
request and WebSocket upgrade it is given itself, whatever address the app
listens on: an app that listens on every address by mistake still gets a
cockpit that refuses the network. A request is **local** when it comes from
`127.0.0.0/8` or `::1` and carries no forwarding header; otherwise it is
**remote**. Without `authorize`, the checks refuse, with `refused` and its
`cause`:

- `remote`: a request from beyond the loopback;
- `forwarded`: a request that carries `Forwarded`, `X-Forwarded-For` or
  `X-Real-IP`, whatever address it comes from: a proxy or a tunnel on the
  machine forwarded it, so it is remote;
- `local-address`: a local request that reaches a local address other than
  `127.0.0.1` or `::1`, so another `127.x` address does not reach an app
  that listens on every address;
- `host`: a request whose `Host` is not `127.0.0.1` or `localhost`, any
  port (nor one of the app's `origins`). This is what stops DNS rebinding,
  where a page of another site points its own name at the loopback;
- `origin`: a request whose `Origin`, when it has one, is not `http:` or
  `https:` on `127.0.0.1` or `localhost`, any port (nor one of the app's
  `origins`): another site's page;
- `terminal-off`: a terminal's request that the app's `terminal` switch
  closes (below), checked once the request is admitted;

and then, with `no-token` (answered 401), a local request that does not
carry the app's token.

A refused request is answered 403, and a refused WebSocket handshake has its
socket ended. A browser cannot read why a handshake was refused, so the
client and the terminal ask the same path over HTTP, which the same checks
refuse the same way, and pass the error to their `on('error')` handlers.

A page served at `http://[::1]:…` is refused (`host`); use `127.0.0.1` or
`localhost`. A person who works from another machine without opening
anything reaches the app through their own tunnel (SSH port forwarding),
which arrives as loopback and so needs the link, as long as it adds no
forwarding header.

## Opening beyond loopback

An app opens the cockpit to other machines with two options of
`createCockpit`:

- `authorize: (request) => boolean | Promise<boolean>` is the only way a
  remote request is served: the request passes the `Host` and `Origin`
  checks, then is served when `authorize` resolves exactly `true`. Anything
  else refuses it with its own cause (`remote` or `forwarded`); an
  `authorize` that throws or rejects refuses it too, and the failure goes to
  `cockpit.on('error')` as `internal-failure` (`where: 'authorize'`). A
  remote request admitted this way needs no token: `authorize` is its
  proof. A local request never reaches `authorize`: it needs the token.
  `authorize` must settle: the request waits for it, and the cockpit sets
  no time limit on it (bounding it, a lookup that may hang among others, is
  the app's); one still pending when the cockpit closes is answered 503, so
  it holds nothing open. It is asked once a request.
- `origins: ['https://app.example', 'http://10.0.0.5:8765']` lists the
  origins, beyond `127.0.0.1` and `localhost`, that a page may come from
  (`Origin`) and that a request may name (`Host`, the origin's host and
  port). Each is written as a browser sends it: `http:` or `https:`, the
  host in lower case, a port or none, no path. A remote page whose origin is
  not listed is refused (`origin` or `host`), whatever `authorize` says.

`authorize: (request) => cockpit.verify(request)` opens remote access by the
link: whoever holds it reaches the cockpit from anywhere the server is
reached.

What `authorize` checks is the app's proof of who the person is: a session
cookie of the app's own sign-in, the link's token through `verify`, a client
certificate. It should never trust a header a client can set itself, such
as a user name in `X-User` or `X-Forwarded-User`: any program that reaches
the server sends whatever headers it likes, and a page's script can add its
own to its requests. A header a proxy of the app's sets is worth something
only when that proxy removes the one the client sent. A browser sets no
header of a page's on a WebSocket handshake; it does send the page's
cookies, so a cookie (`HttpOnly`, `SameSite=Strict`) is what an app's
sign-in reaches the terminal and the live sessions with. The `Origin` check
keeps another site's pages out, cookie or not.

A cookie is no proof of which page sent it: a browser sends it to every
port of its host, and `SameSite` counts every port of a host as one site,
so a page of any other server on the machine (another user's included)
carries the app's sign-in. The cockpit's own `Origin` check holds for what
it is given; the app's own routes that change something (signing in or
out, renewing the token) are the app's to guard: refuse a request whose
`Origin`, when it has one, is not exactly one of the app's own, port
included, as `examples/translate-and-access` does. Accounts, sign-in and
TLS are the app's: over plain HTTP, a password and a cookie cross the
network in clear.

The terminal has a switch of its own, the `terminal` option:

- `'on'` (the default): the terminal follows the other surfaces;
- `'loopback'`: every remote terminal request is refused (`terminal-off`),
  however the app opened the rest: a shell stays on the machine;
- `'off'`: every terminal request is refused, local ones included.

A mounted terminal refused with `terminal-off` reports it to its
`on('error')` handlers and stops trying: the switch holds until the app
changes it.

A proxy on the machine that adds a forwarding header (most do) makes its
requests remote: they reach `authorize`, and their `Host` and `Origin` must
be the app's (pass the original `Host` on, or list the origin the proxy
serves). A proxy that adds none (nginx as shipped, a raw TCP tunnel) makes
its requests local: they need the token, never reach `authorize`, and the
cockpit cannot tell them from the person's own browser. Configure such a
proxy to add `X-Forwarded-For`.

A cockpit opened beyond loopback is refused with a Claude Code driver in a
mode whose network is open, unless the app accepts it: see "Each mode's
network" below.

## The link's token

Loopback is not proof that the caller is the person's browser: any process
on the machine, another user's included, can reach a loopback port. So every
local request also carries the app's token, or is refused with `no-token`.

- **Made and kept.** The token is 256 random bits, made at the app's first
  start and kept in the cockpit's state folder, readable by the app's user
  alone; it stays the same from one start to the next, until the app renews
  it.
- **The link.** `cockpit.link(pageUrl)` puts it in the page's link, in the
  fragment (`#cockpit=…`), which a browser never sends to a server. Whoever
  holds the link holds the cockpit: the app prints it, or hands it to the
  browser it opens, and nothing else.
- **In the page.** The client and the terminal take it from the fragment,
  remove it from the address bar (so a bookmark, a screenshot or a shared
  address never holds it) and keep it in the origin's local storage, so a
  reload or another tab needs no link. Storage is kept per origin, port
  included: another app on the same host keeps its own. Where the browser
  refuses the page its storage, the token stays in the page's memory. A
  link pasted into a tab that already shows the page changes only the
  fragment, which does not reload it: the page takes its token then
  (`hashchange`), removes it from the address bar as before, and its
  streams and terminals reconnect with it at once. So a window related to
  the tab (its opener, or one it opened) can set `#cockpit=…` and overwrite
  the stored token, cutting the origin's tabs off until the person reopens
  the app's link, as a full-page link to `#cockpit=…` could already do. It
  fixes no session on the person: each app has one token, and a wrong one
  opens nothing.
- **On the wire.** They send it in the `cockpit-token` header of every
  request and, on a WebSocket, as a subprotocol; never in a URL, where logs
  and the browser's history would keep it. It is not a cookie: a cookie for
  `127.0.0.1` would reach every local server, whatever its port. The server
  compares it in constant time.
- **The app's own API routes.** `cockpit.verify(request)` tells whether a
  request carries the token (its header; on a WebSocket handshake, its
  subprotocol), in constant time; it checks no address. In the page,
  `cockpitHeaders()` from `./client` gives the header to add:
  `fetch('/api/whoami', { headers: cockpitHeaders() })`. Guard the app's API
  routes with it, not its pages: a navigation (opening the link, a reload)
  carries no header, so a page guarded by `verify` would never load. A
  route of the app's is the app's to check: the cockpit checks only the
  requests it is given.
- **Renewing it.** `await cockpit.renewToken()` writes a new token to the
  state folder, then puts it in force: the one before is refused at once,
  everywhere, `verify` included. Every browser-facing WebSocket is closed —
  the sessions' and the asks' followers and every terminal — so that
  nothing opened with
  the old token stays open; each page that reconnects is checked again and,
  without the new token, is told `no-token`. The person opens the new link,
  which `link` now gives; a page of the same origin that retries then finds
  the new token in the origin's storage. A request or a WebSocket handshake
  whose admission overlapped a renewal is refused with 503 and a body
  that asks for it again, never with an error: it is made again as a new
  request (the client makes a request again once, a second later; its
  streams and terminals reconnect by themselves, reporting nothing),
  checked against the token now in force, and `authorize` is asked once
  for each request, never twice for one. A remote page admitted by `authorize` reconnects as before, unless
  its `authorize` relied on the token. Renewing is the only act that cuts
  every open socket: an app's sign-out, or a sign-in that expires, ends no
  follow or terminal WebSocket already open, since `authorize` is asked
  only when a request or a handshake is admitted; such a socket ends when
  it drops, at a renewal, or when the cockpit closes. Nothing else
  changes: the sessions go on, and their own tokens with them. When the new token cannot be written, `renewToken` rejects with
  the file system's error, the token in force stays, and no socket is
  closed. Renew when the link may have leaked: a screenshot, a shared log,
  a browser profile someone else could read.

## The agent-facing listener

The agent's hooks report to the cockpit on a listener of its own, apart
from the app's server: it binds `127.0.0.1` only, so opening the app to the
network never opens it. Its port is chosen at the first start and kept in
the state folder (`agentPort` fixes it).

- Every request carries a live session's token as `Authorization: Bearer`;
  a request without one is refused 401 before anything else is said, and
  its body is not read.
- A request that looks like a browser's is refused 403 before its token is
  read: one that carries an `Origin` header, whatever its value, or a `Host`
  other than exactly `127.0.0.1:<port>`. The hooks send neither; a page
  sends `Origin` on every cross-origin request, and a page that reaches the
  listener through a name it rebinds to the loopback sends that name as
  `Host`.
- Each session's token is written only in the session's files in the state
  folder, which the agent's tools may not read (below): never on a command
  line or in the environment, where any process of the user could read it.
  The command hook that starts a session is given the path of its file and
  reads it itself.
- A session's token is revoked when the session ends: the listener refuses
  it from then on, and each launch, a resume among them, mints a new one.
  The files that held it stay in the session's folder until the app
  removes the key (`remove`), which deletes the folder with them.
- The session's launch file, in its folder, keeps the token too, readable by
  the app's user alone, so that a restarted cockpit can accept it again for
  the session it finds live: the agent keeps the address and the token it
  was launched with. A launch file that is a symbolic link, no regular file
  or another user's fails the start (`invalid-options`); a session whose
  file is missing or names another address has no token accepted, and is
  ended.
- A hook the agent waits on for a permission is held open, with no reply,
  until the ask is settled; the connection carries nothing meanwhile. When
  the cockpit closes, every held hook is dropped.
- A failure while it serves a hook is answered 500 and goes to
  `cockpit.on('error')` as `internal-failure` (`where: 'agent-listener'`).
- With a channel, the listener serves it on `/channel` too: the agent's MCP
  client calls it with the launch's own token as `Authorization: Bearer`,
  written only in the session's MCP configuration file in its folder,
  beside its settings, readable by the app's user alone. The same 403 for a
  request that looks like a browser's comes first; then a request whose
  token no launch of a running session holds is refused 401. A session's
  channel takes calls only while its session runs: from the moment its end
  begins (its agent asked to end, killed, gone) its token is refused there,
  the call the agent sends again as it exits among them, and every request
  of its still open is settled `cancelled`.
- The channel's tools are read-only, and the driver allows them in every
  mode; the person's own ask and deny rules stay above that allow. What
  hides the channel is reported on the session (`channelDenied`), read from
  the person's, the project's, the local and the managed settings files and
  the app's own permissions. A denial held in server-managed settings or an
  operating system's policy is not reported: no file the driver reads
  holds them.

## Asks

Answering an ask is a shell by another route: one "allow" lets the agent
run the command it asked for. The cockpit guards the asks as it guards a
run.

- **Behind the same checks.** The asks' paths, `POST /asks/answer` and the
  WebSocket `/follow/asks`, pass the request checks and need the app's
  token, as every path of the cockpit's does (a remote request, `authorize`
  instead). A follower sees every ask's tool and input, which may hold the
  work's content (a file the agent writes, whole). A renewal of the token
  closes the asks' followers with the other sockets.
- **"Remember" never widens past the call.** `remember: 'session'` adds one
  rule for the rest of the session, never written to a settings file of
  the person's or the project's, and never more than the call the person
  saw: for `Bash`, that exact command, whatever its first word (a rule on a
  first word would let `bash -c`, `env` or `xargs` run anything); for
  `Write` and `Edit`, that one file (an `Edit` rule on its absolute path,
  which covers both tools on that file and no other); for `Read`, that
  file; for any other tool, the tool, every call of it (a remembered
  `WebFetch` fetches any address for the rest of the session: an app that
  must not allow that does not offer "remember" for such a tool, or denies
  it by a rule). Where no rule can mean exactly the call — another tool on
  files, a relative path, a command, path or tool name holding a character
  the rule syntax reads as its own — nothing is added, and the next call
  asks again. The app's deny and ask rules, and the cockpit's own denies,
  hold over every rule remembered.
- **A plan approved never moves a session further than a launch could.**
  A plan's answer may name the mode the session goes on in. The cockpit
  refuses a mode the agent ignores after a plan (`bypassPermissions`,
  `plan`), rather than tell the app it holds; and in a cockpit opened
  beyond loopback (`authorize`), a mode whose sessions act beyond the
  cockpit's lines without asking (`acceptEdits`, `auto`) unless the
  driver's options accept open modes, as `createCockpit` refuses a launch
  in it. A person in the terminal is not bound by this: the plan dialog's
  own "Yes, and use auto mode" moves the session to `auto`, as cycling the
  modes in the terminal does; it is the person's act at their own
  terminal.
- **A background task's ask is answered as the session's own.** With no
  terminal attached, the app answers a background task's permissions and
  forms (`task` names it): the task runs with the session's mode, rules
  and lines, and an "allow" lets it run the call as the session would.
  Take the same care, and show which task asks. Once a terminal is
  attached, the person there answers it; the cockpit never presses a key
  into a task's dialog, so an interrupt that would need one is refused.
- **An ask's content is the agent's.** Its `tool`, `input` and
  `description`, a question's texts and labels, and a plan come from the
  agent, and so from the model and from
  whatever it read: a file, a web page, a tool's output, any of which an
  attacker may have written. A page shows them as text (`textContent`),
  never as HTML: a crafted input drawn as HTML would run script in the
  page that holds the app's token (a plan's Markdown, too, is shown as
  text, or rendered with HTML left out). The description is the agent's
  own words about the call; the input is what runs: a page that asks a
  person to decide shows the input.
- **An MCP server's input request is the server's, and its values are
  checked.** Its `server`, `message`, its form's titles and descriptions,
  and its `url` come from an MCP server and from whatever it read: a page
  shows them as text, shows a URL whole, and never opens it unasked (a
  link the person follows). The agent passes the values it is answered to
  the server unchecked; the cockpit refuses an accept whose values do not
  fit the form (a field it lacks, a value of another type, out of its
  bounds, not one of its choices, not of its format, a text over 100,000
  characters), so that a server never gets from the app what its form did
  not allow. A request the cockpit cannot check — a field or keyword it
  does not read, as a newer MCP version could send, or a URL that is no
  absolute `http` or `https` one — is not offered to the app at all: the
  terminal shows it. With `elicitations: 'app'`, the person's own MCP
  servers ask through the app's page too, not only the app's.
- **Nothing is answered for the person.** The cockpit holds an ask until
  someone answers, interrupts the turn or ends the session, with no
  deadline (the agent's hook is set to wait 30 days), and never answers in
  a person's place. A question in `dontAsk`, which the agent would deny at
  once, is held for the app the same way, and so is an MCP server's input
  request with `elicitations: 'app'`; one the turn's end, an interrupt or
  the session's end settles is closed with a cancel, never with an empty
  answer the agent would show as the form again. An ask the agent shows in its
  terminal alone (in
  `auto` and `plan`, behind an API endpoint that does not pass the agent's
  server-side check) waits for a person there: the app is told of it, but
  cannot answer it. When the cockpit closes, the hooks it held are
  dropped and the agent keeps its dialogs in the terminal.

## Hosted mode: what it guards, and what the app must do itself

A hosted cockpit (`createHostedCockpit`) is of another kind than all that is
above: it is on the internet, serves many people, and starts no agent. Each
user runs their own, on their own machine, and the app hands it work through the
channel. The two sections after this one say how its two sides are checked. In
short:

- **It guards** each user's channel from every other user's, whoever asks and
  whatever they send; the server from what one user may hold of it; and a page
  that has connected, from being given another person's work once somebody else
  signs in to its browser. Whom the page was drawn for, before it connected, the
  app alone knows (below).
- **It does not guard the user's machine.** Nothing of the app's runs there: no
  file is written by the site, no session is confined. What stands there is
  Claude Code's own: the user added one entry by hand, for one folder, and in the
  mode that `start` names the agent asks them before it acts. A user who starts
  it in another mode has not the same asks, and the site cannot tell.
- **It does not know who anybody is.** Accounts, tokens and TLS are the app's, and
  a wrong answer of the app's functions is believed.

**What the app must do itself**, each with its reason. The
[guide](guide.md#hosted-your-users-own-agents) goes through the code of the
[example](../examples/study-desk/DEMO.md#as-an-apps-own-site), which does what a
trial on one machine can: it has no TLS, no limit, and passwords made at each
start and kept in its memory.

- **Serve everything over TLS.** The token is in every request of an agent's and
  the cookie in every one of a browser's: over plain HTTP, whoever is on the way
  reads both.
- **Keep of a token its digest alone,** and of a sign-in's secret too: a copy of
  the app's store then opens nothing. A fast digest will do for 32 random bytes.
  A password needs a slow hash, since people choose guessable ones.
- **Show a token once,** in the answer that made it, and put it in no address,
  log or command: what is shown again is read by whoever finds the page open,
  and addresses and commands are kept in histories and logs.
- **Let a user take a token back, and forget it before calling `revoke(user)`.**
  Whoever steals one takes the user's work, reads it and answers it, though they
  can run nothing on the user's machine. `revoke` is no ban: called first, it
  lets the agent that holds the old token connect again at once.
- **Have one function that says who is signed in,** for `browserUser` and for
  the app's own routes. Where two differ, a page that one of them draws and the
  other refuses reloads on `no-user` for ever, or a route serves somebody the
  cockpit does not.
- **On every route that is a user's, compare the user the page was drawn for
  with the one the cookie names,** and refuse the request where they differ. A
  browser has one cookie for all its tabs: what Ann typed in a tab she left open
  would otherwise be handed to Ben's agent, and her click would replace his
  token. The cockpit sees none of the app's routes. What the page says is no
  proof of who asks; the cookie stays the proof.
- **At each `connected`, ask such a route, and reload the page on a refusal.** The
  cockpit takes a page for the user it first connects as. One drawn for Ann, whose
  browser Ben signed in to before that, is Ben's to the cockpit: it is given his
  work, beside what the app drew of hers, and no `no-user` is told. The person who
  sees both is the one signed in, and only the app can tell that the page is not
  theirs.
- **Take the user of `assign` from the cookie, never from the page,** and check
  whose an id from a page is before a route uses it: on the server the cockpit's
  `cancel` and `respond` reach every user's.
- **Check the `Origin` of each request that changes something,** sign-in and
  sign-out among them. A browser sends the cookie whoever wrote the page that
  asks, and `SameSite` holds back neither a sibling subdomain nor another port
  of the host.
- **Send `Cache-Control: no-store` with every answer of a user's own,** the one that
  holds a new token above all: a browser or a proxy that kept it would show it to
  the next person. The cockpit's own answers carry it; the app's are the app's.
- **Set the cookie `HttpOnly`, `Secure` and `SameSite=Lax` or `Strict`,** best
  with a name that begins with `__Host-`: no script reads it, it goes over TLS
  alone, and no sibling subdomain can set one in its place.
- **End a sign-in on the server at a sign-out, and at a sign-in the one its
  browser had.** An open page is asked about with the cookie it was opened with:
  one that stays good keeps a page nobody looks at live.
- **Reload the page on `no-user`, at sign-in and at sign-out.** What a page drew
  stays on it, for whoever sits there next.
- **Limit how often anybody may ask, sign-in tries above all.** Nothing else
  stops a password from being guessed. Each request with a token, a bad one too,
  costs one `authenticate`, and each of a page's one `browserUser`. The cockpit
  bounds what one user holds, and counts no requests over time.
- **Send the agent only the user's own words and the app's own content.** What
  is handed is a **prompt**: it reaches an agent with that user's permissions,
  on their machine. Text of another user's, or taken from the web, would
  instruct it. That is also why a page never hands work itself, and why a route
  takes from it only what a person may give.
- **Treat what an agent returns as untrusted text.** Within its schema it is
  whatever a model wrote, or a person who calls the endpoint with their token
  and no agent at all. Draw it as text, never as markup; run none of it; let
  nothing of value, a grade or a payment, rest on it unchecked.
- **Tell the users** what the commands do and how to undo them, what the site
  sends to their agent, and what it keeps of the results: they are asked to run
  commands of a site's, and to let its words work with their permissions and on
  their plan.
- **Give a user's id to nobody else, ever,** and call `revoke` as an account is
  closed. What a user settled is remembered by the id for 24 hours, and an open
  page is told by it whose it is.

**What is left open**, even so:

- **A tab nobody touches may go on showing its first user's work.** Where the app
  ended their sign-in, for up to 40 seconds: the cockpit asks about an open page
  that often. As the tab is looked at it asks at once, and, having connected, it is
  given nothing of anybody else's. Where the old cookie stays good, it goes on until it
  is looked at or connects again.
- **A proxy that sends a signed-out person to its sign-in page tells the page
  nothing.** Only a `401` says that nobody is signed in. After any other answer the
  page asks again, and goes on showing what it has, after its socket closes too:
  it is then told `unreachable`, as when the server is down, and never `no-user`.
  The cure is the proxy's: it answers the pages' mount with a `401`, not with a
  redirect.
- **Every program of the user's account can read the token's file**, the agent's
  own commands among them.
- **It was not run behind a proxy**, nor its pages in Safari: what this document
  and the [reference](api.md#hosted-cockpit) ask of a proxy is what the cockpit
  needs, not a setup that was tried.

## The hosted endpoint

An app that creates a hosted cockpit (`createHostedCockpit`) mounts
`handleAgent` where its users' agents reach it over the network. It is
apart from a cockpit of sessions: it starts no agent, reads no file, serves no
page and no terminal, and knows only the channel.

- **A bearer token is the only way in.** The app gives each user one and says
  whose it is (`authenticate`); every request carries it, and it is judged
  before anything of the body is read. A request with an `Origin` is refused
  before that: a page is never an agent. Every 401 is the same whatever the
  address, so an address tells nothing without a token.
- **A user reaches their own work alone.** A session's id is good only with a
  token of the user, and at the key, it was begun with. A user's calls, lines
  and settlements are counted by user, so that one user's use pushes out
  nothing of another's. A call or a request counts until its answer was taken
  too: an agent that reads nothing makes no room for more.
- **A token is asked about again** every 40 seconds while a call of its is
  held open, and before work is written to it. `revoke(user)`, called once
  the app forgot the token, ends the rest at once, the user's open pages with
  it; a request of theirs on its way is refused with it.
- **A token that cannot be judged opens nothing.** While `authenticate`
  fails, a request is answered 503. One thing is still heard from it: the
  cancellation of a call held open with that very token, which can only end
  that call.
- **What is never written**: a token, a request's headers, a session's id or
  a body, in a record, an answer, an error or a log; a session's id is given
  once, to the agent it is made for. A token stays in memory only while a
  request of its is served or a call of its held open; what tells one token
  from another is a keyed digest, its key made at each start. A failure's
  `cause` is what the app's `authenticate` threw: put no token in it.
- **What an agent sends is untrusted text**, as from any client: a person may
  call the endpoint with their token and no agent. The input of a request and
  the result of an assignment are checked against the declaration and nothing
  else.
- **On the user's machine**, the commands of `claudeCodeSetup` hold no token:
  the user types it into their terminal, unseen, and it is kept in a file of
  their account's alone, outside every folder of work, which the agent reads at
  each connection. Every program of that account can read it, the agent's
  commands included. They let nothing through, and start the agent in the mode
  that asks its person before it acts.

## The hosted cockpit's pages

The app mounts `handle` and `upgrade` where the pages of its site reach them.
A browser proves its user by the app's own cookie, which it sends whoever
wrote the page that asks: so where a request comes from is checked first, and
whose it is after.

- **`Host` and `Origin` come before everything.** The `Host` must be that of
  one of the app's `origins`, which stops a name of someone else's that leads
  to the app's address, and the `Origin` one of them exactly. `SameSite` alone
  holds back neither a sibling subdomain nor another port of the same host; a
  WebSocket is held back by nothing else. Nothing of a user's is read, and
  `browserUser` is not asked, before both passed. No name is let through
  unlisted, `localhost` included, and a proxy's forwarding headers are not
  read: whoever reaches the server can write them.
- **A `GET` may lack the `Origin`**, as browsers send none for a page's own. It
  is served no record of a user's: only a refusal, or that the path is a
  WebSocket's, and with either, to a page that sent its random text, the mark of who
  is signed in (below). No page of another origin can read that answer.
- **A page is its user's and nobody else's.** Every record it is sent is of an
  agent of its user, the user's id taken out of it. An id of another user's is
  answered as one that never was.
- **A page stays its first user's.** A browser's tabs share one cookie, so a page
  one person opened may connect again as another. Each first message says whose the
  connection is by a mark, the HMAC-SHA256 of the user's id keyed by 128 random bits
  the page drew; the client compares it before it gives anything to the page, and
  at another's gives nothing, sends nothing more and tells `no-user`. The random text
  is in the address of the page's own socket, which a proxy may log; the mark is in
  no log or error of the cockpit's. Whoever has both can try a guess of the user's
  id, and learn nothing else. This keeps an honest page from showing one person's
  work to another; it guards no route: what the server gives is decided by the
  cookie alone.
- **`browserUser` that fails lets nobody in**: 503, and the app is told. A user
  revoked while it was asked, or while the request's body came, is not served on
  what it said before: the page asks again.
- **No CORS header is ever sent**, so that a page of another origin reads no
  answer, and no answer may be cached.
- **An open page is asked about again** every 40 seconds: `browserUser`, with the
  cookie its handshake came with, and its browser, by a ping. One that is no
  longer its user's is closed, so a session the app ended stops being shown
  within 40 seconds. A cookie that stays good after its person signed out of the
  browser keeps its open sockets: end the session on the server as they sign out.
  What covers the rest is the page's own: as it becomes visible or gets the focus it
  asks, with the browser's cookie of now, whose it is. Each such question is one
  request of whoever is signed in, and one `browserUser`.
- **What one user may have at once**: 32 requests being served, each with a body
  of 1 MiB at most, whole within 30 seconds, and each counted until what it asked
  for is over, though its browser left before; 32 open pages; and, waiting for
  pages that do not read, 4 MiB for each beyond its first message and 64 MiB
  over all. A page sends nothing on its WebSocket: any message closes it.
- **A connection reset at any point ends itself alone**, never the process.
- **Every origin listed is trusted as the app itself**: its pages can act as whoever
  is signed in.

## Assignments

An assignment is work the app hands an agent through the channel
(`cockpit.channel.assign`), and whose result the agent returns.

- **Only the app's server hands one.** No path of the cockpit's hands an
  assignment, and the browser client has no `assign`: an input given to an
  agent is a prompt by another route, and what a page may ask of an agent
  is the app's to decide. A page that starts work calls a route of the
  app's own, which checks who asks and builds the input, and which the
  app guards as it guards its other routes (`cockpit.verify`).
- **Following and cancelling are behind the same checks.** The WebSocket
  `/follow/channel` and `POST /channel/cancel` pass the request checks and
  need the app's token, as every path of the cockpit's does (a remote
  request, `authorize` instead). Any page that holds the token is told
  every assignment of every session, with its input and its result, and
  may cancel any: a cockpit of sessions knows one app and one token, not the
  app's users. An app whose users share one keeps assignments apart in its own
  routes and does not give its pages the cockpit's client for them. A
  [hosted cockpit](#the-hosted-cockpits-pages) knows them: each page is told of
  its own user's alone.
- **A result is untrusted text.** It is checked against the assignment's
  output schema and nothing else: within the schema, a model wrote it,
  from whatever the agent read while it worked. The app treats it as it
  treats any input from outside: it does not run it, does not put it into
  a page as markup, and does not hand it on as an instruction without its
  own check.
- **Kept in memory only.** The cockpit writes no assignment to disk: its
  input and its result live in the server's process, the settled ones as
  far as the 1,000 most recent and 1 MiB together (in a hosted cockpit, each
  user's 200 most recent and 1 MiB, for 24 hours), and are gone at a restart.
  The agent's own record of the conversation holds them as it holds every tool
  call.
- **The agent is identified by its launch's token**, or, in a hosted cockpit, by
  its user's and the session it began with it. A call of the loop is taken for
  the connection whose token it carries, as every channel call is: an agent
  returns a result only for the assignment its own connection holds.

## Keeping the agent out

The agent runs on the person's machine, with the person's own settings for
it still loaded. The Claude Code driver writes into every session's
settings, whatever the app sets, the lines that keep the agent from the
cockpit's state (the app's token, the sessions' tokens and settings), from
the app's browser-facing server, and from the files it can name that start
code at its next launch (its settings, its configuration files and
`.mcp.json`, the hooks' scripts, agents and skills of a `.claude` folder,
the person's plugins, agents and skills).
The agent's sandbox is on when the person turns it on in their own Claude
Code settings (`"sandbox": { "enabled": true }`), or when the app asks for
it ([below](#the-sandbox-an-app-asks-for)). Without it, the sandbox's lines
change nothing: a session starts and works as it would without them.

The state roots are the cockpit's default one (`agent-cockpit` under
`$XDG_STATE_HOME`, by default `~/.local/state/agent-cockpit`, which holds
every app's state folder) and the app's `stateDirectory` when it names one,
each by the path given and, when it differs, the path the system resolves
it to.

| Line                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Without the sandbox                                                                                                                                                                                                                                                                                                                                                                                                                                        | With the sandbox                                                                                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A `Read` deny on each state root                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Keeps out Claude Code's `Read` tool and the file commands it recognizes (`cat`, `grep`). Not code an allowed command runs: a script in Python or Node reads the folder.                                                                                                                                                                                                                                                                                    | Enforced on every process the sandbox runs: the folder's files look absent, in `default` and `bypassPermissions` alike.                                                                                                                                      |
| An `Edit` deny on each state root                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Keeps out the `Write` and `Edit` tools and the shell's plain writes (`echo >`, `cp`, `mv`, `rm`), in `default` and `bypassPermissions` alike, so the agent cannot plant a token or a session's settings there. Not code in another language.                                                                                                                                                                                                               | As without the sandbox.                                                                                                                                                                                                                                      |
| The app's ports denied on every local address and loopback name (`sandbox.network.deniedDomains`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Changes nothing: a command reaches the app's port. It still needs the token, which the denies above keep from Claude Code's own tools.                                                                                                                                                                                                                                                                                                                     | A sandboxed command cannot reach the app's port by `localhost`, `127.0.0.1`, `0.0.0.0`, `[::1]`, `[::]`, their other spellings (`127.1`, `2130706433`, `[::ffff:127.0.0.1]`) or any address of the machine's own, in every mode; other ports are left alone. |
| The agent-facing listener allowed (`sandbox.network.allowedDomains`, `127.0.0.1:<port>`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Changes nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                           | The hooks reach the cockpit; the listener still asks each request for a session's token.                                                                                                                                                                     |
| No command outside the sandbox (`sandbox.allowUnsandboxedCommands: false`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Changes nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                           | A command cannot ask to leave the sandbox, in `bypassPermissions` too, whatever the project's settings say; unless the app's own `sandbox` gives `allowUnsandboxedCommands: true`.                                                                           |
| An `Edit` deny on the files the cockpit can name that start code at the agent's next launch: `.claude/settings.json`, `.claude/settings.local.json` and `.mcp.json` wherever they are, and every file of a `.claude/hooks`, `.claude/agents` or `.claude/skills` folder; the person's own `settings.json`, the legacy `.config.json` and every `.claude*.json` in the agent's configuration folder, every `.claude*.json` in the home, and every file of the person's `plugins`, `agents` and `skills` folders (in the configuration folder), each by its path and its real path | Keeps the `Write` and `Edit` tools and the shell commands Claude Code recognizes from them, in every mode, `bypassPermissions` included. Not code in another language.                                                                                                                                                                                                                                                                                     | As without the sandbox: those tools run in the agent's own process, outside the sandbox.                                                                                                                                                                     |
| `acceptEdits`, `auto`, `bypassPermissions`: the agent's file tools as the person                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Nothing asks before a `Write` or an `Edit` (in `acceptEdits`, inside the work folder; in `auto`, where its check approves): the tools write any file the person can there, but those the denies name. The denies on files that start code are defense in depth, not a boundary: a file the cockpit cannot name (a script a hook, the status line or an MCP server runs, a shell's startup file) still starts code at the next launch, outside the sandbox. | As without the sandbox: those tools run in the agent's own process.                                                                                                                                                                                          |

The app's ports are those its browser-facing server listens on: the
Fastify adapter reads them from the server at each launch; with the neutral
handler the app gives `port` (one or several). A launch while none is known
is refused with `no-app-port`, since its sandbox could not be kept from the
app. The machine's addresses are read at each launch too. A state root
whose path holds a character a permission rule reads as its own (a
pattern's `*`, `?`, `[`, `]`, `{`, `}`; the rule's brackets `(`, `)`; its
escape `\`; a control character) could be missed by its denies:
`createCockpit` refuses it (`invalid-options`). So it is with the agent's
configuration folder and home, which the denies of the person's files
name: a `CLAUDE_CONFIG_DIR` or a `HOME` that is relative (the agent would
resolve it against the folder it runs in, which no rule names) or whose
path, as given or resolved, holds such a character is refused with
`invalid-options` (each issue with an empty path), by `createCockpit` for
the server's environment and again by each launch, which reads it anew.

Another `127.x` address of the app's port is refused by the handler itself
(`local-address`), with the sandbox or without it.

### Files that start code: the agent can never edit those the cockpit names

In a cockpit session the agent cannot edit the files the cockpit can name
that start code at its next launch, even when the person or a job asks it
to: a Claude Code settings file; its configuration file under any of its
names (`.claude.json`, a suffixed `.claude-<name>.json`, in the
configuration folder and in the home) and the legacy `.config.json` of the
configuration folder, which the agent reads in place of `.claude.json` when
it holds anything; any `.mcp.json`; the hooks' scripts, agents and skills
of any `.claude` folder (an agent's or a skill's frontmatter may hold
hooks); and anything in the person's plugins, agents and skills folders.
The person edits them by hand, or in a session of their own outside the
cockpit. The reason: the agent's `Write` and `Edit` tools run in its own
process, not in the sandbox, and each of these files starts code at the
next launch outside the sandbox and outside the permission rules, able to
read the cockpit's state and its tokens: a settings file's or a plugin's
command hook, an MCP server of a configuration file or a `.mcp.json` (a
project's `.mcp.json` runs with no one asked in `bypassPermissions`). The
denies stop such a write in every mode. Code the agent runs outside the
sandbox, in a language whose file access Claude Code does not recognize,
can still write them, as it can the state folder
([what stays open](#what-stays-open)).

These denies are defense in depth, not a boundary. Which files start code
is open-ended: a script that a hook, the status line or an MCP server
runs, wherever it lies; a shell's startup file. No list of denies closes
it. In `default` the agent asks the person before such a write, and in
`dontAsk` it is refused. In `acceptEdits` it writes inside the work folder
unasked — a script there that a project's hook runs (`./scripts/check.sh`)
then runs what the agent wrote, outside the sandbox — so within that
folder **the agent's own file tools act as the person**; in `auto` they
write wherever its check approves, and in `bypassPermissions` nothing asks
at all. There they act as the person, as code the agent runs without the
sandbox does: a person who runs such a mode trusts the agent with their
account, as in their own terminal. Beyond loopback a session in
`acceptEdits`, `auto` or `bypassPermissions` is refused unless the app
accepts it ([each mode's network and writes](#each-modes-network-and-writes)),
so a token valid from afar is never within such a session's reach by
default.

### The sandbox an app asks for

`claudeCode({ sandbox: true })`, or `sandbox: { excludedCommands?,
allowUnsandboxedCommands?, allowedDomains? }`, runs every session in the agent's sandbox,
whatever the person's settings say. The option only turns the sandbox on:
`sandbox: false` is refused (`invalid-options`), since an app may not take
away a sandbox the person turned on; left out, the person's own settings
decide.

With it, each session's settings carry `sandbox.enabled: true` and
`sandbox.failIfUnavailable: true`. `failIfUnavailable` makes the agent stop,
rather than run its commands unconfined, where the sandbox cannot run: it
reports its start, then exits before it sends the launch prompt or runs a
command, and the session ends (`reason: 'lost'`: nothing tells the cockpit
why). So that this is seldom the way an app learns it, the driver first
looks on the agent's `PATH` for what the sandbox needs (on Linux, `bwrap`
and `socat`), then, on Linux, has `bwrap` make what the agent's sandbox
makes (a user namespace nested in its own: the check of
[machines](machines.md#the-agents-sandbox), bounded to 10 seconds), which
an AppArmor-confined `bwrap` refuses. A launch that fails either is
refused with `sandbox-unavailable`, its `cause` naming what is missing or
what `bwrap` said, and what would fix it; nothing starts. A probe that
passed is kept for that `bwrap` (by its real path) for the driver's life;
one that failed is made again at the next launch. What neither sees is
left to `failIfUnavailable`.

The exceptions loosen the sandbox, and the app answers for them:
`excludedCommands` run outside it, the cockpit's sandbox lines included,
and `allowUnsandboxedCommands: true` lets a command the sandbox refuses run
outside it once the person approves (`false` when left out, as the
cockpit's own line says).

`allowedDomains` widens what the sandbox lets a command reach, by the hosts
the app names, and keeps the rest: no command leaves the sandbox, so the
files it hides stay hidden. Each entry is added to the allow-list after the
cockpit's own listener, as given; no mode becomes more open by it, and
`acceptOpenNetwork` is not involved. What it does not do:

- It never reaches the app's own ports. The sandbox refuses each port the
  app's server listens on, by every spelling of every address of the
  machine, whatever any entry says; an entry that names one (and any
  `127.x` address with it, which would reach a server listening on every
  address) fails the launch with `invalid-options`.
- It is not a filter on its own. A host not listed is not reached unasked
  in `default` (the agent asks, or refuses) and is reached unasked in
  `bypassPermissions` and the modes that open the network ([each mode's network](#each-modes-network-and-writes));
  the person's own settings and their clicks add hosts of their own. The
  sandbox matches a host as written, so an entry for `localhost` does not
  cover `127.0.0.1`, and the reverse.
- It cannot know what a name stands for. An entry that names the app's own
  public host would reach the app from afar, and nothing the cockpit
  checks tells it from another host: the app never lists it. `*` alone is
  refused (it opens the whole network), and so is any form that matches
  nothing.

### The variables an app hides

A launch starts from the server's environment, read at that moment.
`createCockpit({ hiddenEnv: ['STRIPE_KEY', …] })` names the app's secrets,
which no session's agent gets; the driver then removes Claude Code's own
(`CLAUDE_CODE_*`, `CLAUDECODE`), so a server started from a Claude Code
terminal hands that session's socket and token to no agent. The app's tmux
server is not given the hidden variables either, and each launch removes
them from the global environment of a server that had them (one another
process started). The `env` of the person's own Claude Code settings still
reaches the agent: those variables are the person's.

This is hygiene, not a boundary: the agent runs as the app's user, and any
process of that user can read the app server's own environment
(`/proc/<pid>/environ`), the hidden variables included, and that of a tmux
server started with them. A secret the agent must never reach is kept out
of the server's environment, not only hidden.

### Each mode's network and writes

The sandbox keeps a sandboxed command's network to an allow-list: the
cockpit's listener, and what the person's own settings allow. What happens
beyond it depends on the permission mode the app launches its sessions in,
as the cockpit's tests measured it, with the sandbox on, on the version of
Claude Code they run ([machines](machines.md#the-agents-tested-range)). The
mode also decides whether the agent's file tools, which run outside the
sandbox, write a file without asking the person:

| Mode                | A reach beyond the allow-list (another local port, another address of the machine's)                                                                                             | The file tools' writes                                 | The session       |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ----------------- |
| `default`           | Asked of the person or refused, never reached, whatever the command names                                                                                                        | Asked of the person                                    | Confined          |
| `acceptEdits`       | Asked of the person or refused, never reached, whatever the command names                                                                                                        | Inside the work folder, with no ask                    | Open: its writes  |
| `dontAsk`           | Refused, with no ask                                                                                                                                                             | Refused, with no ask                                   | Confined          |
| `plan`              | Asked; but reached with no ask once the command that names the host in its `allowed_domains` is approved, which `auto`'s own check, run in `plan` too, may do without the person | None: `plan` writes nothing                            | Open: its network |
| `auto`              | Refused; but reached with no ask once the command that names the host in its `allowed_domains` is approved, which `auto`'s own check does without the person                     | Wherever `auto`'s check approves, with no ask          | Open: both        |
| `bypassPermissions` | Reached, with no ask                                                                                                                                                             | Anywhere the cockpit's denies do not name, with no ask | Open: both        |

Stated plainly: a session in `plan`, `auto` or `bypassPermissions` reaches,
without the person being asked, the machine's other local ports (the
person's other servers), the internet, and so the person's files: a
sandboxed command reads every file no deny rule hides — a browser's
profile among them, where the page keeps the app's token — and in an open
mode what it reads can leave the machine. The app's port and the cockpit's
state stay denied in every mode. A session in `acceptEdits`, `auto` or
`bypassPermissions` writes files no one was asked about; a hook that runs
one of them (a project's hook running a script of the work folder) runs it
outside the sandbox, where it reaches what the person's own commands
reach.

On loopback, a token that leaves the machine opens nothing. Opened beyond
loopback, it works from afar, so `createCockpit` refuses `authorize` with a
driver, or a job, in `acceptEdits`, `plan`, `auto` or `bypassPermissions`
(`invalid-options`, its issue on `driver`; its reason says whether the
mode's network or its writes are open, or both), unless the app accepts it:
`claudeCode({ permissionMode: 'acceptEdits', acceptOpenNetwork: true })`.
`default` and `dontAsk` need no acceptance. A job's part is checked again
at each launch, as it is launched — a run, an open, a send to an `ended`
session, which take the job of the key's last run as the app defines it
now — and refused the same way (`invalid-options`).

### The rules an app writes: deny and ask

How an app tightens what the agent may do. `claudeCode({ permissionMode,
permissions })` writes the app's rules (`allow`, `ask`, `deny`, as Claude
Code's settings write them) into every session's settings, above the
person's and the project's, the cockpit's own denies after the app's, and
always passes the permission mode (`'default'` when the app gives none), so
the person's own default mode never applies by accident. Claude Code weighs
deny, then ask, then allow: an app's allow never lifts a deny or an ask of
the person's, the project's or a managed policy, and the app's deny holds
whatever they allow. An app writes its safety lines as deny or ask rules,
never as "not in the allow list": the person's own allow rules merge in.

## The state folder's trust

The state folder holds the app's token, the sessions' tokens and settings,
the units of work's records (each key's conversations, folder, launch
settings and history of runs and opens, with their arguments), the lock's
id and the agent-facing port, and a folder of each one-shot call under
way (its system prompt, the agent's temporary files), removed before the
call settles. It is the cockpit's own, and is
kept private, so that no other user can read the token or plant one they
know, nor write a session's settings whose hooks would run commands as the
person.

- `stateDirectory` names the cockpit's own folder, not a parent shared with
  others. A folder that exists must be the user's and is narrowed to the
  user alone; a symbolic link, a file in its place or another user's folder
  is refused (`invalid-options`). One that is missing is created readable
  by the user alone.
- Nothing in it is followed: each file the cockpit reads there (the token,
  the lock's id, the agent-facing port, the records and their folder) must
  be a regular file (a folder) of the user's, or the start is refused the
  same way; so is a record that is not one the cockpit writes (torn, of
  another key, of another version). A token's file others had
  rights on is replaced by a new token, since the old one may have been
  read; the other files are narrowed to the user.
- The folders above the state folder are checked too, as OpenSSH's
  `StrictModes` does, before any is created: from the root down, a symbolic
  link judged by its own owner and then by the path it leads to, each must
  be the user's or root's; writable by others only with the sticky bit (as
  `/tmp`); writable by its group only with the sticky bit, or when the group
  is the user's private one (the user's primary group, listed once in
  `/etc/group`, named after the user, with no other member there and no
  other user's primary group in `/etc/passwd`; a group `/etc/group` does
  not list, as from LDAP, is refused). The exception holds only on files
  read whole: if either file cannot be read, or holds a NIS `+` or `-` line
  or a gid that is no number, the group-writable folder is refused, the
  message saying why (comments and blank lines are skipped). A symbolic
  link that leads nowhere, loops, or passes through a file is refused the
  same way. Otherwise another user could rename the state folder away and
  put a folder of theirs in its place; the start is refused
  (`invalid-options`) and nothing is created. The missing folders above it
  are then created with rights `0755`, whatever the umask.
- A state root whose path holds a character a permission rule reads as
  its own is refused (above).
- On WSL2, a folder of the Windows drives (`/mnt/c/…`) shows rights `0777`
  without the sticky bit, so a state folder there is refused: keep it on
  the Linux file system (the default, under `~/.local/state`, is).
- The lock's name is made from an id in the state folder. A start never
  replaces that id (a second process doing so while the first holds the
  lock would run two cockpits), so an id others could read is narrowed but
  kept. If another user then holds the lock's name, every start fails with
  `cockpit-locked` and `holder: 'another-user'`; the remedy, which the
  error's message says too: stop the app's servers, delete
  `<state folder>/lock-id`, and start again.

## Ending and removing

- **A session that will not end is killed, with its process group.** The
  cockpit ends a session by the driver's signal (for Claude Code,
  SIGTERM); one whose agent has not exited within the bound (5 seconds)
  has its tmux session killed, then whatever is left of the process group
  its agent leads: a process that ignores the hangup tmux sends does not
  outlive the session. A process that left the group (`setsid`, a daemon)
  is out of the cockpit's reach, as it would be from the person's own
  terminal.
  A kill that fails leaves the session live and listed, and the app is
  told (see below); a later `end` may kill it.
- **Idle sessions end.** A session left `idle` for the app's
  `idleTimeout` (30 minutes by default) is ended, unless a background
  task runs, a terminal is attached or a call of its key is under way, so
  that an agent with its tools and permissions does not stay running
  unwatched. An app that turns the timeout off (`false`) keeps them until
  it ends them.
- **A remove deletes what the cockpit wrote for the key**: its record
  (conversations, folder, launch settings, the history of runs with their
  arguments) and its session's folder (the driver's settings files and
  the session's hook token). The agent's own transcripts are the
  person's, and stay where the agent keeps them, with whatever the
  conversation held: an app that must erase a conversation deletes them
  itself, as the agent lets it. Until a remove, an ended key keeps its
  record and folder in the state folder, under the protections above;
  the cockpit expires nothing by itself.

## Failures the app is told of

A failure the cockpit cannot tell a page or the agent of goes to
`cockpit.on('error', handler)` as `internal-failure`, with `where` and the
`cause` that was thrown: the handler's own (it answered 500, with no body,
or closed the socket, so nothing of the server's inside reaches the wire;
a kill that failed under an app's `end` or `remove` among them), an
`authorize` that threw or rejected (the request was refused), and the agent-facing
listener's (it answered 500). While the app has no handler, they go to
`console.error`.

## The one-shot call

`cockpit.oneShot` calls the model on the account the agent is logged in
with: each call costs. It is the server's alone. The handler has no route
for it and the client no method: no page, not even one holding the
token, makes a call. An app that offers one to a page writes its own
route, and that route is the guard: it proves the page (`verify`, or the
app's sign-in), refuses other origins, bounds what a page may send, and
sets a `signal` that ends a call nobody waits for. A route that skips
these spends the person's money for any page that reaches it.

A call's agent runs headless, with no tool: the model's answer cannot run
a command, read a file or reach the network through it. It loads none of
the person's or the project's settings, `CLAUDE.md`, hooks, MCP servers or
slash commands, so a call starts no code of theirs, and the folder it runs
in (the state folder) carries no instructions to it. It gets the server's
environment less `hiddenEnv` and Claude Code's own variables, as a
launch does, and its temporary files stay in a folder of the call's own in
the state folder, readable by the app's user alone, removed before the
call settles; one left by a server that died mid-call is removed at the
next start, once the app's lock is taken. The prompt reaches the agent on
its standard input, never on its command line, where any process of the
machine could read it.

A prompt is the app's text: what a page put in it reaches the model as
the user's message, and the model may follow it. The schema bounds the
shape of the answer, not its truth: the app treats it as text a page
wrote.

## The clipboard

A mounted terminal lets what runs in the session write the person's
clipboard: the agent, tmux, and any program the agent runs there can put
text in it through the terminal's OSC 52 sequence, as in any terminal that
allows it. Nothing can read it that way: a request to read the clipboard
(`?`) is never answered. The browser may refuse the write (a page out of
focus, a policy); the cockpit then drops it. A person who pastes into
another program what they did not copy should know that the session may
have put it there.

## What stays open

What the cockpit does not protect against, so that an app can decide what it
must do itself:

- another process of the app's user, which can read the state folder, and
  so the token: it can already do all the person can;
- code the agent runs without the sandbox, in a language whose file access
  Claude Code does not recognize as a command (a Python or Node script): the
  denies do not hold for it, and it can read the token and reach the app's
  port. An app whose agent must not escape its rules asks for the agent's
  sandbox (`claudeCode({ sandbox: true })`);
- a session in `plan`, `auto` or `bypassPermissions`, whose network is open
  even in the sandbox (above);
- a command excluded from the sandbox by the person's or the project's
  settings, or the app's `sandbox` (`excludedCommands`): it runs
  unconfined;
- code the agent runs outside the sandbox, which can still write a file
  that starts code at the next launch (a settings file's hook, an MCP
  server, a plugin);
- in `acceptEdits` (inside the work folder), `auto` (where its check
  approves) and `bypassPermissions`, the agent's own file tools, which act
  as the person: they write unasked any file the denies do not name, among
  them files that start code at the next launch outside the sandbox (a
  script a hook
  or an MCP server runs, a shell's startup file). The denies on the files
  the cockpit can name are defense in depth, not a boundary;
- a hidden variable, which a process of the app's user can still read in
  the server's own environment (above);
- a tool of the person's that drives their browser (a browser automation
  server, an extension the agent can reach): the browser holds the token;
- a tool other than `Bash` and the file tools remembered for the session
  (`remember: 'session'`): every later call of it runs unasked until the
  session ends (above);
- what a page draws of an ask: its content is the agent's, and a page that
  draws it as HTML runs what the agent wrote (above);
- what the app's own routes serve: the cockpit checks only the requests it
  is given, and `verify` only when the app calls it; a route that makes a
  one-shot call for a page spends on the person's account (above);
- TLS, accounts and sign-in, when the app opens the cockpit beyond
  loopback;
- in hosted mode, a flood of requests, who holds a user's token, and the user's
  own machine ([above](#hosted-mode-what-it-guards-and-what-the-app-must-do-itself)).
