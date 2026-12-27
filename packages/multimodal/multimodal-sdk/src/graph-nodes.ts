import type { GraphNodeDefinition } from './types'

import { MultimodalError } from './types'

/**
 * Graph nodes contributed by runtime plugins.
 *
 * A `MediaHost` snapshots these definitions when it is created. An active run
 * owns its own prepared nodes, so withdrawing a contribution affects later runs
 * without invalidating a run that is already using the node.
 */
const contributions: GraphNodeDefinition<never>[] = []

function identityOf(definition: Pick<GraphNodeDefinition, 'type' | 'version'>): string {
  return `${definition.type}@${definition.version}`
}

export function registerMultimodalGraphNodes(
  definitions: readonly GraphNodeDefinition<never>[],
): () => void {
  const seen = new Set(contributions.map(identityOf))
  for (const definition of definitions) {
    if (!definition.type || !Number.isInteger(definition.version) || definition.version < 1)
      throw new MultimodalError('invalid-argument', 'A graph node needs a type and a positive integer version.')
    const identity = identityOf(definition)
    if (seen.has(identity))
      throw new MultimodalError('invalid-argument', `Graph node ${identity} is already registered.`)
    seen.add(identity)
  }

  contributions.push(...definitions)
  return () => {
    for (const definition of definitions) {
      const index = contributions.indexOf(definition)
      if (index >= 0)
        contributions.splice(index, 1)
    }
  }
}

/** Definitions a new `MediaHost` mounts after its built-ins. */
export function listMultimodalGraphNodes(): readonly GraphNodeDefinition<never>[] {
  return [...contributions]
}
