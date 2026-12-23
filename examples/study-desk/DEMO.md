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
