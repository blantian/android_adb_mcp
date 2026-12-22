import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

export const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
export const xml = '<?xml version="1.0"?><hierarchy/>'
export function data(reply) {
  assert.ok(!reply.isError, reply.content[0].text)
  return JSON.parse(reply.content[0].text).data
}
export function errorCode(reply) {
  assert.equal(reply.isError, true)
  return JSON.parse(reply.content[0].text).code
}

export async function openFixture(t, scenario = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'adb-fixture-'))
  const file = name => join(dir, name)
  const adb = file(scenario.override ? 'custom-adb' : 'adb')
  const fake = readFileSync(new URL('./fake-adb.mjs', import.meta.url), 'utf8')
  writeFileSync(adb, `#!${process.execPath}\n${fake}`, {mode: 0o700})
  writeFileSync(file('scenario.json'), JSON.stringify({
    xml: Buffer.from(xml).toString('base64'), png: png.toString('base64'), ...scenario
  }))
  const setDevices = rows => writeFileSync(file('devices'), rows.join('\n'))
  setDevices(scenario.devices ?? ['A\tdevice model:TV transport_id:7'])
  writeFileSync(file('events'), '')
  const transport = new StdioClientTransport({
    command: process.execPath, args: [scenario.entry ?? resolve('dist/index.js')],
    env: { PATH: dir, ADB_PATH: scenario.missing ? file('absent') : adb, FAKE_DIR: dir, LOG_LEVEL: '3' },
    stderr: 'pipe'
  })
  let stderr = ''
  const client = new Client({name: 'offline', version: '1'})
  t.after(async () => {
    try { await client.close() } finally { rmSync(dir, {recursive:true, force:true}) }
  })
  await client.connect(transport)
  transport.stderr.on('data', buf => { stderr += buf })
  const events = () => readFileSync(file('events'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
  const calls = () => events().filter(e => e.event === 'start').map(e => e.argv)
  async function waitFor(check, timeout = 5000) {
    const until = Date.now() + timeout
    while (Date.now() < until) {
      const value = check(events())
      if (value) return value
      await sleep(20)
    }
    assert.fail('Timed out waiting for fake ADB. ' + JSON.stringify(events()))
  }
  return {
    client, dir, calls, events, setDevices, waitFor, stderr: () => stderr,
    call: (name, args = {}, options) => client.callTool({name, arguments:args}, undefined, options),
    deviceCalls: () => calls().filter(a => !['version','devices','connect','disconnect'].includes(a[0]))
  }
}
