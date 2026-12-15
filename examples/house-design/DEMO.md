# House design

A small app on Fastify that mounts the cockpit under `/cockpit` with a
channel: typed messages between the agent and the app, beside its
terminal. The agent designs a house and publishes its model (a notice),
which the page draws as a plan; then it either waits in its turn for the
person's review (a request), answered on the page, or asks for the review
later (a notice) and ends its turn, and the person's review goes through
the app's own route, which sends it to the session as a prompt, resuming
the session if it ended meanwhile. There is no terminal in the page: the
cockpit's terminal is off (`terminal: 'off'`), so the app needs no
`node-pty`.

- `server.js` — the app: the cockpit with the channel, the Fastify
  server, the app's own routes and the page's files. It keeps what the
  agent publishes, as each notice comes: the cockpit keeps no notice. It
  prints the link to open and the command that reaches a session's
  terminal. The channel's tools run unasked in the agent's default mode:
  the driver allows the channel's server itself.
- `channel.js` — the declaration, imported by the server and by the page:
  `publishModel` (a notice: the house model, its floors and rooms, each
  room's id, name and area), `awaitReview` (a request: the version and a
  summary of what changed; its answer is `review`) and `reviewRequested`
  (a notice: the same input, for a review that comes later). `review`
  (`{ approved, comments }`, a comment per room; a review that does not
  approve holds a comment at least) is also the app's own check of a
  review given later: one schema, so that both ways take the same answer.
- `jobs.js` — the one job, **Design a house** (its arguments a house's
  name, which is its session's key, and _now_ or _later_), whose prompt
  tells the agent which of the channel's tools to call and when; and
  `reviewPrompt`, which writes the prompt that carries a review given
  later, as the design prompt told the agent it comes. A skill could hold
  the same instructions; here both prompts are in one file of the app's.
- `house-rules.js` — what the app keeps of a house, and when: only a newer
  model; a newer model drops a review awaited of an older one; on a
  read-back the server's view wins. Pure, imported by the server's store
  and by the page alike.
- `houses.js` — the server's store, in memory: the houses, their models
  and the reviews awaited, by house. A review given later is taken out of
  it before it is sent (`claim`), so that two posts of one review cannot
  both send it, and put back when the send is refused.
- `page/` — the page: plain HTML and JavaScript. `page.js` runs the job,
  follows the sessions (`sessions-table.js`, with _Stop_ and _End_), takes
  the notices live (`client.channel.on`) and reads the houses back from the
  app's route at each change of the sessions (a notice that came while the
  page was closed or its socket down is not given to it again), follows
  the requests (`client.channel.follow('awaitReview', …, settled)`) and
  answers them (`client.channel.respond`). `houses-view.js` and
  `house-plan.js` draw the houses, a row per floor and a box per room sized
  by its area; `reviews-view.js` the panels and the settled reviews;
  `review-form.js` a review's form. The browser loads the package's
  `client` and `channel` entries as built, the app's `channel.js` and
  `house-rules.js`, and zod's ES modules (the declaration's schemas are
  zod's) through an import map; the app serves exactly those files. No
  bundler.
- The default agent is the repository's `test/support/scripted-agent.ts`:
  the Claude Code this repository pins, against a scripted fake of
  Anthropic's API (no model, no login, no network). Its design of a house
  is `test/support/scripted-house.ts`: to a design prompt it publishes the
  first model (two floors, six rooms), or the last one's next version with
  no room changed; once it is delivered, it calls `awaitReview` or
  `reviewRequested`, as the design prompt asked; to a review that asks for
  changes it makes each room commented on 4 m² larger and publishes the
  next version; to an approval it says "The house … is approved at version
  …". It is development support, not part of the package: an app runs the
  person's own `claude`.

The end-to-end test (`test/e2e/house-design.test.ts`) takes one journey of
these steps in a browser, a model drawn and its review answered on the
page: it checks the package's channel, not this example, which is checked
by hand when it changes.

## Start it

From the repository's folder, with Node 22.18 or later, tmux 3.2a or later,
and the development install:

```sh
pnpm install
pnpm build                               # the example imports the built package
node examples/house-design/server.js     # --port <n> for another port than 4340
```

It prints where the scripted agent keeps its files, how to reach a
session's terminal, then the link:

```
The scripted agent: the pinned Claude Code against a fake API, in /tmp/cockpit-real-agent-AbC123.
A session's terminal: TMUX_TMPDIR=/tmp/cockpit-real-agent-AbC123/tmux tmux -L agent-cockpit-house-design attach -t <key>
Open http://127.0.0.1:4340/#cockpit=…
```

## Steps

1. **Open the link** in a browser on this machine. The page says
   "Following the sessions.", "No houses yet.", "No review waits." and
   "None settled since the page opened."
2. **Review now**: leave _House_ at `cottage` and _Review_ at _now_, and
   press _Design_. The page says `design on cottage: started → busy.` Under
   _Houses_, `cottage — version 1` and its plan: _Ground floor_ (Hall 8 m²,
   Kitchen 16 m², Living room 24 m²) and _Upper floor_ (Bedroom 16 m²,
   Bathroom 8 m², Study 12 m²). The session `cottage` shows `waiting`, for
   "the app". Under _Reviews_, the panel `cottage — version 1`, "Version 1:
   two floors, six rooms.", the plan, a field per room ("Comment on
   Hall", …), _Approve_ and _Send comments_.
3. **A review that does not fit**: press _Send comments_ with every field
   empty. Under the panel: `invalid-answer: Say what to change: a comment
   on one room at least`. The panel stays, the session still `waiting`:
   the cockpit checked the answer against the declaration's `review`.
4. **Comments**: type "Wider, please" in _Comment on Kitchen_ and press
   _Send comments_. Under _Settled reviews_: `house cottage, version 1:
   settled by app (answered on the page)`. The agent revises: `cottage —
   version 2`, Kitchen 20 m², and a new panel, "Version 2: Kitchen enlarged
   to 20 m²."
5. **Approve**: press _Approve_. Settled by `app`; the session goes `idle`,
   its last answer "The house cottage is approved at version 2."
6. **Stop**: press _Design_ again (`design on cottage: sent → busy.`: the
   idle session takes the next prompt). The agent publishes version 3 and
   waits, "Version 3: no room changed." Press _Stop_ on the session's row:
   the panel goes, `settled by cancelled (the agent no longer waits:
   stopped, or its session ended)`, and the session is `idle`.
7. **Reload while a review waits**: do step 6's first half again (version
   4), then reload the page. The panel comes back with its plan and its
   form: the cockpit gives a reloaded page the requests still pending, and
   the page reads the models back from the app. _Settled reviews_ starts
   empty again: settlements are told as they come. _Stop_ it again.
8. **The terminal**: run the printed command with `cottage` while a panel
   is open (press _Design_ once more). The agent's screen shows its call of
   the channel still running ("Calling house-design…"): it waits in its
   turn, on the app, not on a person at the terminal. Close that
   terminal's window to leave it (the cockpit's sessions have no tmux
   prefix key, so no key detaches): the session goes on. _Stop_ it.
9. **Review later**: type `barn` in _House_, pick _later_, press _Design_.
   `barn — version 1` is drawn; under _Reviews_, the panel `barn — version
   1 (review later)`; the session goes `idle`, its last answer "I asked for
   your review of version 1; it comes later."
10. **End the session**: press _End_ on `barn`'s row. The session is
    `ended`; the panel stays: the review is the app's, not the session's.
11. **Send a review later**: type "Bigger" in _Comment on Study_ and press
    _Send comments_. The page says `barn: review sent: resumed → busy.`:
    the app's route checked the review with `review`, wrote the prompt,
    and its send resumed the ended session with it. `barn — version 2`,
    Study 16 m², a new later panel, and the session `idle`.
    The route refuses a review while the session is `busy` or `waiting`.
    To see it, keep the session busy without a new version: run the printed
    command with `barn` and type `Explain the plan thoroughly.` in its
    terminal, then Enter (the scripted API writes a long answer, for about
    40 seconds, to a prompt that asks for a thorough one). While the row
    shows `busy`, press _Approve_ on the panel: under it, `wrong-state: The
    agent is busy: send it when the session is idle.`, and the panel stays:
    the app put the review back. Close that terminal's window to leave it.
12. **Approve later**: once the session is `idle` again, press _Approve_ on
    `barn`'s panel. The page says `barn: review sent: sent → busy.`, then the
    session goes `idle`, "The house barn is approved at version 2.", and no
    review waits for `barn`.
13. **Stop the server** with Ctrl+C (or close its terminal). It prints
    "Stopped.", ends the sessions and their tmux server, stops the fake API
    and removes its folder. The houses were the app's memory, in its
    server: they are gone. A real app keeps them in its own storage.

## With your own agent

```sh
node examples/house-design/server.js --real
```

The sessions run the `claude` of your `PATH`, with your login, in the folder
you started the server from: **every run is a real model call**. The model
decides what it calls: the prompt names the channel's tools and their
order, and the tools' descriptions come from `channel.js`; a model that
does not fit the schema is refused to the agent, which may try again. That
folder must be trusted by Claude Code first (run `claude` in it once and
accept); this version does not answer start-up dialogs. The server prints
`tmux -L agent-cockpit-house-design attach -t <key>` for a session's
terminal.

When the server stops, the sessions go on in tmux, by design, and a
request pending then is left waiting in the agent's turn until its own
limit. To end them all:

```sh
tmux -L agent-cockpit-house-design kill-server
```
