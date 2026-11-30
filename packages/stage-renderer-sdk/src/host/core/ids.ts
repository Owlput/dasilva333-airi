/**
 * Identity minting: `modelId` and `profileId` are minted, never adopted, and the call is synchronous.
 * Mount ids are issued by the registry, not here.
 */

/** The prefix each host identity carries. */
const PREFIXES = {
  model: 'model_',
  profile: 'profile_',
  mount: 'mount_',
} as const

/** What kind of host-issued identity a value is, by its prefix; for diagnostics and tests only. */
export type HostIdKind = 'model' | 'profile' | 'mount' | 'unknown'

/** Which kind of identity a string names, by its prefix; for diagnostics and tests only. */
export function classifyHostId(id: string): HostIdKind {
  if (id.startsWith(PREFIXES.model))
    return 'model'
  if (id.startsWith(PREFIXES.profile))
    return 'profile'
  if (id.startsWith(PREFIXES.mount))
    return 'mount'
  return 'unknown'
}

function randomToken(): string {
  const crypto = globalThis.crypto as Crypto | undefined
  if (crypto && typeof crypto.randomUUID === 'function')
    return crypto.randomUUID()

  // NOTICE: a runtime with no `randomUUID` still needs ids; 128 `Math.random` bits stand in.
  const bytes = new Uint8Array(16)
  for (let index = 0; index < bytes.length; index++)
    bytes[index] = Math.floor(Math.random() * 256)
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

/** Issues model and profile ids, and records what it issued. */
export interface IdMinter {
  mintModelId: () => string
  mintProfileId: () => string
  /** Every id this minter has handed out, so a caller can answer "is this one of mine" synchronously. */
  readonly issued: ReadonlySet<string>
}

/** Construction options for a minter. */
export interface IdMinterOptions {
  /** Override the random source, so a test can force a collision. Default `randomToken`. */
  random?: () => string
}

/** Create the minter for one adapter. Ids are unique within it; the record store refuses an existing id. */
export function createIdMinter(options: IdMinterOptions = {}): IdMinter {
  const random = options.random ?? randomToken
  const issued = new Set<string>()

  const mint = (prefix: string): string => {
    for (let attempt = 0; attempt < 16; attempt++) {
      const id = `${prefix}${random()}`
      if (issued.has(id))
        continue
      issued.add(id)
      return id
    }
    // A source that repeats sixteen times is broken; a duplicate identity is unrecoverable.
    throw new Error('Failed to mint a unique host id: the random source produced repeated values')
  }

  return {
    mintModelId: () => mint(PREFIXES.model),
    mintProfileId: () => mint(PREFIXES.profile),
    issued,
  }
}
