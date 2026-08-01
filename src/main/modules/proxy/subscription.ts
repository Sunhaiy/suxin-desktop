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

function query(url: URL, ...names: string[]): string | undefined {
  for (const name of names) {
    if (url.searchParams.has(name)) return url.searchParams.get(name) ?? ''
  }
  return undefined
}

function decoded(value: string): string {
  try { return decodeURIComponent(value) } catch { return value }
}

function validUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
}

function realityFingerprint(value: unknown): string {
  const fingerprint = String(value ?? '').trim().toLowerCase()
  return ['chrome', 'firefox', 'edge', 'safari', '360', 'qq', 'ios', 'android', 'random', 'randomized'].includes(fingerprint)
    ? fingerprint : 'chrome'
}

function nodeFromUri(raw: string, source: string): ProxyNode | null {
  try {
    const normalized = raw.trim().replace(/^hy2:/i, 'hysteria2:')
    const url = new URL(normalized)
    const server = url.hostname.replace(/^\[|\]$/g, '')
    const serverPort = Number(url.port || 443)
    const name = decoded(url.hash.slice(1)) || `${server}:${serverPort}`
    if (!server || !serverPort) return null

    if (url.protocol === 'hysteria2:') {
      const auth = decoded(url.password ? `${url.username}:${url.password}` : url.username)
      if (!auth) return null
      const obfsPassword = query(url, 'obfs-password', 'obfsPassword')
      return {
        id: stableId('hysteria2', server, serverPort, auth, query(url, 'sni') || ''),
        name, type: 'hysteria2', server, serverPort, password: auth,
        sni: query(url, 'sni') || undefined,
        insecure: bool(query(url, 'insecure')),
        obfs: obfsPassword ? { type: 'salamander', password: obfsPassword } : undefined,
        upMbps: number(query(url, 'upmbps', 'up')),
        downMbps: number(query(url, 'downmbps', 'down')),
        source,
      }
    }

    if (url.protocol !== 'vless:') return null
    const uuid = decoded(url.username).trim()
    const publicKey = query(url, 'pbk', 'publicKey', 'public-key', 'public_key')?.trim() || ''
    const security = query(url, 'security')?.toLowerCase()
    const network = (query(url, 'type', 'network') || 'tcp').toLowerCase()
    const encryption = (query(url, 'encryption') || 'none').toLowerCase()
    const flowValue = query(url, 'flow')?.toLowerCase()
    const shortId = query(url, 'sid', 'shortId', 'short-id', 'short_id') ?? ''
    if (!validUuid(uuid) || !publicKey || (security && security !== 'reality')) return null
    if (!['tcp', 'raw'].includes(network) || encryption !== 'none') return null
    if (flowValue && flowValue !== 'xtls-rprx-vision') return null
    if (!/^[0-9a-f]{0,16}$/i.test(shortId)) return null
    const sni = query(url, 'sni', 'serverName', 'servername')?.trim() || server
    return {
      id: stableId('vless-reality', server, serverPort, uuid, publicKey, shortId, sni),
      name, type: 'vless', server, serverPort, uuid,
      flow: flowValue === 'xtls-rprx-vision' ? 'xtls-rprx-vision' : undefined,
      publicKey, shortId, sni,
      fingerprint: realityFingerprint(query(url, 'fp', 'fingerprint')),
      insecure: bool(query(url, 'insecure', 'allowInsecure')),
      source,
    }
  } catch { return null }
}

function nodeFromObject(value: Record<string, unknown>, source: string): ProxyNode | null {
  const type = String(value.type ?? '').toLowerCase().replace(/-/g, '')
  const server = String(value.server ?? '')
  const serverPort = Number(value.server_port ?? value.port ?? 443)
  if (!server || !serverPort) return null
  const tls = value.tls && typeof value.tls === 'object' ? value.tls as Record<string, unknown> : {}
  const name = String(value.name ?? value.tag ?? `${server}:${serverPort}`)

  if (type === 'hysteria2' || type === 'hy2') {
    const password = String(value.password ?? value.auth ?? '')
    if (!password) return null
    const obfsRaw = value.obfs && typeof value.obfs === 'object' ? value.obfs as Record<string, unknown> : {}
    const obfsPassword = String(value['obfs-password'] ?? obfsRaw.password ?? '')
    return {
      id: stableId('hysteria2', server, serverPort, password, value.sni ?? tls.server_name ?? ''),
      name, type: 'hysteria2', server, serverPort, password,
      sni: String(value.sni ?? tls.server_name ?? '') || undefined,
      insecure: bool(value['skip-cert-verify'] ?? tls.insecure),
      obfs: obfsPassword ? { type: 'salamander', password: obfsPassword } : undefined,
      upMbps: number(value.up_mbps ?? value.up), downMbps: number(value.down_mbps ?? value.down), source,
    }
  }

  if (type !== 'vless') return null
  const realityOptions = value['reality-opts'] && typeof value['reality-opts'] === 'object'
    ? value['reality-opts'] as Record<string, unknown>
    : value.reality && typeof value.reality === 'object' ? value.reality as Record<string, unknown>
      : tls.reality && typeof tls.reality === 'object' ? tls.reality as Record<string, unknown> : {}
  const utls = tls.utls && typeof tls.utls === 'object' ? tls.utls as Record<string, unknown> : {}
  const transport = value.transport && typeof value.transport === 'object' ? value.transport as Record<string, unknown> : {}
  const uuid = String(value.uuid ?? value.id ?? '').trim()
  const publicKey = String(realityOptions['public-key'] ?? realityOptions.public_key ?? realityOptions.publicKey ?? value.pbk ?? '').trim()
  const shortId = String(realityOptions['short-id'] ?? realityOptions.short_id ?? realityOptions.shortId ?? value.sid ?? '')
  const network = String(value.network ?? transport.type ?? 'tcp').toLowerCase()
  const flowValue = String(value.flow ?? '').toLowerCase()
  if (!validUuid(uuid) || !publicKey || !['tcp', 'raw'].includes(network)) return null
  if (flowValue && flowValue !== 'xtls-rprx-vision') return null
  if (!/^[0-9a-f]{0,16}$/i.test(shortId)) return null
  const sni = String(value.servername ?? value['server-name'] ?? value.sni ?? tls.server_name ?? server)
  return {
    id: stableId('vless-reality', server, serverPort, uuid, publicKey, shortId, sni),
    name, type: 'vless', server, serverPort, uuid,
    flow: flowValue === 'xtls-rprx-vision' ? 'xtls-rprx-vision' : undefined,
    publicKey, shortId, sni,
    fingerprint: realityFingerprint(value['client-fingerprint'] ?? value.fingerprint ?? utls.fingerprint),
    insecure: bool(value['skip-cert-verify'] ?? tls.insecure), source,
  }
}

function maybeDecodeBase64(value: string): string {
  const compact = value.trim().replace(/\s/g, '')
  if (!/^[A-Za-z0-9+/_=-]+$/.test(compact) || compact.length < 16) return value
  try {
    const decoded = Buffer.from(compact.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
    return /hysteria2:|hy2:|vless:|proxies\s*:/i.test(decoded) ? decoded : value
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
    if (!nodes.length) throw new Error('订阅中没有识别到受支持的 Hysteria 2 或 VLESS Reality 节点')
    return { nodes, userInfo: parseUserInfo(response.headers.get('subscription-userinfo')) }
  } finally { clearTimeout(timer) }
}

export function parseManualImport(value: string): ProxyNode[] { return parseSubscription(value, 'manual') }
