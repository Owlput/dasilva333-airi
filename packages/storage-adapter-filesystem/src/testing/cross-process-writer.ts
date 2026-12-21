import { argv, exit, stdout } from 'node:process'

import { createFilesystemBackend } from '../index'

async function main() {
  const [directory, worker, countText] = argv.slice(2)
  if (!directory || !worker || !countText) {
    console.error('usage: cross-process-writer.ts <directory> <worker> <commit-count>')
    exit(2)
  }

  const count = Number.parseInt(countText, 10)
  if (!Number.isInteger(count) || count < 1) {
    console.error('commit-count must be a positive integer')
    exit(2)
  }

  const encoder = new TextEncoder()
  const backend = createFilesystemBackend({ directory, lockTimeoutMs: 30_000 })

  for (let index = 0; index < count; index++) {
    const key = `worker-${worker}-${index}`
    const result = await backend.commit('shared', {
      conditions: [],
      mutations: [
        {
          key,
          kind: 'put',
          value: encoder.encode(`value-${key}`),
          revision: crypto.randomUUID(),
          recordEntry: encoder.encode(`record-${key}`),
        },
      ],
    })
    if (result.outcome !== 'committed')
      throw new Error(`worker ${worker} commit ${index} did not commit: ${JSON.stringify(result)}`)
  }

  stdout.write(`${JSON.stringify({ worker, count })}\n`)
}

void main().catch((error: unknown) => {
  console.error(error)
  exit(1)
})
