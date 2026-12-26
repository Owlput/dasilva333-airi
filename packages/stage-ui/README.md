# Stage UI

Shared core for stage

Stories for `@proj-airi/ui` primitives live in [`packages/ui`](../ui). This package's Histoire instance covers stage-ui components and design-system documentation.

## Histoire (UI storyboard)

https://histoire.dev/

```shell
pnpm -F @proj-airi/stage-ui run story:dev
```

### Project structure

1. If a story is bound to a specific component, it can be placed beside the component in the `src` folder. e.g., `MyComponent.story.vue`
2. If a story is not bound to a specific component, then it should be placed in the `stories` folder. e.g., `MyStory.story.vue`
