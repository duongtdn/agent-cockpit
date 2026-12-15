# A machine as a fresh one looks to `npx`, for the install test (`test/install/`):
# Node's official slim image of one major, Debian with npm and no python3, make
# or C/C++ compiler, and tmux, which the cockpit needs to start. Nothing that
# compiles is added: what installs here installs with no build tools.
ARG NODE=24
FROM node:${NODE}-slim

RUN apt-get update \
  && apt-get install --yes --no-install-recommends tmux \
  && rm -rf /var/lib/apt/lists/*

USER node
WORKDIR /home/node
