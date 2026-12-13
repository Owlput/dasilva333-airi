/**
 * The Spine driver's locale records, keyed by language.
 *
 * Shape: `{ [locale]: messageTree }` — exactly what a host merges into its instance. The namespacing lives in
 * the records (`model-drivers.spine.*`), not in a host-side path, and adding a language is a row in this
 * table (P3-D23). Importing this module stays cheap and side-effect free: the app merges it at startup,
 * before any driver component exists, so it may not pull Vue components or a Spine runtime in with it.
 */
import en from './en'

const locales = {
  en,
}

export default locales
