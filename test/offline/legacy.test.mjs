import test from 'node:test'
import assert from 'node:assert/strict'
import { openFixture, png, xml } from '../support/client.mjs'

test('legacy_contract', async t => {
  const {client, call, calls} = await openFixture(t, {
    rules: [
      {command:'shell am start -n demo/.Main', stdout:'Starting'},
      {command:'shell pm list packages', stdout:'package:demo'},
      {command:'install -r /demo.apk', stdout:'Success'},
      {command:'logcat -d', stdout:'hello'}
    ]
  })
  const names = (await client.listTools()).tools.map(tool => tool.name)
  for (const name of ['adb_activity_manager','adb_devices','adb_install','adb_logcat',
    'adb_package_manager','adb_pull','adb_push','adb_shell','dump_image','inspect_ui']) {
    assert.ok(names.includes(name), name)
  }
  const read = async uri => (await client.readResource({uri})).contents[0].text
  assert.match(await read('adb://version'), /Bridge version fake/)
  assert.match(await read('adb://devices'), /model:TV/)
  const text = async (name, args) => {
    const result = await call(name, args)
    assert.ok(!result.isError, result.content[0].text)
    return result.content[0].text
  }
  assert.match(await text('adb_devices'), /^List of devices attached/)
  assert.match(await text('dump_image'), /Screenshot captured/)
  assert.equal(await text('dump_image', {asBase64:true}), png.toString('base64'))
  assert.equal(await text('inspect_ui'), xml)
  assert.equal(await text('inspect_ui', {asBase64:true}), Buffer.from(xml).toString('base64'))
  assert.equal(await text('adb_activity_manager', {amCommand:'start',amArgs:'-n demo/.Main'}),'Starting')
  assert.equal(await text('adb_package_manager',{pmCommand:'list',pmArgs:'packages'}),'package:demo')
  assert.equal(await text('adb_install',{apkPath:'/demo.apk'}),'Success')
  assert.equal(await text('adb_logcat'),'hello')
  await text('adb_push',{remotePath:'/file',fileBase64:'AQI='})
  assert.equal(await text('adb_pull',{remotePath:'/file'}),'AQI=')
  assert.equal((await call('adb_shell',{command:'unknown'})).isError,true)
  assert.ok(calls().some(argv => argv[0] === 'devices' && argv[1] === '-l'))
})
