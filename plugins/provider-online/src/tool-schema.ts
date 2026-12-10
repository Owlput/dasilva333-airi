/**
 * Re-exported from `@proj-airi/inference-sdk`.
 *
 * Tool-schema normalisation is not provider-specific: the app's chat dispatch path and
 * Azure's request mapper both need it, and neither may import the other. It lives in
 * the SDK so both can reach it without crossing a package boundary.
 */

export { cleanJsonSchema, sanitizeTools } from '@proj-airi/inference-sdk'
