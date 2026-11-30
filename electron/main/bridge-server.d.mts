import type { Server } from 'node:http'

export function startBridgeServer(): Promise<Server | undefined>
