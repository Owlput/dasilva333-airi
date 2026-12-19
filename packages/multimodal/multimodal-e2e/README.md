# @proj-airi/multimodal-e2e

Opt-in real-browser tests for the multimodal source adapters. They use Chromium through `@vitest/browser-playwright`; the unit suites in each adapter package use fakes.

```sh
pnpm -F @proj-airi/multimodal-e2e test
```

The suite launches Chromium with a fake microphone device and fake media permission UI:

- `image-file.browser.test.ts` draws a PNG on a canvas, encodes it as a real browser `File`, imports it through the image-file adapter, and runs it through an unchanged graph binding.
- `browser-capture.browser.test.ts` opens the browser's fake microphone through `microphoneSource` and `listMicrophoneSources`, opens a browser display source through `getDisplayMedia`, checks the live tracks, stops each run and verifies the tracks ended.

The browser owns `createImageBitmap`, `getUserMedia`, `MediaStream` and track lifecycle here, so the tests cover the browser boundary that the Node suites replace with fakes.
