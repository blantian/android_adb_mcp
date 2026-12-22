import { mkdtempSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const pkg = require('../package.json')
const server = require('../server.json')
assert.equal(pkg.mcpName, server.name)
assert.equal(server.version, pkg.version)
assert.equal(server.packages[0].version, pkg.version)
assert.equal(server.packages[0].identifier, pkg.name)
// Handshake never needs access to the host ADB server.
const empty = mkdtempSync(join(tmpdir(), 'release-path-'))
const client = new Client({name: 'release-check', version: '1.0.0'})
try {
  await client.connect(new StdioClientTransport({
    env: { PATH: empty, ADB_PATH: join(empty, 'absent') },
    command: process.execPath, args: [process.argv[2] || pkg.main]
  }))
  assert.equal(client.getServerVersion().version, pkg.version)
  const {tools} = await client.listTools()
  assert.deepEqual(tools.map(t => t.name).sort(), [
    'adb_activity_manager', 'adb_connection', 'adb_device_info', 'adb_devices', 'adb_install', 'adb_logcat',
    'adb_package_manager', 'adb_pull', 'adb_push', 'adb_shell', 'dump_image', 'inspect_ui'
  ])
  console.log('Verified MCP version and all 12 tools')
} finally {
  await client.close()
  rmdirSync(empty)
}
