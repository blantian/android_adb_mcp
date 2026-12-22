import test from 'node:test'
import assert from 'node:assert/strict'
import { openFixture, errorCode } from '../support/client.mjs'

test('adb_path_wins for startup, resources and commands', async t => {
  const f = await openFixture(t, {override:true, rules:[{command:'shell id', stdout:'uid=shell'}]})
  assert.deepEqual(f.calls()[0], ['version'])
  const resource = await f.client.readResource({uri:'adb://version'})
  assert.match(resource.contents[0].text, /fake/)
  assert.equal((await f.call('adb_shell', {command:'id'})).content[0].text, 'uid=shell')
})

test('missing ADB never falls back to PATH when deliberately configured', async t => {
  const f = await openFixture(t, {missing:true})
  assert.equal(errorCode(await f.call('adb_devices')), 'ADB_NOT_FOUND')
  assert.deepEqual(f.calls(), [])
})

test('stderr_warning preserves stdout, nonzero exit fails even with Success, logs omit secrets', async t => {
  const f = await openFixture(t, {rules:[
    {command:'shell secret', stdout:'ok', stderr:'warning: secret'},
    {command:'shell fail', stdout:'Success', code:1}
  ]})
  const reply = await f.call('adb_shell', {command:'secret'})
  assert.equal(reply.content[0].text, 'ok')
  assert.ok(!reply.isError)
  assert.equal(errorCode(await f.call('adb_shell',{command:'fail'})), 'ADB_FAILED')
  assert.doesNotMatch(f.stderr(), /secret/)
})

test('byte_limit terminates an oversized command', async t => {
  const f = await openFixture(t, {rules:[{command:'shell big', bytes:10*1024*1024+1}]})
  assert.equal(errorCode(await f.call('adb_shell',{command:'big'})), 'OUTPUT_LIMIT')
})

test('timeout_wall_clock limits the whole request', {timeout:6000}, async t => {
  const f = await openFixture(t, {rules:[{command:'shell wait', delay:2400}]})
  const start = Date.now()
  const reply = await f.call('adb_shell',{command:'wait', timeoutMs:600})
  assert.equal(errorCode(reply),'TIMEOUT')
  assert.ok(Date.now()-start < 2100)
  assert.ok(f.events().some(e => e.event === 'exit' && e.argv.includes('wait')))
})

test('abort_reaps_child even if SIGTERM is ignored', {timeout:9000}, async t => {
  const f = await openFixture(t, {rules:[
    {command:'shell wait', delay:5000, ignoreTerm:true},
    {command:'shell next', stdout:'ok'}
  ]})
  const controller = new AbortController()
  const pending = f.call('adb_shell',{command:'wait'}, {signal:controller.signal})
  const start = await f.waitFor(events => events.find(e => e.argv.includes('wait')))
  controller.abort()
  await assert.rejects(pending)
  await f.waitFor(events => events.some(e => e.event === 'term' && e.pid === start.pid), 1500)
  await f.waitFor(() => {
    try { process.kill(start.pid, 0) } catch (error) { return error.code === 'ESRCH' }
  }, 3500)
  assert.equal((await f.call('adb_shell',{command:'next'})).content[0].text,'ok')
})

test('stdio disconnect drains concurrent commands before server exit', {timeout:10000}, async t => {
  const { spawn } = await import('node:child_process')
  const { once } = await import('node:events')
  const f = await openFixture(t, {rules:[
    {command:'shell soft',delay:4800}, {command:'shell stubborn',delay:4800,ignoreTerm:true}
  ]})
  const server = spawn(process.execPath,['dist/index.js'], {
    env:{PATH:f.dir, ADB_PATH:f.dir+'/adb', FAKE_DIR:f.dir}
  })
  const closed = once(server,'close')
  server.stderr.resume()
  const send = (id,method,params) => server.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
  send(1,'initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'pipes',version:'1'}})
  const [hello] = await once(server.stdout,'data')
  for (const [id,command] of [[2,'soft'],[3,'stubborn']]) {
    send(id,'tools/call',{name:'adb_shell',arguments:{command}})
  }
  const active = await f.waitFor(events=>{
    const list = events.filter(e=>e.event==='start' && e.argv.includes('shell'))
    return list.length===2 && list
  })
  server.stdout.destroy()
  server.stdin.end()
  const [code] = await closed
  assert.equal(code,0)
  const {serverInfo} = JSON.parse(hello.toString().split('\n')[0]).result
  assert.equal(serverInfo.name, 'ADB MCP Server')
  assert.equal(serverInfo.namespace, 'adb')
  for (const {pid} of active) assert.throws(()=>process.kill(pid,0),{code:'ESRCH'})
})

test('LOG_LEVEL=3 exposes timing and exit status without shell text or serials', async t => {
  const f = await openFixture(t, {devices:['MYPRIVATEID\tdevice'],rules:[{command:'shell secret',stdout:'ok'}]})
  await f.call('adb_shell',{command:'secret'})
  assert.match(f.stderr(),/exitCode=0 .*elapsedMs=/)
  assert.doesNotMatch(f.stderr(),/MYPRIVATEID|secret/)
})
