// A separate process for every invocation, just like platform-tools.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const file = name => join(process.env.FAKE_DIR, name)
const config = JSON.parse(readFileSync(file('scenario.json'), 'utf8'))
const argv = process.argv.slice(2)
const args = ['-t', '-s'].includes(argv[0]) ? argv.slice(2) : argv
function record(event) {
  appendFileSync(file('events'), JSON.stringify({ event, argv, pid: process.pid, at: Date.now() }) + '\n')
}
process.on('exit', () => record('exit'))
process.on('SIGTERM', () => {
  record('term')
  if (!rule?.ignoreTerm) process.exit(143)
})
const rule = config.rules?.find(r => args.join(' ') === r.command)
record('start')
if (rule) {
  if (rule.delay) await sleep(rule.delay)
  if (rule.devices) writeFileSync(file('devices'), rule.devices.join('\n'))
  if (rule.bytes) process.stdout.write(Buffer.alloc(rule.bytes, 97))
  for (const chunk of rule.chunks ?? []) {
    process.stdout.write(Buffer.from(chunk))
    await sleep(10)
  }
  if (rule.stdout) process.stdout.write(rule.stdout)
  if (rule.stderr) process.stderr.write(rule.stderr)
  process.exitCode = rule.code ?? 0
} else if (args[0] === 'devices') {
  const rows = readFileSync(file('devices'), 'utf8').split('\n').filter(Boolean)
  if (config.firstInventoryDelay && !existsSync(file('snapshot'))) {
    writeFileSync(file('snapshot'), '')
    record('snapshot')
    await sleep(config.firstInventoryDelay)
  }
  console.log('List of devices attached')
  for (const row of rows) console.log(args[1] === '-l' ? row : row.split(' ')[0])
} else if (args[0] === 'version') {
  if (!config.noVersion) console.log('Android Debug Bridge version fake')
} else if (args[0] === 'shell' && ['screencap','uiautomator'].includes(args[1])) {
  if (config.captureDevices) writeFileSync(file('devices'), config.captureDevices.join('\n'))
  const content = args[1] === 'screencap' ? config.png : config.xml
  writeFileSync(file(encodeURIComponent(args.at(-1))), Buffer.from(content, 'base64'))
} else if (args[0] === 'pull') {
  writeFileSync(args[2], readFileSync(file(encodeURIComponent(args[1]))))
} else if (args[0] === 'push') {
  if (config.pushDelay) await sleep(config.pushDelay)
  writeFileSync(file(encodeURIComponent(args[2])), readFileSync(args[1]))
  console.log('pushed')
} else if (args[0] === 'shell' && args[1] === 'rm') {
  const { unlinkSync } = await import('node:fs')
  unlinkSync(file(encodeURIComponent(args.at(-1))))
} else {
  console.error('Unexpected fake ADB command')
  process.exitCode = 42
}
