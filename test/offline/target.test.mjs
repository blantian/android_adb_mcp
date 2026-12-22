import test from 'node:test'
import assert from 'node:assert/strict'
import { openFixture, errorCode } from '../support/client.mjs'

const a = 'A\tdevice model:TV transport_id:7'
const b = 'B\tdevice model:TV transport_id:8'

test('no implicit fallback with missing, ambiguous or unauthorized devices', async t => {
  const f = await openFixture(t)
  for (const [rows,device,code] of [
    [[], undefined, 'NO_DEVICE'],
    [[a,b], undefined, 'DEVICE_AMBIGUOUS'],
    [[a,'B\toffline'], undefined, 'DEVICE_AMBIGUOUS'],
    [[a,'B\tno permissions (missing udev rules)'], undefined, 'DEVICE_AMBIGUOUS'],
    [[a,a], 'A', 'DEVICE_AMBIGUOUS'],
    [[a], 'X', 'NO_DEVICE'],
    [['B\toffline'], 'B', 'DEVICE_OFFLINE'],
    [['B\tunauthorized'], undefined, 'UNAUTHORIZED'],
  ]) {
    f.setDevices(rows)
    const reply = await f.call('adb_shell',{device,command:'id'})
    assert.equal(errorCode(reply),code)
  }
  assert.deepEqual(f.deviceCalls(), [])
})

test('single device and explicit targets always receive transport or serial selectors', async t => {
  const f = await openFixture(t,{rules:[{command:'shell id',stdout:'ok'}]})
  await f.call('adb_shell',{command:'id'})
  f.setDevices([a,b])
  await f.call('adb_shell',{command:'id',device:'B'})
  f.setDevices(['A\tdevice'])
  await f.call('adb_shell',{command:'id'})
  assert.deepEqual(f.deviceCalls(),[
    ['-t','7','shell','id'], ['-t','8','shell','id'], ['-s','A','shell','id']
  ])
})

test('same_serial_new_transport prevents pull and cleanup on the replacement device', async t => {
  const f = await openFixture(t, {devices:[a,b], captureDevices:['A\tdevice transport_id:9',b]})
  assert.equal(errorCode(await f.call('dump_image',{device:'A'})), 'TARGET_CHANGED')
  assert.equal(f.deviceCalls().length,1)
  assert.deepEqual(f.deviceCalls()[0].slice(0,4),['-t','7','shell','screencap'])
})

test('A disappears during UI capture, no pull or rm on B', async t => {
  const f = await openFixture(t,{devices:[a,b], captureDevices:[b]})
  assert.equal(errorCode(await f.call('inspect_ui',{device:'A'})), 'TARGET_CHANGED')
  assert.equal(f.deviceCalls().length,1)
  assert.deepEqual(f.deviceCalls()[0].slice(0,4),['-t','7','shell','uiautomator'])
})

test('same destination is exclusive while different devices can write concurrently', async t => {
  const f = await openFixture(t,{devices:[a,b], pushDelay:500})
  const push = device => f.call('adb_push',{device, remotePath:'/tmp/item', fileBase64:'YQ=='})
  const first = push('A')
  await f.waitFor(events => events.some(e => e.argv.includes('push')))
  const [second, other] = await Promise.all([push('A'),push('B')])
  const result = await first
  assert.equal(errorCode(second),'BUSY')
  assert.ok(!result.isError && !other.isError)
  assert.ok(!((await push('A')).isError))
})

test('capture cannot overwrite or delete an uploaded screenshot or window dump', async t => {
  const f = await openFixture(t)
  for (const [name,remotePath] of [['dump_image','/sdcard/screenshot.png'],['inspect_ui','/sdcard/window_dump.xml']]) {
    const args = {remotePath,fileBase64:'SGVsbG8='}
    await f.call('adb_push',args)
    assert.ok(!(await f.call(name)).isError)
    const result = await f.call('adb_pull',{remotePath})
    assert.equal(result.content[0].text,args.fileBase64)
  }
})

test('explicit UI destination shares the same write lock as push', async t => {
  const f = await openFixture(t,{pushDelay:600})
  const remotePath = '/sdcard/demo.xml'
  const first = f.call('adb_push',{remotePath, fileBase64:'YQ=='})
  await f.waitFor(events=>events.some(e=>e.argv.includes('push')))
  const result = await f.call('inspect_ui',{outputPath:remotePath})
  await first
  assert.equal(errorCode(result),'BUSY')
})

test('stale selection fails even when a serial reappears with no transport ID', async t => {
  const f = await openFixture(t, {devices:['A\tdevice'], firstInventoryDelay:900,
    rules:[{command:'shell id',stdout:'replacement'}]})
  const old = f.call('adb_shell',{device:'A',command:'id'})
  await f.waitFor(events=>events.some(e=>e.event==='snapshot'))
  f.setDevices([])
  await f.call('adb_devices',{format:'json'})
  f.setDevices(['A\tdevice'])
  await f.call('adb_devices',{format:'json'})
  assert.equal(errorCode(await old),'TARGET_CHANGED')
  assert.deepEqual(f.deviceCalls(),[])
})
