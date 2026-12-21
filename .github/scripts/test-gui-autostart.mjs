import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const exe = resolve(process.argv[2])
const profile = mkdtempSync(join(tmpdir(), 'easytier-autostart-smoke-'))
const server = createServer()
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const port = server.address().port
await new Promise(resolve => server.close(resolve))
let child
let socket
let output = ''
let sequence = 0
const pending = new Map()

async function waitFor(action, description) {
  const deadline = Date.now() + 90000
  let lastError
  while (Date.now() < deadline) {
    try {
      const value = await action()
      if (value) return value
    } catch (error) { lastError = error }
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error(description + ': ' + lastError + '\n' + output)
}

function cdp(method, params) {
  return new Promise((resolve, reject) => {
    const id = ++sequence
    const timeout = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout: ' + method)) }, 20000)
    pending.set(id, {
      resolve: result => { clearTimeout(timeout); resolve(result) },
      reject: error => { clearTimeout(timeout); reject(error) },
    })
    socket.send(JSON.stringify({ id, method, params }))
  })
}

async function evaluate(expression) {
  const result = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails))
  return result.result.value
}

function invoke(command, args = {}) {
  return evaluate('window.__TAURI_INTERNALS__.invoke(' + JSON.stringify(command) + ',' + JSON.stringify(args) + ')')
}

async function start(args) {
  output = ''
  child = spawn(exe, args, {
    windowsHide: true,
    env: {
      ...process.env,
      WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + port + ' --remote-debugging-address=127.0.0.1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', data => { output = (output + data.toString()).slice(-16000) })
  const page = await waitFor(async () => {
    const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()
    return pages.find(page => page.type === 'page' && page.webSocketDebuggerUrl)
  }, 'WebView2 did not start')
  socket = new WebSocket(page.webSocketDebuggerUrl)
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data)
    if (message.method === 'Runtime.exceptionThrown')
      output = (output + '\nPAGE ERROR: ' + JSON.stringify(message.params.exceptionDetails)).slice(-16000)
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error')
      output = (output + '\nPAGE CONSOLE: ' + message.params.args.map(arg => arg.value ?? arg.description ?? arg.type).join(' ')).slice(-16000)
    const request = pending.get(message.id)
    if (!request) return
    pending.delete(message.id)
    if (message.error) request.reject(new Error(JSON.stringify(message.error)))
    else request.resolve(message.result)
  })
  await once(socket, 'open')
  await cdp('Runtime.enable', {})
  await waitFor(async () => {
    if (!await evaluate('typeof window.__TAURI_INTERNALS__?.invoke === "function"')) return false
    return await invoke('list_network_instance_ids')
  }, 'GUI RPC did not initialize')
  // Allow the application's mounted hook, including restoration, to finish.
  await new Promise(resolve => setTimeout(resolve, 2000))
}

async function stop() {
  if (child && child.exitCode === null) {
    const exited = once(child, 'exit')
    if (socket)
      void invoke('plugin:process|exit', { code: 0 }).catch(() => {})
    let timeout
    const clean = await Promise.race([
      exited.then(() => true),
      new Promise(resolve => { timeout = setTimeout(() => resolve(false), 10000) }),
    ])
    clearTimeout(timeout)
    if (!clean) {
      execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      await exited
      throw new Error('GUI did not exit cleanly; profile persistence cannot be validated')
    }
  }
  if (socket) { socket.close(); socket = undefined }
  for (const request of pending.values()) request.reject(new Error('GUI exited'))
  pending.clear()
  child = undefined
  await new Promise(resolve => setTimeout(resolve, 2000))
}

try {
  await start([])
  assert.equal(await invoke('is_desktop_autostart'), false)
  assert.equal(await invoke('plugin:window|is_visible', { label: 'main' }), true)
  assert.equal((await invoke('list_network_instance_ids')).running_inst_ids.length, 0)
  assert.equal(await invoke('set_desktop_autostart_enabled', { enabled: true }), true)
  assert.equal(await invoke('get_desktop_autostart_enabled'), true)
  assert.equal(await invoke('set_desktop_autostart_enabled', { enabled: false }), false)
  assert.equal(await invoke('get_desktop_autostart_enabled'), false)
  console.log('PASS: manual GUI visibility and real Windows login-task enable/disable')

  const ids = ['12345678-1234-4234-8234-123456789001', '12345678-1234-4234-8234-123456789002']
  const configs = []
  for (const [index, id] of ids.entries()) {
    const tomlConfig = 'instance_id = "' + id + '"\nlisteners = []\n[network_identity]\nnetwork_name = "autostart-smoke-' + index + '"\nnetwork_secret = ""\n[flags]\nno_tun = true\n'
    const config = await invoke('generate_network_config', { tomlConfig })
    assert.equal(config.instance_id, id)
    assert.equal(config.no_tun, true)
    configs.push(config)
    await invoke('save_network_config', { cfg: config })
  }
  await waitFor(async () => await evaluate('JSON.parse(localStorage.getItem("networkList") ?? "[]").length') === 2, 'Saved configurations were not persisted by the GUI')
  await evaluate('localStorage.setItem("autoStartInstIds",' + JSON.stringify(JSON.stringify(ids)) + ');'
    + 'localStorage.removeItem("desktop_autostart_network_ids");')
  await stop()

  await start([])
  assert.equal(await evaluate('JSON.parse(localStorage.getItem("networkList") ?? "[]").length'), 2)
  assert.deepEqual(await evaluate('JSON.parse(localStorage.getItem("autoStartInstIds"))'), ids)
  assert.equal((await invoke('list_network_instance_ids')).running_inst_ids.length, 0)
  console.log('PASS: saved networks and legacy startup preferences survived a clean GUI restart')
  await stop()

  await start(['--autostart'])
  assert.equal(await invoke('is_desktop_autostart'), true)
  assert.equal(await invoke('plugin:window|is_visible', { label: 'main' }), false)
  await waitFor(async () => (await invoke('list_network_instance_ids')).running_inst_ids.length === 2, 'Remembered networks were not restored')
  for (const instanceId of ids) {
    const config = await invoke('get_config', { instanceId })
    assert.equal(config.instance_id, instanceId)
    assert.equal(config.no_tun, true)
  }
  assert.deepEqual(await evaluate('JSON.parse(localStorage.getItem("desktop_autostart_network_ids"))'), ids)
  console.log('PASS: --autostart starts hidden and restores two real no-TUN network instances from legacy preferences')
  await stop()

  await start([])
  assert.equal(await invoke('is_desktop_autostart'), false)
  assert.equal(await invoke('plugin:window|is_visible', { label: 'main' }), true)
  assert.equal((await invoke('list_network_instance_ids')).running_inst_ids.length, 0)
  console.log('PASS: manual launch preserves remembered IDs without automatically running networks')
} catch (error) {
  if (socket) {
    try {
      console.error('FAILURE SNAPSHOT:', await evaluate('JSON.stringify({mode:localStorage.getItem("app_mode"), remembered:localStorage.getItem("desktop_autostart_network_ids"), legacy:localStorage.getItem("autoStartInstIds"), configs:JSON.parse(localStorage.getItem("networkList") ?? "[]").map(x=>({id:(x.config??x).instance_id,no_tun:(x.config??x).no_tun})), page:document.body.innerText})'))
      console.error('MANAGEMENT SNAPSHOT:', await invoke('get_management_status'))
      console.error('INSTANCE SNAPSHOT:', await invoke('list_network_instance_ids'))
    } catch (diagnosticError) { console.error('Snapshot unavailable:', String(diagnosticError)) }
  }
  console.error(output)
  throw error
} finally {
  if (socket) {
    try { await invoke('set_desktop_autostart_enabled', { enabled: false }) } catch {}
  }
  await stop()
}
console.log('Windows GUI integration smoke checks passed; Windows reboot was not simulated.')
