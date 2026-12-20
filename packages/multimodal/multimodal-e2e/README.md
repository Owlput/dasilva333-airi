# @proj-airi/multimodal-e2e

Opt-in real-browser tests for the multimodal source adapters and application input wiring. They use Chromium through `@vitest/browser-playwright`; the unit suites in each owning package use fakes.

```sh
pnpm -F @proj-airi/multimodal-e2e test
```

The suite launches Chromium with a fake microphone device and fake media permission UI:

- `image-file.browser.test.ts` draws a PNG on a canvas, encodes it as a real browser `File`, imports it through the image-file adapter, and runs it through an unchanged graph binding.
- `browser-capture.browser.test.ts` opens the browser's fake microphone through `microphoneSource` and `listMicrophoneSources`, opens a browser display source through `getDisplayMedia`, checks the live tracks, stops each run and verifies the tracks ended.
- `input-wiring.browser.test.ts` passes a canvas PNG through the chat attachment wiring, opens application-owned microphone and display streams through graphs, and runs the screen-capture callback twice to verify each run creates a new recorded image.

The browser owns `createImageBitmap`, `getUserMedia`, `getDisplayMedia`, `MediaStream` and track lifecycle here, so the tests cover the browser boundary that the Node suites replace with fakes. The screen-capture callback returns a canvas PNG; the native Electron capture service is outside this browser lane.
