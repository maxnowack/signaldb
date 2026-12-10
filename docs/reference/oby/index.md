---
head:
- - link
  - rel: canonical
    href: https://signaldb.js.org/reference/oby/
- - meta
  - property: og:type
    content: article
- - meta
  - property: og:url
    content: https://signaldb.js.org/reference/oby/
- - meta
  - property: og:title
    content: '@signaldb/oby - SignalDB Reactivity Adapter for oby'
- - meta
  - property: og:description
    content: Discover how to integrate oby with SignalDB using the reactivity adapter for seamless reactive database integration.
- - meta
  - name: description
    content: Discover how to integrate oby with SignalDB using the reactivity adapter for seamless reactive database integration.
- - meta
  - name: keywords
    content: SignalDB, reactivity adapter, `oby`, JavaScript, TypeScript, integration guide, automatic cleanup, scope check, SignalDB plugin, real-time updates
---
# @signaldb/oby

## obyReactivityAdapter (`default`)

```js
import { Collection, DefaultDataAdapter } from '@signaldb/core'
import obyReactivityAdapter from '@signaldb/oby'
import { effect } from 'oby'

const posts = new Collection('posts', new DefaultDataAdapter(), {
  reactivity: obyReactivityAdapter,
})

effect(() => {
  console.log(posts.find({ author: 'John' }).count())
})
```

Reactivity adapter for usage with [oby](https://github.com/vobyjs/oby).
