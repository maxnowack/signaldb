---
head:
- - link
  - rel: canonical
    href: https://signaldb.js.org/schema-validation/
- - meta
  - property: og:type
    content: article
- - meta
  - property: og:url
    content: https://signaldb.js.org/schema-validation/
- - meta
  - property: og:title
    content: Schema Validation | SignalDB
- - meta
  - property: og:description
    content: Discover how SignalDB supports schema validation using custom validation events and Zod integration for robust, type-safe data.
- - meta
  - name: description
    content: Discover how SignalDB supports schema validation using custom validation events and Zod integration for robust, type-safe data.
- - meta
  - name: keywords
    content: SignalDB, schema validation, Zod, data integrity, validation, TypeScript, SignalDB tutorials, SignalDB features
---

# Schema Validation in SignalDB

Although SignalDB is schema-less by design, it provides a mechanism to validate items against a defined schema before they are saved to the database. This is achieved by emitting a [`validate`](/reference/core/collection/#events) event with the item as its argument. If no handler is registered for this event, the item is automatically considered valid and is saved. However, by registering your own handler for the [`validate`](/reference/core/collection/#events) event, you can enforce custom validation rules and prevent invalid items from being stored by throwing an error.

**Key Points:**
- **Validation Trigger:** Before an item is saved, the [`validate`](/reference/core/collection/#events) event is emitted.
- **Custom Validation:** You can register a handler to check the item against any schema or rule set.
- **Default Behavior:** Without a handler, all items are treated as valid.
- **Error Handling:** Throwing an error in your handler stops the item from being saved.

## Basic Usage

Below is an example of how to register a simple validation for a collection:

```js
import { Collection, DefaultDataAdapter } from '@signaldb/core'

const Posts = new Collection('posts', new DefaultDataAdapter())

// Register a validation handler that ensures each post has a 'title'
Posts.on('validate', (post) => {
  if (!post.title) {
    throw new Error('Title is required')
  }
})

// This insertion works because 'title' is provided
await Posts.insert({ title: 'Hello, World!' })

// This insertion rejects due to the missing 'title'
await Posts.insert({ author: 'Joe' })
```

## Advanced Example with Zod

For more robust validation, you can integrate a library like [Zod](https://zod.dev) to define and enforce schemas. A dedicated `SchemaCollection` class acts as a wrapper around SignalDB's `Collection`, automatically validating items against a provided Zod schema. This approach ensures both runtime validation and compile-time type safety by inferring types directly from the schema.

```ts
import { Collection } from '@signaldb/core'
import type { BaseItem, CollectionOptions, DataAdapter } from '@signaldb/core'
import type { ZodSchema, infer as ZodInfer } from 'zod'

interface SchemaCollectionOptions<
  T extends ZodSchema<BaseItem<I>>,
  I,
  U = ZodInfer<T>,
> extends CollectionOptions<ZodInfer<T>, I, ZodInfer<T>, U> {
  schema: T,
}

class SchemaCollection<
  T extends ZodSchema<BaseItem<I>>,
  I = any,
  U = ZodInfer<T>,
> extends Collection<ZodInfer<T>, I, ZodInfer<T>, U> {
  private schema: T

  constructor(
    name: string,
    dataAdapter: DataAdapter,
    options: SchemaCollectionOptions<T, I, U>,
  ) {
    super(name, dataAdapter, options)
    this.schema = options.schema

    // Automatically validate each item against the Zod schema before saving
    this.on('validate', (item) => {
      this.schema.parse(item)
    })
  }
}
```

You can now create a collection with schema validation using `SchemaCollection`:

```ts
import { DefaultDataAdapter } from '@signaldb/core'
import { z } from 'zod'

const Posts = new SchemaCollection('posts', new DefaultDataAdapter(), {
  schema: z.object({
    title: z.string(),
    content: z.string(),
  }),
})

// This insertion is valid because it meets the schema requirements
await Posts.insert({ title: 'Hello, World!', content: 'This is a post content.' })

// This insertion rejects because the 'content' field is missing
await Posts.insert({ title: 'Hello, World!' })
```

## Validating per Operation

The [`validate`](/reference/core/collection/#events) event receives the item as it will be stored, but not which operation produces it. When inserts and updates have to follow different rules, for instance because an update must always set an `updated_at` field, or when removing an item has to be checked as well, listen to the operation-specific events instead.

| Event | Emitted by | Handler arguments |
| --- | --- | --- |
| `validate.insert` | `insert`, `insertMany` and an upsert that inserts | `(next)` |
| `validate.update` | `updateOne`, `updateMany` | `(next, previous, modifier)` |
| `validate.replace` | `replaceOne` | `(next, previous)` |
| `validate.remove` | `removeOne`, `removeMany` | `(previous)` |

`next` is the item as it will be stored, `previous` is the item as it is stored now, and `modifier` is the modifier of the update without `$setOnInsert`. Write operations that touch several items emit the event once per item, and validate every item before any of them is written. Throwing an error rejects the write, exactly like with `validate`.

```ts
import { Collection, DefaultDataAdapter } from '@signaldb/core'
import { z } from 'zod'

const PostInsertSchema = z.object({
  id: z.string(),
  title: z.string(),
})
const PostUpdateSchema = PostInsertSchema.extend({
  updatedAt: z.number(),
})

const Posts = new Collection('posts', new DefaultDataAdapter())

Posts.on('validate.insert', (next) => {
  PostInsertSchema.parse(next)
})
Posts.on('validate.update', (next, previous, modifier) => {
  PostUpdateSchema.parse(next)
  if (modifier.$set?.updatedAt == null) throw new Error('An update must set updatedAt')
})
Posts.on('validate.remove', (previous) => {
  if (previous.locked) throw new Error('Locked posts cannot be removed')
})
```

These events fire after `validate`, which keeps receiving the same items as before and is not emitted for removes. You can combine both, for instance a `validate` handler for the rules every stored item has to follow and `validate.update` for what only applies to updates.

To hand a validator the item as it is stored now, updates, replaces and removes read the affected items before writing them. This read only happens when a matching validation event has a listener. With a data adapter that answers asynchronously, like `AsyncDataAdapter` or `WorkerDataAdapter`, it costs one extra round trip per write. The read and the write are not atomic, so a write that runs concurrently can change the items in between.

## Additional Considerations

- **Error Management:** Because writes are asynchronous, a failed validation surfaces as a rejected promise. Await the write and catch it, or the failure ends up in an unhandled rejection instead of in front of the user.
- **Extensibility:** While the advanced example uses Zod, you can integrate other validation libraries in a similar manner by modifying the event handler.
- **Type-Safety:** Leveraging schema validation with a tool like Zod not only validates runtime data but also infers types, reducing redundancy in your type definitions.

By using SignalDB's built-in validation mechanism, you can maintain data integrity even in a flexible, schema-less environment, while still enjoying the benefits of custom validation rules and type safety.
