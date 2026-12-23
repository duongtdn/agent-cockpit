# Study desk

A small app on Fastify that mounts the cockpit under `/cockpit` with a
channel of **assignments**: work the app hands the person's agent, and
whose result the agent returns. The person asks a question, or gives an
attempt at an exercise to check; the page posts it to a route of the
app's, which hands it to the agent; the page shows the line, each
assignment's state and place, its result, and where the agent stands. A
question the agent finds unclear, it asks the person about, on the page,
before it answers. There is no terminal in the page: the cockpit's
terminal is off (`terminal: 'off'`), so the app needs no `node-pty`.

It is served in two ways: by `server.js`, for the person at this machine,
whose agent the app starts; and by `server-hosted.js`, as an app's own site,
whose users sign in and connect the Claude Code of their own machine (see
[As an app's own site](#as-an-apps-own-site)). What follows, up to there, is
the first.

- `server.js` — the app: the cockpit with the channel, the Fastify
  server, and who may ask its own routes. The server follows both
  assignments and keeps their records; `GET /api/work` gives them.
- `handing.js` — the routes that hand work. A page cannot hand an
  assignment, so there is one for each kind of work it may ask for,
  `POST /api/questions` and `POST /api/checks`: each takes from the page
  only what a person may give, adds the app's own data and hands it by
  `cockpit.channel.assign`.
- `page-files.js` — the files the page loads: exactly those, the
  package's browser modules and zod's among them.
- `channel.js` — the declaration, imported by the server and by the page:
  `answer` (an assignment: a question in, an answer out), `check` (an
  assignment: a task and an attempt in, `{ passed, note }` out, so that an
  attempt that does not pass is a result and not a failure) and `clarify`
  (a request: the agent's question to the person, and their reply).
- `jobs.js` — the one job, **Work for the desk**, whose prompt puts the
  agent in the loop: "call the channel's tool next_assignment and do each
  assignment it hands you". The channel tells the agent the rest.
- `lesson.js` — the app's own content: one exercise. Its task is handed
  from here, never from what a page sent.
- `work.js` — what is kept of each assignment, in memory: the last record
  told, a settled one never changed after (`lost` alone gives way to
  another), in the order they were handed. The server's store and the page
  both use it.
- `page/` — the page: plain HTML and JavaScript. `desk.js` posts the
  forms, follows the assignments and the agent's question, and reads the
  settled assignments back from the app; `page.js` follows the agent's
  presence and its session, and decides when to offer _Put the agent to
  work_; `line-view.js` draws the line, a cancel on each open row, the
  agent's question under the row it belongs to; `presence-view.js` the
  agent's presence and its silence. The browser loads the package's
  `client` and `channel` entries as built, the app's modules it shares with
  the server, and zod's ES modules through an import map. No bundler.
- The default agent is the repository's `test/support/scripted-agent.ts`:
  the Claude Code this repository pins, against a scripted fake of
  Anthropic's API (no model, no login, no network). Its work for the desk
  is `test/support/scripted-study-desk.ts`: it asks back a question that
  says "Ask me", fails one that says it "cannot be answered", answers any
  other with a fixed text, and passes an attempt that is a palindrome. It
  is development support, not part of the package: an app runs the
  person's own `claude`.

The end-to-end test (`test/e2e/study-desk.test.ts`) takes one journey of
these steps in a browser: it checks the package's assignments, not this
example, which is checked by hand when it changes.

## Start it

From the repository's folder, with Node 22.18 or later, tmux 3.2a or later,
and the development install:

```sh
pnpm install
pnpm build                             # the example imports the built package
node examples/study-desk/server.js     # --port <n> for another port than 4350
```

It prints where the scripted agent keeps its files, how to reach the
agent's terminal, then the link:

```
The scripted agent: the pinned Claude Code against a fake API, in /tmp/cockpit-real-agent-AbC123.
The agent's terminal, once it works: TMUX_TMPDIR=/tmp/cockpit-real-agent-AbC123/tmux tmux -L agent-cockpit-study-desk attach -t desk
Open http://127.0.0.1:4350/#cockpit=…
```

## Steps

1. **Open the link** in a browser on this machine. The page says
   "Following."; the agent is `absent`, with "no session yet", the button
   _Put the agent to work_ and the sentence that does the same when typed
   in its terminal. Under _The line_, "Nothing handed yet."
2. **Ask before any agent works**: type "What is a tide?" in _Question_
   and press _Ask_. Under the form, `agent-absent:` and its message: no
   agent is in the loop, so the app was refused and nothing is in the line.
   The question is back in its field.
3. **Put the agent to work**: press the button. The page says `work on
   desk: started → busy.`; then the agent is `waiting for work`, its
   session `waiting`, and the button is gone.
4. **Ask**: press _Ask_ again. A row, `answer "What is a tide?"`, is
   `taken` while the agent is `working`, then `done — Scripted answer to
   "What is a tide?": no model ran.` The agent is `waiting for work` again.
   With the scripted agent it goes by in a blink.
5. **Check an exercise**: type "Never odd or even" in _Attempt_ and press
   _Check_: `done — passed: Reads the same both ways.` Then "hello": `done
   — not passed: Does not read the same both ways.` A result that says no
   is a result: the declaration has a place for it (`passed`).
6. **Work that cannot be done**: ask "This cannot be answered." The row is
   `failed`, with the agent's reason.
7. **The agent asks**: ask "Ask me what I mean." The row stays `taken`;
   under it, "The agent asks: What do you mean?" and a field. The agent is
   `working — waits for your reply`, its session `waiting`.
8. **The line**: leave the reply open, and ask "What is a wave?", then
   "What is a dune?" They are `queued, place 1` and `queued, place 2`.
9. **Cancel a queued one**: press _Cancel_ on "What is a wave?" It is
   `cancelled`, and "What is a dune?" moves to `place 1`.
10. **Reply**: type "The sea's" in _Your reply_ and press _Reply_. The
    first row is `done — Scripted answer, after your reply "The sea's": no
    model ran.`; the agent takes "What is a dune?" and does it, then is
    `waiting for work`.
11. **Cancel a taken one**: ask "Ask me again." and press _Cancel_ on its
    row. It is `cancelled` at once and the question under it goes. The
    agent is told through the question it waited on, and waits for work
    again.
12. **Stop the agent at work**: ask "Ask me once more." and press _Stop_.
    The page says `desk: interrupted.`; the question goes and the session
    is `idle`, but the row is still `taken` and the agent `working — silent
    for …`, counting: an interrupt settles no assignment, and the cockpit
    does not guess what a silent agent will do. The person decides: cancel
    the row, or send the agent back. Press _Put the agent to work_ (`work
    on desk: sent → busy.`): the agent finds it still holds the question
    and asks again. Reply, and the row is `done`.
    Then the other choice: ask "Ask me to forget it.", press _Stop_, and
    _Cancel_ the row: it turns `cancelled`. Press _Put the agent to work_:
    the agent finds the question was taken back, leaves it, and is
    `waiting for work`.
13. **Reload while the agent asks**: ask "Ask me what I mean." again, then
    reload the page. Every row comes back in its order: the settled ones
    from the app's store, the open one, with the agent's question, from
    the cockpit. Reply to it.
14. **The terminal**: run the printed command while the agent waits for
    work. Its screen shows the call of the channel still running ("Calling
    study-desk…"): it waits in its turn, for as long as it takes. Close
    that terminal's window to leave it (the cockpit's sessions have no tmux
    prefix key, so no key detaches).
15. **End the session with work open**: ask "Ask me last." and press
    _End_. The row is `lost`, the agent `absent`, the session `ended`.
    Press _Put the agent to work_: `work on desk: resumed → busy.`, then
    `waiting for work`. What was lost is not handed again by itself: an app
    that must not lose work hands it again.
16. **Stop the server** with Ctrl+C (or close its terminal). It prints
    "Stopped.", ends the session and its tmux server, stops the fake API
    and removes its folder. A page left open says that the server cannot
    be reached. The line was in the server's memory: it is gone.

## With your own agent

```sh
node examples/study-desk/server.js --real
```

The session runs the `claude` of your `PATH`, with your login, in the
folder you started the server from: **every assignment handed is a real
model call**, as is putting the agent to work. The model decides how it
works: the channel's tools tell it how the loop goes, and their
descriptions come from `channel.js`; a result that does not fit the schema
is refused to the agent, which may correct it. That folder must be trusted
by Claude Code first (run `claude` in it once and accept); this version
does not answer start-up dialogs.

When the server stops, the session goes on in tmux, by design. To end it:

```sh
tmux -L agent-cockpit-study-desk kill-server
```

## As an app's own site

The same desk on a hosted cockpit. The server starts no agent and holds no
login: each user signs in, makes a token, and runs the commands their page
shows. Their agent then takes what they, and nobody else, hand it. The
channel, the routes that hand work, the store and the desk are the files
above; these are its own:

- `server-hosted.js` — the hosted cockpit and its two plugins, a store for
  each user, and the app's API. Every route but the sign-in is one user's:
  the signed-in one's, asked by a page that was drawn for them.
- `accounts.js` — who is signed in, and whose agent holds a token: the
  cookie, and what is kept of a secret. Two users, `ann` and `ben`, in
  memory: a real app has its own.
- `page/hosted.html` and `page/hosted.js` — the page: the sign-in, then the
  desk, loaded again whenever it may be another user's.
- `page/connect-view.js` — the token, shown once, and the commands to copy.

`test/support/users-terminal.ts` stands in for a user's machine: a shell
with an empty folder and a home of its own, where `claude` is the scripted
agent of above. The end-to-end test is `test/e2e/study-desk-hosted.test.ts`.

### Start it

After `pnpm build`:

```sh
node examples/study-desk/server-hosted.js     # --port <n> for another port than 4360
```

It prints the two users' passwords, new at each start, the command for a
user's terminal, and the address:

```
Sign in as ann, password w5nJ0cR2mXbA
Sign in as ben, password 8hQe-T1uZkYs
An agent that calls no model, to connect with the commands of the page:
  node test/support/users-terminal.ts http://127.0.0.1:4360
Open http://127.0.0.1:4360/
```

Open it in Chromium or Firefox. The sign-in's cookie is `Secure` and there is no
TLS here: those two keep it from this machine's own address. Safari was not tried,
and may not keep it: the page would then ask to sign in again each time.

### Steps

Two users side by side take two browser profiles, or a private window: a
browser holds one sign-in.

1. **Sign in** as `ann`, with a wrong password first: "Wrong name or
   password." Then the desk: "Following.", the agent `absent`. A question
   asked now is refused, since no agent is there: the page points at "Connect
   your Claude Code", and the question is back in its field.
2. **Make a token**: press the button. The token is there, with _Copy_; a
   reload of the page no longer has it.
3. **Connect the agent**: in another terminal, run the printed command, and
   follow the page's steps in it. The token is asked for and not shown. At
   the start, Claude Code asks whether to trust the folder, "No, exit"
   selected; some versions warn of a command that makes headers. Type the sentence
   once it is ready: it asks before its first `next_assignment`, the page
   says `absent` until you allow it, then `waiting for work`.
4. **Ask** "What is a tide?" The row is `taken` until you allow
   `return_answer` in the terminal, then `done`, and the agent is `waiting
   for work`. What you allowed with "don't ask again" is not asked again.
5. **A result is text**: ask `What is <b>bold</b> <img src=x
   onerror="alert(1)">?` The row shows it as typed, in the question and in
   the answer: nothing is bold and nothing runs.
6. **Two users**: sign in as `ben` in the other profile, with a terminal of
   his own, and ask from both at once. Each page shows its own user's rows
   and agent alone.
7. **A new token while the agent waits**: as `ann`, press _Make a new
   token_: her agent is `absent` at once, `ben`'s goes on. Keep the new
   token right away, in the second shell the terminal printed a command
   for: within about fifteen seconds the agent is `waiting for work`, with
   nothing typed to it.
8. **Take the token back**: `absent` at once, and a question is refused. The
   agent tries for about a minute, then says that the connection is down. A
   token made after that needs the agent closed and started again.
9. **Another user in the same browser**: open the page in two tabs as
   `ann`, sign out in the first and sign in there as `ben`. The second, when
   you go to it, is loaded again as his; left alone, within 40 seconds.
   Whatever is pressed in it before that is refused, and loads it again.
   Going back in the history to a page of `ann`'s shows `ben`'s.
10. **A long wait**: leave the agent `waiting for work` for more than two
    minutes. Claude Code puts the call in the background; a question asked
    then is `done` as before.
11. **Restart the server**: stop it with Ctrl+C and start it again while the
    agent waits. The page says that the server cannot be reached, then asks
    to sign in: this app keeps its users, tokens and rows in memory. Sign in
    with the new password, make a token and keep it within a minute: the
    same agent goes on.
12. **Undo it**: close the agent (Ctrl+C until the shell is back), take the
    token back, and run the page's last two commands. `exit` closes the
    terminal and removes its folder.

### With your own agent

Run the page's commands in a terminal of yours in place of the stand-in's:
your Claude Code, with your login, works for the page, and **every question
is a real model call**. Its settings gain one entry, for the folder you ran
it in, and your `~/.config/agent-cockpit/` one file; the page's last two
commands take both away.
