# @proj-airi/ui

A stylized UI component library built with [Reka UI](https://reka-ui.com/) and [UnoCSS](https://unocss.dev/).

## Histoire (UI storyboard)

https://histoire.dev/

```shell
pnpm -F @proj-airi/ui run story:dev
```

Component stories live beside their components under `src/components`.
Stories for stage-specific compositions remain in [`stage-ui`](../stage-ui).

### Project structure

1. If a story is bound to a specific component, it can be placed beside the component in the `src` folder. e.g., `MyComponent.story.vue`
2. If a story is not bound to a specific component, then it should be placed in the `stories` folder. e.g., `MyStory.story.vue`

## Get started

Install the library:

```shell
ni @proj-airi/ui -D # from @antfu/ni, can be installed via `npm i -g @antfu/ni`
pnpm i @proj-airi/ui -D
yarn i @proj-airi/ui -D
npm i @proj-airi/ui -D
```

This library requires `unocss` with Attributify Mode and a style reset.
Some components also rely on Vue directives registered by the host: for example, `Steppers` uses `v-motion` and needs `app.use(MotionPlugin)` from `@vueuse/motion`.

First, install `unocss` if you haven't already:

```shell
pnpm i -D unocss
```

Next, in your `uno.config.ts`, add `presetAttributify()` to your presets array:
```ts
import { defineConfig, presetAttributify } from 'unocss'

export default defineConfig({
  presets: [
    presetAttributify(),
    // ...your other presets
  ],
})
```

Finally, import the reset styles in your `main.ts`:
```ts
import '@unocss/reset/tailwind.css'
```

## Usage

```vue
<script setup lang="ts">
import { Button } from '@proj-airi/ui'
</script>

<template>
  <Button>Click me</Button>
</template>
```

### Markdown

Markdown rendering uses an explicit subpath entry so the main UI barrel stays tree-shakeable for consumers that do not render Markdown:

```ts
import { MarkdownRenderer } from '@proj-airi/ui/components/markdown'
```

The package's `sideEffects` declaration keeps stylesheets and the root fallback entry while still allowing unused components to be removed. `pnpm -F @proj-airi/ui test` runs the build-level tree-shaking checks.

## Components

* [Animations](src/components/Animations)
    * [TransitionVertical](src/components/Animations/TransitionVertical.vue)
* [Form](src/components/Form)
    * [Checkbox](src/components/Form/Checkbox)
    * [Field](src/components/Form/Field)
    * [Input](src/components/Form/Input)
    * [Radio](src/components/Form/Radio)
    * [Range](src/components/Form/Range)
    * [Select](src/components/Form/Select)
    * [Textarea](src/components/Form/Textarea)

## License

[MIT](../../LICENSE)
