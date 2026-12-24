import { update } from 'mingo'
import { describe, it, expect } from 'vitest'
import type Modifier from '../types/Modifier'
import modify from './modify'

describe('modify', () => {
  it('applies $set operations on a cloned object', () => {
    const item = { a: 1 }
    const modifier = { $set: { a: 2, b: 3 } }
    const result = modify(item, modifier)
    expect(result).toEqual({ a: 2, b: 3 })
    expect(result).not.toBe(item)
    expect(item).toEqual({ a: 1 })
  })

  it('applies $unset operations on a cloned object', () => {
    const item = { a: 1, b: 2 }
    const modifier = { $unset: { b: '' } }
    const result = modify(item, modifier)
    expect(result).toEqual({ a: 1 })
    expect(result).not.toBe(item)
    expect(item).toEqual({ a: 1, b: 2 })
  })

  it('returns modifier as-is when no operators are present', () => {
    const result = modify({ a: 1 }, { a: 2 } as unknown as Modifier)
    expect(result).toEqual({ a: 2 })
  })

  // Setting whole fields is done without mingo; the outcome must not depend on it.
  it.each([
    ['primitives', { a: 2, b: 'x', c: null }],
    ['an undefined value for an existing field', { a: undefined }],
    ['an undefined value for a missing field', { missing: undefined }],
    ['a date', { a: new Date(5) }],
    ['a regular expression', { a: /x/i }],
    ['arrays and objects', { list: [1, { deep: true }], nested: { replaced: true } }],
    ['nothing', {}],
  ])('sets %s like mingo', (_name, $set) => {
    const item = { a: 1, list: [0], nested: { kept: false } }
    const expected = structuredClone(item)
    update(expected, { $set })
    expect(modify(item, { $set })).toStrictEqual(expected)
    expect(item).toStrictEqual({ a: 1, list: [0], nested: { kept: false } })
  })

  it('does not share set values with the modifier, at any depth', () => {
    const $set = { list: [{ a: 1 }], nested: { a: { b: 1 } }, date: new Date(5), pattern: /x/i }
    const result = modify({}, { $set }) as typeof $set
    expect(result).toEqual($set)
    expect(result.list).not.toBe($set.list)
    expect(result.nested).not.toBe($set.nested)
    expect(result.list[0]).not.toBe($set.list[0])
    expect(result.nested.a).not.toBe($set.nested.a)
    expect(result.date).not.toBe($set.date)
    expect(result.pattern).not.toBe($set.pattern)
  })

  it('still resolves paths and combines operators', () => {
    expect(modify({ a: { b: 1, c: 1 } }, { $set: { 'a.b': 2 } })).toEqual({ a: { b: 2, c: 1 } })
    expect(modify({ a: 1, b: 1 }, { $set: { a: 2 }, $unset: { b: '' } })).toEqual({ a: 2 })
  })

  it('rejects setting __proto__', () => {
    const $set = JSON.parse('{ "__proto__": { "polluted": true } }') as Record<string, unknown>
    expect(() => modify({ a: 1 }, { $set })).toThrow('__proto__')
  })
})
