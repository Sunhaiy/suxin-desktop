import { app, safeStorage } from 'electron'
import { createHash } from 'crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import type { ProxyRule, ProxySettings, ProxyVault } from './types'

let dataDir = ''

export const DEFAULT_SETTINGS: ProxySettings = {
  version: 1, enabled: false, takeover: 'none', routeMode: 'whitelist', selectedNodeId: '',
  mixedPort: 2080, apiPort: 2090, lanDirect: true, strictRoute: true, autoStart: false,
  builtinRuleSets: [],
}

export function getProxyDir(): string {
  if (dataDir) return dataDir
  const appDir = app.isPackaged ? dirname(app.getPath('exe')) : app.getAppPath()
  const preferred = join(appDir, 'proxy')
  try {
    mkdirSync(preferred, { recursive: true })
    const probe = join(preferred, `.write-test-${process.pid}`)
    writeFileSync(probe, '')
    unlinkSync(probe)
    dataDir = preferred
  } catch {
    dataDir = join(app.getPath('userData'), 'proxy')
    mkdirSync(dataDir, { recursive: true })
  }
  for (const folder of ['core', 'runtime', 'logs', 'cache', 'rules']) mkdirSync(join(dataDir, folder), { recursive: true })
  return dataDir
}

function atomicJson(file: string, value: unknown): void {
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, JSON.stringify(value, null, 2), 'utf8')
  renameSync(temp, file)
}

function readJson<T>(file: string, fallback: T): T {
  try { return JSON.parse(readFileSync(file, 'utf8')) as T } catch { return fallback }
}

export function loadSettings(): ProxySettings {
  return { ...DEFAULT_SETTINGS, ...readJson<Partial<ProxySettings>>(join(getProxyDir(), 'settings.json'), {}) }
}

export function saveSettings(value: ProxySettings): void { atomicJson(join(getProxyDir(), 'settings.json'), value) }

export function loadRules(): ProxyRule[] {
  const value = readJson<unknown>(join(getProxyDir(), 'rules.json'), [])
  return Array.isArray(value) ? value as ProxyRule[] : []
}

export function saveRules(value: ProxyRule[]): void { atomicJson(join(getProxyDir(), 'rules.json'), value) }

export function loadVault(): ProxyVault {
  const file = join(getProxyDir(), 'subscriptions.enc')
  if (!existsSync(file)) return { version: 1, nodes: [], subscriptions: [] }
  try {
    const envelope = JSON.parse(readFileSync(file, 'utf8')) as { protected: boolean; data: string }
    const buffer = Buffer.from(envelope.data, 'base64')
    const plain = envelope.protected && safeStorage.isEncryptionAvailable()
      ? safeStorage.decryptString(buffer)
      : buffer.toString('utf8')
    const value = JSON.parse(plain) as ProxyVault
    return value.version === 1 ? value : { version: 1, nodes: [], subscriptions: [] }
  } catch { return { version: 1, nodes: [], subscriptions: [] } }
}

export function saveVault(value: ProxyVault): void {
  const plain = JSON.stringify(value)
  const protectedStorage = safeStorage.isEncryptionAvailable()
  const buffer = protectedStorage ? safeStorage.encryptString(plain) : Buffer.from(plain, 'utf8')
  atomicJson(join(getProxyDir(), 'subscriptions.enc'), { protected: protectedStorage, data: buffer.toString('base64') })
}

export function stableId(...parts: unknown[]): string {
  return createHash('sha256').update(parts.map(String).join('\u0000')).digest('hex').slice(0, 16)
}

export function maskSubscriptionUrl(raw: string): string {
  try {
    const url = new URL(raw)
    const tail = url.pathname.length > 8 ? `${url.pathname.slice(0, 5)}••••${url.pathname.slice(-3)}` : '/••••'
    return `${url.protocol}//${url.host}${tail}`
  } catch { return '••••••••' }
}
