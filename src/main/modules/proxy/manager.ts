import { app, BrowserWindow, net, shell } from 'electron'
import { spawn, type ChildProcess } from 'child_process'
import { createHash, randomBytes } from 'crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'fs'
import { basename, dirname, join } from 'path'
import { buildConfig } from './config'
import { enableSystemProxy, hasProxyBackup, restoreSystemProxy } from './systemProxy'
import { fetchSubscription, parseManualImport } from './subscription'
import { DEFAULT_SETTINGS, getProxyDir, loadRules, loadSettings, loadVault, maskSubscriptionUrl, saveRules, saveSettings, saveVault, stableId } from './storage'
import type { ProxyRule, ProxyRuntimeState, ProxySettings, ProxySnapshot, ProxySubscription, ProxyVault } from './types'

const CORE_VERSION = '1.13.12'
let coreProcess: ChildProcess | null = null
let elevatedPid = 0
let stopping = false
let apiSecret = ''
let updateTimer: NodeJS.Timeout | null = null
let healthTimer: NodeJS.Timeout | null = null
let healthMisses = 0
let coreDownloadController: AbortController | null = null
let state: ProxyRuntimeState = { phase: 'stopped', running: false, message: '代理已关闭', coreInstalled: false, takeover: 'none' }
const memoryLogs: string[] = []

function corePath(): string { return join(getProxyDir(), 'core', 'sing-box.exe') }
function bundledCoreDir(): string {
  return app.isPackaged ? join(process.resourcesPath, 'resources', 'proxy-core') : join(app.getAppPath(), 'resources', 'proxy-core')
}
function bundledRulesDir(): string {
  return app.isPackaged ? join(process.resourcesPath, 'resources', 'proxy-rules') : join(app.getAppPath(), 'resources', 'proxy-rules')
}
function runtimePath(): string { return join(getProxyDir(), 'runtime', 'config.json') }
function logPath(): string { return join(getProxyDir(), 'logs', 'sing-box.log') }
function elevatedPidPath(): string { return join(getProxyDir(), 'runtime', 'tun-core.pid') }
function elevatedStopPath(): string { return join(getProxyDir(), 'runtime', 'tun-core.stop') }
function elevatedHeartbeatPath(): string { return join(getProxyDir(), 'runtime', 'tun-core.heartbeat') }
function elevatedErrorPath(): string { return join(getProxyDir(), 'runtime', 'tun-core.stderr.log') }
function elevatedOutputPath(): string { return join(getProxyDir(), 'runtime', 'tun-core.stdout.log') }
function pushLog(line: string): void {
  const safe = line.replace(/(?:hysteria2|hy2|vless):\/\/[^\s]+/gi, match => `${match.split(':')[0]}://••••`)
  memoryLogs.push(safe)
  if (memoryLogs.length > 500) memoryLogs.splice(0, memoryLogs.length - 500)
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send('proxy:log', safe)
}
function setState(next: Partial<ProxyRuntimeState>): void {
  state = { ...state, ...next, coreInstalled: existsSync(corePath()) }
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send('proxy:state', state)
}
function publicSnapshot(): ProxySnapshot {
  const settings = loadSettings(), vault = loadVault()
  return {
    settings,
    nodes: vault.nodes.map(node => ({
      ...node,
      password: node.password !== undefined ? '' : undefined,
      uuid: node.uuid !== undefined ? '' : undefined,
      publicKey: node.publicKey !== undefined ? '' : undefined,
      shortId: node.shortId !== undefined ? '' : undefined,
      obfs: node.obfs ? { ...node.obfs, password: '' } : undefined,
    })),
    subscriptions: vault.subscriptions.map(({ url, ...subscription }) => ({ ...subscription, urlMasked: maskSubscriptionUrl(url) })),
    rules: loadRules(), state: { ...state, coreInstalled: existsSync(corePath()) }, dataDir: getProxyDir(),
  }
}

function writeRuntimeConfig(settings: ProxySettings, vault: ProxyVault): void {
  apiSecret = randomBytes(24).toString('hex')
  ensureBundledRuleSets()
  const config = buildConfig(settings, vault.nodes, loadRules(), apiSecret, logPath(), join(getProxyDir(), 'rules'))
  const file = runtimePath(), temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, JSON.stringify(config, null, 2), 'utf8')
  renameSync(temp, file)
}

async function collectProcess(file: string, args: string[]): Promise<{ code: number; output: string }> {
  return await new Promise(resolve => {
    const child = spawn(file, args, { windowsHide: true, cwd: getProxyDir(), stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout?.on('data', value => { output += value.toString() })
    child.stderr?.on('data', value => { output += value.toString() })
    child.once('error', error => resolve({ code: -1, output: error.message }))
    child.once('exit', code => resolve({ code: code ?? -1, output }))
  })
}

async function waitForApi(timeout = 30_000): Promise<boolean> {
  const port = loadSettings().apiPort, started = Date.now()
  while (Date.now() - started < timeout) {
    if (elevatedPid) {
      try { writeFileSync(elevatedHeartbeatPath(), String(Date.now()), 'utf8') } catch {}
    }
    try {
      const response = await net.fetch(`http://127.0.0.1:${port}/version`, { headers: { Authorization: `Bearer ${apiSecret}` } })
      if (response.ok) return true
    } catch {}
    if (elevatedPid && !existsSync(elevatedPidPath())) return false
    await new Promise(resolve => setTimeout(resolve, 300))
  }
  return false
}

async function measureNodeDelay(id: string, settings: ProxySettings, timeout = 8000): Promise<number> {
  const url = `http://127.0.0.1:${settings.apiPort}/proxies/${encodeURIComponent(`node-${id}`)}/delay?timeout=${timeout}&url=${encodeURIComponent('https://www.gstatic.com/generate_204')}`
  let response: Response
  try { response = await net.fetch(url, { headers: { Authorization: `Bearer ${apiSecret}` } }) }
  catch { throw new Error('节点连接失败：代理核心无法完成连通性检测') }
  if (!response.ok) throw new Error('节点连接失败：服务器无响应或当前网络不支持该节点')
  const delay = Number((await response.json() as { delay?: number }).delay)
  if (!Number.isFinite(delay) || delay <= 0) throw new Error('节点连接失败：没有收到有效响应')
  return delay
}

function quotePs(value: string): string { return `'${value.replace(/'/g, "''")}'` }

async function spawnElevated(): Promise<void> {
  for (const file of [elevatedPidPath(), elevatedStopPath()]) try { unlinkSync(file) } catch {}
  writeFileSync(elevatedHeartbeatPath(), String(Date.now()), 'utf8')
  const helperPath = join(getProxyDir(), 'runtime', 'tun-helper.ps1')
  const helper = `$ErrorActionPreference='SilentlyContinue'
$core=${quotePs(corePath())}
$config=${quotePs(runtimePath())}
$data=${quotePs(getProxyDir())}
$pidFile=${quotePs(elevatedPidPath())}
$stopFile=${quotePs(elevatedStopPath())}
$heartbeat=${quotePs(elevatedHeartbeatPath())}
$stderr=${quotePs(elevatedErrorPath())}
$stdout=${quotePs(elevatedOutputPath())}
$stale=Get-CimInstance Win32_Process -Filter "Name='sing-box.exe'" | Where-Object { $_.CommandLine -like ('*'+$config+'*') }
foreach($process in $stale){Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue}
Remove-Item $stderr,$stdout -Force -ErrorAction SilentlyContinue
$argumentLine='run -c "'+$config+'" -D "'+$data+'"'
$child=Start-Process -FilePath $core -ArgumentList $argumentLine -WindowStyle Hidden -RedirectStandardError $stderr -RedirectStandardOutput $stdout -PassThru
[IO.File]::WriteAllText($pidFile,[string]$child.Id)
while(-not $child.HasExited){
  if(Test-Path $stopFile){break}
  if(-not (Test-Path $heartbeat)){break}
  if(((Get-Date)-(Get-Item $heartbeat).LastWriteTime).TotalSeconds -gt 15){break}
  Start-Sleep -Milliseconds 500
  $child.Refresh()
}
if(-not $child.HasExited){Stop-Process -Id $child.Id -Force}
Remove-Item $pidFile,$stopFile,$heartbeat -Force -ErrorAction SilentlyContinue
`
  writeFileSync(helperPath, helper, 'utf8')
  const helperArguments = `-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${helperPath}"`
  const launch = `$p=Start-Process -FilePath 'powershell.exe' -ArgumentList ${quotePs(helperArguments)} -Verb RunAs -WindowStyle Hidden -PassThru; $p.Id`
  const result = await collectProcess('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', launch])
  if (result.code !== 0) throw new Error('未获得 TUN 管理员权限')
  const started = Date.now()
  while (Date.now() - started < 10_000 && !existsSync(elevatedPidPath())) await new Promise(resolve => setTimeout(resolve, 200))
  elevatedPid = existsSync(elevatedPidPath()) ? Number(readFileSync(elevatedPidPath(), 'utf8')) || 0 : 0
  if (!elevatedPid) throw new Error('TUN 核心启动失败或管理员授权被取消')
}

async function handleUnexpectedExit(message: string): Promise<void> {
  if (stopping) return
  coreProcess = null; elevatedPid = 0
  await restoreSystemProxy()
  const settings = loadSettings(); settings.enabled = false; saveSettings(settings)
  setState({ phase: 'error', running: false, message })
}

function startHealthMonitor(): void {
  if (healthTimer) clearInterval(healthTimer)
  healthMisses = 0
  healthTimer = setInterval(async () => {
    if (!state.running) return
    if (elevatedPid) {
      try { writeFileSync(elevatedHeartbeatPath(), String(Date.now()), 'utf8') } catch {}
    }
    try {
      const response = await net.fetch(`http://127.0.0.1:${loadSettings().apiPort}/version`, { headers: { Authorization: `Bearer ${apiSecret}` } })
      healthMisses = response.ok ? 0 : healthMisses + 1
    } catch { healthMisses++ }
    if (healthMisses >= 3) {
      if (healthTimer) clearInterval(healthTimer)
      healthTimer = null
      void handleUnexpectedExit('代理核心失去响应，系统代理已恢复')
    }
  }, 3000)
}

export async function startProxy(): Promise<ProxySnapshot> {
  if (state.running || state.phase === 'starting') return publicSnapshot()
  const settings = loadSettings(), vault = loadVault()
  if (!existsSync(corePath())) throw new Error('尚未安装代理核心')
  if (!vault.nodes.length) throw new Error('请先导入至少一个受支持的代理节点')
  if (!settings.selectedNodeId || !vault.nodes.some(node => node.id === settings.selectedNodeId)) settings.selectedNodeId = vault.nodes[0].id
  setState({ phase: 'starting', running: false, message: settings.takeover === 'tun' ? '正在申请 TUN 权限…' : '正在启动代理核心…', takeover: settings.takeover })
  stopping = false
  try {
    writeRuntimeConfig(settings, vault)
    const checked = await collectProcess(corePath(), ['check', '-c', runtimePath(), '-D', getProxyDir()])
    if (checked.code !== 0) throw new Error(`配置检查失败：${checked.output.trim()}`)
    if (settings.takeover === 'tun') await spawnElevated()
    else {
      coreProcess = spawn(corePath(), ['run', '-c', runtimePath(), '-D', getProxyDir()], { windowsHide: true, cwd: getProxyDir(), stdio: ['ignore', 'pipe', 'pipe'] })
      coreProcess.stdout?.on('data', value => pushLog(value.toString().trim()))
      coreProcess.stderr?.on('data', value => pushLog(value.toString().trim()))
      coreProcess.once('exit', code => void handleUnexpectedExit(`代理核心已退出（${code ?? 'unknown'}）`))
    }
    if (!await waitForApi()) {
      const diagnostic = [elevatedErrorPath(), elevatedOutputPath(), logPath()].flatMap(file => {
        try { return readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).slice(-4) } catch { return [] }
      }).join(' | ').replace(/(?:hysteria2|hy2|vless):\/\/[^\s|]+/gi, match => `${match.split(':')[0]}://••••`)
      throw new Error(diagnostic ? `代理核心启动失败：${diagnostic}` : '代理核心启动超时，请查看日志')
    }
    setState({ message: '正在检测节点连通性…' })
    const delay = await measureNodeDelay(settings.selectedNodeId, settings)
    if (settings.takeover === 'system') await enableSystemProxy(settings.mixedPort)
    settings.enabled = true; saveSettings(settings)
    const message = settings.takeover === 'none' ? `节点可用 · ${delay} ms（仅本地端口）` : `代理运行中 · ${delay} ms`
    setState({ phase: 'running', running: true, message, startedAt: Date.now(), activeNodeId: settings.selectedNodeId, takeover: settings.takeover })
    startHealthMonitor()
    return publicSnapshot()
  } catch (error) {
    stopping = true
    await restoreSystemProxy()
    if (coreProcess) { coreProcess.removeAllListeners('exit'); coreProcess.kill(); coreProcess = null }
    if (elevatedPid) { try { writeFileSync(elevatedStopPath(), 'stop', 'utf8') } catch {}; elevatedPid = 0 }
    stopping = false
    settings.enabled = false; saveSettings(settings)
    const message = error instanceof Error ? error.message : String(error)
    setState({ phase: 'error', running: false, message })
    throw error
  }
}

export async function stopProxy(updateSetting = true): Promise<ProxySnapshot> {
  stopping = true
  if (healthTimer) clearInterval(healthTimer)
  healthTimer = null
  setState({ phase: 'stopping', message: '正在关闭代理…' })
  await restoreSystemProxy()
  if (coreProcess) { coreProcess.removeAllListeners('exit'); coreProcess.kill(); coreProcess = null }
  if (elevatedPid) {
    try { writeFileSync(elevatedStopPath(), 'stop', 'utf8') } catch {}
    const waitStarted = Date.now()
    while (existsSync(elevatedPidPath()) && Date.now() - waitStarted < 4000) await new Promise(resolve => setTimeout(resolve, 150))
    elevatedPid = 0
  }
  if (updateSetting) { const settings = loadSettings(); settings.enabled = false; saveSettings(settings) }
  stopping = false
  setState({ phase: 'stopped', running: false, message: '代理已关闭', startedAt: undefined, activeNodeId: undefined, takeover: 'none' })
  return publicSnapshot()
}

function findFile(root: string, name: string): string | null {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const file = join(root, entry.name)
    if (entry.isFile() && entry.name.toLowerCase() === name.toLowerCase()) return file
    if (entry.isDirectory()) { const found = findFile(file, name); if (found) return found }
  }
  return null
}

function sha256(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function ensureBundledRuleSets(): void {
  const source = bundledRulesDir(), manifestFile = join(source, 'rules-manifest.json')
  if (!existsSync(manifestFile)) throw new Error('内置规则集资源缺失，请重新安装软件')
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as { files?: Record<string, string> }
  const target = join(getProxyDir(), 'rules'); mkdirSync(target, { recursive: true })
  for (const [name, expected] of Object.entries(manifest.files ?? {})) {
    const sourceFile = join(source, name), targetFile = join(target, name)
    if (!existsSync(sourceFile) || sha256(sourceFile) !== expected) throw new Error(`内置规则集校验失败：${name}`)
    if (!existsSync(targetFile) || sha256(targetFile) !== expected) copyFileSync(sourceFile, targetFile)
  }
}

async function installBundledCore(): Promise<boolean> {
  const source = bundledCoreDir(), manifestFile = join(source, 'core-manifest.json')
  if (!existsSync(manifestFile)) return false
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as { version?: string; files?: Record<string, string> }
  const entries = Object.entries(manifest.files ?? {})
  if (!entries.length) return false
  setState({ phase: 'starting', message: '正在校验内置核心…', progress: 5 })
  for (let index = 0; index < entries.length; index++) {
    const [name, expected] = entries[index], file = join(source, name)
    if (!existsSync(file) || sha256(file) !== expected) throw new Error(`内置核心校验失败：${name}`)
    setState({ message: `正在校验内置核心 ${index + 1}/${entries.length}`, progress: 5 + Math.round((index + 1) / entries.length * 45) })
  }
  mkdirSync(join(getProxyDir(), 'core'), { recursive: true })
  for (let index = 0; index < entries.length; index++) {
    const [name] = entries[index]
    copyFileSync(join(source, name), join(getProxyDir(), 'core', name))
    setState({ message: `正在安装核心 ${index + 1}/${entries.length}`, progress: 50 + Math.round((index + 1) / entries.length * 45) })
  }
  const version = await collectProcess(corePath(), ['version'])
  if (version.code !== 0) throw new Error('内置核心无法运行')
  setState({ phase: 'stopped', message: '代理核心安装完成', progress: 100, coreInstalled: true, coreVersion: version.output.split(/\r?\n/)[0] || `sing-box ${manifest.version ?? ''}` })
  return true
}

async function fetchWithTimeout(url: string, timeout: number, headers: Record<string, string> = {}): Promise<Response> {
  const controller = new AbortController()
  coreDownloadController = controller
  const timer = setTimeout(() => controller.abort(), timeout)
  try { return await net.fetch(url, { signal: controller.signal, headers }) }
  catch (error) {
    if (controller.signal.aborted) throw new Error('下载连接超时或已取消')
    throw error
  } finally { clearTimeout(timer) }
}

async function readDownload(response: Response): Promise<Buffer> {
  if (!response.body) throw new Error('下载响应没有数据')
  const total = Number(response.headers.get('content-length') || 0)
  const reader = response.body.getReader(), chunks: Uint8Array[] = []
  let received = 0
  while (true) {
    let timeout: NodeJS.Timeout | null = null
    const result = await Promise.race([
      reader.read(),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => { coreDownloadController?.abort(); reject(new Error('下载超过20秒没有收到数据，请重试')) }, 20_000)
      }),
    ]).finally(() => { if (timeout) clearTimeout(timeout) })
    if (result.done) break
    chunks.push(result.value); received += result.value.length
    const percent = total > 0 ? Math.min(94, 15 + Math.round(received / total * 75)) : Math.min(90, 15 + Math.round(received / 1024 / 1024))
    setState({ message: `正在下载核心 ${Math.round(received / 1024 / 1024)}${total ? ` / ${Math.round(total / 1024 / 1024)}` : ''} MB`, progress: percent })
  }
  return Buffer.concat(chunks.map(chunk => Buffer.from(chunk)))
}

export async function downloadCore(): Promise<ProxySnapshot> {
  if (coreDownloadController) throw new Error('核心安装任务已经在进行中')
  const architecture = process.arch === 'arm64' ? 'arm64' : 'amd64'
  const archive = `sing-box-${CORE_VERSION}-windows-${architecture}.zip`
  setState({ phase: 'starting', message: '正在准备代理核心…', progress: 1 })
  try {
  if (await installBundledCore()) return publicSnapshot()
  setState({ message: '正在读取官方发行信息…', progress: 3 })
  const releaseResponse = await fetchWithTimeout(`https://api.github.com/repos/SagerNet/sing-box/releases/tags/v${CORE_VERSION}`, 15_000, { 'User-Agent': 'SuXin-Desktop' })
  if (!releaseResponse.ok) throw new Error('无法读取代理核心发行信息')
  const release = await releaseResponse.json() as { assets?: Array<{ name: string; browser_download_url: string; digest?: string }> }
  const asset = release.assets?.find(value => value.name === archive)
  if (!asset?.browser_download_url || !asset.digest?.startsWith('sha256:')) throw new Error('发行文件缺少 SHA-256 校验信息')
  setState({ message: '正在连接官方下载地址…', progress: 8 })
  let zipResponse: Response
  try { zipResponse = await fetchWithTimeout(asset.browser_download_url, 180_000, { 'User-Agent': 'SuXin-Desktop' }) }
  catch { zipResponse = await fetchWithTimeout(`https://ghfast.top/${asset.browser_download_url}`, 180_000, { 'User-Agent': 'SuXin-Desktop' }) }
  if (!zipResponse.ok) throw new Error('代理核心下载失败')
  const bytes = await readDownload(zipResponse)
  const expected = asset.digest.slice(7)
  const actual = createHash('sha256').update(bytes).digest('hex')
  if (!expected || expected.toLowerCase() !== actual) throw new Error('代理核心校验失败，已拒绝安装')
  const tempRoot = join(getProxyDir(), 'runtime', `core-${Date.now()}`), zip = join(tempRoot, archive)
  mkdirSync(tempRoot, { recursive: true }); writeFileSync(zip, bytes)
  const extracted = await collectProcess('tar.exe', ['-xf', zip, '-C', tempRoot])
  if (extracted.code !== 0) { rmSync(tempRoot, { recursive: true, force: true }); throw new Error('代理核心解压失败') }
  const executable = findFile(tempRoot, 'sing-box.exe')
  if (!executable) throw new Error('压缩包中未找到 sing-box.exe')
  copyFileSync(executable, corePath())
  const cronet = findFile(tempRoot, 'libcronet.dll')
  if (cronet) copyFileSync(cronet, join(getProxyDir(), 'core', 'libcronet.dll'))
  const license = findFile(tempRoot, 'LICENSE') || findFile(tempRoot, 'LICENSE.md')
  if (license) copyFileSync(license, join(getProxyDir(), 'core', basename(license)))
  rmSync(tempRoot, { recursive: true, force: true })
  const version = await collectProcess(corePath(), ['version'])
  setState({ phase: 'stopped', message: '代理核心安装完成', progress: 100, coreInstalled: true, coreVersion: version.output.split(/\r?\n/)[0] })
  return publicSnapshot()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    setState({ phase: 'error', running: false, message, progress: undefined })
    throw error
  } finally { coreDownloadController = null }
}

export function cancelCoreDownload(): void {
  coreDownloadController?.abort()
}

export async function addSubscription(name: string, url: string): Promise<ProxySnapshot> {
  const parsed = new URL(url)
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('订阅地址必须是 HTTP 或 HTTPS')
  const vault = loadVault(), id = stableId('subscription', url)
  const result = await fetchSubscription(url)
  const old = vault.subscriptions.find(value => value.id === id)
  const subscription: ProxySubscription = {
    id, name: name.trim() || parsed.hostname, url, enabled: true, updateHours: old?.updateHours || 24,
    lastUpdated: Date.now(), nextUpdate: Date.now() + (old?.updateHours || 24) * 3600_000,
    nodeIds: result.nodes.map(node => node.id), userInfo: result.userInfo,
  }
  vault.nodes = [...vault.nodes.filter(node => node.source !== id), ...result.nodes.map(node => ({ ...node, source: id }))]
  vault.subscriptions = [...vault.subscriptions.filter(value => value.id !== id), subscription]
  const settings = loadSettings(); if (!settings.selectedNodeId) settings.selectedNodeId = result.nodes[0].id
  saveSettings(settings); saveVault(vault)
  return publicSnapshot()
}

export function addManual(value: string): ProxySnapshot {
  const nodes = parseManualImport(value)
  if (!nodes.length) throw new Error('没有识别到受支持的 Hysteria 2 或 VLESS Reality 节点')
  const vault = loadVault(), map = new Map(vault.nodes.map(node => [node.id, node]))
  for (const node of nodes) map.set(node.id, node)
  vault.nodes = [...map.values()]; saveVault(vault)
  const settings = loadSettings(); if (!settings.selectedNodeId) { settings.selectedNodeId = nodes[0].id; saveSettings(settings) }
  return publicSnapshot()
}

export async function refreshSubscription(id: string): Promise<ProxySnapshot> {
  const vault = loadVault(), subscription = vault.subscriptions.find(value => value.id === id)
  if (!subscription) throw new Error('订阅不存在')
  try {
    const result = await fetchSubscription(subscription.url)
    vault.nodes = [...vault.nodes.filter(node => node.source !== id), ...result.nodes.map(node => ({ ...node, source: id }))]
    subscription.nodeIds = result.nodes.map(node => node.id); subscription.lastUpdated = Date.now()
    subscription.nextUpdate = Date.now() + subscription.updateHours * 3600_000; subscription.userInfo = result.userInfo; delete subscription.error
  } catch (error) { subscription.error = error instanceof Error ? error.message : String(error); throw error }
  finally { saveVault(vault) }
  return publicSnapshot()
}

export function removeSubscription(id: string): ProxySnapshot {
  const vault = loadVault(), removed = vault.subscriptions.find(value => value.id === id)
  if (!removed) return publicSnapshot()
  vault.subscriptions = vault.subscriptions.filter(value => value.id !== id)
  vault.nodes = vault.nodes.filter(node => node.source !== id); saveVault(vault)
  const settings = loadSettings(); if (!vault.nodes.some(node => node.id === settings.selectedNodeId)) settings.selectedNodeId = vault.nodes[0]?.id || ''
  saveSettings(settings); return publicSnapshot()
}

export function updateSubscription(id: string, patch: { name?: string; enabled?: boolean; updateHours?: number }): ProxySnapshot {
  const vault = loadVault(), subscription = vault.subscriptions.find(value => value.id === id)
  if (!subscription) throw new Error('订阅不存在')
  if (patch.name !== undefined) subscription.name = String(patch.name).trim() || subscription.name
  if (patch.enabled !== undefined) subscription.enabled = Boolean(patch.enabled)
  if (patch.updateHours !== undefined) {
    subscription.updateHours = [0, 6, 12, 24, 48].includes(Number(patch.updateHours)) ? Number(patch.updateHours) : 24
    subscription.nextUpdate = subscription.updateHours ? Date.now() + subscription.updateHours * 3600_000 : undefined
  }
  saveVault(vault); return publicSnapshot()
}

export function removeNode(id: string): ProxySnapshot {
  const vault = loadVault(), node = vault.nodes.find(value => value.id === id)
  if (!node) return publicSnapshot()
  vault.nodes = vault.nodes.filter(value => value.id !== id)
  for (const subscription of vault.subscriptions) subscription.nodeIds = subscription.nodeIds.filter(nodeId => nodeId !== id)
  saveVault(vault)
  const settings = loadSettings(); if (settings.selectedNodeId === id) settings.selectedNodeId = vault.nodes[0]?.id || ''
  saveSettings(settings); return publicSnapshot()
}

export async function selectNode(id: string): Promise<ProxySnapshot> {
  const vault = loadVault(), node = vault.nodes.find(value => value.id === id)
  if (!node) throw new Error('节点不存在')
  const settings = loadSettings(); settings.selectedNodeId = id; saveSettings(settings)
  if (state.running) {
    const response = await net.fetch(`http://127.0.0.1:${settings.apiPort}/proxies/proxy`, {
      method: 'PUT', headers: { Authorization: `Bearer ${apiSecret}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: `node-${id}` }),
    })
    if (!response.ok) throw new Error('节点切换失败')
    setState({ activeNodeId: id })
  }
  return publicSnapshot()
}

export async function testNode(id: string): Promise<number> {
  if (!state.running) throw new Error('请先启动代理')
  return await measureNodeDelay(id, loadSettings())
}

function clashMode(value: ProxySettings['routeMode']): string {
  return { rule: 'Rule', whitelist: 'Whitelist', blacklist: 'Blacklist', global: 'Global', direct: 'Direct' }[value]
}

export async function updateSettings(patch: Partial<ProxySettings>): Promise<ProxySnapshot> {
  const previous = loadSettings()
  const settings = { ...previous, ...patch, version: 1 as const }
  settings.mixedPort = Math.max(1024, Math.min(65535, Number(settings.mixedPort) || DEFAULT_SETTINGS.mixedPort))
  settings.apiPort = Math.max(1024, Math.min(65535, Number(settings.apiPort) || DEFAULT_SETTINGS.apiPort))
  if (!state.running) { saveSettings(settings); return publicSnapshot() }

  const changed = Object.keys(patch) as Array<keyof ProxySettings>
  const hotKeys: Array<keyof ProxySettings> = ['routeMode', 'takeover']
  if (changed.some(key => !hotKeys.includes(key))) throw new Error('端口、TUN参数和规则集需要关闭代理后修改')

  if (settings.takeover !== previous.takeover && (settings.takeover === 'tun' || previous.takeover === 'tun')) {
    await stopProxy(false)
    settings.enabled = true; saveSettings(settings)
    return await startProxy()
  }

  if (settings.routeMode !== previous.routeMode) {
    const response = await net.fetch(`http://127.0.0.1:${previous.apiPort}/configs`, {
      method: 'PATCH', headers: { Authorization: `Bearer ${apiSecret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: clashMode(settings.routeMode) }),
    })
    if (!response.ok) throw new Error('路由模式热切换失败')
  }
  if (settings.takeover !== previous.takeover) {
    if (settings.takeover === 'system') await enableSystemProxy(settings.mixedPort)
    else if (previous.takeover === 'system') await restoreSystemProxy()
  }
  saveSettings(settings)
  setState({ takeover: settings.takeover, message: '代理运行中' })
  return publicSnapshot()
}
export function replaceRules(rules: ProxyRule[]): ProxySnapshot { saveRules(rules); return publicSnapshot() }
export function getSnapshot(): ProxySnapshot { return publicSnapshot() }
export function getLogs(): string[] {
  try {
    const disk = existsSync(logPath()) ? readFileSync(logPath(), 'utf8').split(/\r?\n/).slice(-300) : []
    return [...disk, ...memoryLogs].filter(Boolean).slice(-500)
  } catch { return memoryLogs }
}
export async function getConnections(): Promise<unknown> {
  if (!state.running) return { connections: [] }
  try {
    const response = await net.fetch(`http://127.0.0.1:${loadSettings().apiPort}/connections`, { headers: { Authorization: `Bearer ${apiSecret}` } })
    return response.ok ? await response.json() : { connections: [] }
  } catch { return { connections: [] } }
}
export async function initializeProxy(): Promise<void> {
  getProxyDir(); state.coreInstalled = existsSync(corePath())
  try { ensureBundledRuleSets() } catch (error) { pushLog(error instanceof Error ? error.message : String(error)) }
  if (hasProxyBackup()) await restoreSystemProxy()
  const settings = loadSettings()
  if (settings.autoStart && settings.enabled) { try { await startProxy() } catch (error) { setState({ phase: 'error', message: error instanceof Error ? error.message : String(error) }) } }
  updateTimer = setInterval(() => {
    const vault = loadVault(), due = vault.subscriptions.filter(value => value.enabled && value.nextUpdate && value.nextUpdate <= Date.now())
    for (const subscription of due) void refreshSubscription(subscription.id).catch(() => {})
  }, 60_000)
}
export async function shutdownProxy(): Promise<void> {
  if (updateTimer) clearInterval(updateTimer)
  updateTimer = null
  await stopProxy(false)
}
export function openProxyDir(): Promise<string> { return shell.openPath(getProxyDir()) }
