export interface SampledVideoFrame {
  image: ImageData
  t: number
}

/**
 * A pull-based view of a live video. `next` returns the source clock for the
 * next available frame; the sink decides whether that frame is due before
 * asking `capture` for pixels.
 */
export interface VideoFrameSource {
  next: (signal: AbortSignal) => Promise<number | undefined>
  capture: (t: number) => SampledVideoFrame | undefined
  close: () => void
}

export type VideoFrameSourceFactory = (stream: MediaStream) => Promise<VideoFrameSource>

export async function createBrowserVideoFrameSource(stream: MediaStream): Promise<VideoFrameSource> {
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.srcObject = stream

  let closed = false
  let pendingFinish: (() => void) | undefined
  let canvas: HTMLCanvasElement | undefined
  let context: CanvasRenderingContext2D | undefined

  const videoTracks = stream.getVideoTracks()
  const stopOnEnded = () => {
    closed = true
    pendingFinish?.()
  }
  for (const track of videoTracks)
    track.addEventListener('ended', stopOnEnded, { once: true })

  try {
    await video.play()
  }
  catch (error) {
    for (const track of videoTracks)
      track.removeEventListener('ended', stopOnEnded)
    video.srcObject = null
    throw error
  }

  function next(signal: AbortSignal): Promise<number | undefined> {
    if (closed || signal.aborted)
      return Promise.resolve(undefined)

    return new Promise((resolve) => {
      let raf = 0
      let onAbort: (() => void) | undefined
      const finish = (value: number | undefined) => {
        cancelAnimationFrame(raf)
        if (onAbort)
          signal.removeEventListener('abort', onAbort)
        pendingFinish = undefined
        resolve(value)
      }
      onAbort = () => finish(undefined)
      pendingFinish = onAbort
      signal.addEventListener('abort', onAbort, { once: true })
      raf = requestAnimationFrame(() => finish(closed || signal.aborted ? undefined : performance.now()))
    })
  }

  function capture(t: number): SampledVideoFrame | undefined {
    if (closed)
      return

    const width = video.videoWidth
    const height = video.videoHeight
    if (!width || !height)
      return

    if (!canvas) {
      canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      context = canvas.getContext('2d', { willReadFrequently: true }) ?? undefined
    }
    if (!context)
      return

    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
    context.drawImage(video, 0, 0, width, height)
    return { image: context.getImageData(0, 0, width, height), t }
  }

  function close() {
    if (closed && !video.srcObject)
      return
    closed = true
    pendingFinish?.()
    video.pause()
    video.srcObject = null
    for (const track of videoTracks)
      track.removeEventListener('ended', stopOnEnded)
    if (canvas) {
      canvas.width = 0
      canvas.height = 0
    }
    context = undefined
  }

  return { next, capture, close }
}
