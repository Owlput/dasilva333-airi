import type { MarkdownTraceEvent } from '@proj-airi/ui/components/markdown'

import { defaultPerfTracer } from '@proj-airi/stage-shared'

export function traceMarkdown(event: MarkdownTraceEvent) {
  defaultPerfTracer.emit({
    tracerId: 'markdown',
    ...event,
  })
}
