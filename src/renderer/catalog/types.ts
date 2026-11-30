export interface CatalogServer {
  name: string
  transport: 'http' | 'stdio'
  url?: string
  command?: string
  args?: string[]
}

export interface CatalogPlugin {
  id: string
  name: string
  category: string
  description: string
  icon: string
  source: string
  hostOnly?: boolean
  marketplace?: string
  apiMarketplace?: string
  skills: Array<{ name: string; url: string }>
  servers: CatalogServer[]
}
