import type { MocapConfig, MocapJob } from './types'

export function createScheduler(initialConfig: MocapConfig) {
  let config = initialConfig
  const lastRun: Record<MocapJob, number> = { pose: 0, hands: 0, face: 0 }

  function updateConfig(next: MocapConfig) {
    config = next
  }

  function plan(nowMs: number): MocapJob[] {
    const jobs: MocapJob[] = []

    for (const job of ['pose', 'hands', 'face'] as const) {
      if (!config.enabled[job])
        continue

      const hz = config.hz[job]
      if (!hz || hz <= 0)
        continue

      if (nowMs - lastRun[job] >= (1000 / hz))
        jobs.push(job)
    }

    for (const job of jobs)
      lastRun[job] = nowMs

    return jobs
  }

  return {
    plan,
    updateConfig,
  }
}
