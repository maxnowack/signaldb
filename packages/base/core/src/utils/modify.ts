import { update } from 'mingo'
import type Modifier from '../types/Modifier'
import deepClone from './deepClone'

/**
 * Checks whether a modifier does nothing but `$set` top-level fields, which needs no path
 * resolution. `__proto__` is left to mingo, which rejects it.
 * @param modifier - The modifier to check.
 * @returns `true` if every operation of the modifier sets a top-level field.
 */
function hasOnlyTopLevelSet(
  modifier: Modifier,
): modifier is { $set: Record<string, unknown> } {
  return Object.keys(modifier).every(operator => operator === '$set')
    && Object.keys(modifier.$set as Record<string, unknown>).every(key =>
      key !== '__proto__' && !key.includes('.') && !key.includes('$'))
}

/**
 * Copies a value one level deep, as mingo does with the values it sets.
 * @param value - The value to copy.
 * @returns The copy, or the value itself if it is neither a date, an array nor a plain object.
 */
function copyValue(value: unknown): unknown {
  if (value instanceof Date) return new Date(value)
  if (Array.isArray(value)) return [...(value as unknown[])]
  if (value != null && Object.getPrototypeOf(value) === Object.prototype) return { ...value }
  return value
}

/**
 * Applies a modifier to an object and returns a new modified object; the original is left
 * untouched. Update operators (`$set`, `$inc`, …) are applied with mingo. A modifier without any
 * operator is a replacement and is returned as the result itself.
 * @template T - The type of the object to be modified.
 * @param item - The object to be modified.
 * @param modifier - The modifier to apply.
 * @returns A new object with the modifications applied, or the modifier itself if it contains no
 * operator.
 * @example
 * const item = { a: 1, b: 2 }
 * const modifier = { $set: { b: 3, c: 4 } }
 * const result = modify(item, modifier)
 * // result: { a: 1, b: 3, c: 4 }
 */
export default function modify<T extends Record<string, any>>(
  item: T,
  modifier: Modifier,
) {
  const hasOperators = Object.keys(modifier).some(key => key.startsWith('$'))
  if (!hasOperators) return modifier as T

  const clonedItem = deepClone(item)
  if (hasOnlyTopLevelSet(modifier)) {
    // mingo assembles its operator tables for every call, which costs far more than the
    // assignments. This is the modifier a sync writes every changed item with.
    const target = clonedItem as Record<string, unknown>
    const fields = Object.entries(modifier.$set)
    for (const [key, value] of fields) {
      if (value === undefined && !Object.hasOwn(target, key)) continue
      target[key] = copyValue(value)
    }
    return clonedItem
  }
  // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
  update(clonedItem, modifier as any)
  return clonedItem
}
