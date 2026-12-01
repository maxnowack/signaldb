import { describe, expect, it, vi } from 'vitest'
import queryId from './queryId'

describe('queryId', () => {
  it('distinguishes regular expression patterns and flags, including nested selectors', () => {
    const selectors = [/^copper/, /^copper/i, /^sulphur/i]
      .map(expression => ({ $or: [{ name: { $regex: expression } }] }))
    expect(new Set(selectors.map(selector => queryId(selector))).size).toBe(selectors.length)
    expect(queryId({ name: /^copper/i })).toBe(queryId({ name: new RegExp('^copper', 'i') }))
  })

  it('should generate consistent ids for the same query', () => {
    const query = { a: 1 }
    const options = { limit: 10 }
    expect(queryId(query, options)).toBe(queryId(query, options))
  })

  it('should generate different ids for different queries', () => {
    const query1 = { a: 1 }
    const query2 = { a: 2 }
    const options = { limit: 10 }
    expect(queryId(query1, options)).not.toBe(queryId(query2, options))
  })

  it('should generate different ids for different options', () => {
    const query = { a: 1 }
    const options1 = { limit: 10 }
    const options2 = { limit: 20 }
    expect(queryId(query, options1)).not.toBe(queryId(query, options2))
  })

  it('should handle undefined options', () => {
    const query = { a: 1 }
    expect(queryId(query)).toBe(queryId(query, undefined))
  })

  it('should handle complex selectors and options', () => {
    const query = { a: { $gt: 5 }, b: { $in: [1, 2, 3] } }
    const options = { sort: { a: -1 as const }, skip: 5 }
    expect(queryId(query, options)).toBe(queryId(query, options))
  })

  it('should generate same id for equivalent queries with different objects', () => {
    const query1 = { a: 1, b: { c: 2 } }
    const query2 = { a: 1, b: { c: 2 } }
    const options1 = { limit: 10, sort: { a: 1 as const } }
    const options2 = { limit: 10, sort: { a: 1 as const } }
    expect(queryId(query1, options1)).toBe(queryId(query2, options2))
  })

  it('should generate different ids for queries with different key orders', () => {
    const query1 = { a: 1, b: 2 }
    const query2 = { b: 2, a: 1 }
    const options = { limit: 10 }
    expect(queryId(query1, options)).not.toBe(queryId(query2, options))
  })

  it('should generate different ids for options with different key orders', () => {
    const query = { a: 1 }
    const options1 = { limit: 10, sort: { a: 1 as const } }
    const options2 = { sort: { a: 1 as const }, limit: 10 }
    expect(queryId(query, options1)).not.toBe(queryId(query, options2))
  })

  it('should handle complex types in selectors and options', () => {
    const query = { a: new Date() }
    expect(queryId(query)).toBe(queryId(query))
  })

  it('should handle complex types with different instances', () => {
    const query1 = { a: new Date('2023-01-01') }
    const query2 = { a: new Date('2023-01-01') }
    expect(queryId(query1)).toBe(queryId(query2))
  })

  it('should generate different ids for different complex types', () => {
    const query1 = { a: new Date('2023-01-01') }
    const query2 = { a: new Date('2024-01-01') }
    expect(queryId(query1)).not.toBe(queryId(query2))
  })

  it('should treat primitive options as non-empty', () => {
    const query = { a: 1 }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    const primitiveId = queryId(query, 'limit10' as any)
    expect(primitiveId).not.toBe(queryId(query))
  })

  it('should treat array options as non-empty', () => {
    const query = { a: 1 }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    const arrayId = queryId(query, ['limit', 10] as any)
    expect(arrayId).not.toBe(queryId(query))
  })
  describe('memoization', () => {
    it('should serialize a selector/options pair only once when both are reused', () => {
      const selector = { a: 1 }
      const options = { limit: 10 }
      // prime the cache so the assertion below is not affected by the first call
      const expected = queryId(selector, options)

      const stringifySpy = vi.spyOn(JSON, 'stringify')
      try {
        expect(queryId(selector, options)).toBe(expected)
        expect(queryId(selector, options)).toBe(expected)
        expect(stringifySpy).not.toHaveBeenCalled()
      } finally {
        stringifySpy.mockRestore()
      }
    })

    it('should serialize undefined options only once', () => {
      const selector = { b: 2 }
      const expected = queryId(selector)

      const stringifySpy = vi.spyOn(JSON, 'stringify')
      try {
        expect(queryId(selector)).toBe(expected)
        expect(queryId(selector, undefined)).toBe(expected)
        expect(stringifySpy).not.toHaveBeenCalled()
      } finally {
        stringifySpy.mockRestore()
      }
    })

    it('should not confuse two structurally identical but distinct selectors', () => {
      expect(queryId({ a: 1 }, { limit: 1 })).toBe(queryId({ a: 1 }, { limit: 1 }))
    })

    it('should keep caching per options object, not per selector alone', () => {
      const selector = { a: 1 }
      const first = queryId(selector, { limit: 1 })
      const second = queryId(selector, { limit: 2 })
      expect(first).not.toBe(second)
      expect(queryId(selector, { limit: 1 })).toBe(first)
    })
  })
})
