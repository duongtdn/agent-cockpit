# Asks on the page

A small app on Fastify that mounts the cockpit under `/cockpit`, offers
jobs whose agent asks a permission, asks questions, asks to have its
plan approved, calls the app's MCP server, which asks for a form, asks
several things in one reply, or starts a background task that asks on
its own, and
serves a page that shows every ask of the agent's and answers it, with no
terminal in the page: Allow, Allow for the session, or Deny with a
message; the questions' choices or free answers; Approve, or Reject with
a message; the form's fields, Accept, Decline or Cancel. An ask only a person in the
session's terminal can answer shows where to answer it, and every ask
settled since the page opened shows what settled it: the app, the terminal,
or neither (`cancelled`).

- `server.js` — the app: the cockpit, the Fastify server, the page's files.
  It prints the link to open and the command that reaches a session's
  terminal. The page mounts no terminal, so the cockpit takes the MCP
  servers' input requests for it (`elicitations: 'app'`): with the default
  (`'terminal'`) the form would be the session's terminal's, and the page
  could only say where to answer it. The cockpit's terminal is off
  (`terminal: 'off'`), so the app needs no `node-pty`.
- `forms-plugin/` — the app's own plugin (`claudeCode({ pluginDir })`):
  its `.mcp.json` gives the sessions the MCP server `house`
  (`house-server.js`, no dependency), whose tool `describe_house` asks the
  person, through the agent, to fill a form (a roof, flat or pitched,
  required; a number of floors from 1 to 5; a garden or not; a name of at
  most 40 characters) and returns what they answered. The agent names it
  `plugin:forms:house`. `otherMcpServers` stays on: with
  `otherMcpServers: false` a plugin's MCP servers do not start.
- `jobs.js` — the jobs. Each has the agent create an empty file with
  `` `touch <file>` ``, a command it asks permission for, and each is one
  session whatever the file (a run on an idle session sends it the next
  prompt):
  - **Create a file** (key `create`): in the agent's default mode, where
    the cockpit holds the agent's permission request and offers it to the
    app as an ask; the first answer, the page's or the terminal's, wins.
  - **Create a file in plan mode** (key `plan`): behind an API that does
    not pass the agent's server-side safety check (the scripted one here),
    plan mode asks in the terminal alone; the cockpit learns of it and
    lists it as an ask the app cannot answer (`answerable: 'terminal'`).
  - **Ask me** (key `question`): the agent asks two questions, one of a
    single choice and one of several (`AskUserQuestion`); the cockpit
    offers them to the app as one ask of kind `question`.
  - **Plan a change** (key `plan-approval`): in plan mode, the agent writes
    a plan to its plan file, then asks to have it approved
    (`ExitPlanMode`); the cockpit offers it as an ask of kind `plan`.
  - **Describe the house** (key `house`): the agent calls the plugin's
    tool, allowed by the job's own rules (so no permission ask comes
    first); its server asks for the form, which the cockpit offers as an
    ask of kind `input`.
  - **Read and ask** (key `several`): in one reply the agent reads two
    files outside its folder (`/etc/hosts`, `/etc/shells`) and asks the
    two questions: three asks at once, each answered on its own.
  - **A background task** (key `task`): the agent starts a subagent in the
    background, whose prompt asks it to create `task-file.txt` with
    `touch`, and ends its turn. The task asks on its own: the page mounts
    no terminal, so the cockpit holds the task's ask for the app (with a
    terminal attached, the task's dialog would be the terminal's).
- `page/` — the page: plain HTML and JavaScript. `page.js` runs the jobs,
  follows the sessions (`sessions-table.js`) and the asks of every session
  (`client.asks.follow('*', …)`, `client.asks.on('settled', …)`).
  `asks-list.js` draws each ask by its kind: a kind is one entry of its
  `KINDS` table (its title, content, one-line summary and answers): the
  permission, the question, the plan and the input request are each one
  entry, and the list itself knows none. An input request's form is drawn
  a control per field, from its JSON Schema: a select for a choice, a
  number for a number, a check box for a yes or no, a text field for a
  text, required ones marked; a URL request shows its URL as a link the
  person opens, never opened by the page. The browser loads the package's `client`
  entry, as built, through an import map; the app serves exactly those
  files. No bundler, no xterm.js.
- The default agent is the repository's `test/support/scripted-agent.ts`:
  the Claude Code this repository pins, against a scripted fake of
  Anthropic's API (no model, no login, no network). A prompt that asks for
  `` `touch <file>` `` gets a call of `Bash` with that command, then, once
  the call ran or was refused, says which. The prompt of "Ask me" gets the
  two questions, then a line with what was answered; the prompt of "Plan a
  change" gets a `Write` of a short plan to the plan file plan mode names,
  then `ExitPlanMode`, then whether the plan was approved; the prompt of
  "Describe the house" gets a call of the plugin's tool, then "The form came
  back:" and what the server got; the prompt of "Read and ask" gets the
  two `Read`s and the questions in one reply, then a line once every call
  was answered; the prompt of "A background task" gets the `Agent` call
  that starts it, then "The task is running.", and the subagent's own
  prompt gets its `touch`. It copies the plugin into its own folder,
  where its checks of every launch take it. It is
  development support, not part of the package: an app runs the person's
  own `claude`.

The end-to-end tests (`test/e2e/asks-on-page.test.ts`) take two of these
steps in a browser, a permission allowed and a question answered on the
page: they check the package, not this example, which is checked by hand
when it changes.

## Start it

From the repository's folder, with Node 22.18 or later, tmux 3.2a or later,
and the development install:

```sh
pnpm install
pnpm build                              # the example imports the built package
node examples/asks-on-page/server.js    # --port <n> for another port than 4330
```

It prints where the scripted agent keeps its files, how to reach a
session's terminal, then the link:

```
The scripted agent: the pinned Claude Code against a fake API, in /tmp/cockpit-real-agent-AbC123.
A session's terminal: TMUX_TMPDIR=/tmp/cockpit-real-agent-AbC123/tmux tmux -L agent-cockpit-asks-on-page attach -t <key>
Open http://127.0.0.1:4330/#cockpit=…
```

## Steps

1. **Open the link** in a browser on this machine. The page says
   "Following the sessions and their asks.", "No sessions yet", "Nothing
   asked." and "None settled since the page opened." The address bar no
   longer holds `#cockpit=…`.
2. **Allow**: leave _File_ at `hello.txt` and press _Create it_. The page
   says `create on hello.txt: started → busy.` The session `create` shows
   `waiting`, for "an ask, below", and under _Pending asks_ the ask shows:
   `create — Permission to run Bash`, its tool (`Bash`), its input as the
   agent gave it (`{ "command": "touch hello.txt", "description": "Create
   the empty file hello.txt" }`), its description, when it was asked, and
   its answers. Press _Allow_: the ask moves to _Settled asks_, `settled
   by app (answered by the app)`; the session goes `idle`, its last answer
   begins "Done: the command ran." The file is in the scripted agent's
   work folder.
3. **Deny with a message**: set _File_ to `secret.txt` and press _Create
   it_: `sent → busy`, the same session, and a new ask. Type `Not this
   file.` in its _Message_ and press _Deny_: settled by `app`, and the
   session's last answer is "The command was not run. The refusal said:
   Not this file." (the agent gave the model your message). _Deny_ with no
   message refuses with the agent's own words.
4. **Answer in the terminal**: set _File_ to `typed.txt` and press _Create
   it_. In another terminal, run the command the server printed, with
   `create` for `<key>`: Claude Code's own screen shows the same ask, "Do
   you want to proceed?", its first option `Yes` selected. Press Enter. On
   the page the ask moves to _Settled asks_, `settled by terminal
   (answered in the terminal)`, its buttons gone with it, and the session
   goes `idle`: the first answer wins. Close that terminal's window to
   leave it (the cockpit's
   sessions have no tmux prefix key, so no key detaches): the session goes
   on.
5. **Allow for the session**: set _File_ to `one.txt`, press _Create it_,
   then _Allow for the session_ on its ask: settled by `app`, `idle`. Press
   _Create it_ again, still on `one.txt`: this time no ask shows; the
   session goes `busy`, then `idle`, "Done: the command ran." The session
   remembers that exact command, `touch one.txt`, until it ends, and
   nothing wider: set _File_ to `two.txt` and press _Create it_, and the
   agent asks again.
6. **An ask the page cannot answer**: set _File_ to `planned.txt` and press
   _Create it in plan mode_: a second session, `plan`, starts in plan mode.
   It stays `busy` for several seconds: the agent asks in its terminal
   alone, and tells the cockpit only by a notification, about 6.5 seconds
   after its dialog shows. Then the session shows `waiting`, for "a person
   in its terminal", and its ask shows the same tool, input and
   description, with no buttons: "Answer in the terminal of plan: the
   server printed how to reach it." Run the printed command with `plan`
   for `<key>`: the dialog says "Auto mode can't check actions in this
   session, so this one needs your approval", its first option `No`
   selected. Press Down, then Enter, for `Yes`: settled by `terminal`, and
   the session goes `idle`, "Done: the command ran."
7. **Cancelled**: press _Create it in plan mode_ again, on `later.txt`, and
   wait for its ask. In the session's terminal, press Esc: the agent stops
   the turn, and the ask is settled by `cancelled` (its turn or its
   session ended first): nobody answered it.
8. **Reload the page** (no link needed) while an ask is pending (run step 6
   again on another file): the pending ask comes back as it was; _Settled
   asks_ starts empty, since it lists what this page saw settled.
9. **A question**: press _Ask me_. The page says `question: started →
   busy.`; the session `question` shows `waiting`, and the ask shows
   `question — A question: Fruit`: "Fruit — Which fruit should the demo
   use?" with two radio buttons (Mango, Kiwi, each with its
   description), and "Colors — Which colors should it show?" with three
   check boxes; under each, a field for your own answer. Pick _Mango_,
   type `Purple, please` in the second question's field, and press
   _Submit_: settled by `app`, the session `idle`, its last answer naming
   both ("Mango", "Purple, please"). An answer that does not fit (no
   choice for the first question, say) is refused under the ask with
   `invalid-answer` and what does not fit; the ask stays.
10. **A plan**: press _Plan a change_. A third session, `plan-approval`,
    starts in plan mode: the agent writes its plan, then the ask shows
    `plan-approval — A plan to approve`, the plan as preformatted text.
    Press _Approve_: settled by `app`, `idle`, "The plan was approved.";
    the session goes on in the agent's default mode. _Approve, accepting
    edits_ moves it to `acceptEdits` instead; _Reject_ with a text gives
    the model your text, the session still planning. Once a plan is
    approved, _Plan a change_ sends its prompt to the same session, out of
    plan mode now: the agent refuses `ExitPlanMode` itself, and no ask
    shows.
11. **A question in the terminal**: press _Ask me_ again and wait for the
    ask. In the terminal of `question` (the printed command), the agent
    shows the same two questions: press Enter for `Mango`, Enter to check
    `Red`, Tab to the review, Enter to submit. On the page the ask moves to
    _Settled asks_, `settled by terminal`.
12. **A form**: press _Describe the house_. A session `house` starts and
    shows `waiting`; the ask shows `house — A form from
    plugin:forms:house`, the server's message "Describe the house you
    would like.", and a control per field: _Roof_ (required, a select of
    flat and pitched), _Floors_ (a number from 1 to 5), _Garden_ (a check
    box), _Name_ (at most 40 characters). In the session's terminal the
    agent shows only "running Elicitation hook": the form is the page's.
    Pick _pitched_, set 2 floors, check _Garden_, type a name and press
    _Accept_: settled by `app`, `idle`, its last answer "The form came
    back: The person answered: {…}" with the values the server got. A value
    the form does not take (6 floors, say, typed past the field's bounds)
    is refused under the ask with `invalid-answer`; the ask stays.
    _Decline_ and _Cancel_ tell the server so.
13. **Several asks at once**: press _Read and ask_. A session `several`
    shows `waiting` on three asks at once: `several — Permission to run
    Read` for `/etc/hosts`, the same for `/etc/shells`, and `several — A
    question: Fruit` with both questions. Answer them in any order — the
    questions first, then `/etc/shells`, then `/etc/hosts`, say: each moves
    to _Settled asks_, `settled by app`, as it is answered, and the session
    goes `idle` once the last one is.
14. **A background task**: press _A background task_. A session `task`
    starts; its turn ends with "The task is running." while the task it
    started asks, on its own: `task — Permission to run Bash`, "from a
    background task (general-purpose)", for `touch task-file.txt`. The
    session is `waiting` on it, whether its own turn ended before the task
    asked (it then shows `idle` for a moment) or ends while the ask is
    pending. Press _Allow_: settled by
    `app`, the session `idle` again, and `task-file.txt` is in the work
    folder. Were a terminal attached to `task` (the printed command), the
    ask would show there instead, and the page would show where to answer
    it.
15. **Stop the server** with Ctrl+C (or close its terminal). It prints
    "Stopped.", ends the sessions and their tmux server, stops the fake API
    and removes its folder. The page says the server cannot be reached and
    keeps trying.

## With your own agent

```sh
node examples/asks-on-page/server.js --real
```

The sessions run the `claude` of your `PATH`, with your login, in the folder
you started the server from: **every run is a real model call**, and a file
you allow is created in that folder. The model decides what it runs: it is
asked for exactly `` `touch <file>` ``, and the ask shows what it actually
asked for. In plan mode behind Anthropic's API the model may not run the
command at all, planning instead, so step 6 may show no ask. That folder
must be trusted by Claude Code first (run `claude` in it once and accept);
this version does not answer start-up dialogs. The server prints
`tmux -L agent-cockpit-asks-on-page attach -t <key>` for a session's
terminal.

When the server stops, the sessions go on in tmux, by design, and an ask
still pending can be answered only in the terminal. To end them all:

```sh
tmux -L agent-cockpit-asks-on-page kill-server
```
