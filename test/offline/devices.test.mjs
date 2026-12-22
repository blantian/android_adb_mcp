import test from 'node:test'
import assert from 'node:assert/strict'
import { openFixture, data, errorCode } from '../support/client.mjs'

const endpoint = 'tv.example:5555'
const row = endpoint + '\tdevice model:TV transport_id:4'
const usb = 'A\tdevice usb:1-2 product:x model:Box transport_id:1'
const mutations = f => f.calls().filter(a => ['connect','disconnect'].includes(a[0]))

test('inventory preserves serial, handles USB, emulator and IPv6 without guessing missing details', async t => {
  const f = await openFixture(t, {devices:[usb,'emulator-5554\tdevice','[2001:db8::1]:5555\toffline',row]})
  const devices = data(await f.call('adb_devices',{format:'json'}))
  assert.deepEqual(devices.map(d => d.connection), ['usb','emulator','tcp','tcp'])
  assert.deepEqual(devices[0], {serial:'A',state:'device',model:'Box',product:'x',transportId:'1',connection:'usb'})
  assert.equal(devices[1].transportId,null)
  assert.equal(devices[2].state,'offline')
})

test('partial_info keeps manufacturer properties and size when density is denied', async t => {
  const f = await openFixture(t,{devices:[usb,row],rules:[
    {command:'shell getprop', stdout:'[ro.product.model]: [盒子 X]\n[ro.product.manufacturer]: [Test]\n[ro.build.version.sdk]: [30]\n[ro.build.version.release]: [11]\n[ro.product.cpu.abilist]: [arm64-v8a,armeabi-v7a]\n[private]: [do-not-export]\n'},
    {command:'shell wm size',stdout:'Physical size: 3840x2160\r\nOverride size: 1920x1080\n'},
    {command:'shell wm density',stderr:'denied',code:1}
  ]})
  const reply = await f.call('adb_device_info',{device:'A'})
  const info = data(reply)
  assert.equal(info.serial,'A')
  assert.equal(info.manufacturer,'Test')
  assert.equal(info.model,'盒子 X')
  assert.equal(info.sdk,30)
  assert.equal(info.androidVersion,'11')
  assert.deepEqual(info.abis,['arm64-v8a','armeabi-v7a'])
  assert.equal(info.physicalSize,'3840x2160')
  assert.equal(info.overrideSize,'1920x1080')
  assert.equal(info.physicalDensity,null)
  assert.match(JSON.stringify(JSON.parse(reply.content[0].text).warnings), /density/i)
  assert.doesNotMatch(reply.content[0].text, /do-not-export/)
  assert.ok(f.deviceCalls().every(a => a[0] === '-t' && a[1] === '1'))
})

test('info fails when a serial is replaced during the final probe', async t => {
  const f = await openFixture(t,{rules:[
    {command:'shell getprop',stdout:'[ro.product.cpu.abi]: [x86]'},
    {command:'shell wm size',stdout:'Physical size: 720x1280'},
    {command:'shell wm density',devices:['A\tdevice transport_id:10'],stdout:'Physical density: 240'}
  ]})
  assert.equal(errorCode(await f.call('adb_device_info')), 'TARGET_CHANGED')
})

test('disconnect_requires_endpoint and rejects malformed input before adb', async t => {
  const f = await openFixture(t)
  assert.ok((await f.client.listTools()).tools.some(tool=>tool.name==='adb_connection'))
  for (const value of [undefined,'','*','0.0.0.0:5555','[::]:5555','host','host:0','host:65536','host:-1',
    'host:123 ','-x:5555','999.1.1.1:5555','tv:5555 -a','tcp://host:123','::1:5555','host:5555\n']) {
    const result = await f.call('adb_connection',{action:'disconnect',endpoint:value})
      .catch(error => ({isError:error.code === -32602}))
    assert.equal(result.isError,true,String(value))
  }
  assert.deepEqual(f.calls(),[['version']])
})

test('connect_zero_exit_offline never reports success', async t => {
  const f = await openFixture(t,{devices:[],rules:[
    {command:'connect '+endpoint,stdout:'connected to '+endpoint,devices:[endpoint+'\toffline']}
  ]})
  const result = await f.call('adb_connection',{action:'connect',endpoint,timeoutMs:650})
  assert.equal(errorCode(result),'TIMEOUT')
  assert.deepEqual(mutations(f),[['connect',endpoint]])
})

test('connect and disconnect inspect state and are idempotent', async t => {
  const f = await openFixture(t,{devices:[usb],rules:[
    {command:'connect '+endpoint, stdout:'connected to '+endpoint, devices:[usb,row]},
    {command:'disconnect '+endpoint,devices:[usb]}
  ]})
  const act = async action => data(await f.call('adb_connection',{action,endpoint}))
  assert.deepEqual(await act('connect'),{serial:endpoint,previousState:'absent',state:'device',changed:true})
  assert.equal((await act('connect')).changed,false)
  assert.equal((await act('disconnect')).state,'absent')
  assert.equal((await act('disconnect')).changed,false)
  assert.deepEqual(mutations(f),[['connect',endpoint],['disconnect',endpoint]])
})

test('reconnect waits for disappearance and changes only the named target', async t => {
  const f = await openFixture(t,{devices:[usb,row],rules:[
    {command:'disconnect '+endpoint,devices:[usb]},
    {command:'connect '+endpoint,devices:[usb,row]}
  ]})
  const reply = await f.call('adb_connection',{action:'reconnect',endpoint})
  assert.equal(data(reply).state,'device')
  assert.deepEqual(mutations(f),[['disconnect',endpoint],['connect',endpoint]])
  const start = f.calls().findIndex(a=>a[0]==='disconnect')
  assert.deepEqual(f.calls()[start+1],['devices','-l'])
})

test('no reconnect if disconnect did not take effect', async t => {
  const f = await openFixture(t,{devices:[row],rules:[{command:'disconnect '+endpoint}]})
  assert.equal(errorCode(await f.call('adb_connection',{action:'reconnect',endpoint,timeoutMs:500})),'TIMEOUT')
  assert.deepEqual(mutations(f),[['disconnect',endpoint]])
})

test('reconnect_busy while same device is in use, then lease released', async t => {
  const f = await openFixture(t,{devices:[row],rules:[{command:'shell wait',delay:650}]})
  const pending = f.call('adb_shell',{command:'wait'})
  await f.waitFor(events=>events.some(e=>e.argv.includes('wait')))
  const reply = await f.call('adb_connection',{action:'reconnect',endpoint:endpoint.toUpperCase()})
  await pending
  assert.equal(errorCode(reply),'BUSY')
  assert.deepEqual(mutations(f),[])
  assert.equal(data(await f.call('adb_connection',{action:'connect',endpoint})).changed,false)
})

test('connection change excludes another mutation and device calls', async t => {
  const f = await openFixture(t,{devices:[row],rules:[{command:'disconnect '+endpoint,delay:700,devices:[]}]})
  assert.ok((await f.client.listTools()).tools.some(tool=>tool.name==='adb_connection'))
  const pending = f.call('adb_connection',{action:'disconnect',endpoint})
  await f.waitFor(events=>events.some(e=>e.argv[0]==='disconnect'))
  const second = await f.call('adb_connection',{action:'disconnect',endpoint})
  const shell = await f.call('adb_shell',{command:'id',device:endpoint})
  await pending
  assert.equal(errorCode(second),'BUSY')
  assert.equal(errorCode(shell),'BUSY')
  assert.deepEqual(f.deviceCalls(),[])
})

test('IPv6 spelling maps to one exact listed serial, ambiguity is refused', async t => {
  const serial = '[::1]:5555'
  const expanded = '[0:0:0:0:0:0:0:1]:5555'
  const f = await openFixture(t,{devices:[serial+'\tdevice'],rules:[{command:'disconnect '+serial,devices:[]}]})
  assert.equal(data(await f.call('adb_connection',{action:'disconnect',endpoint:expanded})).serial,serial)
  f.setDevices([serial+'\tdevice',expanded+'\tdevice'])
  assert.equal(errorCode(await f.call('adb_connection',{action:'disconnect',endpoint:serial})),'DEVICE_AMBIGUOUS')
  assert.deepEqual(mutations(f),[['disconnect',serial]])
})

test('padded IPv4 serial is TCP and is never silently rewritten to another target', async t => {
  const padded = '192.000.002.010:5555'
  const f = await openFixture(t,{devices:[padded+'\tdevice','192.0.2.10:5555\tdevice']})
  const rows = data(await f.call('adb_devices',{format:'json'}))
  assert.equal(rows[0].connection,'tcp')
  assert.equal(rows[0].serial,padded)
  assert.equal(data(await f.call('adb_connection',{action:'connect',endpoint:padded})).changed,false)
  assert.deepEqual(mutations(f),[])
})

test('an old selection cannot dispatch to a reconnected serial without a transport ID', async t => {
  const serial = endpoint + '\tdevice'
  const f = await openFixture(t,{devices:[serial],firstInventoryDelay:900,rules:[
    {command:'disconnect '+endpoint,devices:[]},
    {command:'connect '+endpoint,devices:[serial]},
    {command:'shell id',stdout:'wrong device'}
  ]})
  const old = f.call('adb_shell',{command:'id'})
  await f.waitFor(events=>events.some(e=>e.event==='snapshot'))
  const change = await f.call('adb_connection',{action:'reconnect',endpoint})
  const reply = await old
  assert.equal(data(change).state,'device')
  assert.equal(errorCode(reply),'TARGET_CHANGED')
  assert.deepEqual(f.deviceCalls(),[])
})

test('a canonical serial reported by adb must be verified and reused for disconnect', async t => {
  const ip = '192.0.2.10:5555'
  const f = await openFixture(t,{devices:[usb],rules:[
    {command:'connect '+endpoint,stdout:'connected to '+ip+'\n',devices:[usb,ip+'\tdevice transport_id:12']},
    {command:'disconnect '+ip,devices:[usb]}
  ]})
  const act = action => f.call('adb_connection',{action,endpoint,timeoutMs:900})
  assert.equal(data(await act('connect')).serial,ip)
  assert.equal(data(await act('disconnect')).state,'absent')
  assert.deepEqual(mutations(f),[['connect',endpoint],['disconnect',ip]])
})

test('an unconfirmed connection timeout identifies the uncertain stage', async t => {
  const f = await openFixture(t,{devices:[],rules:[{command:'connect '+endpoint}]})
  const reply = await f.call('adb_connection',{action:'connect',endpoint,timeoutMs:400})
  assert.equal(errorCode(reply),'TIMEOUT')
  const {details} = JSON.parse(reply.content[0].text)
  assert.equal(details.remoteState,'unknown')
  assert.equal(details.stage,'verify-connect')
})
