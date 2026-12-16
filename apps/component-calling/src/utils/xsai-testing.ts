// NOTICE: xsai 0.5 renamed `StreamTextEvent` to `Event` (now exported by
// @xsai/shared-chat) and the result stream `fullStream` to `eventStream`.
import type { Event as StreamTextEvent } from '@xsai/shared-chat'

export function mockStreamText(): {
  eventStream: ReadableStream<StreamTextEvent>
} {
  const source = `<component_call><component_name>weather</component_name> \`\`\`json <component_props>{"city":"Shanghai","temperature":"29","condition":"cloudy"}</component_props> \`\`\`</component_call>`
  return {
    eventStream: new ReadableStream<StreamTextEvent>({
      start(controller) {
        const text = source.split('')
        let index = 0

        const interval = setInterval(() => {
          if (index < text.length) {
            controller.enqueue({ type: 'text.delta', delta: text[index]! })
            index++
          }
          else {
            clearInterval(interval)
            controller.close()
          }
        }, 10)
      },
    }),
  }
}
