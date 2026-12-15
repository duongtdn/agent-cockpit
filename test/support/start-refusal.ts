import { createCockpit } from '../../src/server/create-cockpit.ts';

/**
 * What `createCockpit` rejects with, for a test of the start's refusals; a
 * cockpit it wrongly gave is closed first, and the test fails.
 */
export async function refusalOfStart(options: object): Promise<unknown> {
  const outcome = await createCockpit(options as Parameters<typeof createCockpit>[0]).then(
    async (cockpit) => {
      await cockpit.close();
      return undefined;
    },
    (error: unknown) => error,
  );
  if (outcome === undefined) throw new Error('createCockpit resolved: a cockpit was opened.');
  return outcome;
}

const replaced: [object, string, PropertyDescriptor][] = [];

/** Gives a property of the process another value until {@link restorePretended}. */
export function pretend(owner: object, name: string, value: unknown): void {
  const descriptor = Object.getOwnPropertyDescriptor(owner, name);
  if (descriptor === undefined) throw new Error(`No property ${name} to replace.`);
  replaced.push([owner, name, descriptor]);
  Object.defineProperty(owner, name, { ...descriptor, value });
}

/** Puts back every property {@link pretend} replaced, the last first. */
export function restorePretended(): void {
  for (const [owner, name, descriptor] of replaced.splice(0).reverse()) {
    Object.defineProperty(owner, name, descriptor);
  }
}
