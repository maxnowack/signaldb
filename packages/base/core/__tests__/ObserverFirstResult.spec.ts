import { describe, it, expect, vi, beforeEach } from 'vitest'
import Observer from '../src/Collection/Observer'
import * as queryDelta from '../src/utils/queryDelta'
import type * as QueryDeltaModule from '../src/utils/queryDelta'

vi.mock('../src/utils/queryDelta', async () => {
  const actual = await vi.importActual<typeof QueryDeltaModule>('../src/utils/queryDelta')
  return { ...actual, diffQueryResults: vi.fn(actual.diffQueryResults) }
})

interface TestItem {
  id: number,
  name: string,
}

const items: TestItem[] = [
  { id: 1, name: 'Item 1' },
  { id: 2, name: 'Item 2' },
]

describe('an observer\'s first result', () => {
  let observer: Observer<TestItem>

  beforeEach(() => {
    vi.mocked(queryDelta.diffQueryResults).mockClear()
    observer = new Observer<TestItem>(() => () => {})
  })

  it('is adopted without comparing when every listener skips it', () => {
    // Every reactive read registers a listener like this one on a cursor of its own, so comparing
    // here costs the whole result on every read that builds a new cursor.
    const added = vi.fn()
    observer.addCallbacks({ added, changed: vi.fn(), removed: vi.fn() }, true)

    observer.runChecks(() => items)

    expect(queryDelta.diffQueryResults).not.toHaveBeenCalled()
    expect(added).not.toHaveBeenCalled()
    expect(observer.hasResult()).toBe(true)
  })

  it('is compared once a listener wants to hear about it', () => {
    const added = vi.fn()
    observer.addCallbacks({ added: vi.fn() }, true)
    observer.addCallbacks({ added })

    observer.runChecks(() => items)

    expect(added).toHaveBeenCalledTimes(2)
  })

  it('is the baseline the next result is compared against', () => {
    const added = vi.fn()
    const removed = vi.fn()
    observer.addCallbacks({ added, removed }, true)
    observer.runChecks(() => items)

    observer.runChecks(() => [items[1], { id: 3, name: 'Item 3' }])

    expect(removed).toHaveBeenCalledExactlyOnceWith(items[0])
    expect(added).toHaveBeenCalledExactlyOnceWith({ id: 3, name: 'Item 3' })
  })
})
