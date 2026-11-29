/**
 * "This window's own stage has a model on screen" — the signal a stage window's boot waits for (P3-D33).
 *
 * Deliberately not the app-wide `airi-stage-model-ready` broadcast. That channel answers a question the whole app
 * asks ("is an avatar up anywhere?"), which is what the startup splash wants and the wrong answer for a window that
 * is about to decide when to run the boot its own first frame does not need: any other window with a mounted stage
 * — the chat window renders one — would end the deferral before this window's model exists.
 *
 * The state lives in the module rather than in the page because `App.vue` (which boots) and the stage page (which
 * mounts the renderer) are different components: the page reports, the window waits, and a report that arrives before
 * anyone waits is remembered instead of lost. Node has no window, so a report there is a no-op and the wait resolves
 * after its timeout — the same path a stage window with no model takes.
 */
let ready = false
const waiting: Array<() => void> = []

/** Called by the stage page when its renderer reports `mounted` for this window's model. */
export function reportStageModelReady(): void {
  if (ready)
    return
  ready = true
  for (const resolve of waiting.splice(0))
    resolve()
}

/**
 * Resolve once this window's stage has a model, or after `timeoutMs`.
 *
 * The cap is not a fallback for a bug: a card with no model, a failed load or a window that renders no stage at all
 * never reports, and such a window still has to finish booting. It runs the deferred work late rather than never.
 */
export function whenStageModelReady(timeoutMs: number): Promise<boolean> {
  if (ready)
    return Promise.resolve(true)
  if (typeof window === 'undefined')
    return new Promise(resolve => setTimeout(() => resolve(false), timeoutMs))

  return new Promise<boolean>((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined

    function forget(callback: () => void): void {
      const index = waiting.indexOf(callback)
      if (index >= 0)
        waiting.splice(index, 1)
    }

    function onReady(): void {
      if (settled)
        return
      settled = true
      if (timer !== undefined)
        clearTimeout(timer)
      forget(onReady)
      resolve(true)
    }

    timer = setTimeout(() => {
      if (settled)
        return
      settled = true
      forget(onReady)
      resolve(false)
    }, timeoutMs)
    waiting.push(onReady)
  })
}
