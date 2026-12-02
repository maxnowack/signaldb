---
head:
- - link
  - rel: canonical
    href: https://signaldb.js.org/reference/angular/
- - meta
  - name: og:type
    content: article
- - meta
  - name: og:url
    content: https://signaldb.js.org/reference/angular/
- - meta
  - name: og:title
    content: '@signaldb/angular - SignalDB Reactivity Adapter for Angular Signals'
- - meta
  - name: og:description
    content: Discover how SignalDB integrates with Angular's signals to enhance reactivity and performance in Angular applications using the reactivity adapter.
- - meta
  - name: description
    content: Discover how SignalDB integrates with Angular's signals to enhance reactivity and performance in Angular applications using the reactivity adapter.
- - meta
  - name: keywords
    content: SignalDB, Angular, reactivity adapter, Angular signals, integration, performance, state management, real-time updates, JavaScript, TypeScript
---
# @signaldb/angular

## angularReactivityAdapter (`default`)

```js
import { Collection, DefaultDataAdapter } from '@signaldb/core'
import { effect } from '@angular/core'
import angularReactivityAdapter from '@signaldb/angular'

const posts = new Collection('posts', new DefaultDataAdapter(), {
  reactivity: angularReactivityAdapter,
})

effect((onCleanup) => {
  const cursor = posts.find({ author: 'John' })
  console.log(cursor.count())
  onCleanup(() => {
    cursor.cleanup()
  })
})
```

Reactivity adapter for usage with [Angular](https://angular.dev/).

The adapter requires Angular 17 or newer.

The adapter implements [reactive scope checking](/reference/core/createreactivityadapter/#isinscope-boolean-optional). A query is only reactive when it runs inside an Angular reactive context, such as an `effect()`, a `computed()` or a template. Outside of one, reactivity is turned off automatically, so you don't have to pass `{ reactive: false }` there. Read such a query with `{ async: true }` (e.g. `await <collection>.find({ ... }, { async: true }).fetch()`).

The API of Angular doesn't allow [automatic cleanup](/reference/core/createreactivityadapter/#ondispose-callback-void-dependency-dependency-optional). The function passed to `effect()` gets an `onCleanup` callback, which you can use to clean up the cursor (see the example above).

In Angular, the introduction of signals has revolutionized the way data changes are communicated within templates and other code components. Signals, in conjunction with SignalDB offer a seamless integration that enhances the reactivity and performance of Angular applications. SignalDB complements Angular's signal mechanism by providing a robust database solution that responds in real-time to data changes. When data in SignalDB changes, it can emit signals that Angular components can listen to, ensuring that the UI is always in sync with the underlying data. This integration not only simplifies state management but also optimizes performance by reducing unnecessary change detection cycles. Developers can leverage this synergy between Angular's signals and SignalDB to build more efficient, reactive, and user-friendly web applications.
