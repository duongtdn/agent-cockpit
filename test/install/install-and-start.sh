#!/bin/sh
# Run in the install test's container (`ci/no-build-tools.Dockerfile`), as an
# app's developer would on a fresh machine: makes an empty app, installs the
# package given (a tarball's path, or a registry spec such as
# `@duongtdn/agent-cockpit@0.4.0`) with npm, and starts a cockpit from it with
# the terminal off, then on (`start.mjs`). npm's output goes to the error
# output; the standard output's last line is one JSON object: the build tools
# found on the machine, npm's exit status, whether node-pty was installed, and
# what each start did.
set -u
package="$1"

tools=''
for tool in python3 python make cc gcc c++ g++; do
  if command -v "$tool" > /dev/null 2>&1; then tools="$tools $tool"; fi
done

mkdir -p "$HOME/app" && cd "$HOME/app" || exit 1
npm init -y > /dev/null || exit 1
install=0
npm install --no-audit --no-fund "$package" >&2 || install=$?

starts='{}'
if [ "$install" = 0 ]; then
  # Copied into the app, so that it imports the package by its name as the app's own code does.
  cp /install/start.mjs . || exit 1
  starts="$(node start.mjs | tail -n 1)" || exit 1
fi
node_pty=false
if [ -e node_modules/node-pty ]; then node_pty=true; fi

TOOLS="$tools" INSTALL="$install" NODE_PTY="$node_pty" STARTS="$starts" node -e '
const { TOOLS, INSTALL, NODE_PTY, STARTS } = process.env;
console.log(JSON.stringify({
  buildTools: TOOLS.split(" ").filter(Boolean),
  install: Number(INSTALL),
  nodePtyInstalled: NODE_PTY === "true",
  ...JSON.parse(STARTS),
}));
'
