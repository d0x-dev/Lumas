const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const plugins = require('../src/renderer/catalog/plugins.json')

test('marketplace snapshot contains the public catalogs, available Codex surfaces and Meet', () => {
  assert.equal(new Set(plugins.map(plugin => plugin.id)).size, plugins.length)
  assert.ok(plugins.filter(plugin => !plugin.hostOnly && plugin.marketplace).length >= 66)
  const ids = new Set(plugins.map(plugin => plugin.id))
  assert.equal(plugins.find(entry => entry.id === 'aws-core').apiMarketplace, 'openai-api-curated')
  assert.equal(plugins.find(entry => entry.id === 'lovable').servers[0].url, 'https://mcp.lovable.dev/mcp')
  for (const id of ['gmail', 'meet', 'google-drive', 'google-calendar', 'slack', 'outlook-email', 'sharepoint',
    'github', 'vercel', 'cloudflare', 'qodo', 'aws-core', 'documents', 'spreadsheets', 'chrome']) {
    assert.ok(ids.has(id), id)
  }
  for (const plugin of plugins.filter(entry => entry.hostOnly)) {
    assert.match(plugin.marketplace, /^openai-/)
    assert.equal(plugin.skills.length + plugin.servers.length, 0)
  }
})

test('each catalog entry resolves to bundled publisher artwork with a recorded source', () => {
  const dir = path.resolve(__dirname, '../src/renderer/public/plugin-icons')
  const sources = fs.readFileSync(path.join(dir, 'SOURCES.txt'), 'utf8')
  for (const entry of plugins) {
    assert.match(entry.id, /^[a-z0-9-]+$/)
    assert.ok([entry.name, entry.description, entry.category].every(value => value?.trim()), entry.id)
    assert.ok(sources.split(/\r?\n/).includes(entry.id), entry.id)
    const match = /^\.\/plugin-icons\/([a-z0-9-]+)\.(png|svg)$/.exec(entry.icon)
    assert.ok(match, entry.icon)
    assert.equal(match[1], entry.id)
    const file = fs.readFileSync(path.join(dir, path.basename(entry.icon)))
    if (match[2] === 'png') {
      assert.equal(file.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', entry.icon)
      assert.ok(file.readUInt32BE(16) > 0 && file.readUInt32BE(20) > 0)
    } else {
      assert.match(file.toString('utf8'), /<svg[\s>]/)
      assert.doesNotMatch(file.toString('utf8'), /<script|<foreignObject|\sonload\s*=|\bhref\s*=\s*["']https?:/i)
    }
  }
})

test('skill links use pinned revisions, server presets carry only portable fields', () => {
  for (const plugin of plugins) {
    assert.equal(new URL(plugin.source).protocol, 'https:')
    const names = new Set()
    for (const skill of plugin.skills) {
      assert.match(skill.url, /^https:\/\/raw\.githubusercontent\.com\/[\w.-]+\/[\w.-]+\/[a-f0-9]{40}\/.+\/SKILL\.md$/)
      assert.ok(skill.name && !names.has(skill.name), plugin.id)
      names.add(skill.name)
    }
    for (const server of plugin.servers) {
      if (server.transport === 'http') {
        assert.deepEqual(Object.keys(server).sort(), ['name', 'transport', 'url'])
        const url = new URL(server.url)
        assert.equal(url.protocol, 'https:')
        assert.equal(url.username + url.password + url.search, '')
      } else {
        assert.equal(server.transport, 'stdio')
        assert.deepEqual(Object.keys(server).sort(), ['args', 'command', 'name', 'transport'])
        assert.ok(['npx', 'uvx'].includes(server.command))
      }
    }
  }
})
