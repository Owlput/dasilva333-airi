import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { cwd, env } from 'node:process'

import VueI18n from '@intlify/unplugin-vue-i18n/vite'
import ts6 from '@typescript/typescript6'
import Vue from '@vitejs/plugin-vue'
import Unocss from 'unocss/vite'
import Info from 'unplugin-info/vite'
import VueRouter from 'unplugin-vue-router/vite'
import Yaml from 'unplugin-yaml/vite'
import Layouts from 'vite-plugin-vue-layouts'
import VueMacros from 'vue-macros/vite'

import { Download } from '@proj-airi/unplugin-fetch/vite'
import { DownloadLive2DSDK } from '@proj-airi/unplugin-live2d-sdk/vite'
import { createS3Provider, WarpDrivePlugin } from '@proj-airi/vite-plugin-warpdrive'
import { registerTS } from '@vue/compiler-sfc'
import { LFS, SpaceCard } from 'hfup/vite'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

// NOTICE: the `vue` package registers compiler-sfc's TS loader as `require('typescript')`,
// but TypeScript 7 no longer ships the JS compiler API that SFC imported-type resolution
// needs (`ts.findConfigFile` crashes under vite 8 builds). Re-register the loader with the
// full-API TypeScript 6 copy (the same one vue-tsc routes through internally).
registerTS(() => ts6 as unknown as typeof import('typescript'))

/**
 * Helper to retry an async function multiple times with optional backoff.
 */
async function withRetry<T>(fn: () => Promise<T>, retries = 3, delay = 1000): Promise<T> {
  try {
    return await fn()
  }
  catch (error) {
    if (retries <= 0)
      throw error
    console.warn(`[Retry] Action failed, retrying in ${delay}ms... (${retries} retries left)`)
    await new Promise(resolve => setTimeout(resolve, delay))
    return withRetry(fn, retries - 1, delay * 2)
  }
}

/**
 * Wraps a Vite plugin's configResolved hook to make it resilient to failures.
 * If the hook fails (e.g. download error), it will retry and ultimately let the build proceed.
 */
function resilient(plugin: any) {
  const originalHook = plugin.configResolved
  if (!originalHook)
    return plugin

  plugin.configResolved = async (config: any) => {
    try {
      await withRetry(() => originalHook.call(plugin, config), 3, 2000)
    }
    catch (error: any) {
      console.error(`[ResilientPlugin] ${plugin.name} failed after all retries:`, error.message)
      console.warn(`[ResilientPlugin] Proceeding without ${plugin.name} assets.`)
    }
  }
  return plugin
}

/**
 * Keeps provider-plugin code out of the service-worker precache.
 *
 * NOTICE: workbox precache fetches every listed file the moment the worker
 * installs, so a first-time visitor would download all provider, engine and
 * inference-package code even if they never load one — the on-demand contract
 * of `packages/stage-ui/src/libs/inference/catalogue.ts` would be a network
 * fiction. This walks the finished bundle instead: a chunk that contains a
 * module from `plugins/provider-*` or `plugins/inference-*` is a root, and
 * everything the app shell can only reach by passing through a root is
 * inference-only code. Roots and their exclusive descendants go to
 * `globIgnores`; shared code (stores, UI, i18n) is reachable without ever
 * crossing a root, so it stays precached.
 *
 * String assets (worker bundles, wasm emitted as files) follow the code that
 * names them: an asset referenced only by excluded files is itself excluded,
 * to a fixed point. The excluded paths are also given a `CacheFirst` runtime
 * route so a returning user keeps them offline-cache instead of re-downloading
 * the engine plumbing every session.
 */
function InferencePrecacheBarrier(excludedFileNames: string[]) {
  const providerModule = /[\\/]plugins[\\/](?:provider|inference)-[^\\/]+[\\/]/

  return {
    name: 'inference-precache-barrier',
    apply: 'build' as const,
    enforce: 'post' as const,
    generateBundle(_options: any, bundle: Record<string, any>) {
      interface TextFile {
        name: string
        text: string
        edges?: string[]
        isEntry?: boolean
        isProvider?: boolean
      }

      const chunks: TextFile[] = []
      const assets: TextFile[] = []
      // Binary assets (wasm) have no text to scan for outgoing references,
      // but they are still reference targets and can be dropped.
      const binaryAssets: string[] = []
      const sizes = new Map<string, number>()

      for (const item of Object.values(bundle)) {
        if (item.type === 'chunk') {
          chunks.push({
            name: item.fileName,
            text: item.code,
            edges: [
              ...item.imports,
              ...item.dynamicImports,
            ],
            isEntry: item.isEntry,
            isProvider: Object.keys(item.modules).some((id: string) => providerModule.test(id)),
          })
          sizes.set(item.fileName, item.code.length)
        }
        else if (typeof item.source === 'string') {
          assets.push({ name: item.fileName, text: item.source })
          sizes.set(item.fileName, item.source.length)
        }
        else {
          binaryAssets.push(item.fileName)
          sizes.set(item.fileName, (item.source as Uint8Array).byteLength)
        }
      }

      const byName = new Map<string, TextFile>()
      for (const file of [
        ...chunks,
        ...assets,
      ])
        byName.set(file.name, file)

      // BFS from the HTML entries, treating provider roots as walls: any
      // chunk reachable without entering one is shell-side code.
      const roots = new Set(chunks.filter(chunk => chunk.isProvider).map(chunk => chunk.name))
      const entries = new Set(chunks.filter(chunk => chunk.isEntry).map(chunk => chunk.name))
      for (const entry of [...roots]) {
        if (entries.has(entry))
          console.error(`[inference-precache-barrier] provider code reached the boot chunk ${entry}; on-demand loading is broken upstream of this plugin`)
      }
      const reachable = new Set<string>(entries)
      const queue = [...entries]
      while (queue.length > 0) {
        const current = queue.pop()!
        for (const next of byName.get(current)?.edges ?? []) {
          if (roots.has(next) || reachable.has(next))
            continue
          reachable.add(next)
          queue.push(next)
        }
      }

      const excluded = new Set(chunks.filter(chunk => !reachable.has(chunk.name)).map(chunk => chunk.name))

      // One pass builds the asset reference index (asset name -> files whose
      // text names it); the fixed point then runs on the index, not the code.
      const assetNames = [
        ...assets.map(asset => asset.name),
        ...binaryAssets,
      ]
      if (assetNames.length > 0) {
        // An empty alternation would match at every position; skip the scan.
        const assetPattern = new RegExp(assetNames.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g')
        const referencedBy = new Map<string, Set<string>>(assetNames.map(name => [
          name,
          new Set<string>(),
        ]))
        for (const file of byName.values()) {
          for (const match of file.text.matchAll(assetPattern)) {
            if (match[0] !== file.name)
              referencedBy.get(match[0])?.add(file.name)
          }
        }

        // Excluded iff some excluded file names it and no kept file does.
        // Repeat until stable so a worker asset pulls in the wasm it references.
        let moved = true
        while (moved) {
          moved = false
          for (const name of assetNames) {
            if (excluded.has(name))
              continue
            const refs = referencedBy.get(name)
            if (!refs || refs.size === 0)
              continue
            const allRefsExcluded = [...refs].every(ref => excluded.has(ref))
            if (allRefsExcluded) {
              excluded.add(name)
              moved = true
            }
          }
        }
      }

      excludedFileNames.push(...[...excluded].sort())
      if (env.INFERENCE_PRECACHE_DEBUG === '1') {
        for (const name of excludedFileNames)
          console.log(`[inference-precache-barrier] excluded ${name}`)
      }
      const bytes = [...excluded].reduce((sum, name) => sum + (sizes.get(name) ?? 0), 0)
      console.log(`[inference-precache-barrier] ${(bytes / 1024 / 1024).toFixed(1)} MB in ${excluded.size} files kept out of the precache`)
    },
  }
}

/** Escape bundle file names into one self-contained RegExp for workbox. */
function workboxPatternFor(fileNames: string[]) {
  const escaped = fileNames.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(`/(?:${escaped.join('|')})$`)
}

/**
 * Spawns a local loopback callback server on port 8976 during Vite dev
 * so that Cloudflare OAuth PKCE redirects succeed and message the web client.
 */
function cloudflareOAuthBridgePlugin() {
  let server: any = null
  return {
    name: 'vite-plugin-cloudflare-oauth-bridge',
    configureServer() {
      import('node:http').then(({ createServer }) => {
        if (server)
          return
        server = createServer((req, res) => {
          const url = new URL(req.url || '/', 'http://localhost:8976')
          if (url.pathname === '/oauth/callback') {
            const code = url.searchParams.get('code')
            const state = url.searchParams.get('state')
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
            res.end(`
              <!DOCTYPE html>
              <html>
              <head>
                <meta charset="UTF-8">
                <meta name="viewport" content="width=device-width, initial-scale=1.0">
                <title>Cloudflare Authorization</title>
                <style>
                  body {
                    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
                    text-align: center;
                    padding: 40px 20px;
                    background: #0f172a;
                    color: #f8fafc;
                    margin: 0;
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    justify-content: center;
                    min-height: 80vh;
                  }
                  .card {
                    background: rgba(30, 41, 59, 0.8);
                    border: 1px solid rgba(255, 255, 255, 0.1);
                    border-radius: 16px;
                    padding: 32px 24px;
                    max-width: 400px;
                    box-shadow: 0 10px 25px rgba(0,0,0,0.5);
                  }
                  .btn {
                    display: inline-block;
                    margin-top: 20px;
                    padding: 12px 28px;
                    background: #0284c7;
                    color: white;
                    text-decoration: none;
                    font-weight: 600;
                    border-radius: 8px;
                    cursor: pointer;
                    border: none;
                    font-size: 1rem;
                  }
                  .countdown {
                    color: #38bdf8;
                    font-weight: bold;
                    font-size: 1.1rem;
                  }
                </style>
              </head>
              <body>
                <div class="card">
                  <div style="font-size: 3rem; margin-bottom: 0.5rem;">🎉</div>
                  <h2 style="margin: 0 0 8px 0; color: #38bdf8;">Authorization Successful</h2>
                  <p style="color: #94a3b8; margin: 0 0 16px 0;">Returning to AIRI...</p>
                  <p style="font-size: 0.9rem; color: #cbd5e1;">Window will close automatically in <span class="countdown" id="timer">5</span>s</p>
                  <button class="btn" id="closeBtn" onclick="closeOrReturn()">Return to AIRI</button>
                </div>
                <script>
                  const code = ${JSON.stringify(code)};
                  const state = ${JSON.stringify(state)};

                  // Broadcast credentials to app
                  try {
                    if (window.opener) {
                      window.opener.postMessage({ type: 'CLOUDFLARE_OAUTH_CODE', code, state }, '*');
                      window.opener.postMessage({ type: 'CLOUDFLARE_AUTH_CALLBACK', code, state }, '*');
                    }
                    if (typeof BroadcastChannel !== 'undefined') {
                      new BroadcastChannel('airi_cf_oauth_channel').postMessage({ type: 'CLOUDFLARE_OAUTH_CODE', code, state });
                    }
                    localStorage.setItem('airi_cf_oauth_callback', JSON.stringify({ code, state, timestamp: Date.now() }));
                  } catch (e) {}

                  function closeOrReturn() {
                    try { window.close(); } catch (e) {}
                    if (window.history.length > 1) {
                      window.history.back();
                    } else {
                      window.location.href = '/';
                    }
                  }

                  let remaining = 5;
                  const timerEl = document.getElementById('timer');
                  const interval = setInterval(() => {
                    remaining--;
                    if (timerEl) timerEl.textContent = remaining;
                    if (remaining <= 0) {
                      clearInterval(interval);
                      closeOrReturn();
                    }
                  }, 1000);
                </script>
              </body>
              </html>
            `)
          }
          else {
            res.writeHead(404)
            res.end('Not Found')
          }
        })
        server.on('error', (err: any) => {
          if (err.code !== 'EADDRINUSE') {
            console.warn('[CloudflareOAuthBridge] Server error:', err.message)
          }
        })
        server.listen(8976, '127.0.0.1', () => {
          console.info('✓ Cloudflare OAuth Bridge listening on http://localhost:8976/oauth/callback')
        })
      })
    },
    closeBundle() {
      if (server) {
        server.close()
        server = null
      }
    },
  }
}

const stageUIAssetsRoot = resolve(join(import.meta.dirname, '..', '..', 'packages', 'stage-ui', 'src', 'assets'))
const sharedCacheDir = resolve(join(import.meta.dirname, '..', '..', '.cache'))

// Filled by InferencePrecacheBarrier at bundle time, read by the PWA hooks below.
const inferencePrecacheDrops: string[] = []

export default defineConfig({
  base: env.BASE_URL || '/',
  optimizeDeps: {
    esbuildOptions: { target: 'esnext' },
    include: [
      'uncrypto',
      'jszip',
      'node-vibrant',
      'node-vibrant/browser',
      '@pixiv/three-vrm',
    ],
    exclude: [
      // Internal Packages
      '@proj-airi/stage-ui/*',

      // Every inference plugin spawns its own worker with
      // `new Worker(new URL('./worker.ts', import.meta.url))`. Pre-bundled, that
      // rewrite points into `.vite/deps/`, where there is no worker: the engine
      // hangs on its first request with no error. Served from source, the URL is
      // the emitted chunk.
      '@proj-airi/inference-kokoro',
      '@proj-airi/inference-needle',
      '@proj-airi/inference-onnxruntime',
      '@proj-airi/inference-transformers',
      '@proj-airi/inference-web-llm',
      '@proj-airi/inference-web-rwkv',

      // wasm-bindgen package: esbuild's dep pre-bundle mangles the wasm glue
      // (Firefox: NS_ERROR_CORRUPTED_CONTENT on the optimized module), which
      // kills the web-rwkv worker before it registers its load handler. Serve
      // the original ESM so the `?url` wasm asset resolves correctly.
      '@cryscan/web-rwkv-wasm',

      // Static Assets: Models, Images, etc.
      'public/assets/*',

      // Live2D SDK
      '@framework/live2dcubismframework',
      '@framework/math/cubismmatrix44',
      '@framework/type/csmvector',
      '@framework/math/cubismviewmatrix',
      '@framework/cubismdefaultparameterid',
      '@framework/cubismmodelsettingjson',
      '@framework/effect/cubismbreath',
      '@framework/effect/cubismeyeblink',
      '@framework/model/cubismusermodel',
      '@framework/motion/acubismmotion',
      '@framework/motion/cubismmotionqueuemanager',
      '@framework/type/csmmap',
      '@framework/utils/cubismdebug',
      '@framework/model/cubismmoc',
    ],
  },
  resolve: {
    alias: {
      '@proj-airi/server-sdk': resolve(join(import.meta.dirname, '..', '..', 'packages', 'server-sdk', 'src')),
      // Headless DSL runtime ships TS source only (no build step); alias to source for dev HMR.
      '@proj-airi/live2d-runtime': resolve(join(import.meta.dirname, '..', '..', 'packages', 'live2d-runtime', 'src')),
      '@proj-airi/i18n': resolve(join(import.meta.dirname, '..', '..', 'packages', 'i18n', 'src')),
      '@proj-airi/stage-ui': resolve(join(import.meta.dirname, '..', '..', 'packages', 'stage-ui', 'src')),
      '@proj-airi/stage-pages': resolve(join(import.meta.dirname, '..', '..', 'packages', 'stage-pages', 'src')),
      '@proj-airi/stage-shared': resolve(join(import.meta.dirname, '..', '..', 'packages', 'stage-shared', 'src')),
      '@proj-airi/inference-sdk': resolve(join(import.meta.dirname, '..', '..', 'packages', 'inference-sdk', 'src')),
      '@proj-airi/provider-local': resolve(join(import.meta.dirname, '..', '..', 'plugins', 'provider-local', 'src')),
      '@proj-airi/provider-online': resolve(join(import.meta.dirname, '..', '..', 'plugins', 'provider-online', 'src')),
      // NOTICE: the prefix alias below rewrites `…/models` to `src/models`; the file is
      // `src/kokoro/models.ts`, so the subpath has to be named first.
      '@proj-airi/inference-kokoro/models': resolve(join(import.meta.dirname, '..', '..', 'plugins', 'inference-kokoro', 'src', 'kokoro', 'models.ts')),
      '@proj-airi/inference-kokoro': resolve(join(import.meta.dirname, '..', '..', 'plugins', 'inference-kokoro', 'src')),
      '@proj-airi/inference-needle': resolve(join(import.meta.dirname, '..', '..', 'plugins', 'inference-needle', 'src')),
      '@proj-airi/inference-onnxruntime': resolve(join(import.meta.dirname, '..', '..', 'plugins', 'inference-onnxruntime', 'src')),
      '@proj-airi/inference-transformers': resolve(join(import.meta.dirname, '..', '..', 'plugins', 'inference-transformers', 'src')),
      '@proj-airi/inference-web-llm': resolve(join(import.meta.dirname, '..', '..', 'plugins', 'inference-web-llm', 'src')),
      '@proj-airi/inference-web-rwkv': resolve(join(import.meta.dirname, '..', '..', 'plugins', 'inference-web-rwkv', 'src')),
      '@proj-airi/vad': resolve(join(import.meta.dirname, '..', '..', 'packages', 'vad', 'src')),
      '@proj-airi/stage-layouts': resolve(join(import.meta.dirname, '..', '..', 'packages', 'stage-layouts', 'src')),
      '@proj-airi/electron-vueuse': resolve(join(import.meta.dirname, '..', '..', 'packages', 'electron-vueuse', 'src')),
      // The RFC 0002 machinery for the dev driver host (redesign v24): source packages, aliased like the rest.
      // NOTICE: same ordering law as kokoro above — the exact manifest and the non-uniform testing subpaths
      // must be named before the prefix entries that would rewrite them.
      '@proj-airi/model-driver-live2d/airi_plugin_manifest.json': resolve(join(import.meta.dirname, '..', '..', 'packages', 'model-driver-live2d', 'airi_plugin_manifest.json')),
      '@proj-airi/model-driver-vrm/airi_plugin_manifest.json': resolve(join(import.meta.dirname, '..', '..', 'packages', 'model-driver-vrm', 'airi_plugin_manifest.json')),
      '@proj-airi/model-driver-mmd/airi_plugin_manifest.json': resolve(join(import.meta.dirname, '..', '..', 'packages', 'model-driver-mmd', 'airi_plugin_manifest.json')),
      '@proj-airi/model-driver-spine/airi_plugin_manifest.json': resolve(join(import.meta.dirname, '..', '..', 'packages', 'model-driver-spine', 'airi_plugin_manifest.json')),
      '@proj-airi/stage-renderer-sdk/testing/components': resolve(join(import.meta.dirname, '..', '..', 'packages', 'stage-renderer-sdk', 'src', 'host', 'testing', 'stub-modules.ts')),
      '@proj-airi/stage-renderer-sdk/testing': resolve(join(import.meta.dirname, '..', '..', 'packages', 'stage-renderer-sdk', 'src', 'host', 'testing', 'index.ts')),
      '@proj-airi/stage-renderer-sdk/host': resolve(join(import.meta.dirname, '..', '..', 'packages', 'stage-renderer-sdk', 'src', 'host', 'index.ts')),
      '@proj-airi/stage-renderer-sdk': resolve(join(import.meta.dirname, '..', '..', 'packages', 'stage-renderer-sdk', 'src')),
      '@proj-airi/model-driver-live2d': resolve(join(import.meta.dirname, '..', '..', 'packages', 'model-driver-live2d', 'src')),
      '@proj-airi/model-driver-vrm': resolve(join(import.meta.dirname, '..', '..', 'packages', 'model-driver-vrm', 'src')),
      '@proj-airi/model-driver-mmd': resolve(join(import.meta.dirname, '..', '..', 'packages', 'model-driver-mmd', 'src')),
      '@proj-airi/model-driver-spine': resolve(join(import.meta.dirname, '..', '..', 'packages', 'model-driver-spine', 'src')),
    },
  },
  server: {
    fs: {
      strict: false,
    },
    proxy: {
      '/api/cf-oauth-token': {
        target: 'https://dash.cloudflare.com',
        changeOrigin: true,
        rewrite: () => '/oauth2/token',
      },
      '/api/cloudflare': {
        target: 'https://api.cloudflare.com/client/v4',
        changeOrigin: true,
        rewrite: path => path.replace(/^\/api\/cloudflare/, ''),
      },
      '/cors-proxy': {
        target: 'https://airi-cors-proxy.r1ch4rd.workers.dev',
        changeOrigin: true,
      },
      // Handover P5 served lane: apps/server's plugin tree, mounted at
      // /api/plugins (default port 3000). Without the server running, the
      // source keeps its empty tree — never a boot error (§7.2).
      '/api/plugins': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: true,
      },
    },
    warmup: {
      clientFiles: [
        `${resolve(join(import.meta.dirname, '..', '..', 'packages', 'stage-ui', 'src'))}/*.vue`,
        `${resolve(join(import.meta.dirname, '..', '..', 'packages', 'stage-pages', 'src'))}/*.vue`,
      ],
    },
  },
  build: {
    target: 'esnext',
    sourcemap: process.env.SOURCE_MAP === 'true',
  },
  worker: {
    format: 'es',
    rollupOptions: {
      output: {
        inlineDynamicImports: false,
      },
    },
  },

  plugins: [
    Info(),

    Yaml(),

    VueMacros({
      plugins: {
        vue: Vue({
          include: [/\.vue$/, /\.md$/],
          // NOTICE: @vue/compiler-sfc falls back to `typescript`'s ts.sys for resolving
          // imported SFC types; that path no longer works under TypeScript 7, so hand it
          // an explicit fs adapter.
          script: {
            fs: {
              fileExists: (file: string) => existsSync(file),
              readFile: (file: string) => readFileSync(file, 'utf-8'),
              realpath: (file: string) => realpathSync(file),
            },
          },
          template: {
            compilerOptions: {
              isCustomElement: (tag: string) => tag.startsWith('Tres') && tag !== 'TresCanvas',
            },
          },
        }),
        vueJsx: false,
      },
      betterDefine: false,
    }),

    // https://github.com/posva/unplugin-vue-router
    VueRouter({
      extensions: ['.vue', '.md'],
      dts: resolve(import.meta.dirname, 'src/typed-router.d.ts'),
      importMode: 'async',
      routesFolder: [
        resolve(import.meta.dirname, 'src', 'pages'),
        resolve(import.meta.dirname, '..', '..', 'packages', 'stage-pages', 'src', 'pages'),
      ],
      exclude: ['**/components/**'],
    }),

    // https://github.com/JohnCampionJr/vite-plugin-vue-layouts
    Layouts({
      layoutsDirs: [
        resolve(import.meta.dirname, 'src', 'layouts'),
        resolve(import.meta.dirname, '..', '..', 'packages', 'stage-layouts', 'src', 'layouts'),
      ],
    }),

    cloudflareOAuthBridgePlugin(),

    // https://github.com/antfu/unocss
    // see uno.config.ts for config
    Unocss(),

    // Must run before the PWA plugin writes its manifest: it fills the drop list.
    InferencePrecacheBarrier(inferencePrecacheDrops),

    // https://github.com/antfu/vite-plugin-pwa
    ...(env.TARGET_HUGGINGFACE_SPACE
      ? []
      : [
          VitePWA({
            registerType: 'autoUpdate',
            includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
            manifest: {
              name: 'AIRI',
              short_name: 'AIRI',
              icons: [
                {
                  src: '/web-app-manifest-192x192.png',
                  sizes: '192x192',
                  type: 'image/png',
                },
                {
                  src: '/web-app-manifest-512x512.png',
                  sizes: '512x512',
                  type: 'image/png',
                },
                {
                  purpose: 'maskable',
                  sizes: '192x192',
                  src: '/maskable_icon_x192.png',
                  type: 'image/png',
                },
                {
                  purpose: 'maskable',
                  sizes: '512x512',
                  src: '/maskable_icon_x512.png',
                  type: 'image/png',
                },
              ],
            },
            workbox: {
              maximumFileSizeToCacheInBytes: 64 * 1024 * 1024,
              navigateFallbackDenylist: [
                /^\/docs\//,
                /^\/ui\//,
                /^\/remote-assets\//,
                /^\/api\//,
              ],
            },
            integration: {
            // Runs right before workbox builds: the barrier plugin has filled
            // its drop list by then (generateBundle precedes closeBundle).
              beforeBuildServiceWorker: (options) => {
                options.workbox.globIgnores = [
                  ...(options.workbox.globIgnores ?? []),
                  ...inferencePrecacheDrops,
                ]
                if (inferencePrecacheDrops.length > 0) {
                  options.workbox.runtimeCaching = [
                    ...(options.workbox.runtimeCaching ?? []),
                    {
                    // Hashed file names are immutable; cache once on first use
                    // so the engine plumbing is not re-downloaded every session.
                      urlPattern: workboxPatternFor(inferencePrecacheDrops),
                      handler: 'CacheFirst',
                      options: {
                        cacheName: 'inference-chunks',
                        expiration: { maxEntries: 400, maxAgeSeconds: 60 * 60 * 24 * 180 },
                      },
                    },
                  ]
                }
              },
            },
          }),
        ]),

    // https://github.com/intlify/bundle-tools/tree/main/packages/unplugin-vue-i18n
    VueI18n({
      runtimeOnly: true,
      compositionOnly: true,
      fullInstall: true,
    }),

    // https://github.com/webfansplz/vite-plugin-vue-devtools
    // VueDevTools(),

    ...(!process.env.SKIP_DOWNLOADS
      ? [
          resilient(DownloadLive2DSDK()),
          resilient(Download('https://dist.ayaka.moe/live2d-models/hiyori_free_zh.zip', 'hiyori_free_zh.zip', 'live2d/models', { parentDir: stageUIAssetsRoot, cacheDir: sharedCacheDir })),
          resilient(Download('https://dist.ayaka.moe/live2d-models/hiyori_pro_zh.zip', 'hiyori_pro_zh.zip', 'live2d/models', { parentDir: stageUIAssetsRoot, cacheDir: sharedCacheDir })),
          resilient(Download('https://dist.ayaka.moe/vrm-models/VRoid-Hub/AvatarSample-A/AvatarSample_A.vrm', 'AvatarSample_A.vrm', 'vrm/models/AvatarSample-A', { parentDir: stageUIAssetsRoot, cacheDir: sharedCacheDir })),
          resilient(Download('https://dist.ayaka.moe/vrm-models/VRoid-Hub/AvatarSample-B/AvatarSample_B.vrm', 'AvatarSample_B.vrm', 'vrm/models/AvatarSample-B', { parentDir: stageUIAssetsRoot, cacheDir: sharedCacheDir })),
        ]
      : []),

    // HuggingFace Spaces
    LFS({
      root: cwd(),
      extraGlobs: [
      // Scene & Models
        '*.vrm',
        '*.vrma',
        '*.hdr',
        '*.cmo3',
        // Images & Fonts
        '*.png',
        '*.jpg',
        '*.jpeg',
        '*.gif',
        '*.webp',
        '*.bmp',
        '*.ttf',
        '*.avif',
        // Tensorflow / MediaPipe task
        '*.task',
      ],
    }),
    SpaceCard({
      root: cwd(),
      title: 'AIRI: Virtual Companion',
      emoji: '🧸',
      colorFrom: 'pink',
      colorTo: 'pink',
      sdk: 'static',
      pinned: false,
      license: 'mit',
      models: [
        'onnx-community/whisper-base',
        'onnx-community/silero-vad',
      ],
      short_description: 'AI driven VTuber & Companion, supports Live2D and VRM.',
    }),

    // For the following example assets:
    //
    // dist/assets/ort-wasm-simd-threaded.jsep-B0T3yYHD.wasm                21,596.01 kB │ gzip: 5,121.95 kB
    // dist/assets/XiaolaiSC-Regular-SNWuh554.ttf                           22,183.94 kB
    // dist/assets/cjkFonts_allseto_v1.11-ByBdljxl.ttf                      31,337.14 kB
    // dist/assets/duckdb-coi-CSr8FQO4.wasm                                 32,320.49 kB │ gzip: 7,194.65 kB
    // dist/assets/duckdb-eh-BJOC5S4x.wasm                                  32,604.02 kB │ gzip: 7,133.37 kB
    // dist/assets/duckdb-mvp-8HYqhb4i.wasm                                 37,345.64 kB │ gzip: 8,099.69 kB
    //
    // they are too large to be able to put into deployments like Cloudflare Workers or Pages,
    // we need to upload them to external storage and use renderBuiltUrl to rewrite their URLs.
    ...((!env.S3_ENDPOINT || !env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY)
      ? []
      : [
          WarpDrivePlugin({
            prefix: env.STAGE_WEB_WARP_DRIVE_PREFIX || 'proj-airi/stage-web/main/',
            include: [
              /\.wasm$/i,
              /\.ttf$/i,
              /\.vrm$/i,
              /\.zip$/i,
            ], // in existing assets, wasm, ttf, vrm files are the largest ones
            manifest: true,
            clean: false,
            contentTypeBy: (filename: string) => {
              if (filename.endsWith('.wasm')) {
                return 'application/wasm'
              }
              if (filename.endsWith('.ttf')) {
                return 'font/ttf'
              }
              if (filename.endsWith('.vrm')) {
                return 'application/octet-stream'
              }
              if (filename.endsWith('.zip')) {
                return 'application/zip'
              }
            },
            provider: createS3Provider({
              endpoint: env.S3_ENDPOINT,
              accessKeyId: env.S3_ACCESS_KEY_ID,
              secretAccessKey: env.S3_SECRET_ACCESS_KEY,
              region: env.S3_REGION,
              publicBaseUrl: env.WARP_DRIVE_PUBLIC_BASE ?? env.S3_ENDPOINT,
            }),
          }),
        ]),
  ],
})
