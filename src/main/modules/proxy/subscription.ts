import { net } from 'electron'
import YAML from 'yaml'
import { stableId } from './storage'
import type { ProxyNode } from './types'

function bool(value: unknown): boolean {
  return ['1', 'true', 'yes'].includes(String(value ?? '').toLowerCase())
}

function number(value: unknown): number | undefined {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

function nodeFromUri(raw: string, source: string): ProxyNode | null {
  try {
    const normalized = raw.trim().replace(/^hy2:/i, 'hysteria2:')
    const url = new URL(normalized)
    if (url.protocol !== 'hysteria2:') return null
    const auth = decodeURIComponent(url.password ? `${url.username}:${url.password}` : url.username)
    const server = url.hostname.replace(/^\[|\]$/g, '')
    const serverPort = Number(url.port || 443)
    if (!auth || !server || !serverPort) return null
    const name = decodeURIComponent(url.hash.slice(1)) || `${server}:${serverPort}`
    const obfsPassword = url.searchParams.get('obfs-password') || url.searchParams.get('obfsPassword')
    const key = stableId('hysteria2', server, serverPort, auth, url.searchParams.get('sni') || '')
    return {
      id: key, name, type: 'hysteria2', server, serverPort, password: auth,
      sni: url.searchParams.get('sni') || undefined,
      insecure: bool(url.searchParams.get('insecure')),
      obfs: obfsPassword ? { type: 'salamander', password: obfsPassword } : undefined,
      upMbps: number(url.searchParams.get('upmbps') || url.searchParams.get('up')),
      downMbps: number(url.searchParams.get('downmbps') || url.searchParams.get('down')),
      source,
    }
  } catch { return null }
}

function nodeFromObject(value: Record<string, unknown>, source: string): ProxyNode | null {
  const type = String(value.type ?? '').toLowerCase().replace(/-/g, '')
  if (type !== 'hysteria2' && type !== 'hy2') return null
  const server = String(value.server ?? '')
  const serverPort = Number(value.server_port ?? value.port ?? 443)
  const password = String(value.password ?? value.auth ?? '')
  if (!server || !serverPort || !password) return null
  const tls = value.tls && typeof value.tls === 'object' ? value.tls as Record<string, unknown> : {}
  const obfsRaw = value.obfs && typeof value.obfs === 'object' ? value.obfs as Record<string, unknown> : {}
  const obfsPassword = String(value['obfs-password'] ?? obfsRaw.password ?? '')
  return {
    id: stableId('hysteria2', server, serverPort, password, value.sni ?? tls.server_name ?? ''),
    name: String(value.name ?? value.tag ?? `${server}:${serverPort}`), type: 'hysteria2', server, serverPort, password,
    sni: String(value.sni ?? tls.server_name ?? '') || undefined,
    insecure: bool(value['skip-cert-verify'] ?? tls.insecure),
    obfs: obfsPassword ? { type: 'salamander', password: obfsPassword } : undefined,
    upMbps: number(value.up_mbps ?? value.up), downMbps: number(value.down_mbps ?? value.down), source,
  }
}

function maybeDecodeBase64(value: string): string {
  const compact = value.trim().replace(/\s/g, '')
  if (!/^[A-Za-z0-9+/_=-]+$/.test(compact) || compact.length < 16) return value
  try {
    const decoded = Buffer.from(compact.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
    return /hysteria2:|hy2:|proxies\s*:/i.test(decoded) ? decoded : value
  } catch { return value }
}

export function parseSubscription(content: string, source: string): ProxyNode[] {
  const decoded = maybeDecodeBase64(content.replace(/^\uFEFF/, '').trim())
  const nodes: ProxyNode[] = []
  for (const line of decoded.split(/\r?\n/)) {
    const node = nodeFromUri(line.trim(), source)
    if (node) nodes.push(node)
  }
  if (!nodes.length) {
    try {
      const parsed = decoded.trim().startsWith('{') ? JSON.parse(decoded) : YAML.parse(decoded)
      const candidates = Array.isArray(parsed) ? parsed
        : Array.isArray(parsed?.proxies) ? parsed.proxies
          : Array.isArray(parsed?.outbounds) ? parsed.outbounds : []
      for (const value of candidates) {
        if (value && typeof value === 'object') {
          const node = nodeFromObject(value as Record<string, unknown>, source)
          if (node) nodes.push(node)
        }
      }
    } catch {}
  }
  return [...new Map(nodes.map(node => [node.id, node])).values()]
}

function parseUserInfo(raw: string | null) {
  if (!raw) return undefined
  const result: Record<string, number> = {}
  for (const part of raw.split(';')) {
    const [key, value] = part.trim().split('=')
    const parsed = Number(value)
    if (key && Number.isFinite(parsed)) result[key] = parsed
  }
  return result as { upload?: number; download?: number; total?: number; expire?: number }
}

export async function fetchSubscription(url: string): Promise<{ nodes: ProxyNode[]; userInfo?: ReturnType<typeof parseUserInfo> }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20_000)
  try {
    const response = await net.fetch(url, { signal: controller.signal, redirect: 'follow' })
    if (!response.ok) throw new Error(`订阅请求失败：HTTP ${response.status}`)
    const length = Number(response.headers.get('content-length') || 0)
    if (length > 5 * 1024 * 1024) throw new Error('订阅内容超过 5MB，已拒绝导入')
    const content = await response.text()
    if (content.length > 5 * 1024 * 1024) throw new Error('订阅内容超过 5MB，已拒绝导入')
    const nodes = parseSubscription(content, url)
    if (!nodes.length) throw new Error('订阅中没有识别到 Hysteria 2 节点')
    return { nodes, userInfo: parseUserInfo(response.headers.get('subscription-userinfo')) }
  } finally { clearTimeout(timer) }
}

export function parseManualImport(value: string): ProxyNode[] { return parseSubscription(value, 'manual') }
