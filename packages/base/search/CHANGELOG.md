# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.1.0] - 2026-12-02

### Added

* First release. The `search` plugin keeps a search index of your choice (FlexSearch, MiniSearch, uFuzzy or any other library, connected with `createSearchAdapter`) in sync with a collection, and adds `search()` and `rebuildSearchIndex()` to it. Install it with `withPlugins` from `@signaldb/core`. Searches are reactive, return items most relevant first, and work with every data adapter. See https://signaldb.js.org/queries/full-text-search/.
