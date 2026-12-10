---
title: 'Angular Signals: Reactivity Adapter for Angular'
head:
- - link
  - rel: canonical
    href: https://signaldb.js.org/reference/angular/
- - meta
  - property: og:type
    content: article
- - meta
  - property: og:url
    content: https://signaldb.js.org/reference/angular/
- - meta
  - property: og:title
    content: 'Angular Signals: Reactivity Adapter for Angular | SignalDB'
- - meta
  - property: og:description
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
import angularReactivityAdapter, { effect } from '@signaldb/angular'

const posts = new Collection('posts', new DefaultDataAdapter(), {
  reactivity: angularReactivityAdapter,
})

effect(() => {
  console.log(posts.find({ author: 'John' }).count())
})
```

Reactivity adapter for usage with [Angular](https://angular.dev/).

The adapter requires Angular 17 or newer.

The adapter implements [reactive scope checking](/reference/core/createreactivityadapter/#isinscope-boolean-optional). A query is only reactive when it runs inside an Angular reactive context, such as an `effect()`, a `computed()` or a template. Outside of one, reactivity is turned off automatically, so you don't have to pass `{ reactive: false }` there. Read such a query with `{ async: true }` (e.g. `await <collection>.find({ ... }, { async: true }).fetch()`).

Angular's own API doesn't allow [automatic cleanup](/reference/core/createreactivityadapter/#ondispose-callback-void-dependency-dependency-optional). Run your queries in the [`effect`](#effect-effectfunction-options) exported by `@signaldb/angular` to have them cleaned up automatically. A query that runs anywhere else, in Angular's own `effect()`, in a `computed()` or in a template, has to be cleaned up manually with [`cursor.cleanup()`](/reference/core/cursor/#cleanup), for example in the `onCleanup` callback of Angular's `effect()`.

## `effect(effectFunction, options?)`

```js
import { effect } from '@signaldb/angular'

const effectRef = effect((onCleanup) => {
  console.log(posts.find({ author: 'John' }).count())
  onCleanup(() => {
    // your own cleanup
  })
}, { injector })
```

A drop-in replacement for Angular's [`effect()`](https://angular.dev/api/core/effect) that takes the same arguments and returns the same `EffectRef`. The queries that run in it are cleaned up automatically before the effect runs again and when it is destroyed, so you don't have to call `cursor.cleanup()`.

* `effectFunction` receives an `onCleanup` function. You can call it any number of times, and every function you register runs. This also holds on Angular 17 and 18, where Angular's own `onCleanup` keeps only the last function.
* `options` are passed on to Angular's `effect()` unchanged.

Only the queries the effect function runs itself are cleaned up with it. A query inside a `computed()` that the effect reads belongs to that `computed()`, which can outlive a single run of the effect, so it is left alone and needs a manual `cursor.cleanup()`.

In Angular, the introduction of signals has revolutionized the way data changes are communicated within templates and other code components. Signals, in conjunction with SignalDB offer a seamless integration that enhances the reactivity and performance of Angular applications. SignalDB complements Angular's signal mechanism by providing a robust database solution that responds in real-time to data changes. When data in SignalDB changes, it can emit signals that Angular components can listen to, ensuring that the UI is always in sync with the underlying data. This integration not only simplifies state management but also optimizes performance by reducing unnecessary change detection cycles. Developers can leverage this synergy between Angular's signals and SignalDB to build more efficient, reactive, and user-friendly web applications.
