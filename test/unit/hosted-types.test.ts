import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { assignment, type ChannelShape, defineChannel, request } from '../../src/channel/index.ts';
import type { CockpitClient, HostedCockpitClient } from '../../src/client/index.ts';
import { agentFastify, cockpitFastify } from '../../src/fastify/index.ts';
import {
  createHostedCockpit,
  type HostedCockpit,
  type HostedCockpitOptions,
  type HostedTarget,
} from '../../src/hosted/index.ts';
import type {
  ChannelAssignment,
  ChannelCall,
  ChannelPresence,
  ChannelRequest,
  ChannelSettled,
  Cockpit,
} from '../../src/server/index.ts';
import { type HOUSE, QUEST } from '../support/channel-client.ts';

// The types of a hosted cockpit, beside those of a cockpit of sessions. The compiler checks what is
// here: no helper is called, and each `@ts-expect-error` fails the check when nothing is refused.

type Quest = typeof QUEST;
type House = typeof HOUSE;

describe('a handler written for one cockpit', () => {
  it('is taken by the other and by the client of a page: it reads its record’s target', () => {
    const seen: (string | undefined)[] = [];
    const ofCall = (call: ChannelCall): void => void seen.push(call.target?.key);
    const ofRequest = (request: ChannelRequest): void => void seen.push(request.target?.key);
    const ofSettled = (settled: ChannelSettled): void => void seen.push(settled.target?.key);
    const ofWork = (work: ChannelAssignment): void => void seen.push(work.target?.key);
    const ofPresence = (presence: ChannelPresence): void => void seen.push(presence.target?.key);
    const helpers = {
      wired(
        local: Cockpit<Quest>,
        hosted: HostedCockpit<Quest>,
        page: CockpitClient<Quest>,
        hostedPage: HostedCockpitClient<Quest>,
      ) {
        for (const { channel } of [local, page]) {
          channel.on('say', ofCall);
          channel.follow('ask', ofRequest, ofSettled);
          channel.followAssignments('check', ofWork);
          channel.followPresence(ofPresence);
        }
        hosted.channel.on('say', ofCall);
        hosted.channel.follow('ask', ofRequest, ofSettled);
        hosted.channel.followAssignments('check', ofWork);
        hosted.channel.followPresence(ofPresence);
        hostedPage.channel.on('say', ofCall);
        hostedPage.channel.follow('ask', ofRequest, ofSettled);
        hostedPage.channel.followAssignments('check', ofWork);
        hostedPage.channel.followPresence(ofPresence);
      },
    };

    expect(Object.keys(helpers)).toHaveLength(1);
  });
});

/** Takes a text, and nothing else: not one that may be missing. */
const ofText = (text: string): boolean => expectTypeOf(text).toEqualTypeOf<string>();

/** A declaration of one message to follow and of one assignment. */
const ONE = defineChannel({
  ask: request({
    description: 'Ask the person a question.',
    input: z.object({ question: z.string() }),
    output: z.object({ answer: z.string() }),
  }),
  check: assignment({
    description: 'Check a piece of code.',
    input: z.object({ code: z.string() }),
    output: z.object({ passed: z.boolean() }),
  }),
});

describe('a declaration of one request and one assignment', () => {
  it('has each followed by its name alone, typed by it', () => {
    const helpers = {
      hosted({ channel }: HostedCockpit<typeof ONE>) {
        // @ts-expect-error: no request of the declaration's
        channel.follow('nope', () => {});
        // @ts-expect-error: an assignment is no request
        channel.follow('check', () => {});
        channel.follow('ask', ({ message, input }) => {
          expectTypeOf(message).toEqualTypeOf<'ask'>();
          ofText(input.question);
        });
        // @ts-expect-error: no assignment of the declaration's
        channel.followAssignments('nope', () => {});
        channel.followAssignments('check', ({ message, input }) => {
          expectTypeOf(message).toEqualTypeOf<'check'>();
          ofText(input.code);
        });
      },
      page({ channel }: HostedCockpitClient<typeof ONE>) {
        // @ts-expect-error: no request of the declaration's
        channel.follow('nope', () => {});
        // @ts-expect-error: an assignment is no request
        channel.follow('check', () => {});
        channel.follow('ask', ({ message, input }) => {
          expectTypeOf(message).toEqualTypeOf<'ask'>();
          ofText(input.question);
        });
        // @ts-expect-error: no assignment of the declaration's
        channel.followAssignments('nope', () => {});
        channel.followAssignments('check', ({ message, input }) => {
          expectTypeOf(message).toEqualTypeOf<'check'>();
          ofText(input.code);
        });
      },
    };

    expect(Object.keys(helpers)).toHaveLength(2);
  });
});

describe('the target of a record', () => {
  it('is a user and a key, always there, in a hosted cockpit; a key, or none, in one of sessions', () => {
    type Local = { readonly key: string } | undefined;
    // A member that may be missing, or whose record may have no target, is refused here.
    const helpers = {
      hosted({ channel }: HostedCockpit<Quest>) {
        channel.on('say', ({ target }) => [ofText(target.user), ofText(target.key)]);
        channel.follow(
          'ask',
          ({ target }) => [ofText(target.user), ofText(target.key)],
          ({ target }) => [ofText(target.user), ofText(target.key)],
        );
        channel.followAssignments('check', ({ target }) => [
          ofText(target.user),
          ofText(target.key),
        ]);
        channel.followPresence(({ target }) => [ofText(target.user), ofText(target.key)]);
      },
      local({ channel }: Cockpit<Quest>) {
        channel.on('say', ({ target }) => expectTypeOf(target).toEqualTypeOf<Local>());
        channel.follow(
          'ask',
          ({ target }) => expectTypeOf(target).toEqualTypeOf<Local>(),
          ({ target }) => expectTypeOf(target).toEqualTypeOf<Local>(),
        );
        channel.followAssignments('check', ({ target }) =>
          expectTypeOf(target).toEqualTypeOf<Local>(),
        );
        channel.followPresence(({ target }) => expectTypeOf(target).toEqualTypeOf<Local>());
      },
      exactly(target: HostedTarget) {
        expectTypeOf(target).toEqualTypeOf<{ readonly user: string; readonly key: string }>();
      },
    };

    expect(Object.keys(helpers)).toHaveLength(3);
  });

  it('is given to assign and presence with its user; the input and the record go by the message', () => {
    const helpers = {
      async handed({ channel }: HostedCockpit<Quest>) {
        // @ts-expect-error: a target needs its user
        void channel.assign({ key: 'k' }, 'check', { code: 'x' });
        // @ts-expect-error: a target needs its user
        channel.presence({ key: 'k' });
        // @ts-expect-error: the input is the message's own
        void channel.assign({ user: 'ann', key: 'k' }, 'check', { answer: 'x' });
        const work = await channel.assign({ user: 'ann', key: 'k' }, 'check', { code: 'x' });
        expectTypeOf(work.message).toEqualTypeOf<'check'>();
        expectTypeOf(work.input.code).toEqualTypeOf<string>();
        ofText(work.target.user);
        if (work.state === 'done') expectTypeOf(work.output.passed).toEqualTypeOf<boolean>();
        expectTypeOf(
          channel.presence({ user: 'ann', key: 'k' }).target.user,
        ).toEqualTypeOf<string>();
      },
    };

    expect(Object.keys(helpers)).toHaveLength(1);
  });
});

describe('the client of a hosted cockpit’s page', () => {
  it('has records of a key alone, always there, and no way to assign or to reach a session', () => {
    const helpers = {
      records({ channel }: HostedCockpitClient<Quest>) {
        channel.on('say', ({ target }) => ofText(target.key));
        channel.follow(
          'ask',
          // @ts-expect-error: a page is told no user
          ({ target }) => [ofText(target.key), target.user],
          ({ target }) => ofText(target.key),
        );
        channel.followAssignments('check', ({ target }) => ofText(target.key));
        channel.followPresence(({ target }) => ofText(target.key));
      },
      members(client: HostedCockpitClient<Quest>) {
        // @ts-expect-error: the app's server assigns
        client.channel.assign;
        // @ts-expect-error: the app's server reads a presence; a page follows it
        client.channel.presence;
        // @ts-expect-error: no session
        client.run;
        // @ts-expect-error: no session
        client.send;
        // @ts-expect-error: no session
        client.asks;
        // @ts-expect-error: no session
        client.sessions;
        expectTypeOf(client.serverTime()).toEqualTypeOf<Date>();
      },
    };

    expect(Object.keys(helpers)).toHaveLength(2);
  });

  it('is a bare one whatever its declaration, naming no message; helpers generic over it compile', () => {
    const helpers = {
      bare(
        quest: HostedCockpitClient<Quest>,
        house: HostedCockpitClient<House>,
        none: HostedCockpitClient<undefined>,
      ) {
        const taken: readonly HostedCockpitClient[] = [quest, house, none];
        return taken;
      },
      names(client: HostedCockpitClient) {
        // @ts-expect-error: a bare client knows no message
        client.channel.on('say', () => {});
      },
      ofMessage<M extends 'say' | 'ask'>(client: HostedCockpitClient<Quest>, message: M) {
        client.channel.on(message, (call) => {
          const named: M = call.message;
          return named;
        });
      },
      ofDeclaration<C extends ChannelShape>(
        client: HostedCockpitClient<C>,
        name: Extract<keyof C, string>,
      ) {
        client.channel.on(name, () => {});
      },
    };

    expect(Object.keys(helpers)).toHaveLength(4);
  });
});

describe('the event of a page that follows', () => {
  it('is of the client of a hosted cockpit alone, and gives its handler nothing', () => {
    const helpers = {
      hosted(client: HostedCockpitClient<Quest>) {
        expectTypeOf(client.on('connected', () => {})).toEqualTypeOf<() => void>();
        // @ts-expect-error: it is called with nothing
        client.on('connected', (given: string) => given);
        client.on('error', ({ code }) => ofText(code));
        // @ts-expect-error: no event of the client's
        client.on('disconnected', () => {});
      },
      local(client: CockpitClient<Quest>) {
        // @ts-expect-error: a cockpit of sessions tells it by its sessions
        client.on('connected', () => {});
      },
    };

    expect(Object.keys(helpers)).toHaveLength(2);
  });
});

describe('what an app mounts', () => {
  it('is, on Fastify, either cockpit whatever its declaration, and for the agents a hosted one alone', () => {
    const helpers = {
      pages(
        local: Cockpit<Quest>,
        bare: Cockpit,
        hosted: HostedCockpit<Quest>,
        house: HostedCockpit<House>,
        none: HostedCockpit<undefined>,
      ) {
        for (const cockpit of [local, bare, hosted, house, none]) cockpitFastify(cockpit);
      },
      half({ handle }: HostedCockpit<Quest>) {
        // @ts-expect-error: a page follows over an upgrade
        cockpitFastify({ handle });
      },
      agents(local: Cockpit<Quest>, hosted: HostedCockpit<Quest>, none: HostedCockpit<undefined>) {
        for (const cockpit of [hosted, none]) agentFastify(cockpit);
        // @ts-expect-error: a cockpit of sessions serves no agent of another machine
        agentFastify(local);
      },
    };

    expect(Object.keys(helpers)).toHaveLength(3);
  });

  it('knows a browser’s user by a text or by nothing, at once or in time', () => {
    type BrowserUser = HostedCockpitOptions<Quest>['browserUser'];
    const users: readonly BrowserUser[] = [
      () => 'ann',
      () => undefined,
      () => null,
      async () => 'ann',
      async () => undefined,
      async () => null,
      ({ headers }) => headers.cookie,
      // @ts-expect-error: a user's id is a text
      () => 3,
    ];

    expect(users).toHaveLength(8);
  });
});

describe('a hosted cockpit', () => {
  it('has the channel and what serves it, and nothing of a session', () => {
    const cockpit = createHostedCockpit({
      name: 'quest',
      channel: QUEST,
      authenticate: () => null,
      browserUser: () => null,
      origins: ['https://quest.example'],
    });

    expect(Object.keys(cockpit).toSorted()).toEqual([
      'channel',
      'close',
      'handle',
      'handleAgent',
      'on',
      'revoke',
      'upgrade',
    ]);
    expectTypeOf(cockpit).not.toHaveProperty('run');
    expectTypeOf(cockpit).not.toHaveProperty('send');
    expectTypeOf(cockpit).not.toHaveProperty('sessions');
    expectTypeOf(cockpit).not.toHaveProperty('asks');
    expectTypeOf(cockpit).not.toHaveProperty('link');
    for (const name of ['run', 'send', 'sessions', 'asks', 'link']) {
      expect(cockpit).not.toHaveProperty(name);
    }
  });

  it('is a bare one whatever its declaration, naming no message; helpers generic over it compile', () => {
    const helpers = {
      bare(
        quest: HostedCockpit<Quest>,
        house: HostedCockpit<House>,
        none: HostedCockpit<undefined>,
      ) {
        const taken: readonly HostedCockpit[] = [quest, house, none];
        return taken;
      },
      names(cockpit: HostedCockpit) {
        // @ts-expect-error: a bare cockpit knows no assignment
        cockpit.channel.assign({ user: 'ann', key: 'k' }, 'check', { code: 'x' });
        // @ts-expect-error: nor any message
        cockpit.channel.on('say', () => {});
      },
      ofMessage<M extends 'say' | 'ask'>(cockpit: HostedCockpit<Quest>, message: M) {
        cockpit.channel.on(message, (call) => {
          const named: M = call.message;
          return named;
        });
      },
      ofDeclaration<C extends ChannelShape, M extends Extract<keyof C, string>>(
        cockpit: HostedCockpit<C>,
        name: Extract<keyof C, string>,
        message: M,
      ) {
        cockpit.channel.on(name, () => {});
        cockpit.channel.on(message, () => {});
      },
    };

    expect(Object.keys(helpers)).toHaveLength(4);
  });
});
