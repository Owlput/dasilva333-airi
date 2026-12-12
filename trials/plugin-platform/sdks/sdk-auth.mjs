// A mock auth SDK (§9.1): session establishment is auth-SDK-owned and token
// policy lives here, OUTSIDE the platform contract. The hub only enforces the
// platform rule: established session before hand-off (§9.2 step 1).

export function createAuthSdk({ tokens = new Set() } = {}) {
  let establishedCount = 0
  const attempts = []

  return {
    key: 'auth',
    authenticate(envelope) {
      const accepted = typeof envelope?.token === 'string' && tokens.has(envelope.token)
      attempts.push({ token: envelope?.token ?? null, accepted })
      if (!accepted) {
        return null
      }
      establishedCount += 1
      return { principal: `token:${envelope.token}` }
    },
    get establishedCount() {
      return establishedCount
    },
    attempts,
  }
}
