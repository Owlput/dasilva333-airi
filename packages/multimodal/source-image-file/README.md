# @proj-airi/multimodal-source-image-file

Turns a browser `File` containing an image into a recorded multimodal source. This is the essential file adapter for chat image attachments.

```ts
import { addImageFileSource } from '@proj-airi/multimodal-source-image-file'

const asset = await addImageFileSource(host, file)
// Bind asset.id to a graph's source.input node for this run.
```

The adapter decodes the image once to read its displayed dimensions, then registers the original `File` as the asset's bytes. It does not resize, re-encode or otherwise prepare the image. The source declaration reports the actual media type, byte length and dimensions, so `host.availableSources()` and `host.sourcesFor()` can select it.

This is an implementation package: applications use the SDK's `addChatImageAttachmentSource` / `screenCaptureSource` helpers and never import this package. Its `./src/plugin.ts` default export registers the image-file port through the plugin-SDK runtime host.

Only browser image files are in scope. Audio/video file probing, animated-image handling, MIME sniffing and provider-specific delivery stay in future adapters.
