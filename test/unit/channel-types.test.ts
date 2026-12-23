import { describe, expect, expectTypeOf, it } from 'vitest';
import type { ChannelShape } from '../../src/channel/index.ts';
import type { CockpitClient } from '../../src/client/index.ts';
import type { ChannelAssignment, ChannelCall, Cockpit } from '../../src/server/index.ts';
import type { HOUSE, QUEST } from '../support/channel-client.ts';

// How a cockpit's type depends on the app's declaration. The compiler checks what is here: no
// helper is called, and each `@ts-expect-error` fails the check when nothing is refused there.

type Quest = typeof QUEST;
type House = typeof HOUSE;

describe('a bare cockpit type', () => {
  it('takes a cockpit of assignments, of notices and requests, or of no declaration, and names no message', () => {
    const helpers = {
      served(quest: Cockpit<Quest>, house: Cockpit<House>, none: Cockpit<undefined>) {
        const taken: readonly Cockpit[] = [quest, house, none];
        return taken;
      },
      browsed(
        quest: CockpitClient<Quest>,
        house: CockpitClient<House>,
        none: CockpitClient<undefined>,
      ) {
        const taken: readonly CockpitClient[] = [quest, house, none];
        return taken;
      },
      names(cockpit: Cockpit, client: CockpitClient) {
        // @ts-expect-error: a bare cockpit knows no assignment
        cockpit.channel.assign({ key: 'k' }, 'check', { code: 'x' });
        // @ts-expect-error: nor any message
        cockpit.channel.on('say', () => {});
        // @ts-expect-error: nor does a bare client
        client.channel.on('say', () => {});
      },
    };

    expect(Object.keys(helpers)).toHaveLength(3);
  });
});

describe('what an app compiled against a cockpit’s type', () => {
  it('still compiles: an interface that extends it, the declaration inferred from it, helpers generic over the message and over the declaration', () => {
    interface AppCockpit extends Cockpit<Quest> {
      readonly site: string;
    }
    interface AppClient extends CockpitClient<Quest> {
      readonly page: string;
    }
    const declarationOf = <C extends ChannelShape>(_cockpit: Cockpit<C>): C => undefined as never;
    const declarationIn = <C extends ChannelShape>(_client: CockpitClient<C>): C =>
      undefined as never;
    const helpers = {
      extended(cockpit: AppCockpit, client: AppClient) {
        cockpit.channel.on('say', (call) =>
          expectTypeOf(call).toEqualTypeOf<ChannelCall<'say', { text: string }>>(),
        );
        client.channel.on('say', (call) =>
          expectTypeOf(call).toEqualTypeOf<ChannelCall<'say', { text: string }>>(),
        );
      },
      inferred(cockpit: Cockpit<Quest>, client: CockpitClient<Quest>) {
        expectTypeOf(declarationOf(cockpit)).toEqualTypeOf<Quest>();
        expectTypeOf(declarationIn(client)).toEqualTypeOf<Quest>();
      },
      ofMessage<M extends 'say' | 'ask'>(
        cockpit: Cockpit<Quest>,
        client: CockpitClient<Quest>,
        message: M,
      ) {
        cockpit.channel.on(message, (call) => {
          const named: M = call.message;
          return named;
        });
        client.channel.on(message, (call) => {
          const named: M = call.message;
          return named;
        });
      },
      ofAssignment<M extends 'check' | 'grade'>(cockpit: Cockpit<Quest>, message: M) {
        cockpit.channel.followAssignments(message, (assignment) => {
          const told: ChannelAssignment = assignment;
          return told;
        });
      },
      ofDeclaration<C extends ChannelShape, M extends Extract<keyof C, string>>(
        cockpit: Cockpit<C>,
        client: CockpitClient<C>,
        name: Extract<keyof C, string>,
        message: M,
      ) {
        cockpit.channel.on(name, () => {});
        cockpit.channel.on(message, () => {});
        client.channel.on(name, () => {});
        client.channel.on(message, () => {});
      },
    };

    expect(Object.keys(helpers)).toHaveLength(5);
  });
});
