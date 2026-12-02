# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [3.0.0] - 2026-12-02

### BREAKING CHANGES

* Dropped support for Angular 16. `@angular/core` 17 or newer is now required, because the scope check relies on `assertNotInReactiveContext`, which Angular 16 does not have. Angular 16 projects stay on `@signaldb/angular` 2.0.0.

### Added

* The adapter now implements `isInScope`. A query run outside an Angular reactive context (an `effect`, a `computed` or a template) is no longer reactive, so it no longer leaves behind a dependency that nothing ever cleans up, and you no longer have to pass `{ reactive: false }` to it. Read such a query with `{ async: true }`, since a synchronous read outside a reactive context now logs the `Cursor.depend()` warning.
* New `effect` export, a drop-in replacement for Angular's `effect()` that cleans up the queries run in it automatically, before the effect runs again and when it is destroyed. Import it from `@signaldb/angular` instead of `@angular/core` and drop the manual `cursor.cleanup()` calls. Its `onCleanup` can be called any number of times on every supported Angular version, while Angular 17 and 18 keep only the last function registered with their own `onCleanup`. Queries run in Angular's own `effect()`, in a `computed()` or in a template still need `cursor.cleanup()`.

## [2.0.0] - 2026-10-27

### Added

* Accepts `@signaldb/core` v2 as a peer dependency, in addition to 1.x.

## [1.0.6] - 2026-04-10

### Added

* Added support for Angular 21.

## [1.0.5] - 2025-07-17

### Added

* Added support for Angular 20.

## [1.0.4] - 2024-12-16
