import pluginPerfectionist from 'eslint-plugin-perfectionist'

import { defineConfig } from '@moeru/eslint-config'

export default defineConfig({
  masknet: false,
  preferArrow: false,
  perfectionist: false,
  sonarjs: false,
  sortPackageJsonScripts: false,
  typescript: true,
  unocss: true,
  vue: true,
}, {
  ignores: [
    'cspell.config.yaml',
    'cspell.config.yml',
    'crowdin.yaml',
    'crowdin.yml',
    '**/assets/js/**',
    '**/assets/live2d/models/**',
    'apps/stage-tamagotchi/out/**',
    'apps/stage-tamagotchi/src/bindings/**',
    'apps/stage-tamagotchi/src-tauri/**',
    'apps/stage-tamagotchi-electron/out/**',
    'apps/stage-tamagotchi-electron/src/renderer/bindings/**',
    'apps/stage-pocket/ios/**',
    'apps/stage-pocket/android/**',
    'crates/**',
    '**/drizzle/**',
    '**/.astro/**',
    // Downloaded model weights and their JSON neighbours; not source.
    '**/model-cache/**',
    'CLAUDE.md', // Skip the symbolic link
  ],
}, {
  rules: {
    'pnpm/json-valid-catalog': 'off',
    'pnpm/json-enforce-catalog': 'off',
    'pnpm/yaml-enforce-settings': 'off',
    'antfu/import-dedupe': 'error',
    // TODO: remove this
    'depend/ban-dependencies': 'warn',
    'import/order': 'off',
    'no-console': ['error', { allow: ['warn', 'error', 'info'] }],
    // 'sonarjs/cognitive-complexity': 'off',
    // 'sonarjs/no-commented-code': 'off',
    // 'sonarjs/pseudo-random': 'off',
    'style/padding-line-between-statements': 'error',
    'vue/prefer-separate-static-class': 'off',
    'yaml/plain-scalar': 'off',
    'markdown/require-alt-text': 'off',
  },
}, {
  ignores: [
    '**/*.md',
  ],
  plugins: {
    perfectionist: pluginPerfectionist,
  },
  rules: {
    'perfectionist/sort-imports': [
      'error',
      {
        groups: [
          'type-builtin',
          'type-import',
          'type-internal',
          ['type-parent', 'type-sibling', 'type-index'],
          'default-value-builtin',
          'named-value-builtin',
          'value-builtin',
          'default-value-external',
          'named-value-external',
          'value-external',
          'default-value-internal',
          'named-value-internal',
          'value-internal',
          ['default-value-parent', 'default-value-sibling', 'default-value-index'],
          ['named-value-parent', 'named-value-sibling', 'named-value-index'],
          ['wildcard-value-parent', 'wildcard-value-sibling', 'wildcard-value-index'],
          ['value-parent', 'value-sibling', 'value-index'],
          'side-effect',
          'style',
        ],
        newlinesBetween: 1,
      },
    ],
  },
}, {
  // The ONNX runtime is pinned in exactly one package. `packages/onnx-runner`
  // owns the dependency, the bundled wasm artifacts and the environment
  // configuration, so anything else that imports `onnxruntime-web` is either a
  // second pin (old binaries loading beside new JavaScript) or a hand-written
  // wasm URL — both fail only in a browser, never in CI. Enforced instead of
  // documented.
  files: ['**/*.{ts,tsx,vue,js,mjs,cjs}'],
  ignores: [
    'packages/onnx-runner/**',
    'packages/onnx-runner-node/**',
    '**/node_modules/**',
    '**/assets/js/**',
    '**/.cache/**',
  ],
  rules: {
    'no-restricted-imports': ['error', {
      patterns: [{
        group: [
          'onnxruntime-web',
          'onnxruntime-web/*',
          'onnxruntime-node',
          'onnxruntime-node/*',
          'onnxruntime-common',
          'onnxruntime-common/*',
        ],
        message: 'Import `@proj-airi/onnx-runner` instead: it pins onnxruntime-web, emits the wasm artifacts the bundler can serve, and configures the environment (wasmPaths, threads, SIMD, proxy).',
      }],
    }],
  },
}, {
  // The app talks to providers, not to inference frameworks. `plugins/inference-*`
  // owns the framework choice and the worker boundary; a main-thread import of a
  // framework here is either a second copy of a provider (see the old MODNet
  // devtools page) or ONNX/transformers pulled into the main chunk. The provider
  // registry in `libs/inference/provider-registry.ts` is the way in.
  files: ['packages/stage-ui/src/**/*.{ts,tsx,vue}', 'apps/*/src/**/*.{ts,tsx,vue}'],
  ignores: [
    '**/node_modules/**',
    '**/assets/js/**',
    '**/.cache/**',
  ],
  rules: {
    'no-restricted-imports': ['error', {
      patterns: [{
        group: [
          '@huggingface/transformers',
          '@huggingface/transformers/*',
          '@xenova/transformers',
          '@xenova/transformers/*',
          'kokoro-js',
          'kokoro-js/*',
          '@mlc-ai/web-llm',
          '@mlc-ai/web-llm/*',
          '@cryscan/web-rwkv-wasm',
          '@cryscan/web-rwkv-wasm/*',
          'tesseract.js',
          'tesseract.js/*',
          'onnxruntime-web',
          'onnxruntime-web/*',
          'onnxruntime-node',
          'onnxruntime-node/*',
          'onnxruntime-common',
          'onnxruntime-common/*',
          '@proj-airi/onnx-runner-node',
          '@proj-airi/onnx-runner-node/*',
        ],
        message: 'Load a provider instead: register it in `libs/inference/provider-registry.ts` and resolve it by capability. Framework packages belong to `plugins/inference-*`, behind the worker boundary.',
      }],
    }],
  },
})
