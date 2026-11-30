import { startBridgeServer } from './bridge-server.mjs'

try {
  const server = await startBridgeServer()
  if (!server) {
    console.log('Lumas local bridge is already running on http://127.0.0.1:11436')
  }
} catch (error) {
  console.error(`Lumas local bridge could not start: ${error instanceof Error ? error.message : 'Unknown error'}`)
  process.exitCode = 1
}
