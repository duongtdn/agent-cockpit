/**
 * Freezes a value and every object or array it holds, in place, and gives
 * it: a record handed to several readers, none of which may change what the
 * others read.
 *
 * @param value - The value; anything but an object or an array is given back as it is.
 * @returns The value, frozen to its deepest field.
 */
export function deepFrozen<T>(value: T): T {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return value;
  for (const field of Object.values(value)) deepFrozen(field);
  return Object.freeze(value);
}
