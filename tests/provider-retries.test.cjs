const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')

if (!process.versions.electron) {
  require('node:test')('provider requests automatically make nine retries', () => {
    const run = spawnSync(require('electron'), [__filename], {
      cwd: require('node:path').resolve(__dirname, '..'),
      encoding: 'utf8',
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      timeout: 30000,
      windowsHide: true,
    })
    assert.equal(run.status, 0, run.stderr || run.error?.message || run.stdout)
  })
} else {
  const fs = require('node:fs')
  const ts = require('typescript')
  require.extensions['.ts'] = (mod, filename) => mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText, filename)
  const { executeWithProviderResilience, HttpStatusError } = require('../electron/main/providers/resilience.ts')
  const controller = new AbortController()
  let attempts = 0
  executeWithProviderResilience({
    provider: { record: { id: 'retry-fixture', name: 'Retry fixture', kind: 'openai' }, apiKey: undefined },
    maxRetries: 20,
    signal: controller.signal,
    hasEmittedOutput: () => false,
  }, async () => {
    attempts += 1
    if (attempts <= 9) throw new HttpStatusError(429, 'temporary rate limit', 0)
    return 'recovered'
  }).then(result => {
    assert.equal(result, 'recovered')
    assert.equal(attempts, 10)
    console.log('Passed automatic retry limit of nine after the initial attempt.')
  }).catch(error => { console.error(error); process.exitCode = 1 })
}
