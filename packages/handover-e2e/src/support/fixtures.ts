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
}

export const FIXTURE_PROVIDER_ID = 'e2e-served-chat'
