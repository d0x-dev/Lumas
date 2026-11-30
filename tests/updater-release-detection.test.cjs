const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')

if (!process.versions.electron) {
  require('node:test')('the updater keeps newer releases available during its ETag cooldown', () => {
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
  const os = require('node:os')
  const path = require('node:path')
  const ts = require('typescript')
  require.extensions['.ts'] = (mod, filename) => mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText, filename)
  const { AppUpdater } = require('../electron/main/updater.ts')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumas-updater-'))
  const metaPath = path.join(dir, 'updater-meta.json')
  fs.writeFileSync(metaPath, JSON.stringify({
    etag: 'cached-release-etag',
    lastCheckedAt: new Date().toISOString(),
    lastTag: 'v1.1.0',
    lastVersion: '1.1.0',
    lastReleaseName: 'Lumas 1.1.0',
    lastAssetName: 'Lumas-Setup-1.1.0.exe',
    // Reproduce a 1.0.0 install with release details cached before an asset URL was saved.
  }))
  const updater = new AppUpdater({
    currentVersion: '1.0.0',
    repo: 'd0x-dev/Lumas',
    updatesDir: dir,
    onStateChange: () => {},
    manualCooldownMs: 0,
  })
  const originalFetch = global.fetch
  let calls = 0
  global.fetch = async (_url, options) => {
    calls++
    if (calls === 1) {
      assert.equal(options.headers['If-None-Match'], 'cached-release-etag')
      return new Response(null, { status: 304 })
    }
    assert.equal(options.headers['If-None-Match'], undefined)
    return Response.json({
      tag_name: 'v1.1.0',
      name: 'Lumas 1.1.0',
      html_url: 'https://github.com/d0x-dev/Lumas/releases/tag/v1.1.0',
      body: 'Fixes and improvements',
      assets: [],
    })
  }
  updater.checkForUpdates(false).then(async initial => {
    assert.equal(initial.status, 'available')
    assert.equal(initial.latestVersion, '1.1.0')
    const checked = await updater.checkForUpdates(true)
    assert.equal(checked.status, 'available')
    assert.equal(checked.currentVersion, '1.0.0')
    assert.equal(checked.latestVersion, '1.1.0')
    assert.equal(calls, 2)
    console.log('Passed cached newer release detection and ETag recovery for a 1.0.0 install.')
  }).catch(error => { console.error(error); process.exitCode = 1 }).finally(() => {
    updater.dispose()
    global.fetch = originalFetch
    fs.rmSync(dir, { recursive: true, force: true })
  })
}
