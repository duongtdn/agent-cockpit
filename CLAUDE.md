# CLAUDE.md — agent-cockpit

`@duongtdn/agent-cockpit` drives coding agents, in their real terminal UI,
from an app's own web UI. It is a library for the app's Node server and its
browser code; it ships no web UI. It works through drivers; Claude Code is
the first. Everything here is US English.

## Layout

```
src/
  server/       the entry `.`: core, handler and router, sessions and
                the units of work, their records, the jobs' checks,
                asks, the channel's MCP server, activity, the session
                host (tmux)
  fastify/      `./fastify`: the Fastify adapter, wiring only
  claude-code/  `./claude-code`: the Claude Code driver
  hosted/       `./hosted`: the channel alone, for an app's own site whose
                users connect their agents over the network
  channel/      `./channel`: the channel declaration; imports neither side
  channel-server/  the channel's runtime and what an app follows of it: not
                an entry, imported only by `server/` and `hosted/`
  http/         what the browser handlers of `server/` and `hosted/` share of
                HTTP: an answer and its status, a handshake taken or refused,
                an origin the app lists, a request's path; not an entry
  client/       `./client`: the framework-free browser client
  terminal/     `./terminal`: the mounted terminal (xterm.js)
  shared/       what both sides use: CockpitError, the wire's types
test/
  unit/         no process, no terminal
  integration/  real tmux; the fake agent, the test doubles' own tests
  contract/     the real agent against the scripted API (below)
  smoke/        CI's sanity check: the main journeys once each, on the
                contract suite's harness
  pack/         what `npm pack` would ship
  install/      the packed build installed by npm on a machine with no
                build tools (Docker), and started
  support/      fake-api/ (a scripted Messages API), fake-agent/ (a program
                run in place of Claude Code that fires recorded hooks),
                real-agent/ (the pinned agent's runner), hooks/ (a hook
                receiver, for both agents, and the recording of the real
                agent's payloads), recorded-hooks.ts (their reader),
                scripted-agent.ts (the examples' default agent, below)
                with scripted-house.ts, its design of a house, and
                scripted-study-desk.ts, its work for the study desk,
                users-terminal.ts with users-claude.ts (the machine of a
                hosted example's user: a shell whose `claude` is that agent),
                generated-tests.ts (what the generated tests try)
  fixtures/     screens/ and input-box/ (the real agent's screens), hooks/
                (its recorded hook payloads), one-shot/ (its recorded
                one-shot endings), transcripts/
examples/       example apps: the demos and the end-to-end fixtures
docs/           guide.md, api.md, security.md, machines.md
```

Import rules, checked by a test, as an allow-list: a folder imports only
what is named here. Folders: `server/` imports `channel-server/`, `channel/`,
`http/` and `shared/` (no driver, no adapter); `fastify/` and `claude-code/`
import `server/` and `shared/`; `hosted/` imports `channel-server/`, `channel/`,
`http/` and `shared/`, never `server/`, and nothing imports it;
`channel-server/` imports `channel/` and `shared/`, `http/` imports
`shared/`, and only `server/` and `hosted/` import either; `channel/`
and `client/` import `shared/`;
`terminal/` imports `client/` and `shared/`; `shared/` imports nothing.
Packages: `server/` `ws` and `zod`, and `node-pty` only by one `import()`
in all of `src/` (`session-host/pty.ts`; no static or type import);
`fastify/` `fastify`;
`hosted/` `ws` and `zod`; `channel-server/`, `http/` and `channel/` `zod`;
`terminal/` `@xterm/*`; `claude-code/`, `client/` and `shared/` none. Node
built-ins: `server/`, `fastify/`, `claude-code/`, `hosted/`,
`channel-server/` and `http/` only.

## Commands

- `pnpm check` — typecheck, lint, unit, integration and contract tests
  (the rows tagged `agent` left out, below), build, `npm pack --dry-run`,
  the end-to-end tests: the whole regression,
  run here. Green before every commit that ends a piece of work and before
  every push.
- CI (`.github/workflows/ci.yml`, every push) is a sanity check, not the
  regression: typecheck, lint, the unit suite, build, pack and the install
  test on Node 22 and 24, and `pnpm test:smoke` on Node 24: `test/smoke/`,
  the main journeys once each (a job run, sent to, ended and resumed; a
  permission ask the app allows; a one-shot call with a schema), on the
  pinned agent against the scripted API, one at a time. It must be fast and
  stable: a test there waits only for what the cockpit reports and sets
  nothing on the agent's timing. A test that fails now and then on the
  same code is taken out of it, not run again.
- `pnpm check:ci` — the same, then the contract suite again, in a container
  made like CI's runner (`ci/Dockerfile`: its Ubuntu and tmux, Node 22 and
  Node 24 side by side, the agent's sandbox, Playwright's Chromium), each
  Node on 2 CPUs of its own at `COCKPIT_TEST_SLOWNESS=2`. Each
  run's output, contract results and failed tests' timelines are kept in
  `test-results/ci/node<major>/`. `--machine minimum` runs on the machine
  of the oldest tmux the cockpit supports in place of the runner's (Ubuntu
  22.04, tmux 3.2a; its results in `test-results/ci/minimum-node<major>/`,
  its package store a volume of its own); `--node <major>` runs one Node;
  `--command '<shell>'` runs that on the same machine instead (a row run
  again and again); `CHECK_CI_CPUS` sets the CPUs of each run. Before the
  containers, on the host (they have no Docker, and are given none), it
  builds and runs `pnpm test:install` for each Node of the run, its output
  in `test-results/ci/install-node<major>/`; a red one makes the run red,
  the containers still run (not with `--command`). It is a
  tool, not a gate: for a failure seen on CI's runner or the minimum
  machine alone.
- `pnpm test:coverage` — the unit and integration tests in one run, then
  the contract suite alone, each keeping its coverage
  (`test-results/coverage-runs/`), then the gate on their sum: 90% of the
  lines and the branches of `src/`, one number. The agent's behavior is the
  contract suite's to test, and the code that follows it is counted there;
  no test is written at a level that does not own its criterion only to
  raise the number. The contract run leaves out the rows tagged `agent`
  (`--tags-filter='!agent'`, below; the `slow` rows among them), which run
  no code of `src/`: `pnpm test:contract`, `pnpm check:ci`'s second run
  and the nightly run take them.
- `pnpm test:install` (after a build, needs Docker): `npm pack`, then, in
  a container of `ci/no-build-tools.Dockerfile` (Node's slim image of the
  running Node's major, or `COCKPIT_INSTALL_NODE`'s, with tmux and no
  python3, make or compiler), `test/install/install-and-start.sh` installs
  the tarball with npm into an empty app and starts a cockpit with the
  terminal off (it starts) and on (`terminal-unavailable`). Never in
  `pnpm check`. The script takes what to install as its argument, so a
  published version is checked on the same machine:
  `docker build -f ci/no-build-tools.Dockerfile --build-arg NODE=24 -t
  agent-cockpit-install:node24 ci`, then `docker run --rm --volume
  "$PWD/test/install:/install:ro" agent-cockpit-install:node24 sh
  /install/install-and-start.sh @duongtdn/agent-cockpit@<version>`, its
  last line `"install":0`, `"nodePtyInstalled":false`, `off` started, `on`
  `terminal-unavailable`.
- `pnpm test` (unit, quick), `pnpm test:smoke` (CI's journeys),
  `pnpm test:integration` (real tmux),
  `pnpm test:contract` (the real agent, below), `pnpm test:pack` and
  `pnpm test:e2e` (both after a build).
- `pnpm test:interleavings` (`ci/fresh-seeds.ts`) — the generated tests (the
  interleavings of a session, the seam between history and the live stream,
  the interleavings of the channel's assignment loop, those of a hosted
  cockpit, and those of its pages' client) on fresh random seeds, 24, 4, 8, 8
  and 8 of them, 4000 sequences each: about three minutes.
  Required, and green, when code of a session's lifecycle, of its activity,
  of the channel's runtime (`src/channel-server/`), of the hosted entry
  (`src/hosted/`) or of whose a hosted page is (`src/client/owned-page.ts` and
  what it stands on) changes; never a gate.
  It prints every failing seed with the command that replays it, and keeps
  what came of each seed in
  `test-results/fresh-seeds.json`. The gates run the same tests on one fixed
  seed, 2000 sequences each (`test/support/generated-tests.ts`), so the same
  code gives the same result. A defect a seed finds is kept as a named unit
  test at the level that owns it, red before the fix; the seed goes in the
  commit message only. The fixed seed is never changed to make a red go away.
  Every night at 03:47 UTC, whatever the agent's version,
  `.github/workflows/fresh-seeds.yml` runs it on `main` (by hand: `gh workflow
  run fresh-seeds.yml --ref <branch>`); a run that fails, runs out of time or
  is lost opens an issue (`ci/fresh-seeds-report.ts`) with the command of each
  seed that failed or had not ended, or comments on the open one. A run on
  another branch than `main` titles its issue with the branch. It is not part
  of the nightly run below: a release reads that one's green runs, which a
  seed must not turn red.
- `pnpm test:live` runs the live suite (`test/live/`): the real model, by
  hand only, never in `pnpm check`, `check:ci` or CI. It needs a token
  given for the run, `COCKPIT_LIVE_TOKEN=<token> pnpm test:live`, the
  token made with `claude setup-token`; without one the run fails at once,
  before any agent starts. Its checks are titled `L1 — …` and drive the
  contract suite's cockpit (`startHarnessCockpit`, with Anthropic's API in
  place of the scripted one; `startLiveCockpit()` in
  `test/live/live-harness.ts`), model `haiku`: the agent gets no API
  address and no key, only `CLAUDE_CODE_OAUTH_TOKEN`, every launch passing
  the guard under the live table of variables (`liveVariableRules`: that
  token exactly, and the two variables that bring an automatic
  compaction early); its sessions run in the sandbox; every ask a check
  does not expect is denied. The token is written in no file: the
  server's environment carries `COCKPIT_LIVE_TOKEN` to each launch, the
  shim gives it to the agent as `CLAUDE_CODE_OAUTH_TOKEN` as it runs, and
  refuses a launch that does not carry the run's token; a check fails
  when a file the run left (its root, the shim included, and
  `test-results/`) holds the token. Each run writes
  `test-results/live.json`: the agent's version, the date, each check's
  id, title and outcome.
  `L6` is of another shape: an agent a user starts, no cockpit driving it, on
  the site of the hosted contract rows, one session of some ten minutes.
  `hosted-loop-session.ts` is its body, `hosted-loop.ts` its times, its
  limits and how it ends (the agent first, its findings kept as each stage
  ends and at the end, whatever failed), `hosted-loop-judges.ts` the six
  judgements, pure functions of the record: `pass`, `fail`, or `unclear` for
  what was not reached or not watched whole; `hosted-loop-record.ts` reads
  that record, a moment counted only once all that makes it was seen (a call
  that moved, a delivery that was cut and then given with its note);
  `hosted-loop-dialogs.ts` answers the agent's dialogs. Its
  agent's settings are `confinedSettings()`, the lines of a session of the
  cockpit's, read back before the start. Nothing it writes holds a screen,
  which may name the person's account: none is in a failed test's timeline, a
  dialog is told by its own lines, a stage that threw by its first line. The
  same body runs on the scripted API in
  `test/contract/hosted-rehearsal.test.ts`, at short times in `pnpm check`,
  and once at the real ones with
  `COCKPIT_REHEARSE_WHOLE=1 pnpm test:contract test/contract/hosted-rehearsal.test.ts`:
  both are green on the commit `L6` is run on, by `COCKPIT_LIVE_TOKEN=<token> pnpm test:live -t 'L6 —'`.
- `pnpm test:e2e` runs `test/e2e/`: Playwright's Chromium through an
  example app of `examples/`, started as its `DEMO.md` says
  (`test/support/example-app.ts`), on the built package, against the
  scripted API. Each example imports the package by its name (the package's
  self-reference), never `src/`, and is not in the package. An example's
  default agent is `test/support/scripted-agent.ts`: the pinned agent
  against the scripted API, through the contract suite's shim and guard
  (`agent.driver(claudeCode())`), so that every launch of a demo or of an
  end-to-end test is checked as the contract suite's are. It lives in
  `test/support/` with the guard it is built on, never copied into an
  example. The study desk has a second server, `server-hosted.js`, a site on a
  hosted cockpit: it starts no agent (`startExampleApp(name, args, { file,
  runsAnAgent: false })`), and its user's agent is started by the commands its
  page shows: in the end-to-end test by `real-agent/users-agent.ts`, by hand in
  the shell `test/support/users-terminal.ts` opens. Both pass the same guard.
- `pnpm build`, `pnpm typecheck`, `pnpm lint` (Biome, which also formats).
- The workflows of `.github/` are read by actionlint, at one version, with
  shellcheck over each `run:`: CI's `workflows` job runs it on every push;
  here, `docker run --rm --volume "$PWD:/repository" --workdir /repository
  rhysd/actionlint:1.7.12 -color`. `.github/actionlint.yaml` names CI's
  runner label, newer than the linter's list. CI's machine preparation
  (tmux, the sandbox's user namespaces, Node, pnpm, the install) is one
  composite action, `.github/actions/prepare-machine`, which CI, the
  nightly run and the run on fresh seeds use. The two scheduled runs open
  their issues through another, `.github/actions/report-issue`.
- The nightly run (`.github/workflows/nightly.yml`, every night at 04:23 UTC
  on `main` when npm's `latest` is a version no kept artifact tested yet,
  else nothing; or by hand, whatever the version: `gh workflow run
  nightly.yml --ref <branch>`) runs
  the contract suite, every row, on the pinned agent and, beside it, on the
  version npm's `latest` tag names, installed over the pin for the run
  only, with the Agent SDK published for it (`ci/agent-sdk-for.ts`; where
  none is yet, the premise fails saying so): it never commits or pushes. Beside them, the pinned agent runs the
  integration tests and every contract row on the minimum machine
  (`node ci/check.ts --machine minimum`). Each run keeps its
  `contract.json`, which names the machine it ran on (`machine`: platform,
  system, kernel, architecture, tmux), as an artifact
  `contract-<pinned|newest|minimum>-claude-code-<version>`, 90 days. The
  newest release's rows also record their screens and transcripts again
  (`RECORD_SCREENS=1`, `RECORD_TRANSCRIPTS=1`, `RECORD_INTO=<folder>`: into
  that folder, never the corpus), and `pnpm test:canary` compares what the
  driver's reader concludes of each with what it concludes of the saved one
  (see "The agent's wording"); its findings are the artifact
  `canary-claude-code-<version>`, 90 days.
  `ci/nightly-report.ts` writes the run's summary and, when a row failed, a
  screen or transcript reads differently, or a run left no results, the issue it opens, titled with the newest
  version (a later failing night comments on the open one): each failed
  row, and each failed test that names no behavior (`otherFailures` in
  `contract.json`), under "changed with" the release, failing on the
  pinned agent "too", or on the pinned agent "alone", or on the minimum
  machine alone; the minimum machine's run failing with no row failed (its
  integration tests), or on another tmux than the cockpit's minimum, opens
  one too; each screen or transcript the canary found read differently is a
  section of its own, apart from the rows that failed. A run on another
  branch than `main` titles its issue with the branch.

## The contract suite

`pnpm test:contract` runs the real Claude Code TUI in tmux against the
scripted fake API of `test/support/fake-api/`: one test per behavior the
driver relies on, titled with the behavior's number. It takes a few seconds.

- **The agent is pinned**: `@anthropic-ai/claude-code`, a dev dependency at
  one exact version, allowed to run its install script in
  `pnpm-workspace.yaml` (without it the package holds no binary). The suite
  runs that binary, never the `claude` of the `PATH`. Moving to another
  version is a change of the pin, in a commit of its own:
  `pnpm add --save-dev --save-exact @anthropic-ai/claude-code@<version>`,
  with it the Agent SDK published for that version
  (`@anthropic-ai/claude-agent-sdk`, the version whose `claudeCodeVersion`
  is the pin's: `npm view '@anthropic-ai/claude-agent-sdk@*' version
  claudeCodeVersion --json | node ci/agent-sdk-for.ts <version>`), then
  `pnpm test:contract` green on it, then `package.json` and
  `pnpm-lock.yaml` committed together. The SDK is read for the agent's
  hook events alone (`HOOK_EVENTS`: the premise test, "the hook receiver
  registers every hook event the pinned agent has", which fails while the
  SDK goes with another version), never run: its platform builds are not
  installed (`ignoredOptionalDependencies`). The agent's program, bytecode
  from 2.1.341, holds no list of them to read.
- **It needs no login and no network**: every test gets a temporary `HOME`
  and `CLAUDE_CONFIG_DIR`, a fake API key, a fake API and a hook receiver on
  loopback ports of its own, and its own tmux socket
  (`test/support/real-agent/`). The runner refuses to launch an agent that
  could reach Anthropic or the person's configuration: every variable,
  argument and setting of a launch, in every settings file the agent would
  read, needs a rule that lets it pass. Two things are refused whatever
  they hold, since no rule could check them: a work folder in a git
  worktree (the agent would read the settings of the repository it belongs
  to, elsewhere), and the machine's managed MCP servers (an
  organization's). The MCP servers of a `.mcp.json` in the work folder or
  above it and of the agent's configuration file under any of its names
  (`.claude*.json`, in the configuration folder and in the home, the
  person's and each project's) and of the legacy `.config.json` of the
  configuration folder pass when each is a program the agent starts
  (`type` `stdio` or none, `command`, `args`, nothing else), as a command
  hook is. The person's plugins (`plugins` in the configuration folder)
  pass when each marketplace is a real folder inside the run's root, kept
  in one too, each plugin installed (`installed_plugins.json`'s
  `installPath`) is a real folder inside the plugins folder, each
  marketplace list says only who a plugin is and where (a real folder
  inside the marketplace: no repository, no address), and each plugin, in
  the plugins folder or in a marketplace elsewhere in the root, holds only
  its manifest, `commands/*.md` and hooks that stay local (no `.mcp.json`).
  The rules are
  the tables of `test/support/real-agent/launch-rules.ts` (variables,
  options with a value, flags, settings); a settings file's `env` passes
  only when each variable passes the rule a launch's would, and never sets
  `HOME`, `CLAUDE_CONFIG_DIR` or `TMPDIR` (it would move the agent to
  files the guard never checked). `enabledPlugins` passes as an object of
  `true` and `false`. Among them:
  `CLAUDE_CODE_MAX_RETRIES` (three digits at most, for a failed turn's
  test); `CLAUDE_CODE_NO_MODEL_FALLBACK` only `1` (the agent keeps its model
  on an error, or the failed turn would not fail); `CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS` a whole number (`0`, the
  driver's, or a moment a test of the move sets); `--mcp-config` only as
  the driver writes the channel's, one `http` server at the hooks' own
  `/channel`, its `timeout` a number or none; `ANTHROPIC_API_KEY` only as
  the fake key, or absent (an agent with no login calls no one: row 221);
  `disableAllHooks` only as `true`;
  `--setting-sources` naming only `user`, `project` and `local`; the flags
  (options with no value) of `FLAG_RULES`, `--strict-mcp-config` and a
  one-shot call's `-p`, `--no-session-persistence` and
  `--disable-slash-commands`; a one-shot call's options, `--tools` only
  `''`, `--output-format` only `json`, `--system-prompt-file` a regular
  file inside the run's root (no link), `--json-schema` any text; `--plugin-dir` only for a plugin
  of commands and MCP servers, the run's own (a real folder inside the
  run's root holding `.claude-plugin/plugin.json`, which says only `name`,
  `description` and `version`, `commands/*.md`, and a `.mcp.json` whose
  servers are each run by `node` with at least one argument, every argument
  `${CLAUDE_PLUGIN_ROOT}/<file>` naming a regular file at the plugin's top,
  no link, the files so named and nothing else: no hooks, agents, skills,
  servers by address or variables). The agent's `PATH` begins with the
  run's `programs/` folder, which holds only `node` (a link to the Node
  that runs the suite), for such a server. A work
  folder may be a link inside the root to a real folder inside it, and is
  then checked by both its paths, since the agent reads settings above
  either. A feature that needs one more option or setting adds its rule
  there. One setting exists to keep tests
  off Anthropic: `skipWebFetchPreflight` passes only as `true` (WebFetch
  otherwise asks `api.anthropic.com` about each host before it fetches,
  whatever the API's address); a test whose agent fetches sets it in
  `personsSettings`, as row 54 (WebFetch forces HTTPS and sends no header
  of the caller's) does.
- **An agent started as a user of a hosted cockpit starts one** is made by
  `usersAgent()` (`test/support/real-agent/users-agent.ts`), from the
  commands `claudeCodeSetup` gives, with no driver and no `--settings`; its
  folder is not trusted yet, so the agent asks. Its launch names an
  `endpoint`, the run's own site over TLS (`https://127.x.y.z:<port>`, a
  number, never a name) or, with no certificate and never on the real model, one of
  this machine's without (`http://127.0.0.1:<port>`, that address alone), and only
  then does the guard let through, each in
  one form (`endpoint-rules.ts`): in the configuration folder's own
  `.claude.json`, under a project, an `http` server at that origin, whose
  header is the text that is no token and whose helper is `cat` of the token
  file `keepToken` writes, absent or holding a token that begins with
  `made-up-`; `NODE_EXTRA_CA_CERTS`, a file of the run's of one certificate,
  for that address alone (`certificate-rule.ts`; its common name with no dot:
  Node takes one for a server's name where there is no other), with a
  critical `CA:FALSE` and no extension but the names' and the keys' marks,
  never in a settings file's `env`; and `claude mcp` with `add-json` or
  `remove` (`--scope local`, in those words), `list` or `get`. The entry is
  read by the launch and by `add-json` alike. A launch that names no endpoint
  is judged as if none of this were there. On the real model such a launch
  must also have, in the user's `settings.json`, every line that confines a
  session of the cockpit's, `--permission-mode default`, and no other
  settings that loosen one (`confinement-rule.ts`; `confinementProblem()`
  asks it alone), and its `claude mcp` commands are run with the scripted key
  and an address nobody listens on. `start(…, { endsItselfAfterMs })` has the
  terminal's tmux server end itself, whatever became of the test's process.
  `test/contract/hosted-harness.ts` gives such an agent its site
  (`startHostedRow()`; the site is `test/support/hosted-tls-site.ts`, the
  record of its requests `site-requests.ts`): a hosted cockpit behind a TLS
  server on 127.0.0.2, the same one in plain `http:` on 127.0.0.1 for a
  second agent (`HttpAgent`), every request, presence and assignment told on
  one clock, a bearer only as whose it is, never its text. The site cuts a
  connection, one in place of a call's answer too, renews its user's token,
  and restarts (`swap()`: the cockpit's `close()` alone must end the calls it
  held). Its scripted model answers from what it was given: an assignment's
  id is read in the tool's result or the notice, never from the test. The
  certificate is made for each run by `openssl`, which the machine must have:
  without it these rows fail saying so.
- **The driver's own launch** is tested with `test/contract/cockpit-harness.ts`:
  `startContractCockpit()` makes a cockpit with `claudeCode()`, whose
  `claude` is a shim first on the server's `PATH`
  (`test/support/real-agent/shim.ts`) that runs the pinned binary with the
  recipe's variables and no other. Every launch passes the same guard
  before the cockpit starts it: the command must resolve to the shim, and
  the driver's settings file is made read-only, then checked (a settings
  file passes only when nobody can write it). The shim drops every variable
  of the launch but those the driver's command adds over the launch's own
  environment (`CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS` among them; the
  recipe's variables still win) and those a test names in `passedOn`,
  which then reach the agent and are checked as the launch's: what the
  driver strips is seen stripped at the agent (row 74). The shim's maker
  takes the program it runs (the pinned binary by default), so that its
  own test runs one that reports its environment. A one-shot call passes
  the same guard: the shim's driver checks `oneShotCommand`'s command
  (the call's own `TMPDIR` winning over the recipe's) and keeps each
  ending `readOneShot` is given (`oneShotEndings`), which the contract
  rows of the call (`one-shot`, 215–225) record by kind with
  `RECORD_ONE_SHOT_ENDINGS=1 pnpm test:contract test/contract/one-shot.test.ts`
  into `test/fixtures/one-shot/claude-code.json`, which the unit tests of
  the driver's reading read (`test/support/one-shot-endings.ts`), never an
  ending written by hand; a unit test fails while the file is not of the
  pinned version. The shim's `withoutLogin` leaves the fake key out, and
  `startContractCockpit({ api })` takes the API's `isSideRequest` (a call
  offers no tools, which the API would take for a side request);
  `startContractAgent()`'s `runHeadless({ args, input })` runs the agent
  headless, checked as a launch. `startContractCockpit({ driver, shim,
  personsSettings, directory, appAddress, jobs, elicitations })` takes the driver's options
  (or a function of the run's folders, for a plugin's), the shim's
  `leftOutOfRecipe` (`onboarding`, `folder-trust`, `key-approval`: each a
  piece of the agent's `.claude.json` left out, for a test of the start-up
  dialog it spares), its `variables` and `passedOn`, its `mcpServers` (the
  person's, written into the run's `.claude.json`, from the run's root),
  the person's own
  settings, the app's jobs beside `say` (run, sent to and opened
  through the cockpit's `run`, `send` and `open`), and the cockpit's
  `elicitations`. `attachTerminal(key)` attaches a terminal through the
  cockpit's own WebSocket, as the page does, once the host counts it, and
  gives its detach. `startContractAgent({ runner: { mcpServers } })` gives
  the agent's half the same servers, and a launch's `options` add checked
  options before the prompt (`--plugin-dir`, `--strict-mcp-config`). The
  MCP server of these rows is `test/support/elicit-server.mjs`
  (`test/support/elicitations.ts`: its entry, its log in the run's root,
  the file that makes it give up), dependency-free. The rows of the
  driver's options, dialogs, failed turns, compaction, `/clear`, interruptions, interrupt and end, tasks, version, the app's sandbox
  and the settings files' denies run through it. `keysSent()` gives every
  write the cockpit made into its terminals (each tmux `send-keys`, logged
  by a `tmux` second on the server's `PATH`, `key-log.ts`); the test's own
  keys go through the real one and are not among them. `hooksRead` holds
  the hooks the driver was given to read; `hooksReceived` every hook body
  the cockpit's listener received, as it arrived, before the core's filter
  (`test/support/hooks/hooks-received.ts`): the core reads none once a
  session ended, so a row about what the agent sent (90: `SessionStart`,
  then `SessionEnd`) reads and waits on the second.
- **The rows, by file:** `starting` (1–3), `prompts` (4, 5, 7), `ending`
  (8; 30 SIGTERM idle or with a turn held, the conversation resumed; 32
  mid-turn: the prompt kept, no partial answer, no marker; 129 at the
  trust dialog, no hook, and on a launch command's panel), `driver` (14,
  29), `interrupting` (6 Esc firing `Interrupt` alone, 22, 95 an interruption recorded before the next
  prompt; 23 an early Esc over an empty box withdraws the prompt into it;
  24 one Esc on an idle, empty box changes nothing, two open the rewind
  menu; 25 Ctrl+U; 28 a background subagent runs on past an Esc; 128 an
  early Esc over a draft interrupts, the draft kept alone),
  `interrupt-and-end` (130–136, through the cockpit's `interrupt` and
  `end`: 130 a streaming reply interrupted by one Esc, the marker; 131 a
  prompt of one, five and 24 lines withdrawn over an empty box, read on
  screen and cleared; 132 a person's Esc: idle by the withdrawn read, the
  prompt left in the box; 133 a draft kept exact, the marker; 134 `end`
  mid-reply keeping the partial answer and the marker, resumed with both;
  135 `end` at the trust dialog: no key, `app`, not `declined`; 136 a
  permission dialog shown in the terminal alone, in `plan`, interrupted, the
  tool not run),
  `clear` (93, `/clear`'s new
  conversation followed), `tasks` (15 a background
  subagent and its `<task-notification>` turn, 62 and 73 its hooks'
  `agent_id`), `compaction` (16, 94 an interrupted `/compact`, 123 one
  that fails: `StopFailure` with the compaction's own `agent_id`, 124 one
  interrupted: the `<local-command-caveat>` entry alone, 125 `/context`
  then `/compact` at once: only the Esc's caveat, recorded after the
  compaction began, ends it), `dialogs` (37, 69 the folder's trust; 68
  the trust dialog's answers; 70 the onboarding; 85 the warning of
  `bypassPermissions`; 88 the API key's question, a dialog of no name),
  `turn-failures` (64, `StopFailure`), `options` (72 `--setting-sources`,
  74 the variables stripped, 87 `--model` and `--plugin-dir`, 91 the
  person's `env`), `confinement` (50–55, 75–79), `network-by-mode`
  (80–83), `version` (84, `--version`), `start-up` (86 every hook off, 89
  a local command as the launch prompt, 121 one that ends by itself, read
  in the transcript, 122 each panel one opens, named, and its close read
  on screen), `sandbox-option` (90, the app's
  sandbox and `sandbox-unavailable`), `settings-files` (92 the `Edit`
  denies on every Claude settings file, 96 on every file that gives MCP
  servers, 97 on the person's plugins, 98 on the configuration file under
  every name, the legacy `.config.json` among them, 99 on agents, skills
  and hooks' scripts, in `bypassPermissions`), `typing` (103–112: the
  driver's `typePrompt` over a long or wrapped draft, an empty box after a
  kill, a recalled history entry, an open menu, shell mode, the person's
  vim mode, a permission dialog, 100,000 multi-byte characters, a running
  background shell, Enters lost; through `typing-terminal.ts`, which
  checks the box before each write as the core does), `units-of-work`
  (113–119, through the cockpit's `run`, `send` and `open`: 113 an ended
  unit of work resumed, 114 a conversation the agent no longer keeps started anew,
  115 `fresh` ending an idle or busy session gracefully, 116 a restart on
  other settings, 117 a first prompt over the command line's bound typed
  once the agent started, 118 a send over a draft of several lines, 119 a
  permission dialog drawn while a send types), `screen` (120: busy told
  from idle on screen, a draft in the box or none, in each mode the driver
  runs: the spinner's row above the box while a turn, a hook of it or a
  compaction runs; the footer's `esc to interrupt` over an empty box only;
  126 the exception: a reply streamed over a draft draws no spinner's row,
  and reads as the box free, as idle), `permission-dialog` (127 keys typed
  as `PermissionRequest` arrives, before the dialog shows: they answer
  nothing; after Esc the box holds them or nothing), `permissions` (the
  agent's half of 137, 138, 142, 144, 146, 147, through `startContractAgent`:
  137 a `PermissionRequest` of a `Bash` with a
  description, of a `Write`, of a background task's call, each after its
  `PreToolUse`, with no `tool_use_id`, the hook's `allow` running it; 138
  the hook's `deny`, with a message (the call's result) or bare
  (`Permission denied by hook`): no hook for the call, `PostToolBatch`; 142
  a Yes in the terminal whose command fails, `PostToolUseFailure`; 144 an
  amended "No": no hook for the call, then `PostToolBatch`; 146 three
  concurrent `Read`s, each ask after its own `PreToolUse`'s answer; 147
  `auto`'s ask in the terminal alone, told by `Notification`
  `agent_needs_input` then `permission_prompt`), `questions-and-plans`
  (the agent's half of 46, 47, 149, through `startContractAgent`: 46 a
  question's `PermissionRequest` after its `PreToolUse`, in `default` and
  `auto`, answered by `allow` with `updatedInput`, each answer in the
  terminal and what it fires; 47 in `dontAsk`, no `PermissionRequest`, the
  question denied unless its held `PreToolUse` answers it, Esc closing
  that hook; 149 `ExitPlanMode`'s `PermissionRequest`, with and without a
  plan file, approved into each mode, rejected with a message, each
  answer in the terminal), `question-and-plan-asks` (the cockpit's half,
  150–152: 150 a question offered, answered by the app or in the terminal,
  interrupted by the reply, the cockpit closed under it; 151 a plan
  offered, approved, approved into a mode, a mode refused, rejected,
  answered in the terminal; 152 the `dontAsk` question offered to the app
  alone and interrupted by one Esc), `permission-asks` (the
  cockpit's half, 137–148, through the cockpit's `asks`, `interrupt`, `end`
  and `close`: 137 the app's allow, the dialog closed, the call run; 138 a
  deny with a message, then bare, the turn going on; 139 "remember" on
  `Bash`, each its exact command: `touch b` remembered letting `touch b`
  run again, `touch c` asking, an exact compound line remembered running
  again; 140 on files: a `Write` remembered lets a
  `Write` and an `Edit` of the file run, a `Read` the file, siblings
  asking, no settings file written; 141 in one session, each settled
  `terminal`: a Yes by 1, 2 and 3 at `PostToolUse`, a Yes whose command
  fails (142's half) at `PostToolUseFailure`, an amended "No" (144's) at
  `PostToolBatch`, `busy`, then `idle`; no hook left open (the
  listener's side of the agent's connections, in `/proc/net/tcp`); 143 a
  plain "No" and Esc `cancelled`, `idle`; 145 `interrupt` on one held ask and on three, one marker
  each, and `end` with one held, its marker before the signal; 146 three
  `Read`s answered out of order, each answer its own call's, and three
  identical, one remembered, all settled; 147 each mode: `default`
  offered to the app, `acceptEdits` and `bypassPermissions` run,
  `dontAsk` denied, `auto`'s `python3` and `plan`'s `touch` asked in the
  terminal alone (from `Notification`), settled by a Yes or interrupted by
  the cockpit's Esc; 148 a Yes after `close` reaching a new listener at the
  same address as `PostToolUse`), `elicitations` (the agent's half of an
  MCP server's input request, through `startContractAgent`: 60 the
  `Elicitation` hook held, its payload, no form and no `Notification`
  while held, the reply's accept with content, decline, cancel, a URL's
  accept, content off the form passed unchecked, no reply stopping the
  turn, Esc while held stopping it and closing the hook, no form after;
  153 let go: the form in the
  terminal, `elicitation_dialog`, Accept, Decline and Esc each firing
  `ElicitationResult` and the turn going on, Ctrl+C nothing, Esc on the
  form then Esc stopping the turn (one marker, of either kind), one Esc on
  an idle box after such a turn ended nothing, a URL accepted; 154 a
  server that gives up, held and shown, a nested schema refused before any
  hook, unknown keywords dropped, a plugin's server
  named `plugin:<plugin>:<server>` and absent under
  `--strict-mcp-config`), `input-asks` (the cockpit's half, 155–156: 155
  with `elicitations: 'app'`: offered with its form or URL, accepted,
  declined, cancelled, an accept off the form refused at the field, a
  server that gives up `cancelled`, `interrupt` by one Esc with the hook
  closed by a cancel and no form after, the cockpit closed under it; 156
  by default: offered `terminal`, the app refused `terminal-only`, a
  person's accept and Esc settled `terminal` with their answer, a server
  that gives up `cancelled`, `interrupt` and `end` by two Escs, the second
  after `ElicitationResult`, one marker of either kind),
  `several-and-task-asks` (the agent's half of several asks and a
  background task's, through `startContractAgent`: 157 a `Read`, a
  question and a `Read` in one reply, three
  `PermissionRequest`s held at once in the calls' order, answered out of
  order by their hooks and in the terminal, each its own call; 158 a
  task's `PermissionRequest` held: no dialog and no `Notification`; let
  go, its dialog over the main input box naming the task's type, a
  `Notification` with no `agent_id`, a Yes its `PostToolUse`; Esc, its
  `PostToolBatch` with the call denied; the hook's bare deny; its
  connection closed with no answer showing the dialog; 159 the session's
  own interrupt reply, one Esc and the person's Esc on its own dialog
  each leaving a task's held hook open; the reply leaving a task's shown
  dialog; one Esc on a task's shown dialog answering it, the own turn
  going on, Ctrl+C nothing; 160 the terminal's queue in the order the
  dialogs were shown; 161 a task's MCP form, its `Elicitation` and
  `ElicitationResult` with no `agent_id`, its call's hooks with it, held
  nothing shown once the own turn is over, let go the form; a subagent's
  `AskUserQuestion` and `ExitPlanMode` not available; SIGTERM closing a
  task's held hook; the person stopping the task, held or shown: no hook
  of the task's, no `SubagentStop`, the next `Stop`'s `background_tasks`
  without it), `several-asks` (the cockpit's half, 162: three asks of one
  reply offered at once, answered by the app and in the terminal in
  either order, and one interrupt reply settling all three), `task-asks`
  (the cockpit's half, 163–166: 163 a task's ask held for the app with no
  terminal attached, its `task`, the session `idle` → `waiting` → `idle`,
  allowed and denied; 164 a terminal attached through the cockpit as it
  opens, attached while it is held (the ask given again `terminal`), and
  detached after; 165 `interrupt` beside a task's ask held (one Esc,
  `waiting`), shown (refused `wrong-state`, no key), alone
  (`nothing-to-interrupt`), and `end` with one shown; 166 a task's form
  under `elicitations: 'app'` held, under `'terminal'` shown at once),
  `channel` (the agent's half of the app's channel, through
  `startContractAgent`: 167 SIGTERM while a call blocks, its connection
  closed with no cancellation, the call sent once more, the agent gone;
  168 Esc while a call blocks, `notifications/cancelled`; 169 the person's
  ask rule on the channel, in `default` and in `plan`; 170 what hides the channel; 171 a background task's call and its
  `agent_id`), `channel-sessions` (the cockpit's half, 172–179: 172 a
  notice told with the session's key; 173 a request answered, an answer
  that does not fit refused; 174 a request outliving the agent's tool
  timeout; 175 interrupt over a request; 176 end while a call blocks; 177 a
  denied channel reported with its source; 178 a background task's
  request; 179 a call in the first reply, held until the channel is
  listed, then delivered), `activity` (180–188, through the cockpit's
  `activity.follow`: 180 a run's prompt, texts, calls and end in the
  agent's order; 181 a prompt typed in the terminal, a send typed by the
  driver; 182 a denied call; 183 an ask; 184 the channel's calls; 185 a
  background task; 186 `/compact`; 187 a failed turn; 188 Esc while a
  text streams), `restart-standings` (202–208: the agent's record and
  screen as a restarted cockpit reads them: 202 the input box ready for a
  prompt, and not while a turn, a `/compact` or a permission dialog is
  held; 203 nothing recorded by a session launched with no prompt; 204 at
  rest after a turn and after an Esc on a dialog; 205 a held turn, its
  prompt withdrawable; 206 a tool running and a dialog no hook holds
  recorded alike, told apart on screen; 207 `/compact` held, the turn
  before's rest; 208 a resumed conversation read since its launch),
  `restart` (200, 201, 209–214, through the cockpit harness's `restart()`,
  which may wait for what the agent does as the old cockpit goes: 200 a busy session's hooks
  reaching the new cockpit, then a send; 201 a session launched with no
  prompt `idle`, then a run; 209 a permission held at the close taken back
  from the record by a new id, answerable in the terminal only, settled
  `terminal` at its `PostToolUse`; 210 an interrupt of a found `busy`
  session; 211 a question taken back with its questions, an option chosen
  in the terminal; 212 a plan taken back with its plan, Esc settling it
  `cancelled` with no hook; 213 an MCP form held for the app, drawn before
  the new cockpit starts: waiting in the terminal, no ask listed; 214 a channel request: waiting on the id
  the app was given, settled `lost`, an answer refused, Esc ending the
  wait), `addresses` (39 a live session's hooks keep the address and token
  it was launched with, its `--settings` file rewritten; 40 hooks to an
  address that does not answer leave it working; 41 a stateless MCP
  server started again at its address used with no new `initialize`),
  `assignments` (230–235, the assignment loop through the cockpit's
  `channel.assign`, the model scripted: 230 ten rounds in one turn, each
  handed, taken, returned and told done, the session listing
  `next-assignment` between two; 231 a result that does not fit corrected
  in the turn; 232 a cancel while a request is open within the assignment;
  233 an interrupt while the agent waits for work, then back in the loop;
  234 a restart of the app's server with one taken and one queued, once
  the agent recorded the handing; 235 a waiting call while an assignment
  is held, refused, the loop going on. A tool error the model is given may
  end with a paragraph of the agent's own, for a tool the model called
  without loading it: the rows read the cockpit's text at its start),
  `hosted-entry` (an agent a user starts, from the commands
  `claudeCodeSetup` gives, on a hosted cockpit: 236 the entry's folder, its
  trust dialog, the token in its own file alone, the tools and the site's
  instructions whole; another folder, and one not trusted, from which the
  site hears nothing; 243 a new token kept, the old revoked, the same agent
  waiting again; 245 no token kept: the model told of the credential, no
  path asked but the place's, then the token kept and the call going
  through), `hosted-loop` (237 a waiting call moved to the background, its
  assignment brought by a notice, returned, twice; 238 the app's server
  restarted under it; 239 another agent taking the place, the older told to
  stop; 244 a call over the bound answered 429, its text given to the model,
  the next one waiting on the same connection), `hosted-asks` (240 a command
  asking within an assignment, in `default`; 241 the site's waiting tool
  asking at its first call; 242 the pings of a call held through a whole
  beat of 40 s, answered, then an assignment taken at once),
  `hosted-rehearsal` (no number: the live suite's `L6` rehearsed, above:
  whole, each judgement passing; one that fails, the run going on; an agent
  told again, its first turn begun before it had the site's tools; a limit
  met; an agent that never asks again; an API that refuses; the lines that
  confine it at work),
  `mcp-calls` (34–36 and 43 `slow`, above; 71 `MCP_TOOL_TIMEOUT` cutting
  a call of a server with no `timeout` of its own, whatever its progress).
  These two, and rows 56–58 of `channel` (the allow rule by mode, the
  read-only annotation, the person's deny), meet an MCP server of the
  test's own, `test/support/mcp-double.ts`: served on the hook receiver's
  `/channel` path, as the channel's runtime is, each call held until the
  test answers it, sends its headers or progress, or ends its connection.
  Beside them, agent rows hold the rest of the behaviors: `permissions`
  9–11 (a session's allow then deny, Yes by Enter while the hook is held,
  a plain No and Esc), `questions-and-plans` 12–13, `ending` 31 and 33,
  `starting` 38 (`--resume` from another folder) and
  `several-and-task-asks` 61 (one Esc closing three held asks). Rows that
  start the agent alone but run the cockpit's code are not tagged:
  `permission-replies` 26 and 45 (the driver's interrupt reply, the
  hook's timeout its settings write) and `typing` 65–67 (the box's paste,
  shell mode and kill ring, read by the driver's reader of the box).
- **The rows of the pinned agent alone are tagged `agent`** (a file's
  `@module-tag agent`, or a test's `{ tags: ['agent'] }`): a row that
  starts the agent with `startContractAgent()` and runs no code of the
  cockpit's: a row whose assertion goes through the driver's code (its
  screen reader, a reply or a setting it writes) is not one, and an agent
  row waits on what the agent itself shows (its screen's text, a hook).
  They state what the pinned agent does, which only a change of the pin
  can change: they prove nothing of a commit's code, and `pnpm check`
  leaves them out. They run on the commit that moves the pin
  (`pnpm test:contract`, every row), in the nightly run, before a release
  and in `pnpm check:ci`'s second run; a commit that changes the contract
  harness, the runner or the API double runs `pnpm test:contract` before
  it ends. A row that drives the cockpit (`startContractCockpit()`) is
  never tagged.
- **An agent row that waits a minute or more on the agent's own clock,
  which no setting shortens, is tagged `slow` too** (`{ tags: ['slow'],
  timeout: PATIENCE.slowContractTest }`): rows 34, 35, 36 and 43 of
  `mcp-calls`, calls with no byte, with headers alone and kept as the
  channel's are kept, watched for minutes; a call's move to the
  background; a server dead mid-call. As
  `agent` rows, `pnpm check` leaves them out; `pnpm check:ci`,
  `pnpm test:contract` and the nightly run take them. A unit test (`contract-titles.test.ts`) holds the
  set, and holds that every behavior has a title clause.
- **An Esc whose moment the test does not set meets the agent wherever its
  own timing put it.** Pressed as a tool call ends (once `ElicitationResult`
  came, say), it lands while the call is still open, or after its result was
  taken and before the next request, or while the reply after it streams:
  the marker is then `[Request interrupted by user for tool use]` or the
  plain one (`INTERRUPTION_MARKERS`, which the driver reads alike), and the
  answer scripted for the request after the call may never be asked for. A
  row asserts one marker of either kind there, and scripts nothing after
  such an Esc in the same session: the API double gives each request the
  next answer in order, and an answer left over would go to the next
  prompt.
- **A test starts one agent at a time.** A row that holds several cases
  of a behavior, each needing an agent of its own, gives each case a test
  of its own under the same number, never a `Promise.all` of agents: the
  suite's workers already run three agents side by side, and a test that
  starts more at once makes the load its own races meet. The `slow` rows
  34 and 35 are the one exception: their three calls watch the agent's
  clock for minutes, and only together does the wait stay one.
- **A case the agent's timing sets up is checked, not assumed**: a row
  whose case needs the agent to do one thing before another it does not
  order (row 179: its first request before it listed the channel) checks
  that the case was met, and sets it up again, anew, while it was not, a
  few times at most, as a dropped key is pressed again. Its assertions are
  made once, on the run that met the case.
- **A behavior that does not hold is a finding**: the test keeps stating the
  behavior and fails; it is never bent to pass.
- **A test is written with `test/contract/harness.ts`**:
  `startContractAgent()` gives it an API double to script, a hook receiver
  and a runner, and ends them with the test. Its title is the behavior's
  number, a dash between two spaces (`1 — …`), then the behavior: the results
  are read from the titles, and a test titled otherwise is left out of them.
  A test that also holds another behavior says so in its title, a clause
  of its own after a full stop (`168 — Esc while … tool use. 27 — Esc on a
  blocked MCP call …`): the results read each clause as a behavior of the
  test.
- **A prompt typed into a session is submitted with `submitPrompt()`** (in
  the harness), never with a
  bare Enter: it submits as the driver does, Enter, then a few seconds for
  the `UserPromptSubmit` that carries the prompt, Enter again while the
  prompt stays in the input box, up to three times. The agent has been seen
  to miss an Enter, more so under load; a submit is confirmed, never
  assumed. Text already in the box is submitted the same way with
  `submitInputBox()`. Only a test of what an Enter does (behavior 4: keys
  typed before `SessionStart` keep their text, not surely their Enter)
  presses it bare.
- **The confinement rows** (`confinement.test.ts`, `network-by-mode.test.ts`)
  run sessions with `claudeCode()`'s own lines; the sandbox is turned on as a
  person does, in the user's `settings.json` of the agent's configuration
  folder (`personsSettings`), with `failIfUnavailable`. They need bubblewrap
  and socat, and user namespaces (`bwrap --unshare-all --ro-bind / / true`
  must run). Where the sandbox cannot run, those rows fail saying why
  (`itInTheSandbox`), on every platform: they are never left out. A mode's network is measured by `measureReach`: a person at
  the terminal approves each command `auto`'s server-side check would judge
  (the scripted API cannot stand in for it) and answers every network ask
  "No"; the driver counts a mode as confined only where rows 80–81 show
  no reach made: row 80 (`default`, `acceptEdits`) takes each as asked
  about or refused, the results recording which; row 81 (`dontAsk`) as
  refused.
- Each run writes `test-results/contract.json` (git-ignored; CI keeps it as
  an artifact): the agent's version, the date, each behavior's number, title
  and outcome, the title of each failed test that names no behavior
  (`otherFailures`: a check of the suite's own premises, such as the hook
  events the agent has), every Enter the agent lost in a submit (`lostEnters`: the
  test, the text, how many), which fails no test, whether the sandbox ran
  (`sandbox`: when not, why), what a sandboxed
  command reached in each mode measured (`networkByMode`), and the machine
  the run ran on (`machine`: platform, system, kernel, architecture and the
  tmux of the `PATH`, `test/support/machine-facts.ts`).

## The fake agent

The integration tests run `test/support/fake-agent/` as a session's command
in place of Claude Code, with Claude Code's command line: a small program
that fires hooks as the script a test writes in the session's folder says
(`writeScript`), and takes their answers. It draws nothing, has no input
box, no dialog and no key: everything about the screen and the keys is
tested on the real agent (the contract suite) or by unit tests over its
real screens kept as fixtures (`test/fixtures/screens`,
`test/fixtures/input-box`). It is the pane's process itself (the shim
`exec`s it), so a test reads its environment in `/proc`. It refuses to run
without `CLAUDE_CONFIG_DIR` (it never writes the person's configuration).
It fires `SessionStart` once started; then a script's steps: `turn` (the
launch prompt's `UserPromptSubmit`, its `asks`, then `Stop` with the
reply, its `texts` and reply written to the transcript first; with
`holdAfterPrompt`, a wait for the test's `release` once the prompt is
taken and recorded, as a model at work; each
transcript entry written once its hook was posted, as the agent records
a moment behind its hooks; with `channelCall` (a message and its input), a call
of the app's channel after the prompt: `PreToolUse` of
`mcp__<server>__<message>` (the server the launch's `--mcp-config` names),
its entry, then `tools/call` posted to the server with its headers, `_meta`
naming the call; the turn goes on to its asks, whose batch then never ends,
and only `esc` in the terminal ends it (the interruption marker, the call's
`notifications/cancelled`, no hook); a stream closed with no result changes
nothing, and a result is refused (the agent's `PostToolUse` of its own
channel call was never recorded); each call of a turn its own id; each ask
a tool and input, its entry written once its `PreToolUse` was posted, or,
with `recordWhenReleased`, only on the test's `release`, as a record that
lags its hooks: `PreToolUse`, then `PermissionRequest`
held for its reply — `allow` fires `PostToolUse` then `PostToolBatch`,
`deny` the denied call's `PostToolBatch` (its message the call's result),
`deny` with `interrupt` ends the turn with the transcript's interruption
marker and no `Stop`; with no decision, or before one, the test answers as
the person in the terminal, `answerInTerminal`: `esc` closes the hook and
interrupts, `yes` fires `PostToolUse` then `PostToolBatch`, `amended-no`
the refused call's `PostToolBatch`, both leaving the hook open; every hook
of the turn carries its prompt's id),
`stay-busy` (`UserPromptSubmit`, then nothing until killed), `hold` (until
the test's `release`; holds may come before the step that takes the launch's
prompt, as an agent yet to take it), `exit` (`SessionEnd` with the reason of the agent's
own exit, then status 0). On SIGTERM, as the cockpit ends a session, and
on SIGHUP, as when tmux's server dies under it, it fires `SessionEnd`
(`other`) and exits with 143. It writes a transcript of
what it played where the driver looks for one, so that an ended session
can resume. Asked for anything else (a second prompt, `--resume`, a hook
that fails), it says why on its error output and exits with status 70.
`--version` says the pinned agent's version, or `FAKE_AGENT_VERSION`'s. It
is TypeScript that Node runs as it is, so the integration tests need Node
22.18 or later.

Every payload it fires is the real agent's: `test/fixtures/hooks/claude-code.json`
holds, for each event, each shape the contract suite saw (its fields and
the values that tell variants apart: a `SessionEnd`'s `reason`, a
`StopFailure`'s `error`, an `agent_id`, the kinds of tasks a `Stop` lists,
whether a `PostToolBatch`'s calls ran, one was refused in the terminal or
denied by the hook with no message)
with one example, the run's own values made placeholders
(`{{session_id}}`, `{{transcript_path}}`, `{{cwd}}`, `{{root}}`). The fake
agent fills them with its session's, and puts in the prompt and the reply;
the unit tests of the driver's hook reading read the same payloads
(`recordedPayload(event, where?, values?)` in `test/support/recorded-hooks.ts`),
never one written by hand. A payload that was never recorded is not
invented: a contract test that makes the agent send it comes first. The
payloads are recorded by a run of the contract suite with
`RECORD_HOOK_PAYLOADS=1 pnpm test:contract`, which adds the shapes it saw
to the file (all of them anew when the agent's version changed); a unit
test fails while the file is not of the pinned version, so the commit that
moves the pin records them again.

The saved screens (`test/fixtures/screens`) are a corpus: each file's family
(its name's text before its case) has the agent's version in `versions.json`,
and `test/support/screen-corpus.ts` gives every screen with it. The unit test
over them names the version in each case's title (`reads <name> (Claude Code
<version>)`), so a reading that moves fails saying which agent's screen it
was. A new agent's dialog screens join the corpus by
`RECORD_SCREENS=1 pnpm test:contract test/contract/dialogs.test.ts` on that
agent: the rows that meet a start-up dialog save its screen as
`v<version>-<case>.txt` and the run adds the family to the manifest; the unit
test then fails for each new screen until its expectation is written, which is
a person reading the screen.

The agent's words the driver reads are in one module,
`src/claude-code/agent-wording.ts` (`WORDING`): each reading holds what it
decides, the versions of the agent it was seen on (`seen`, each a version the
repository holds a fixture of, held by `test/unit/agent-wording.test.ts`) and
its words. A new wording goes there, never as a literal in a reader. The
record's readings (an interruption, a local command's end, the agent's own
prompt) are held by the saved transcripts (`test/fixtures/transcripts`,
`test/support/transcript-corpus.ts`, `test/unit/transcript-corpus.test.ts`),
each with the version its entries carry, and are read by the entry's fields
with the words as the other anchor. Rows record them when the variable is set and are inert
otherwise, under the fixtures' own names, so that a new run of a version
replaces its file (with `RECORD_INTO=<folder>` they write there instead, the
corpus and its manifest left alone): `RECORD_TRANSCRIPTS=1` on rows 119
(`task-notification-shell`), 125 (`local-commands`) and 130 (`interrupts`);
`RECORD_SCREENS=1` on rows 89 and 122 (the panels), 120 (`working-turn-0`,
`working-draft-0`), 119 (`dialog-over-draft-0`) and 103, 105 and 107
(`box-tall-0`, `box-recalled-0`, `box-shell-0`). The other saved screens (the
empty and the plain box, the permission dialog, the open config panel) have no
row that records them: they are made as the first were, from a scripted
session, and the unit tests then fail for each new file until a person has
written what it shows. Nor has `v2.1.355-subagent-report.jsonl`, a subagent's
report handed to its session in `auto`: it is cut from a real session, every
text, path and name of the person's replaced. The
`input-box/` screens have their own `versions.json`.

### The agent's wording

The agent's words change from one release to the next; a decision that rests
on them alone breaks the day they do. Four rules keep the driver and the
contract suite from that.

- **Wording is never the sole evidence.** A decision the driver or a row takes
  from the agent's screen or record is taken from a structured signal where
  one exists: a hook, a field of the transcript, the process, the terminal's
  structure. Where none exists it is taken from the least wording that is
  stable, and from more than one independent anchor where the decision allows
  it. A screen the reader cannot name is a declared state, shown as it is,
  never read as another. The driver's words live in
  `src/claude-code/agent-wording.ts`, each with the versions it was seen on
  (above); a new one goes there.
- **A contract row names the promise it guards.** The title's clause says what
  an app can rely on, and the row asserts that effect, not how the agent
  presents it. An agent's text, key or option a row must match goes through
  `test/contract/dialog-keys.ts` (`test/contract/form-keys.ts` for the form
  dialog): a signal or a role of its table, whose failure
  (`AgentSignalError`) says the agent changed, not the driver. A new wording
  goes into the table, never as a literal in a row.
- **Every time a row waits under comes from `PATIENCE`**
  (`test/support/patience.ts`); none is a literal beside a scaled one.
- **Two unit tests hold the last two**: `test/unit/agent-signals.test.ts` (a
  signal's words in a row's code) and `test/unit/literal-bounds.test.ts` (a
  literal bound), each with its allow-list and the reason of each entry. What
  they cannot see, a new wording no signal holds yet, is review's: ask "what
  would this row do on a release that rewords this?".

The canary watches what the rules cannot: that the agent's screen for a case
still reads as it did. The newest release's rows in the nightly run record
their screens and transcripts again, into a folder of the run's choosing
(`RECORD_INTO=<folder>` beside `RECORD_SCREENS=1` and `RECORD_TRANSCRIPTS=1`;
the corpus is never written, and nothing is committed), and `pnpm test:canary`
(`CANARY_RECORDED=<folder> CANARY_VERSION=<version> CANARY_OUT=<file>`)
compares, case by case, what the driver's reader concludes of each recorded
screen or transcript with what it concludes of the saved one of the same case
on that version or the nearest earlier one: never their characters
(`test/support/canary.ts`). It runs no agent and makes no model call. A case
with no earlier saved one, or a saved one the rows did not record, is listed
in the run's summary; one read differently opens the night's issue, as its own
section with the old and the new screen, even when every row passed. A person
then reads the new screen, adds it to the corpus (`RECORD_SCREENS=1`, above)
with its expectation, and changes the reader or its words in the one module.

Three lists stand in every night's summary (and in its issue), with the reason
of each entry, so that what the canary cannot watch stays in view: the cases
recorded with no earlier saved one (`noReference`: dialogs saved under the
start-up families, which carry no version in their name), the saved ones no
row records (`notRecorded`: the empty and plain box, the permission dialog,
the open config panel), and the cases left out of the comparison on purpose
(`NOT_COMPARED` in `test/support/canary.ts`, each entry with its reason: a row
that does not yet record the scenario the corpus holds of its case). An entry
of the last list goes when its row records what the corpus holds. When a row's
flow changes, the corpus references of its cases are re-recorded in the same
commit, or the case joins `NOT_COMPARED` with its reason: a stale reference is
noise on the first night.

One level owns each criterion: unit tests the decisions, state machines,
interleavings, refusals and edge cases; integration tests only what real
tmux, processes, files and sockets show; the contract suite the agent's
behavior; an end-to-end test one journey per feature. An integration test
whose assertion is made at its owning level is not written.

## How code is written here

- **Test first.** A failing test for the next behavior (red), the simplest
  code that passes (green), then refactor with the tests green.
- **One level owns each behavior**, and its test is written there only:
  unit — decisions, state machines and their interleavings, refusal tables,
  every edge case; integration — what only real tmux, processes, files and
  sockets show; contract — everything about how the agent behaves (the real
  agent against the scripted fake API); end to end — one short journey per
  feature of the package that only a browser on the build shows, a browser
  through an example app, each test on its own keys, none going on from
  another's state. The examples are demos: their own code (a page, a
  store, a route, how one starts and stops) has no test; they are checked
  by hand when they change. A level above the owner adds a
  test only for what the owner cannot show; the same assertion is not
  repeated up the levels. New lifecycle events of a session join the
  generated test of interleavings (`test/unit/session-interleavings.test.ts`,
  its one list of commands). What can happen to the channel's
  assignment loop (a call of the agent's, a move of the app's, a timer)
  joins its own (`test/unit/channel-assignment-interleavings.test.ts`); what
  can happen to a hosted cockpit (a request of any user's, a lookup of a
  token or of a browser, a ping, a page that opens, leaves or answers, a
  revocation, a body or a check that takes its time) joins
  the hosted one (`test/unit/hosted-interleavings.test.ts`); what can happen to
  the client of a hosted page (who signs in to its browser, a tab shown, hidden,
  focused or cut, a follower that comes or goes) joins its own
  (`test/unit/client-hosted-interleavings.test.ts`); what
  the loop does to a session (a waiting call of its own or a task's, an
  assign, a cancel, the grace and the silence limit, a follower that calls
  the cockpit from its handler) joins the sessions' list, and a call of a
  tool of the loop the seam's (`test/unit/activity-history-seam.test.ts`).
  A generated test runs through `checkGenerated`, never `fc.assert`.
- **A test waits for the effect it needs, never for a time.** Every bound a
  test waits under comes from `test/support/patience.ts` (`PATIENCE`),
  multiplied by `COCKPIT_TEST_SLOWNESS` (1 here, 2 in `check:ci`, on CI and
  in the nightly run);
  no bound is a literal in a test. Where the agent drops a key (a dialog as
  it shows, an Enter now and then), the key is pressed again only once a
  whole scaled patience passed with no effect, at most three times, then the
  test fails saying what the terminal shows. A failed test's hooks, keys,
  screens and states are written under `test-results/timelines/` (CI keeps
  them); a failed end-to-end test's page (its text and a screenshot) and
  what its example printed too (`test/support/page-on-failure.ts`).
- **Simple, not easy.** The design that is simple to read and extend, not the
  one quickest to type; no shortcut that leaves debt.
- **Clean code.** Clear names, small functions, one job each, no duplicated
  knowledge, no flag arguments.
- **Comments** explain why, never what. TSDoc on every export: what it does,
  its options, what it returns, the `CockpitError` codes it may throw.
- **Errors** are `CockpitError` with a kebab-case `code` and the fields of
  that code. "Nothing to do" is an action in a result, never an error.
- **TypeScript strict**, ESM, Node 22 or later; `tsc` builds, no bundler.
- **Runtime dependencies** are `ws` and xterm.js (exact versions); zod 4
  is a peer, Fastify and node-pty optional peers (node-pty a caret from
  the exact version of its development dependency, the one the tests
  run). Adding one needs a recorded reason.
- **Security checks are never weakened for a test**: tests go through the
  real request checks and tokens.
- **Tests and experiments never touch the person's own configuration**: a
  temporary `CLAUDE_CONFIG_DIR`, their own tmux socket, their own folders;
  nothing left running afterwards.

## Documents

`README.md`, `docs/*.md`, TSDoc and `CHANGELOG.md` say what the code does,
always: a change an app can see updates them in the same commit. Drift tests
compare the documented exports and error codes with the code.

## Commits and releases

- Conventional commits (`feat:`, `fix:`, `test:`, `refactor:`, `docs:`,
  `chore:`, `ci:`). Work goes on `next`, pushed after `pnpm check` is
  green; CI runs on every push to it, and a red there is fixed before more
  is added. `main` moves only by fast-forward to a commit of `next` CI
  passed; a finished feature's last commit is tagged `feature/NN-<name>`
  once `main` is on it.
- `CHANGELOG.md` keeps an "Unreleased" section current.
- A release is the maintainer's act: they push a `vX.Y.Z` tag, and CI
  publishes with provenance. Never publish to npm or push a `v…` tag
  otherwise. The maintainer's steps: bring `main` to the commit of `next`
  the release is cut from, as above, and read the agent's tested range from
  the green nightly run on it, as `docs/machines.md` says ("How a release
  sets the range"); then, in the release's own commit on `next`, set
  `package.json`'s version, write that range, and turn `CHANGELOG.md`'s
  "Unreleased" into `## X.Y.Z - YYYY-MM-DD`, with something in it, naming
  the range and, on a line `Tested on …`, the machines that run's results
  name, each system and its tmux; bring `main` to that commit as above; tag it
  `vX.Y.Z` and push the tag. `.github/workflows/release.yml`, which only
  that tag starts, checks the tag (`ci/release-checks.ts`: the tag is `v`
  and the version, the changelog has the version's section, stating the
  machines, the oldest tmux among them, the commit is on `main`), runs CI's checks on it (`ci.yml`, the same file), then
  publishes with `npm publish --provenance --access public` through npm's
  trusted publishing: no npm token is stored. The trusted publisher is
  set once on npmjs.com: repository `duongtdn/agent-cockpit`, workflow
  `release.yml`, no environment. Where npm needs the package to exist
  before a trusted publisher can be set, the maintainer publishes the
  first version by hand.
