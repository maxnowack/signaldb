import { describe, it, expect, expectTypeOf, vi } from 'vitest'
import withPlugins from './withPlugins'
import { Collection, DefaultDataAdapter, createReactivityAdapter } from './index'
import type { CollectionPlugin } from './index'

interface Post {
  id: string,
  title: string,
}

interface RichPost extends Post {
  shout: string,
}

type ItemOf<C> = C extends Collection<any, any, any, infer U> ? U : never

/**
 * A plugin whose method is typed through `this`, the way a plugin reaches the collection's types.
 * @returns The plugin.
 */
function firstItem(): CollectionPlugin<{
  first<C extends Collection<any, any, any, any>>(this: C): Promise<ItemOf<C> | undefined>,
}> {
  return collection => ({
    methods: {
      first: () => collection.findOne({}, { async: true }),
    },
  })
}

/**
 * A plugin without types tied to the collection.
 * @returns The plugin.
 */
function counter(): CollectionPlugin<{ countWrites(): number }> {
  return (collection) => {
    let writes = 0
    collection.on('added', () => {
      writes += 1
    })
    return { methods: { countWrites: () => writes } }
  }
}

describe('withPlugins', () => {
  it('adds the methods of every plugin to the collection and returns it', async () => {
    const posts = new Collection<Post, string, Post, RichPost>('posts', new DefaultDataAdapter(), {
      transform: post => ({ ...post, shout: post.title.toUpperCase() }),
    })
    const extended = withPlugins(posts, firstItem(), counter())

    expect(extended).toBe(posts)
    await extended.insert({ id: '1', title: 'hello' })
    expect(extended.countWrites()).toBe(1)
    const first = await extended.first()
    expect(first).toEqual({ id: '1', title: 'hello', shout: 'HELLO' })

    expectTypeOf(first).toEqualTypeOf<RichPost | undefined>()
    expectTypeOf(extended.countWrites).returns.toBeNumber()
    expectTypeOf(extended.name).toBeString()
  })

  it('keeps the types when the item type is given explicitly', async () => {
    const posts = withPlugins(new Collection<Post>('posts', new DefaultDataAdapter()), firstItem())
    const first = await posts.first()
    expectTypeOf(first).toEqualTypeOf<Post | undefined>()
    expect(first).toBeUndefined()
  })

  it('hands the plugin the collection and its reactivity adapter', () => {
    const reactivity = createReactivityAdapter({
      create: () => ({ depend: () => {}, notify: () => {} }),
    })
    const posts = new Collection<Post>('posts', new DefaultDataAdapter(), { reactivity })
    const plugin = vi.fn<CollectionPlugin<object>>(() => ({ methods: {} }))
    withPlugins(posts, plugin)
    expect(plugin).toHaveBeenCalledWith(posts, { reactivity })
  })

  it('does not make the methods enumerable', () => {
    const posts = withPlugins(new Collection<Post>('posts', new DefaultDataAdapter()), counter())
    expect(Object.keys(posts)).not.toContain('countWrites')
  })

  it('throws when a plugin would replace an existing member', () => {
    const posts = new Collection<Post>('posts', new DefaultDataAdapter())
    const dispose = vi.fn()
    const shadowing: CollectionPlugin<{ find(): void }> = () => ({
      methods: { find: () => {} },
      dispose,
    })
    expect(() => withPlugins(posts, shadowing)).toThrow(
      'A plugin tried to add \'find\' to collection \'posts\', which already has a member of that name',
    )
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('throws when two plugins add the same method', () => {
    const posts = new Collection<Post>('posts', new DefaultDataAdapter())
    expect(() => withPlugins(posts, counter(), counter())).toThrow(/'countWrites'/)
  })

  it('disposes the plugins while the collection is still usable', async () => {
    const posts = new Collection<Post>('posts', new DefaultDataAdapter())
    await posts.insert({ id: '1', title: 'hello' })
    let seenDuringDispose: Post[] | undefined
    const plugin: CollectionPlugin<object> = collection => ({
      methods: {},
      dispose: async () => {
        seenDuringDispose = await collection.find({}, { async: true }).fetch()
      },
    })
    withPlugins(posts, plugin)
    await posts.dispose()
    expect(seenDuringDispose).toEqual([{ id: '1', title: 'hello' }])
    expect(() => posts.find()).toThrow('Collection is disposed')
  })

  it('disposes a collection without plugins', async () => {
    const posts = new Collection<Post>('posts', new DefaultDataAdapter())
    await expect(posts.dispose()).resolves.toBeUndefined()
  })
})
