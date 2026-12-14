/**
 * Fixture identities shared between the node-side server and the browser test.
 *
 * Kept free of any Node import on purpose: the browser suite imports this module, and the
 * server module beside it pulls `node:http` — a browser-side test must not load the server.
 */

export const FIXTURE_ADDRESSES = {
  served: 'ai.moeru.airi.e2e-served',
  duplicate: 'ai.moeru.airi.e2e-duplicate',
  webless: 'ai.moeru.airi.e2e-webless',
  // The lifecycle cast (only listed under `/api/plugins?full=1`):
  extended: 'ai.moeru.airi.e2e-extended',
  invalid: 'ai.moeru.airi.e2e-invalid',
  collided: 'ai.moeru.airi.e2e-collide',
  slow: 'ai.moeru.airi.e2e-slow',
  wrongMime: 'ai.moeru.airi.e2e-wrongmime',
  extra: 'ai.moeru.airi.e2e-extra',
}

export const FIXTURE_PROVIDER_ID = 'e2e-served-chat'

/** The provider id the extended/lifecycle fixtures contribute (unique on purpose). */
export const FIXTURE_EXTENDED_PROVIDER_ID = 'e2e-extended-chat'
