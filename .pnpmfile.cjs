/*
 * NOTICE: typescript-eslint 8.76 (latest as of 2026-12-16) refuses to load when
 * the resolved `typescript` major is >=7; its peer range is ">=4.8.4 <6.1.0" and
 * typescript@7 (tsgo) ships no compiler API. Upstream tracks TS >=7.1 in
 * typescript-eslint/typescript-eslint#10940. pnpm `overrides` cannot rewrite
 * peerDependencies, so re-route each lint-chain package's `typescript` to the
 * official TS6 bridge package as a real (aliased) dependency here; the module
 * resolution in each virtual store dir then shadows the workspace-root TS7.
 * Builds and typechecks keep using typescript@7 untouched.
 * Remove this file once typescript-eslint ships TS7 support.
 */

const TS6_ALIAS = 'npm:@typescript/typescript6@6.0.2'

const LINT_CHAIN = new Set([
  '@typescript-eslint/eslint-plugin',
  '@typescript-eslint/parser',
  '@typescript-eslint/project-service',
  '@typescript-eslint/tsconfig-utils',
  '@typescript-eslint/type-utils',
  '@typescript-eslint/typescript-estree',
  'ts-api-utils',
  'typescript-eslint',
])

function readPackage(pkg) {
  if (LINT_CHAIN.has(pkg.name)) {
    // Same-name entries in dependencies+peerDependencies are ignored by the
    // resolver, so the peer must be removed for the alias to take effect.
    if (pkg.peerDependencies) {
      delete pkg.peerDependencies.typescript
    }
    if (!pkg.dependencies) {
      pkg.dependencies = {}
    }
    pkg.dependencies.typescript = TS6_ALIAS
  }
  return pkg
}

module.exports = {
  hooks: { readPackage },
}
