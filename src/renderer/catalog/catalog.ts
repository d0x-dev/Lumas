import entries from './plugins.json'
import type { CatalogPlugin } from './types'

// The generator and catalog integrity test validate the JSON before packaging.
export const catalogPlugins = entries as CatalogPlugin[]
