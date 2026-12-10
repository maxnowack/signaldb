import fs from 'fs/promises'
import { existsSync, readFileSync } from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { withMermaid } from 'vitepress-plugin-mermaid'
import llmstxt from 'vitepress-plugin-llms'
import type { HeadConfig, PageData, UserConfig } from 'vitepress'

const require = createRequire(import.meta.url)
const package_ = require('../../packages/base/core/package.json')

const siteUrl = 'https://signaldb.js.org'
const author = { '@type': 'Person', 'name': 'Max Nowack', 'url': 'https://nowack.dev' }

// The frozen v1 documentation, built into `docs/public/v1` by
// `npm run docs:build-v1` (see .scripts/build-v1-docs.js). It is not in the
// repository, so link to it only when it is actually there — otherwise every
// local docs build would carry a navigation entry that 404s.
const hasV1Documentation = existsSync(new URL('../public/v1', import.meta.url))

/**
 * Serves the v1 archive's directory indexes in the dev server.
 *
 * A static host resolves `/v1/` to `/v1/index.html` by itself, and the build
 * output relies on that. Vite does not do it for files under `public/`, so in
 * development every archive URL would fall through to VitePress' own SPA
 * handler and render a 404 instead.
 * @returns A Vite plugin that rewrites those requests.
 */
function serveV1DirectoryIndexes() {
  return {
    name: 'signaldb-v1-directory-indexes',
    configureServer(server: { middlewares: { use: (fn: (...args: any[]) => void) => void } }) {
      server.middlewares.use((request: { url?: string }, _response: unknown, next: () => void) => {
        const [pathname, query] = (request.url ?? '').split('?', 2)
        if (pathname === '/v1' || (pathname.startsWith('/v1/') && pathname.endsWith('/'))) {
          const base = pathname === '/v1' ? '/v1/' : pathname
          request.url = `${base}index.html${query ? `?${query}` : ''}`
        }
        next()
      })
    },
  }
}

/**
 * Builds an HTML string for redirecting to a specified URL.
 * @param to - The URL to redirect to.
 * @returns The HTML string for the redirect.
 */
function buildRedirectHtml(to: string) {
  return `<!DOCTYPE html><html><title>Redirecting...</title><meta http-equiv="refresh" content="0; url=${to}"><link rel="canonical" href="${siteUrl}${to}"><body><a href="${to}">Redirecting...</a></body></html>`
}

/**
 * Reads the meta description a page declares in its frontmatter `head`.
 * @param pageData - The page's data.
 * @returns The description, or `undefined` if the page declares none.
 */
function getPageDescription(pageData: PageData) {
  const head = (pageData.frontmatter.head ?? []) as HeadConfig[]
  const entry = head.find(([tag, attributes]) => tag === 'meta' && attributes.name === 'description')
  return entry?.[1].content
}

/**
 * Reads the first-level heading of the page served at a directory.
 * @param directory - The page's directory relative to the docs root, e.g. `reference/core/collection`.
 * @returns The heading, or `undefined` if no page is served there.
 */
function getPageHeading(directory: string) {
  const file = new URL(`../${directory}/index.md`, import.meta.url)
  if (!existsSync(file)) return
  return /^# (.+)$/m.exec(readFileSync(file, 'utf8'))?.[1].trim()
}

/**
 * Builds a `BreadcrumbList` from the home page down to a docs page, skipping
 * path segments that serve no page of their own.
 * @param pageData - The page's data.
 * @returns The JSON-LD object.
 */
function buildBreadcrumbs(pageData: PageData) {
  const segments = pageData.relativePath.replace(/\/?index\.md$/, '').split('/')
  const crumbs = [{ name: 'SignalDB', url: `${siteUrl}/` }]
  for (let depth = 1; depth <= segments.length; depth += 1) {
    const directory = segments.slice(0, depth).join('/')
    const isCurrentPage = depth === segments.length
    const name = getPageHeading(directory) ?? (isCurrentPage ? pageData.title : undefined)
    if (name) crumbs.push({ name, url: `${siteUrl}/${directory}/` })
  }
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    'itemListElement': crumbs.map((crumb, index) => ({
      '@type': 'ListItem',
      'position': index + 1,
      'name': crumb.name,
      'item': crumb.url,
    })),
  }
}

/**
 * Builds the schema.org data for a page: the software itself on the home page,
 * a `TechArticle` for every article and a `BreadcrumbList` for every other page.
 * @param pageData - The page's data.
 * @param title - The page's rendered title.
 * @returns The JSON-LD object.
 */
function buildStructuredData(pageData: PageData, title: string) {
  if (pageData.relativePath === 'index.md') {
    return {
      '@context': 'https://schema.org',
      '@type': 'SoftwareSourceCode',
      'name': 'SignalDB',
      'description': getPageDescription(pageData),
      'url': `${siteUrl}/`,
      'image': `${siteUrl}/og-image.png`,
      'codeRepository': 'https://github.com/maxnowack/signaldb',
      'programmingLanguage': ['TypeScript', 'JavaScript'],
      'runtimePlatform': ['Browser', 'Node.js', 'React Native'],
      'license': 'https://opensource.org/licenses/MIT',
      'version': package_.version,
      author,
    }
  }
  if (!pageData.filePath.startsWith('articles/')) return buildBreadcrumbs(pageData)
  const url = `${siteUrl}/${pageData.relativePath.replace(/index\.md$/, '')}`
  return {
    '@context': 'https://schema.org',
    '@type': 'TechArticle',
    'headline': pageData.title,
    'name': title,
    'description': getPageDescription(pageData),
    url,
    'mainEntityOfPage': url,
    'image': `${siteUrl}/og-image.png`,
    ...(pageData.lastUpdated && { dateModified: new Date(pageData.lastUpdated).toISOString() }),
    author,
    'publisher': author,
  }
}

// Pages that stay reachable from the navigation but are kept out of the search
// index: the changelogs only repeat the packages' CHANGELOG.md, and the
// adapters listed here are too thin to answer a search on their own.
const noindexPages = [
  /^changelog\//,
  /^reference\/(oby|reactively|sinuous|sjs)\//,
]

/**
 * Tells whether a page is kept out of the search index.
 * @param pagePath - The page's path relative to the site root, with or without a leading slash.
 * @returns `true` if the page carries `noindex` and is left out of the sitemap.
 */
function isNoindexPage(pagePath: string) {
  const normalizedPath = pagePath.replace(/^\//, '')
  return noindexPages.some(pattern => pattern.test(normalizedPath))
}

/**
 * Applies vitepress-plugin-mermaid without the global `Mermaid` component it
 * injects into the app entry. That static import pulls mermaid and every
 * diagram type into the preload list of every page, although only a few pages
 * have a diagram; the theme registers the component asynchronously instead.
 * @param config - The VitePress config.
 * @returns The config with mermaid support.
 */
function withLazyMermaid(config: UserConfig) {
  const result = withMermaid(config)
  const plugins = result.vite?.plugins ?? []
  for (const plugin of plugins) {
    if (plugin && typeof plugin === 'object' && 'name' in plugin && plugin.name === 'vite-plugin-mermaid') {
      delete plugin.transform
    }
  }
  return result
}

// https://vitepress.dev/reference/site-config
export default withLazyMermaid({
  vite: {
    plugins: [llmstxt(), serveV1DirectoryIndexes()],
  },
  title: 'SignalDB',
  description: 'A reactive local JavaScript database with a MongoDB-like interface, first-class TypeScript support and signal-based reactivity.',
  lastUpdated: true,

  themeConfig: {
    // https://vitepress.dev/reference/default-theme-config
    nav: [
      { text: 'Documentation', link: '/getting-started/' },
      { text: 'Reference', link: '/reference/' },
      {
        text: package_.version,
        items: [
          {
            text: 'Changelog',
            link: '/changelog/core/',
          },
          {
            text: 'Contributing',
            link: 'https://github.com/maxnowack/signaldb/blob/main/CONTRIBUTING.md',
          },
          // The archive is a separate site, so the click has to load it rather
          // than be routed inside this one, where `/v1/` is a 404. A `target`
          // is what makes the VitePress router leave a link alone.
          ...(hasV1Documentation
            ? [{ text: 'v1 documentation', link: '/v1/getting-started/', target: '_self' }]
            : []),
        ],
      },
    ],

    outline: {
      level: [2, 3],
    },

    sidebar: {
      '/': [
        {
          text: 'Documentation',
          collapsed: false,
          items: [
            { text: 'Getting Started', link: '/getting-started/' },
            { text: 'Core Concepts', link: '/core-concepts/' },
            { text: 'Querying Data', link: '/queries/' },
            { text: 'Full-Text Search', link: '/queries/full-text-search/' },
            { text: 'Data manipulation', link: '/data-manipulation/' },
            { text: 'Data Storage', link: '/data-persistence/' },
            { text: 'Schema Migrations', link: '/data-persistence/migrations/' },
            { text: 'Data Adapters', link: '/data-adapters/' },
            { text: 'Reactivity', link: '/reactivity/' },
            { text: 'Synchronization', link: '/sync/' },
            { text: 'Multiple Tabs', link: '/sync/multiple-tabs/' },
            { text: 'ORM', link: '/orm/' },
            { text: 'Relationships', link: '/relationships/' },
            { text: 'Developer Tools', link: '/devtools/' },
            { text: 'Schema Validation', link: '/schema-validation/' },
            { text: 'Upgrade to v2', link: '/upgrade/v2/' },
            { text: 'llms.txt', link: '/llms.txt' },
          ],
        },
        {
          text: 'Changelog',
          collapsed: true,
          items: [
            { text: '@signaldb/core', link: '/changelog/core/' },
            { text: '@signaldb/sync', link: '/changelog/sync/' },
            { text: '@signaldb/search', link: '/changelog/search/' },
            { text: '@signaldb/devtools', link: '/changelog/devtools/' },
            { text: '@signaldb/electron', link: '/changelog/electron/' },
            { text: '@signaldb/react', link: '/changelog/react/' },
            { text: '@signaldb/fs', link: '/changelog/fs/' },
            { text: '@signaldb/generic-fs', link: '/changelog/generic-fs/' },
            { text: '@signaldb/indexeddb', link: '/changelog/indexeddb/' },
            { text: '@signaldb/localstorage', link: '/changelog/localstorage/' },
            { text: '@signaldb/opfs', link: '/changelog/opfs/' },
            { text: '@signaldb/sqlite', link: '/changelog/sqlite/' },
            { text: '@signaldb/angular', link: '/changelog/angular/' },
            { text: '@signaldb/maverickjs', link: '/changelog/maverickjs/' },
            { text: '@signaldb/meteor', link: '/changelog/meteor/' },
            { text: '@signaldb/mobx', link: '/changelog/mobx/' },
            { text: '@signaldb/oby', link: '/changelog/oby/' },
            { text: '@signaldb/preact', link: '/changelog/preact/' },
            { text: '@signaldb/reactively', link: '/changelog/reactively/' },
            { text: '@signaldb/sinuous', link: '/changelog/sinuous/' },
            { text: '@signaldb/sjs', link: '/changelog/sjs/' },
            { text: '@signaldb/solid', link: '/changelog/solid/' },
            { text: '@signaldb/svelte', link: '/changelog/svelte/' },
            { text: '@signaldb/usignal', link: '/changelog/usignal/' },
            { text: '@signaldb/vue', link: '/changelog/vue/' },
          ],
        },
        {
          text: 'Guides',
          link: '/guides/',
          collapsed: false,
          items: [
            { text: 'Angular', link: '/guides/angular/' },
            { text: 'Electron', link: '/guides/electron/' },
            { text: 'React', link: '/guides/react/' },
            { text: 'React Native', link: '/guides/react-native/' },
            { text: 'Solid', link: '/guides/solid-js/' },
            { text: 'Svelte', link: '/guides/svelte/' },
            { text: 'Vue', link: '/guides/vue/' },
          ],
        },
        {
          text: 'Examples',
          collapsed: false,
          items: [
            { text: 'HTTP Replication', link: 'https://signaldb.js.org/examples/replication-http/' },
            { text: 'Appwrite', link: 'https://signaldb.js.org/examples/appwrite/' },
            { text: 'Firebase', link: 'https://signaldb.js.org/examples/firebase/' },
            { text: 'Supabase', link: 'https://signaldb.js.org/examples/supabase/' },
          ],
        },
        {
          text: 'Help',
          collapsed: false,
          items: [
            { text: 'Troubleshooting', link: '/troubleshooting/' },
            { text: 'Github Issues', link: 'https://github.com/maxnowack/signaldb/issues' },
            { text: 'Community', link: 'https://github.com/maxnowack/signaldb/discussions' },
            { text: 'Discord', link: 'https://discord.gg/qMvXKXxBTp' },
          ],
        },
        {
          text: 'Articles',
          collapsed: true,
          items: [
            { text: 'Local-First Software', link: '/local-first/' },
            { text: 'What Is a Sync Engine?', link: '/sync-engine/' },
            { text: 'Database Comparison', link: '/comparison/' },
            { text: 'SignalDB vs RxDB', link: '/signaldb-vs-rxdb/' },
            { text: 'SignalDB vs TanStack DB', link: '/signaldb-vs-tanstack-db/' },
            { text: 'SignalDB vs Dexie.js', link: '/signaldb-vs-dexie/' },
            { text: 'SignalDB vs PouchDB', link: '/signaldb-vs-pouchdb/' },
            { text: 'React Local Database', link: '/react-local-database/' },
            { text: 'Vue Database', link: '/vue-database/' },
            { text: 'Browser Storage', link: '/browser-storage/' },
            { text: 'Signals', link: '/signals/' },
            { text: 'Live Updates', link: '/live-updates/' },
            { text: 'Optimistic UI', link: '/optimistic-ui/' },
            { text: 'Real-Time Web Apps', link: '/real-time/' },
            { text: 'Offline-First', link: '/offline-first/' },
            { text: 'Reactive Databases', link: '/reactive-databases/' },
            { text: 'AWS Amplify', link: '/aws-amplify/' },
            { text: 'Firebase', link: '/firebase/' },
            { text: 'Supabase', link: '/supabase/' },
          ],
        },
      ],
      '/reference/': [
        {
          text: 'Base',
          items: [
            {
              text: '@signaldb/core',
              collapsed: true,
              items: [
                { text: 'Collection', link: '/reference/core/collection/' },
                { text: 'Cursor', link: '/reference/core/cursor/' },
                { text: 'AutoFetchCollection', link: '/reference/core/autofetchcollection/' },
                { text: 'reactiveTransaction', link: '/reference/core/reactivetransaction/' },
                { text: 'withPlugins', link: '/reference/core/withplugins/' },
                { text: 'DataAdapter', link: '/reference/core/dataadapter/' },
                { text: 'DefaultDataAdapter', link: '/reference/core/defaultdataadapter/' },
                { text: 'AsyncDataAdapter', link: '/reference/core/asyncdataadapter/' },
                { text: 'WorkerDataAdapter', link: '/reference/core/workerdataadapter/' },
                { text: 'AutoFetchDataAdapter', link: '/reference/core/autofetchdataadapter/' },
                { text: 'createStorageAdapter', link: '/reference/core/createstorageadapter/' },
                { text: 'createReactivityAdapter', link: '/reference/core/createreactivityadapter/' },
                { text: 'Utilities', link: '/reference/core/utilities/' },
              ],
            },
            {
              text: '@signaldb/sync',
              collapsed: true,
              items: [
                { text: 'SyncManager', link: '/reference/sync/' },
                { text: 'createSyncCoordinator', link: '/reference/sync/createsynccoordinator/' },
              ],
            },
            { text: '@signaldb/search', link: '/reference/search/' },
          ],
        },
        {
          text: 'Integrations',
          items: [
            { text: '@signaldb/electron', link: '/reference/electron/' },
            { text: '@signaldb/react', link: '/reference/react/' },
          ],
        },
        {
          text: 'Storage Adapters',
          items: [
            { text: '@signaldb/fs', link: '/reference/fs/' },
            { text: '@signaldb/generic-fs', link: '/reference/generic-fs/' },
            { text: '@signaldb/indexeddb', link: '/reference/indexeddb/' },
            { text: '@signaldb/localstorage', link: '/reference/localstorage/' },
            { text: '@signaldb/opfs', link: '/reference/opfs/' },
            { text: '@signaldb/sqlite', link: '/reference/sqlite/' },
          ],
        },
        {
          text: 'Reactivity Adapters',
          items: [
            { text: '@signaldb/angular', link: '/reference/angular/' },
            { text: '@signaldb/maverickjs', link: '/reference/maverickjs/' },
            { text: '@signaldb/meteor', link: '/reference/meteor/' },
            { text: '@signaldb/mobx', link: '/reference/mobx/' },
            { text: '@signaldb/oby', link: '/reference/oby/' },
            { text: '@signaldb/preact', link: '/reference/preact/' },
            { text: '@signaldb/reactively', link: '/reference/reactively/' },
            { text: '@signaldb/sinuous', link: '/reference/sinuous/' },
            { text: '@signaldb/sjs', link: '/reference/sjs/' },
            { text: '@signaldb/solid', link: '/reference/solid/' },
            { text: '@signaldb/svelte', link: '/reference/svelte/' },
            { text: '@signaldb/usignal', link: '/reference/usignal/' },
            { text: '@signaldb/vue', link: '/reference/vue/' },
          ],
        },
      ],
    },

    socialLinks: [
      { icon: 'github', link: 'https://github.com/maxnowack/signaldb' },
    ],

    search: {
      provider: 'local',
    },

    editLink: {
      pattern: 'https://github.com/maxnowack/signaldb/edit/main/docs/:path',
      text: 'Edit this page on GitHub',
    },

    footer: {
      message: 'Released under the MIT License.',
      copyright: 'Copyright © 2023-present <a href="https://nowack.dev" target="_blank" rel="noopener">Max Nowack</a>',
    },
  },

  rewrites: {
    'articles/:article.md': ':article/index.md',
  },

  head: [
    ['link', { rel: 'apple-touch-icon', sizes: '180x180', href: '/apple-touch-icon.png' }],
    ['link', { rel: 'icon', type: 'image/png', sizes: '32x32', href: '/favicon-32x32.png' }],
    ['link', { rel: 'icon', type: 'image/png', sizes: '16x16', href: '/favicon-16x16.png' }],
    ['link', { rel: 'manifest', href: '/site.webmanifest' }],
    ['link', { rel: 'mask-icon', href: '/safari-pinned-tab.svg', color: '#0367e9' }],
    ['meta', { name: 'msapplication-TileColor', content: '#0367e9' }],
    ['meta', { name: 'theme-color', content: '#ffffff' }],
    ['meta', { property: 'og:site_name', content: 'SignalDB' }],
    ['meta', { property: 'og:image', content: `${siteUrl}/og-image.png` }],
    ['meta', { property: 'og:image:width', content: '1200' }],
    ['meta', { property: 'og:image:height', content: '630' }],
    ['meta', { property: 'og:image:alt', content: 'SignalDB – Reactive Local-First JavaScript Database' }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
  ],

  sitemap: {
    hostname: siteUrl,
    lastmodDateOnly: true,
    transformItems(items) {
      const exclude = new Set([
        '/googlef8c159020eb311c9',
        '/examples',
        '/examples/appwrite',
        '/examples/firebase',
        '/examples/replication-http',
        '/examples/supabase',
        'integrations/',
      ])
      return items.filter(item => !exclude.has(item.url) && !isNoindexPage(item.url))
    },
  },

  transformHead({ pageData, title }) {
    if (isNoindexPage(pageData.relativePath)) {
      return [['meta', { name: 'robots', content: 'noindex, follow' }]]
    }
    const structuredData = buildStructuredData(pageData, title)
    if (!structuredData) return
    return [['script', { type: 'application/ld+json' }, JSON.stringify(structuredData)]]
  },

  buildEnd: async () => {
    const redirects = {
      '/collections.html': '/reference/core/collection/',
      '/collections/index.html': '/reference/core/collection/',
      '/core-concepts.html': '/core-concepts/',
      '/cursors.html': '/queries/',
      '/cursors/index.html': '/queries/',
      '/data-manipulation.html': '/data-manipulation/',
      '/data-persistence.html': '/data-persistence/',
      '/data-persistence/appwrite/index.html': '/sync/',
      '/data-persistence/file-system.html': '/reference/fs/',
      '/data-persistence/file-system/index.html': '/reference/fs/',
      '/data-persistence/firebase/index.html': '/sync/',
      '/data-persistence/local-storage.html': '/reference/localstorage/',
      '/data-persistence/local-storage/index.html': '/reference/localstorage/',
      '/data-persistence/opfs/index.html': '/reference/opfs/',
      '/data-persistence/other.html': '/data-persistence/',
      '/data-persistence/other/index.html': '/data-persistence/',
      '/data-persistence/rxdb/index.html': '/data-persistence/',
      '/data-persistence/supabase/index.html': '/sync/',
      '/examples/rxdb/index.html': '/sync/',
      '/upgrade/v1/index.html': '/upgrade/v2/',
      // Removed in v2 — the concepts they documented live on elsewhere.
      '/reference/core/combinepersistenceadapters/index.html': '/reference/core/createstorageadapter/',
      '/reference/core/createindex/index.html': '/reference/core/collection/',
      '/reference/core/createindexprovider/index.html': '/reference/core/collection/',
      '/reference/core/creatememoryadapter/index.html': '/reference/core/createstorageadapter/',
      '/getting-started.html': '/getting-started/',
      '/installation.html': '/installation/',
      '/integrations/index.html': '/guides/',
      '/integrations/react/index.html': '/guides/react/',
      '/queries.html': '/queries/',
      '/reactivity.html': '/reactivity/',
      '/reactivity/angular.html': '/reference/angular/',
      '/reactivity/angular/index.html': '/reference/angular/',
      '/reactivity/maverickjs.html': '/reference/maverickjs/',
      '/reactivity/maverickjs/index.html': '/reference/maverickjs/',
      '/reactivity/meteor-tracker.html': '/reference/meteor/',
      '/reactivity/meteor-tracker/index.html': '/reference/meteor/',
      '/reactivity/meteor/index.html': '/reference/meteor/',
      '/reactivity/mobx.html': '/reference/mobx/',
      '/reactivity/mobx/index.html': '/reference/mobx/',
      '/reactivity/oby.html': '/reference/oby/',
      '/reactivity/oby/index.html': '/reference/oby/',
      '/reactivity/other.html': '/reference/core/createreactivityadapter/',
      '/reactivity/other/index.html': '/reactivity/',
      '/reactivity/preact-signals.html': '/reference/preact/',
      '/reactivity/preact-signals/index.html': '/reference/preact/',
      '/reactivity/preact/index.html': '/reference/preact/',
      '/reactivity/reactively.html': '/reference/reactively/',
      '/reactivity/reactively/index.html': '/reference/reactively/',
      '/reactivity/s-js/index.html': '/reference/sjs/',
      '/reactivity/S.html': '/reference/sjs/',
      '/reactivity/S/index.html': '/reference/sjs/',
      '/reactivity/sinuous.html': '/reference/sinuous/',
      '/reactivity/sinuous/index.html': '/reference/sinuous/',
      '/reactivity/solidjs.html': '/reference/solid/',
      '/reactivity/solidjs/index.html': '/reference/solid/',
      '/reactivity/usignal.html': '/reference/usignal/',
      '/reactivity/usignal/index.html': '/reference/usignal/',
      '/reactivity/vue.html': '/reference/vue/',
      '/reactivity/vue/index.html': '/reference/vue/',
      '/reference/core/index.html': '/reference/',
      '/reference/core/createpersistenceadapter/index.html': '/reference/core/createstorageadapter/',
      '/replication.html': '/sync/',
      '/replication/appwrite/index.html': '/sync/',
      '/replication/firebase/index.html': '/sync/',
      '/replication/http/index.html': '/sync/',
      '/replication/index.html': '/sync/',
      '/replication/other/index.html': '/sync/',
      '/replication/rxdb.html': '/sync/',
      '/replication/rxdb/index.html': '/sync/',
      '/replication/supabase/index.html': '/sync/',
      '/sync/implementation': '/sync/',
      '/sync/reference/index.html': '/reference/sync/',
      '/todo-example/index.html': '/examples/appwrite/',
      '/troubleshooting.html': '/troubleshooting/',
    }

    for (const [from, to] of Object.entries(redirects)) {
      await fs.mkdir(path.dirname(`./docs/.vitepress/dist${from}`), { recursive: true })
      await fs.writeFile(`./docs/.vitepress/dist${from}`, buildRedirectHtml(to))
    }
  },
})
